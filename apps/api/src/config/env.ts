import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { apiEnvSchema, ApiEnv } from "@veyora/validators";

function loadApiDotenv(): void {
  if (process.env.NODE_ENV === "production") {
    return;
  }

  const candidatePaths = [
    path.resolve(__dirname, "../../.env"),
    path.resolve(__dirname, "../../../../.env"),
  ];

  for (const envPath of candidatePaths) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
}

loadApiDotenv();

export const apiConfigSchema = apiEnvSchema;
export type ApiConfig = ApiEnv;

function parseEnv(): ApiConfig {
  const result = apiEnvSchema.safeParse(process.env);
  if (!result.success) {
    const fieldErrors = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
    );
    console.error("FATAL: Invalid API environment configuration:", fieldErrors);
    throw new Error("Invalid API environment configuration. Terminating process.");
  }
  return result.data;
}

export const env = parseEnv();
