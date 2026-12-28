import { Worker, Job } from "bullmq";
import { QUEUES } from "@veyora/config";
import {
  EmailJobPayload,
  NotificationJobPayload,
  OrderJobPayload,
  PaymentJobPayload,
  ShippingJobPayload,
  VeyoraJobData,
} from "@veyora/types";
import { logger } from "@veyora/utils";
import { env } from "./config/env";
import { redisConnection, ensureRedisReady } from "./queues/connection";
import { closeAllQueues, getQueue } from "./queues/queue-manager";
import { connectMongo, disconnectMongo } from "./infrastructure/mongodb/mongo-connection";
import { closeRedisEmitter } from "./infrastructure/socket/redis-emitter";
import { processSystemJob } from "./processors/sample.processor";
import { processEmailJob, closeEmailTransporter } from "./processors/email.processor";
import { processNotificationJob } from "./processors/notification.processor";
import { processOrderJob } from "./processors/order.processor";
import { processPaymentJob } from "./processors/payment.processor";
import { processShippingJob } from "./processors/shipping.processor";

const activeWorkers: Worker[] = [];

function attachWorkerListeners(worker: Worker): void {
  worker.on("active", (job: Job) => {
    logger.info({
      event: "job.processing.started",
      queue: worker.name,
      jobId: job.id,
      jobName: job.name,
      attempt: job.attemptsMade + 1,
    });
  });

  worker.on("completed", (job: Job) => {
    const durationMs = job.processedOn ? Date.now() - job.processedOn : undefined;
    logger.info({
      event: "job.processing.completed",
      queue: worker.name,
      jobId: job.id,
      jobName: job.name,
      attempt: job.attemptsMade,
      durationMs,
    });
  });

  worker.on("failed", (job: Job | undefined, err: Error) => {
    const durationMs = job?.processedOn ? Date.now() - job.processedOn : undefined;
    logger.error({
      event: "job.processing.failed",
      queue: worker.name,
      jobId: job?.id,
      jobName: job?.name,
      attempt: job?.attemptsMade,
      durationMs,
      error: err.message,
    });
  });

  worker.on("error", (err: Error) => {
    logger.error({
      event: "worker.runtime.error",
      queue: worker.name,
      error: err.message,
    });
  });
}

export async function startWorker(): Promise<Worker[]> {
  logger.info(
    "WORKER_STARTUP",
    `Starting Veyora Worker Suite in ${env.NODE_ENV} mode (Concurrency: ${env.CONCURRENCY})`
  );

  // 1. Connect to MongoDB before registering workers
  await connectMongo();

  // 2. Verify Redis connectivity before registering BullMQ workers
  await ensureRedisReady();

  // 3. Register all 5 BullMQ workers
  const registered: Worker[] = [
    new Worker<EmailJobPayload>(
      QUEUES.EMAIL,
      async (job: Job<EmailJobPayload>) => processEmailJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
    new Worker<NotificationJobPayload>(
      QUEUES.NOTIFICATIONS,
      async (job: Job<NotificationJobPayload>) => processNotificationJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
    new Worker<OrderJobPayload>(
      QUEUES.ORDERS,
      async (job: Job<OrderJobPayload>) => processOrderJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
    new Worker<PaymentJobPayload>(
      QUEUES.PAYMENTS,
      async (job: Job<PaymentJobPayload>) => processPaymentJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
    new Worker<ShippingJobPayload>(
      QUEUES.SHIPPING,
      async (job: Job<ShippingJobPayload>) => processShippingJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
    new Worker<VeyoraJobData>(
      QUEUES.SYSTEM,
      async (job: Job<VeyoraJobData>) => processSystemJob(job),
      { connection: redisConnection, concurrency: env.CONCURRENCY }
    ),
  ];

  registered.forEach(attachWorkerListeners);
  activeWorkers.push(...registered);

  // Register idempotent BullMQ scheduler for abandoned coupon reservation sweeps
  const systemQueue = getQueue(QUEUES.SYSTEM);
  if (typeof systemQueue?.upsertJobScheduler === "function") {
    await systemQueue.upsertJobScheduler(
      "coupon-reservation-expiry-sweep",
      { every: 5 * 60 * 1000 },
      {
        name: "coupon:release-expired",
        data: { type: "coupon:release-expired" },
      }
    );
  }

  const shippingQueue = getQueue(QUEUES.SHIPPING);
  if (typeof shippingQueue?.upsertJobScheduler === "function") {
    await shippingQueue.upsertJobScheduler(
      "shiprocket-tracking-sync",
      { every: 30 * 60 * 1000 },
      {
        name: "shipping:sync-tracking",
        data: { type: "shipping:sync-tracking" },
      }
    );
  }

  // 4. Emit WORKER_READY only after config, DB, Redis, and workers are all ready
  logger.info(
    "WORKER_READY",
    `All ${registered.length} BullMQ Workers registered: [${registered.map((w) => w.name).join(", ")}]`
  );

  return registered;
}

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info("WORKER_SHUTDOWN", `Received ${signal}. Gracefully stopping all workers...`);

  // Force close after 10 seconds
  const forceTimer = setTimeout(() => {
    logger.error("WORKER_SHUTDOWN", "Shutdown timed out. Terminating process immediately.");
    process.exit(1);
  }, 10000);

  try {
    // 1. Close all workers safely
    await Promise.all(activeWorkers.map((w) => w.close()));
    logger.info("WORKER_SHUTDOWN", "All BullMQ workers stopped accepting jobs.");

    // 2. Close any initialized queues and transporters/emitters
    await closeAllQueues();
    closeEmailTransporter();
    await closeRedisEmitter();

    // 3. Close database and Redis connections
    await Promise.allSettled([disconnectMongo(), redisConnection.quit()]);

    clearTimeout(forceTimer);
    logger.info("WORKER_SHUTDOWN", "Worker shutdown completed cleanly.");
    process.exit(0);
  } catch (error) {
    clearTimeout(forceTimer);
    logger.error("WORKER_SHUTDOWN", "Error encountered during graceful shutdown", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

if (process.env.NODE_ENV !== "test") {
  startWorker().catch(async (error) => {
    logger.error("WORKER_STARTUP_FAILED", "Worker failed to start", {
      error: error instanceof Error ? error.message : String(error),
    });
    await Promise.allSettled([
      closeAllQueues(),
      closeRedisEmitter(),
      disconnectMongo(),
      redisConnection.quit(),
    ]);
    process.exit(1);
  });
}
