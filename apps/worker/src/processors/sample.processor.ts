import { Job } from "bullmq";
import { VeyoraJobData, JobExecutionResult } from "@veyora/types";
import { logger } from "@veyora/utils";
import { releaseExpiredCouponReservations } from "../infrastructure/coupons/coupon-expiration.service";

export async function processSystemJob(job: Job<VeyoraJobData>): Promise<JobExecutionResult> {
  const startTime = Date.now();
  logger.info("SYSTEM_PROCESSOR", `Processing job ${job.id} (${job.name})`, {
    jobId: job.id,
    name: job.name,
    type: job.data?.type,
  });

  if (job.data.type === "system:ping") {
    logger.info("SYSTEM_PROCESSOR", `Handled ping from ${job.data.source}`);
  } else if ((job.data as { type?: string }).type === "coupon:release-expired") {
    await releaseExpiredCouponReservations();
  } else {
    logger.info("SYSTEM_PROCESSOR", `Handled job type: ${job.data.type}`);
  }

  const duration = Date.now() - startTime;
  return {
    jobId: job.id ?? "unknown",
    queueName: job.queueName || "veyora-system",
    status: "completed",
    executionTimeMs: duration,
    timestamp: new Date().toISOString(),
  };
}
