import { z } from "zod";
import { isLocalhostUrl } from "./env-helpers";

/**
 * Admin Portal Environment Schema
 */
export const adminEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3001),
    NEXT_PUBLIC_API_URL: z
      .string()
      .url("NEXT_PUBLIC_API_URL must be a valid URL")
      .default("http://localhost:4000/api/v1"),
    NEXT_PUBLIC_ADMIN_URL: z.string().url("NEXT_PUBLIC_ADMIN_URL must be a valid URL").optional(),
    INTERNAL_API_URL: z.string().url("INTERNAL_API_URL must be a valid URL").optional(),
    API_URL: z.string().url("API_URL must be a valid URL").optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (isLocalhostUrl(data.NEXT_PUBLIC_API_URL)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["NEXT_PUBLIC_API_URL"],
          message: "Production NEXT_PUBLIC_API_URL cannot point to localhost",
        });
      }
      if (isLocalhostUrl(data.NEXT_PUBLIC_ADMIN_URL)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["NEXT_PUBLIC_ADMIN_URL"],
          message: "Production NEXT_PUBLIC_ADMIN_URL cannot point to localhost",
        });
      }
    }
  });

export type AdminEnv = z.infer<typeof adminEnvSchema>;
