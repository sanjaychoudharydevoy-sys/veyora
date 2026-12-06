# Veyora Local & Production Environment Setup

This guide explains how environment configuration works across the Veyora monorepo and how to set up a local development environment on **Windows PowerShell**.

---

## 1. Environment Resolution Architecture

All backend services resolve `.env` files deterministically relative to their own application directory—**never** depending on the current working directory (`process.cwd()`):

- **`apps/api`**:
  1. Loads `apps/api/.env` (if present and `NODE_ENV !== "production"`).
  2. Falls back to monorepo root `.env` for any unset variables (`override: false`).
  3. Validates all values against `apiEnvSchema` (`@veyora/validators`).
- **`apps/worker`**:
  1. Loads `apps/worker/.env` (if present and `NODE_ENV !== "production"`).
  2. Falls back to monorepo root `.env` for any unset variables (`override: false`).
  3. Validates all values against `workerEnvSchema`.
  4. Connects to MongoDB, verifies Redis readiness, registers all 5 BullMQ workers, and only then emits `WORKER_READY`.
- **`apps/web` & `apps/admin`** (Next.js 16):
  - Next.js automatically loads `apps/<app>/.env.local` and `apps/<app>/.env`.
  - Validated against `webEnvSchema` and `adminEnvSchema`.
- **Production (`NODE_ENV=production`)**:
  - `.env` files are skipped by API and Worker. Configure all environment variables directly in your deployment platform (Render, Vercel, Cloud Run, or container secrets).

---

## 2. Windows PowerShell Setup

### Step 1: Copy `.env.example` Templates

Run from the monorepo root in PowerShell:

```powershell
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/worker/.env.example apps/worker/.env
Copy-Item apps/web/.env.example apps/web/.env.local
Copy-Item apps/admin/.env.example apps/admin/.env.local
```

### Step 2: Generate Strong Local Secrets

Generate 32+ character cryptographic secrets in PowerShell without installing extra tools:

```powershell
-join ((1..48) | ForEach-Object { "{0:x2}" -f (Get-Random -Maximum 256) })
```

Assign distinct generated values to:

- `COOKIE_SECRET` (`apps/api/.env`)
- `JWT_ACCESS_SECRET` (`apps/api/.env`)
- `JWT_REFRESH_SECRET` (`apps/api/.env`)
- `INTERNAL_CACHE_SECRET` (`apps/worker/.env`)

### Step 3: Configure Infrastructure & External Providers

1. **MongoDB & Redis**:
   - Ensure MongoDB (`127.0.0.1:27017`) and Redis (`127.0.0.1:6379`) are running locally, or provide Atlas/Redis URLs in `MONGODB_URI` and `REDIS_URL`.
2. **Razorpay (Test Mode locally)**:
   - Set `PAYMENT_PROVIDER=razorpay` and `RAZORPAY_MODE=test` in `apps/api/.env`.
   - Use real Razorpay Test Mode credentials (`rzp_test_*`). Never use placeholder values or `rzp_live_*` keys in `RAZORPAY_MODE=test`.
3. **Cloudinary**:
   - Provide your development `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in `apps/api/.env`.

### Step 4: Verify Configuration

Run the diagnostic script from the repository root:

```powershell
npm run env:check
```

`npm run env:check` inspects all apps and `.gitignore` protection and prints only `SET`, `MISSING`, `INVALID`, or `PLACEHOLDER`—never secret values.

### Step 5: Build Shared Packages & Start Services

```powershell
npm run build:packages
npm run dev:full
```

---

## 3. Secret Hygiene Rules

- Never commit `.env`, `.env.local`, or `.env.production` files.
- Never place real API keys, passwords, JWTs, or database URIs inside `.env.example` or `.env.production.example`.
- Never log `process.env` or secret fields in application logs or CI output.
