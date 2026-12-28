import { z } from "zod";
import { isPlaceholderSecret } from "./env-helpers";

/**
 * API Service Environment Schema
 */
export const apiEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    API_PREFIX: z.string().default("/api/v1"),
    CORS_ORIGIN: z.string().default("*"),
    COOKIE_SECRET: z
      .string()
      .min(32, "COOKIE_SECRET must be at least 32 characters long")
      .default("veyora_secure_cookie_secret_dev_32chars"),
    COOKIE_DOMAIN: z.string().optional(),
    COOKIE_SAME_SITE: z.enum(["lax", "none", "strict"]).optional().default("lax"),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900000), // 15 mins
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
    BODY_LIMIT: z.string().default("10mb"),
    LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, "JWT_ACCESS_SECRET must be at least 32 characters long")
      .default("veyora_jwt_access_secret_super_secure_32chars_min"),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, "JWT_REFRESH_SECRET must be at least 32 characters long")
      .default("veyora_jwt_refresh_secret_super_secure_32chars_min"),
    JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
    JWT_REFRESH_EXPIRES_IN_DAYS: z.coerce.number().int().positive().default(7),
    OTP_EXPIRES_IN_MINUTES: z.coerce.number().int().positive().default(10),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
    MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/veyora_dev"),
    REDIS_URL: z.string().optional(),
    REDIS_HOST: z.string().default("127.0.0.1"),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),
    REDIS_PASSWORD: z.string().optional().default(""),
    REDIS_TLS: z.coerce.boolean().optional().default(false),
    PAYMENT_PROVIDER: z.enum(["razorpay"]).default("razorpay"),
    RAZORPAY_MODE: z.enum(["test", "live"]).default("test"),
    RAZORPAY_KEY_ID: z.string().min(1).default("rzp_test_U3As5vXTcofA3X"),
    RAZORPAY_KEY_SECRET: z.string().min(1).default("uNn0vIaNUov5gtKr6fl6cVUo"),
    RAZORPAY_WEBHOOK_SECRET: z.string().min(1).default("rzp_webhook_secret_789"),
    CLOUDINARY_CLOUD_NAME: z.string().min(1).default("veyora-cloud"),
    CLOUDINARY_API_KEY: z.string().min(1).default("veyora_cloud_api_key_12345"),
    CLOUDINARY_API_SECRET: z.string().min(1).default("veyora_cloud_api_secret_67890"),
    CLOUDINARY_UPLOAD_FOLDER: z.string().default("veyora"),
    SMTP_HOST: z.string().optional().default(""),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_EMAIL: z.string().optional().default(""),
    SMTP_PASSWORD: z.string().optional().default(""),
    SMTP_SECURE: z.coerce.boolean().optional().default(false),
    SMTP_FROM_NAME: z.string().default("Veyora"),
    SMTP_FROM_EMAIL: z.string().default("noreply@veyora.local"),
    WEB_URL: z.string().default("http://localhost:3000"),
    ADMIN_URL: z.string().default("http://localhost:3001"),
    API_URL: z.string().default("http://localhost:4000"),
    EMAIL_ENABLED: z.coerce.boolean().optional().default(true),
    EMAIL_QUEUE_NAME: z.string().default("email"),
    EMAIL_VERIFICATION_EXPIRY_MINUTES: z.coerce.number().int().positive().default(10),
    PASSWORD_RESET_EXPIRY_MINUTES: z.coerce.number().int().positive().default(15),
    EMAIL_OTP_LENGTH: z.coerce.number().int().min(4).max(8).default(6),
    EMAIL_MAX_RETRY_ATTEMPTS: z.coerce.number().int().positive().default(5),
    RESEND_API_KEY: z.string().optional().default(""),
    BREVO_API_KEY: z.string().optional().default(""),
    SHIPROCKET_ENABLED: z.coerce.boolean().optional().default(false),
    SHIPROCKET_API_EMAIL: z.string().optional().default(""),
    SHIPROCKET_API_PASSWORD: z.string().optional().default(""),
    SHIPROCKET_BASE_URL: z
      .string()
      .url()
      .optional()
      .default("https://apiv2.shiprocket.in/v1/external"),
    SHIPROCKET_PICKUP_LOCATION: z.string().optional().default("Primary"),
    SHIPROCKET_PICKUP_PINCODE: z.string().optional().default(""),
    SHIPROCKET_WEBHOOK_SECRET: z.string().optional().default(""),
    SHIPROCKET_DEFAULT_WEIGHT_KG: z.coerce.number().positive().optional().default(0.5),
    SHIPROCKET_DEFAULT_LENGTH_CM: z.coerce.number().positive().optional().default(30),
    SHIPROCKET_DEFAULT_BREADTH_CM: z.coerce.number().positive().optional().default(25),
    SHIPROCKET_DEFAULT_HEIGHT_CM: z.coerce.number().positive().optional().default(5),
    SHIPROCKET_TIMEOUT_MS: z.coerce.number().int().positive().optional().default(15000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== "test") {
      const secretKeys = [
        "COOKIE_SECRET",
        "JWT_ACCESS_SECRET",
        "JWT_REFRESH_SECRET",
        "RAZORPAY_KEY_ID",
        "RAZORPAY_KEY_SECRET",
        "RAZORPAY_WEBHOOK_SECRET",
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ] as const;

      for (const key of secretKeys) {
        if (isPlaceholderSecret(data[key])) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} cannot use a template placeholder value`,
          });
        }
      }

      const razorpayDefaults = [
        ["RAZORPAY_KEY_ID", "rzp_test_U3As5vXTcofA3X"],
        ["RAZORPAY_KEY_SECRET", "uNn0vIaNUov5gtKr6fl6cVUo"],
        ["RAZORPAY_WEBHOOK_SECRET", "rzp_webhook_secret_789"],
      ] as const;

      for (const [key, fallback] of razorpayDefaults) {
        if (!data[key] || data[key] === fallback) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} must be explicitly configured (cannot use placeholder default outside test environment)`,
          });
        }
      }
    }

    if (data.NODE_ENV === "development" && data.RAZORPAY_KEY_ID.startsWith("rzp_live_")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RAZORPAY_KEY_ID"],
        message: "Live Razorpay credentials (rzp_live_*) cannot be used in development",
      });
    }

    if (data.RAZORPAY_MODE === "live") {
      if (!data.RAZORPAY_KEY_ID.startsWith("rzp_live_")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RAZORPAY_KEY_ID"],
          message: "RAZORPAY_MODE=live requires a Razorpay live key (rzp_live_*)",
        });
      }
    } else if (data.RAZORPAY_MODE === "test" && data.NODE_ENV !== "test") {
      if (!data.RAZORPAY_KEY_ID.startsWith("rzp_test_")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RAZORPAY_KEY_ID"],
          message: "RAZORPAY_MODE=test requires a Razorpay test key (rzp_test_*)",
        });
      }
    }

    if (data.NODE_ENV === "production" || data.NODE_ENV === "staging") {
      if (data.COOKIE_SECRET === "veyora_secure_cookie_secret_dev_32chars") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["COOKIE_SECRET"],
          message: `${data.NODE_ENV} environment cannot use default fallback COOKIE_SECRET`,
        });
      }
    }

    if (data.NODE_ENV === "production") {
      if (data.RAZORPAY_MODE !== "live") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RAZORPAY_MODE"],
          message: "Production environment requires RAZORPAY_MODE=live",
        });
      }
      if (data.JWT_ACCESS_SECRET === "veyora_jwt_access_secret_super_secure_32chars_min") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_ACCESS_SECRET"],
          message: "Production environment cannot use default fallback JWT_ACCESS_SECRET",
        });
      }
      if (data.JWT_REFRESH_SECRET === "veyora_jwt_refresh_secret_super_secure_32chars_min") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_REFRESH_SECRET"],
          message: "Production environment cannot use default fallback JWT_REFRESH_SECRET",
        });
      }
      if (data.CORS_ORIGIN === "*") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message: "Production environment cannot use wildcard CORS_ORIGIN (*)",
        });
      }

      const productionSecretDefaults = [
        ["RAZORPAY_KEY_ID", "rzp_test_U3As5vXTcofA3X"],
        ["RAZORPAY_KEY_SECRET", "uNn0vIaNUov5gtKr6fl6cVUo"],
        ["RAZORPAY_WEBHOOK_SECRET", "rzp_webhook_secret_789"],
        ["CLOUDINARY_CLOUD_NAME", "veyora-cloud"],
        ["CLOUDINARY_API_KEY", "veyora_cloud_api_key_12345"],
        ["CLOUDINARY_API_SECRET", "veyora_cloud_api_secret_67890"],
      ] as const;

      for (const [key, fallback] of productionSecretDefaults) {
        if (
          data[key] === fallback ||
          (key === "RAZORPAY_KEY_ID" && data[key].startsWith("rzp_test_"))
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `Production environment cannot use the fallback ${key}`,
          });
        }
      }
    }

    if (data.SHIPROCKET_ENABLED) {
      if (!data.SHIPROCKET_API_EMAIL.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SHIPROCKET_API_EMAIL"],
          message: "SHIPROCKET_API_EMAIL is required when SHIPROCKET_ENABLED=true",
        });
      }
      if (!data.SHIPROCKET_API_PASSWORD.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SHIPROCKET_API_PASSWORD"],
          message: "SHIPROCKET_API_PASSWORD is required when SHIPROCKET_ENABLED=true",
        });
      }
      if (data.NODE_ENV !== "test") {
        if (isPlaceholderSecret(data.SHIPROCKET_API_PASSWORD)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["SHIPROCKET_API_PASSWORD"],
            message: "SHIPROCKET_API_PASSWORD cannot use a template placeholder value",
          });
        }
        if (data.SHIPROCKET_WEBHOOK_SECRET && isPlaceholderSecret(data.SHIPROCKET_WEBHOOK_SECRET)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["SHIPROCKET_WEBHOOK_SECRET"],
            message: "SHIPROCKET_WEBHOOK_SECRET cannot use a template placeholder value",
          });
        }
      }
      if (data.NODE_ENV === "production") {
        if (!data.SHIPROCKET_WEBHOOK_SECRET.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["SHIPROCKET_WEBHOOK_SECRET"],
            message:
              "SHIPROCKET_WEBHOOK_SECRET is required in production when Shiprocket is enabled",
          });
        }
        if (!/^\d{6}$/.test(data.SHIPROCKET_PICKUP_PINCODE.trim())) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["SHIPROCKET_PICKUP_PINCODE"],
            message:
              "SHIPROCKET_PICKUP_PINCODE must be a valid 6-digit Indian pincode in production",
          });
        }
      }
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;
