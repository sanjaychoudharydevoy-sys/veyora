import { z } from "zod";
import { isPlaceholderSecret } from "./env-helpers";

/**
 * Background Worker Environment Schema
 */
export const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    REDIS_URL: z.string().optional(),
    REDIS_HOST: z.string().default("127.0.0.1"),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),
    REDIS_PASSWORD: z.string().optional().default(""),
    REDIS_TLS: z.coerce.boolean().optional().default(false),
    CONCURRENCY: z.coerce.number().int().positive().default(5),
    MONGODB_URI: z.string().default("mongodb://127.0.0.1:27017/veyora_dev"),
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
    INTERNAL_CACHE_SECRET: z
      .string()
      .min(16, "INTERNAL_CACHE_SECRET must be at least 16 characters")
      .optional(),
    EMAIL_ENABLED: z.coerce.boolean().optional().default(true),
    EMAIL_QUEUE_NAME: z.string().default("email"),
    EMAIL_MAX_RETRY_ATTEMPTS: z.coerce.number().int().positive().default(5),
    RESEND_API_KEY: z.string().optional().default(""),
    BREVO_API_KEY: z.string().optional().default(""),
  })
  .superRefine((data, ctx) => {
    if (data.INTERNAL_CACHE_SECRET === "veyora_internal_revalidation_secret_dev") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["INTERNAL_CACHE_SECRET"],
        message: "INTERNAL_CACHE_SECRET cannot use the legacy hardcoded dev secret",
      });
    }

    if (data.NODE_ENV !== "test") {
      for (const key of [
        "INTERNAL_CACHE_SECRET",
        "RESEND_API_KEY",
        "BREVO_API_KEY",
        "SMTP_PASSWORD",
      ] as const) {
        if (isPlaceholderSecret(data[key])) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} cannot use a template placeholder value`,
          });
        }
      }
    }

    if (
      (data.NODE_ENV === "production" || data.NODE_ENV === "staging") &&
      !data.INTERNAL_CACHE_SECRET
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["INTERNAL_CACHE_SECRET"],
        message: `${data.NODE_ENV} environment requires INTERNAL_CACHE_SECRET`,
      });
    }

    if (data.SMTP_HOST && (!data.SMTP_EMAIL || !data.SMTP_PASSWORD)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMTP_HOST"],
        message: "SMTP_HOST requires both SMTP_EMAIL and SMTP_PASSWORD to be set",
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
