import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { workerEnvSchema, WorkerEnv } from "@veyora/validators";
import { logger } from "@veyora/utils";

function loadWorkerDotenv(): void {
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

loadWorkerDotenv();

function loadEnv(): WorkerEnv {
  const result = workerEnvSchema.safeParse(process.env);
  if (!result.success) {
    const fieldErrors = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
    );
    logger.error("WORKER_CONFIG", "Invalid worker environment configuration", {
      fields: fieldErrors,
    });
    throw new Error("Invalid Worker environment configuration");
  }
  return result.data;
}

export const env = loadEnv();
