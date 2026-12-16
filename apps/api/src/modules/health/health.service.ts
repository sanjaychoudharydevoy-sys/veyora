import { MongoDatabase } from "../../database/mongodb";
import { RedisService } from "../../database/redis";
import { env } from "../../config/env";
import { HealthCheckResponse } from "@veyora/types";

export interface ReadinessResponse {
  status: "ready" | "not_ready";
  timestamp: string;
  checks: {
    mongodb: {
      status: "connected" | "disconnected";
      latencyMs?: number;
      transactionsSupported?: boolean;
    };
    redis: {
      status: "connected" | "disconnected";
      latencyMs?: number;
    };
    payment: {
      provider: string;
      mode: string;
      configured: boolean;
    };
  };
}

export class HealthService {
  public static getBasicHealth(): HealthCheckResponse {
    const mem = process.memoryUsage();
    return {
      status: "ok",
      service: "@veyora/api",
      environment: env.NODE_ENV,
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      memory: {
        heapUsedMB: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
        heapTotalMB: Math.round((mem.heapTotal / 1024 / 1024) * 100) / 100,
        rssMB: Math.round((mem.rss / 1024 / 1024) * 100) / 100,
      },
    };
  }

  public static async getReadiness(): Promise<{ isReady: boolean; details: ReadinessResponse }> {
    const [mongoHealth, redisHealth] = await Promise.all([
      MongoDatabase.checkHealth(),
      RedisService.checkHealth(),
    ]);

    const paymentConfigured = Boolean(
      env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET
    );
    const isReady = mongoHealth.connected && redisHealth.connected && paymentConfigured;

    return {
      isReady,
      details: {
        status: isReady ? "ready" : "not_ready",
        timestamp: new Date().toISOString(),
        checks: {
          mongodb: {
            status: mongoHealth.connected ? "connected" : "disconnected",
            latencyMs: mongoHealth.latencyMs,
            transactionsSupported: mongoHealth.transactionsSupported,
          },
          redis: {
            status: redisHealth.connected ? "connected" : "disconnected",
            latencyMs: redisHealth.latencyMs,
          },
          payment: {
            provider: env.PAYMENT_PROVIDER,
            mode: env.RAZORPAY_MODE,
            configured: paymentConfigured,
          },
        },
      },
    };
  }
}
