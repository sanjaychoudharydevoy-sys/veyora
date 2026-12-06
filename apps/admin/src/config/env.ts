import { adminEnvSchema, AdminEnv } from "@veyora/validators";

function parseEnv(): AdminEnv {
  const result = adminEnvSchema.safeParse({
    NODE_ENV: process.env.NODE_ENV,
    PORT: process.env.PORT,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_ADMIN_URL: process.env.NEXT_PUBLIC_ADMIN_URL || undefined,
    INTERNAL_API_URL: process.env.INTERNAL_API_URL || undefined,
    API_URL: process.env.API_URL || undefined,
  });

  if (!result.success) {
    const fieldErrors = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
    );
    console.error("FATAL: Invalid Admin console environment configuration:", fieldErrors);
    throw new Error("Invalid Admin environment configuration.");
  }

  return result.data;
}

export const env = parseEnv();
