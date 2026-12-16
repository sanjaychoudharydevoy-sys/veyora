import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { apiEnvSchema } from "@veyora/validators";
import { HealthService } from "../modules/health/health.service";
import { MongoDatabase } from "../database/mongodb";
import { RedisService } from "../database/redis";
import { Payment } from "../modules/payment/models/payment.model";

describe("RZP-016 — Production Readiness & Credential Separation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects live Razorpay keys in development environment", () => {
    const res = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      PORT: "4000",
      MONGODB_URI: "mongodb://localhost:27017/veyora",
      REDIS_URL: "redis://localhost:6379",
      JWT_ACCESS_SECRET: "a".repeat(32),
      JWT_REFRESH_SECRET: "b".repeat(32),
      COOKIE_SECRET: "c".repeat(32),
      PAYMENT_PROVIDER: "razorpay",
      RAZORPAY_MODE: "live",
      RAZORPAY_KEY_ID: "rzp_live_1234567890",
      RAZORPAY_KEY_SECRET: "secret_123",
      RAZORPAY_WEBHOOK_SECRET: "whsec_123",
    });

    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((i) => i.path.includes("RAZORPAY_KEY_ID"))).toBe(true);
    }
  });

  it("rejects mock provider and test keys in production environment", () => {
    const baseProdEnv = {
      NODE_ENV: "production",
      PORT: "4000",
      MONGODB_URI: "mongodb+srv://user:pass@cluster.mongodb.net/veyora",
      REDIS_URL: "rediss://default:pass@upstash.io:6379",
      JWT_ACCESS_SECRET: "a".repeat(32),
      JWT_REFRESH_SECRET: "b".repeat(32),
      COOKIE_SECRET: "c".repeat(32),
      CORS_ORIGIN: "https://veyora.shop",
      ADMIN_URL: "https://admin.veyora.shop",
      STOREFRONT_URL: "https://veyora.shop",
      EMAIL_PROVIDER: "smtp",
      SMTP_HOST: "smtp.example.com",
      SMTP_USER: "mailer@veyora.shop",
      SMTP_PASS: "smtp_secret",
      INTERNAL_CACHE_SECRET: "d".repeat(32),
      RAZORPAY_KEY_SECRET: "secret_123",
      RAZORPAY_WEBHOOK_SECRET: "whsec_123",
    };

    const mockRes = apiEnvSchema.safeParse({
      ...baseProdEnv,
      PAYMENT_PROVIDER: "mock",
      RAZORPAY_MODE: "live",
      RAZORPAY_KEY_ID: "rzp_live_1234567890",
    });
    expect(mockRes.success).toBe(false);
    if (!mockRes.success) {
      expect(mockRes.error.issues.flatMap((i) => i.path)).toContain("PAYMENT_PROVIDER");
    }

    const testKeyRes = apiEnvSchema.safeParse({
      ...baseProdEnv,
      PAYMENT_PROVIDER: "razorpay",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_1234567890",
    });
    expect(testKeyRes.success).toBe(false);
    if (!testKeyRes.success) {
      const paths = testKeyRes.error.issues.flatMap((i) => i.path);
      expect(paths).toContain("RAZORPAY_MODE");
      expect(paths).toContain("RAZORPAY_KEY_ID");
    }
  });

  it("reports MongoDB replica-set transaction capability and payment config in readiness check", async () => {
    vi.spyOn(MongoDatabase, "checkHealth").mockResolvedValue({
      connected: true,
      state: "connected",
      latencyMs: 5,
      transactionsSupported: true,
    });
    vi.spyOn(RedisService, "checkHealth").mockResolvedValue({
      connected: true,
      status: "ready",
      latencyMs: 3,
    });

    const readiness = await HealthService.getReadiness();
    expect(readiness.isReady).toBe(true);
    expect(readiness.details.checks.mongodb.transactionsSupported).toBe(true);
    expect(readiness.details.checks.payment.configured).toBe(true);
  });

  it("fails readiness when Redis or MongoDB is disconnected", async () => {
    vi.spyOn(MongoDatabase, "checkHealth").mockResolvedValue({
      connected: true,
      state: "connected",
      latencyMs: 4,
      transactionsSupported: false,
    });
    vi.spyOn(RedisService, "checkHealth").mockResolvedValue({
      connected: false,
      status: "disconnected",
    });

    const readiness = await HealthService.getReadiness();
    expect(readiness.isReady).toBe(false);
    expect(readiness.details.status).toBe("not_ready");
  });

  it("allows initial Payment document with attemptCount: 0 before first gateway attempt", () => {
    const doc = new Payment({
      orderId: new Types.ObjectId(),
      orderNumber: "VY-ORD-636743",
      provider: "razorpay",
      gatewayOrderId: "pending_6b229662f9e5eb0886e9469b",
      amount: 5597,
      currency: "INR",
      status: "pending",
      attemptCount: 0,
    });

    expect(doc.validateSync()).toBeUndefined();
  });
});
