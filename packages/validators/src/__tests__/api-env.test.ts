import { describe, it, expect } from "vitest";
import { apiEnvSchema } from "../env/api-env.schema";

const validProductionBase = {
  NODE_ENV: "production",
  PAYMENT_PROVIDER: "razorpay",
  RAZORPAY_MODE: "live",
  CORS_ORIGIN: "https://www.veyora.com,https://admin.veyora.com",
  COOKIE_SECRET: "prod_cookie_secret_super_secure_32_chars",
  JWT_ACCESS_SECRET: "prod_jwt_access_secret_super_secure_32_chars",
  JWT_REFRESH_SECRET: "prod_jwt_refresh_secret_super_secure_32_chars",
  RAZORPAY_KEY_ID: "rzp_live_1234567890abcdef",
  RAZORPAY_KEY_SECRET: "prod_razorpay_live_secret_123456",
  RAZORPAY_WEBHOOK_SECRET: "prod_razorpay_webhook_secret_123456",
  CLOUDINARY_CLOUD_NAME: "veyora-prod-cloud",
  CLOUDINARY_API_KEY: "prod_cloudinary_api_key_123",
  CLOUDINARY_API_SECRET: "prod_cloudinary_api_secret_123",
};

describe("apiEnvSchema — Real Payment & Environment Guardrails", () => {
  it("accepts valid production configuration with RAZORPAY_MODE='live' and live keys", () => {
    const result = apiEnvSchema.safeParse(validProductionBase);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.PAYMENT_PROVIDER).toBe("razorpay");
      expect(result.data.RAZORPAY_MODE).toBe("live");
    }
  });

  it("rejects production configuration when RAZORPAY_MODE='test'", () => {
    const result = apiEnvSchema.safeParse({
      ...validProductionBase,
      RAZORPAY_MODE: "test",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join("."))).toContain("RAZORPAY_MODE");
    }
  });

  it("rejects production configuration with test or fallback Razorpay credentials", () => {
    const result = apiEnvSchema.safeParse({
      ...validProductionBase,
      RAZORPAY_KEY_ID: "rzp_test_U3As5vXTcofA3X",
      RAZORPAY_KEY_SECRET: "uNn0vIaNUov5gtKr6fl6cVUo",
      RAZORPAY_WEBHOOK_SECRET: "rzp_webhook_secret_789",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("RAZORPAY_KEY_ID");
      expect(paths).toContain("RAZORPAY_KEY_SECRET");
      expect(paths).toContain("RAZORPAY_WEBHOOK_SECRET");
    }
  });

  it("rejects development startup if Razorpay credentials use placeholder defaults", () => {
    const result = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      RAZORPAY_MODE: "test",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("RAZORPAY_KEY_ID");
      expect(paths).toContain("RAZORPAY_KEY_SECRET");
      expect(paths).toContain("RAZORPAY_WEBHOOK_SECRET");
    }
  });

  it("accepts development configuration with explicit Razorpay Test Mode credentials", () => {
    const result = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      PAYMENT_PROVIDER: "razorpay",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_dev_custom_12345",
      RAZORPAY_KEY_SECRET: "dev_custom_secret_12345",
      RAZORPAY_WEBHOOK_SECRET: "dev_custom_webhook_12345",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.RAZORPAY_MODE).toBe("test");
    }
  });

  it("rejects RAZORPAY_MODE=test when configured with a live key", () => {
    const result = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_live_1234567890abcdef",
      RAZORPAY_KEY_SECRET: "dev_custom_secret_12345",
      RAZORPAY_WEBHOOK_SECRET: "dev_custom_webhook_12345",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join("."))).toContain("RAZORPAY_KEY_ID");
    }
  });

  it("rejects missing or predictable COOKIE_SECRET in staging and production", () => {
    for (const nodeEnv of ["staging", "production"] as const) {
      const missingRes = apiEnvSchema.safeParse({
        ...validProductionBase,
        NODE_ENV: nodeEnv,
        COOKIE_SECRET: undefined,
      });
      expect(missingRes.success).toBe(false);
      if (!missingRes.success) {
        expect(missingRes.error.issues.map((i) => i.path.join("."))).toContain("COOKIE_SECRET");
      }

      const predictableRes = apiEnvSchema.safeParse({
        ...validProductionBase,
        NODE_ENV: nodeEnv,
        COOKIE_SECRET: "veyora_secure_cookie_secret_dev_32chars",
      });
      expect(predictableRes.success).toBe(false);
      if (!predictableRes.success) {
        expect(predictableRes.error.issues.map((i) => i.path.join("."))).toContain("COOKIE_SECRET");
      }
    }
  });

  it("accepts explicit high-entropy COOKIE_SECRET in staging, production, and local development", () => {
    const stagingRes = apiEnvSchema.safeParse({
      ...validProductionBase,
      NODE_ENV: "staging",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_staging_12345",
      COOKIE_SECRET: "staging_random_64_hex_cookie_secret_1234567890abcdef1234567890",
    });
    expect(stagingRes.success).toBe(true);

    const devRes = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_dev_custom_12345",
      RAZORPAY_KEY_SECRET: "dev_custom_secret_12345",
      RAZORPAY_WEBHOOK_SECRET: "dev_custom_webhook_12345",
      COOKIE_SECRET: "local_dev_random_cookie_secret_32chars_minimum",
    });
    expect(devRes.success).toBe(true);
  });

  it("validates Shiprocket configuration when SHIPROCKET_ENABLED=true", () => {
    const missingCreds = apiEnvSchema.safeParse({
      ...validProductionBase,
      SHIPROCKET_ENABLED: "true",
    });
    expect(missingCreds.success).toBe(false);
    if (!missingCreds.success) {
      const paths = missingCreds.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("SHIPROCKET_API_EMAIL");
      expect(paths).toContain("SHIPROCKET_API_PASSWORD");
      expect(paths).toContain("SHIPROCKET_WEBHOOK_SECRET");
      expect(paths).toContain("SHIPROCKET_PICKUP_PINCODE");
    }

    const validShiprocket = apiEnvSchema.safeParse({
      ...validProductionBase,
      SHIPROCKET_ENABLED: "true",
      SHIPROCKET_API_EMAIL: "api@veyora.com",
      SHIPROCKET_API_PASSWORD: "super_strong_sr_api_password_99",
      SHIPROCKET_WEBHOOK_SECRET: "sr_webhook_secret_token_xyz_123",
      SHIPROCKET_PICKUP_PINCODE: "400001",
    });
    expect(validShiprocket.success).toBe(true);
  });
});
