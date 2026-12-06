import mongoose from "mongoose";
import { env } from "../../config/env";
import { logger } from "@veyora/utils";

export async function connectMongo(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;

  try {
    const maxPoolSize = Math.max(1, Number(process.env.WORKER_MONGODB_MAX_POOL_SIZE || 5));
    const minPoolSize = Math.max(
      0,
      Math.min(maxPoolSize, Number(process.env.WORKER_MONGODB_MIN_POOL_SIZE || 1))
    );

    await mongoose.connect(env.MONGODB_URI, {
      maxPoolSize,
      minPoolSize,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 20000,
      connectTimeoutMS: 5000,
    });
    logger.info("WORKER_DATABASE", "MongoDB connection established in worker process");
  } catch (error) {
    logger.error("WORKER_DATABASE", "MongoDB connection failed in worker", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info("WORKER_DATABASE", "MongoDB connection closed in worker");
  }
}
