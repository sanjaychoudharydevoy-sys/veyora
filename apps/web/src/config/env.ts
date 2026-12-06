import { webEnvSchema, WebEnv } from "@veyora/validators";

function parseEnv(): WebEnv {
  const result = webEnvSchema.safeParse({
    NODE_ENV: process.env.NODE_ENV,
    PORT: process.env.PORT,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL || undefined,
    INTERNAL_API_URL: process.env.INTERNAL_API_URL || undefined,
    API_URL: process.env.API_URL || undefined,
  });

  if (!result.success) {
    const fieldErrors = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
    );
    console.error("FATAL: Invalid Web storefront environment configuration:", fieldErrors);
    throw new Error("Invalid Web environment configuration.");
  }

  return result.data;
}

export const env = parseEnv();
