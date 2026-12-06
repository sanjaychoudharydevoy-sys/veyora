#!/usr/bin/env node
/**
 * Veyora Monorepo Environment Diagnostic Tool (`npm run env:check`)
 *
 * Inspects local `.env` files for API, Worker, Web, and Admin without ever
 * printing secret values, connection strings, or API keys.
 * Reports only: SET | MISSING | INVALID | PLACEHOLDER
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const PLACEHOLDER_PATTERNS = [
  "replace_with_",
  "changeme",
  "your_",
  "<your",
  "placeholder",
  "example_secret",
  "dummy_",
  "fake_",
];

const LEGACY_DEFAULTS = new Set([
  "rzp_test_U3As5vXTcofA3X",
  "uNn0vIaNUov5gtKr6fl6cVUo",
  "rzp_webhook_secret_789",
  "veyora_internal_revalidation_secret_dev",
]);

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, "utf8");
  const parsed = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }

  return parsed;
}

function isPlaceholder(value) {
  if (!value) return false;
  if (LEGACY_DEFAULTS.has(value.trim())) return true;
  const lower = value.trim().toLowerCase();
  return PLACEHOLDER_PATTERNS.some((pattern) => lower.includes(pattern));
}

function isValidUrl(value) {
  if (!value) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function loadAppEnv(appDir, candidates) {
  const rootEnvPath = path.join(ROOT_DIR, ".env");
  const merged = { ...parseEnvFile(rootEnvPath) };
  const loadedFiles = [];

  if (fs.existsSync(rootEnvPath)) {
    loadedFiles.push(".env");
  }

  for (const candidate of candidates) {
    const fullPath = path.join(ROOT_DIR, appDir, candidate);
    if (fs.existsSync(fullPath)) {
      Object.assign(merged, parseEnvFile(fullPath));
      loadedFiles.push(`${appDir}/${candidate}`);
    }
  }

  // Process environment overrides file-based values
  for (const [key, val] of Object.entries(process.env)) {
    if (val !== undefined) {
      merged[key] = val;
    }
  }

  return { env: merged, loadedFiles };
}

function evaluateKey(env, key, validator) {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") {
    return { status: "MISSING", reason: "not set" };
  }
  if (isPlaceholder(raw)) {
    return { status: "PLACEHOLDER", reason: "template placeholder detected" };
  }
  if (validator) {
    const error = validator(raw, env);
    if (error) {
      return { status: "INVALID", reason: error };
    }
  }
  return { status: "SET" };
}

const APP_CHECKS = [
  {
    name: "api",
    dir: "apps/api",
    files: [".env"],
    keys: [
      { key: "NODE_ENV" },
      { key: "PORT", validate: (v) => (/^\d+$/.test(v) ? null : "must be a port number") },
      {
        key: "MONGODB_URI",
        validate: (v) =>
          v.startsWith("mongodb") ? null : "must start with mongodb:// or mongodb+srv://",
      },
      {
        key: "REDIS_URL",
        optionalIf: (env) => Boolean(env.REDIS_HOST && env.REDIS_PORT),
        validate: (v) =>
          v.startsWith("redis://") || v.startsWith("rediss://")
            ? null
            : "must start with redis:// or rediss://",
      },
      {
        key: "COOKIE_SECRET",
        validate: (v) => (v.length >= 32 ? null : "must be >= 32 characters"),
      },
      {
        key: "JWT_ACCESS_SECRET",
        validate: (v) => (v.length >= 32 ? null : "must be >= 32 characters"),
      },
      {
        key: "JWT_REFRESH_SECRET",
        validate: (v) => (v.length >= 32 ? null : "must be >= 32 characters"),
      },
      {
        key: "PAYMENT_PROVIDER",
        validate: (v) => (v === "razorpay" ? null : "must be 'razorpay'"),
      },
      {
        key: "RAZORPAY_MODE",
        validate: (v) => (v === "test" || v === "live" ? null : "must be 'test' or 'live'"),
      },
      {
        key: "RAZORPAY_KEY_ID",
        validate: (v, env) => {
          if (env.RAZORPAY_MODE === "live" && !v.startsWith("rzp_live_")) {
            return "live mode requires rzp_live_* key";
          }
          if (env.RAZORPAY_MODE === "test" && !v.startsWith("rzp_test_")) {
            return "test mode requires rzp_test_* key";
          }
          return null;
        },
      },
      { key: "RAZORPAY_KEY_SECRET" },
      { key: "RAZORPAY_WEBHOOK_SECRET" },
      { key: "CLOUDINARY_CLOUD_NAME" },
      { key: "CLOUDINARY_API_KEY" },
      { key: "CLOUDINARY_API_SECRET" },
    ],
  },
  {
    name: "worker",
    dir: "apps/worker",
    files: [".env"],
    keys: [
      { key: "NODE_ENV" },
      {
        key: "MONGODB_URI",
        validate: (v) =>
          v.startsWith("mongodb") ? null : "must start with mongodb:// or mongodb+srv://",
      },
      {
        key: "REDIS_URL",
        optionalIf: (env) => Boolean(env.REDIS_HOST && env.REDIS_PORT),
        validate: (v) =>
          v.startsWith("redis://") || v.startsWith("rediss://")
            ? null
            : "must start with redis:// or rediss://",
      },
      {
        key: "INTERNAL_CACHE_SECRET",
        validate: (v) => (v.length >= 16 ? null : "must be >= 16 characters"),
      },
    ],
  },
  {
    name: "web",
    dir: "apps/web",
    files: [".env", ".env.local"],
    keys: [
      {
        key: "NEXT_PUBLIC_API_URL",
        validate: (v) => (isValidUrl(v) ? null : "must be a valid URL"),
      },
      {
        key: "NEXT_PUBLIC_SITE_URL",
        optionalIf: (env) => env.NODE_ENV !== "production",
        validate: (v) => (isValidUrl(v) ? null : "must be a valid URL"),
      },
    ],
  },
  {
    name: "admin",
    dir: "apps/admin",
    files: [".env", ".env.local"],
    keys: [
      {
        key: "NEXT_PUBLIC_API_URL",
        validate: (v) => (isValidUrl(v) ? null : "must be a valid URL"),
      },
      {
        key: "NEXT_PUBLIC_ADMIN_URL",
        optionalIf: (env) => env.NODE_ENV !== "production",
        validate: (v) => (isValidUrl(v) ? null : "must be a valid URL"),
      },
    ],
  },
];

function checkGitignore() {
  const gitignorePath = path.join(ROOT_DIR, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    return { status: "MISSING", reason: ".gitignore not found" };
  }
  const content = fs.readFileSync(gitignorePath, "utf8");
  const lines = content.split(/\r?\n/).map((l) => l.trim());
  const ignoresEnv = lines.includes(".env") && lines.includes(".env.*");
  return ignoresEnv
    ? { status: "SET" }
    : { status: "INVALID", reason: ".gitignore must ignore .env and .env.*" };
}

function main() {
  let hasFailures = false;

  console.log("=== Veyora Environment Diagnostic (values hidden) ===\n");

  const gitignoreStatus = checkGitignore();
  console.log(
    `[security] .gitignore .env protection: ${gitignoreStatus.status}${gitignoreStatus.reason ? ` (${gitignoreStatus.reason})` : ""}`
  );
  if (gitignoreStatus.status !== "SET") hasFailures = true;

  for (const app of APP_CHECKS) {
    const { env, loadedFiles } = loadAppEnv(app.dir, app.files);
    console.log(
      `\n[${app.name}] env files: ${loadedFiles.length > 0 ? loadedFiles.join(", ") : "NONE"}`
    );

    for (const spec of app.keys) {
      const result = evaluateKey(env, spec.key, spec.validate);
      if (result.status === "MISSING" && spec.optionalIf?.(env)) {
        console.log(`  - ${spec.key}: SET (derived/optional)`);
        continue;
      }

      const detail = result.reason ? ` (${result.reason})` : "";
      console.log(`  - ${spec.key}: ${result.status}${detail}`);
      if (result.status !== "SET") {
        hasFailures = true;
      }
    }
  }

  console.log("");
  if (hasFailures) {
    console.error("Result: INCOMPLETE or INVALID environment configuration.");
    process.exit(1);
  }

  console.log("Result: All checked environment variables are SET and valid.");
}

main();
