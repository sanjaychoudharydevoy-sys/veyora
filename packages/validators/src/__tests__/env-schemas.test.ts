import { describe, it, expect } from "vitest";
import { apiEnvSchema } from "../env/api-env.schema";
import { workerEnvSchema } from "../env/worker-env.schema";
import { webEnvSchema } from "../env/web-env.schema";
import { adminEnvSchema } from "../env/admin-env.schema";

describe("Environment Validation Schemas — Production & Placeholder Guardrails", () => {
  it("apiEnvSchema rejects template placeholder values outside test", () => {
    const result = apiEnvSchema.safeParse({
      NODE_ENV: "development",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_replace_with_test_key_id",
      RAZORPAY_KEY_SECRET: "replace_with_test_key_secret",
      RAZORPAY_WEBHOOK_SECRET: "replace_with_test_webhook_secret",
      COOKIE_SECRET: "replace_with_dev_cookie_secret_min_32_chars",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("COOKIE_SECRET");
      expect(paths).toContain("RAZORPAY_KEY_ID");
      expect(paths).toContain("RAZORPAY_KEY_SECRET");
      expect(paths).toContain("RAZORPAY_WEBHOOK_SECRET");
    }
  });

  it("workerEnvSchema requires INTERNAL_CACHE_SECRET in production and rejects placeholders", () => {
    const missingInProd = workerEnvSchema.safeParse({
      NODE_ENV: "production",
    });
    expect(missingInProd.success).toBe(false);
    if (!missingInProd.success) {
      expect(missingInProd.error.issues.map((i) => i.path.join("."))).toContain(
        "INTERNAL_CACHE_SECRET"
      );
    }

    const placeholderInDev = workerEnvSchema.safeParse({
      NODE_ENV: "development",
      INTERNAL_CACHE_SECRET: "replace_with_internal_cache_secret_min_16_chars",
    });
    expect(placeholderInDev.success).toBe(false);

    const partialSmtp = workerEnvSchema.safeParse({
      NODE_ENV: "development",
      SMTP_HOST: "smtp.example.com",
    });
    expect(partialSmtp.success).toBe(false);
  });

  it("webEnvSchema and adminEnvSchema reject localhost URLs in production", () => {
    const webProd = webEnvSchema.safeParse({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "http://localhost:4000/api/v1",
      NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3000",
    });
    expect(webProd.success).toBe(false);

    const adminProd = adminEnvSchema.safeParse({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://api.veyora.com/api/v1",
      NEXT_PUBLIC_ADMIN_URL: "http://localhost:3001",
    });
    expect(adminProd.success).toBe(false);

    const validWebProd = webEnvSchema.safeParse({
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: "https://api.veyora.com/api/v1",
      NEXT_PUBLIC_SITE_URL: "https://www.veyora.com",
    });
    expect(validWebProd.success).toBe(true);
  });
});
