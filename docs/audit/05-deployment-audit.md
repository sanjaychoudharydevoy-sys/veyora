# 05 — Production Deployment Audit

## 1. Initial Deployment Strategy (Render + Vercel + Atlas + Upstash)

### 1.1 Render (`render.yaml` & `scripts/start-render.cjs`)

- **Topology:** `render.yaml` defines a single `free` plan Web Service (`veyora-api`, region `oregon`) running `node scripts/start-render.cjs`, which forks `apps/worker/dist/index.js` inside the API container.
- **Critical Issues Observed:**
  1. **`ALLOW_TEST_PAYMENTS: "true"` in `render.yaml:56-57`:** Must be `"false"` in production.
  2. **Cross-Site Cookie Failure (`render.yaml:30-33`, `.env.production.example:8-18`):** `COOKIE_SAME_SITE=lax` and `COOKIE_DOMAIN=.veyora.com` will fail when `web`/`admin` are hosted on `*.vercel.app` and API is on `*.onrender.com` (different eTLD+1). Cross-origin refresh cookies require `SameSite=none; Secure` (and omitting `COOKIE_DOMAIN` or matching the API host) unless custom subdomains under `.veyora.com` are active.
  3. **Render Free Tier Limitations:** Free Web Services spin down after 15 minutes of inactivity, killing the embedded BullMQ worker, dropping Socket.IO connections, and causing cold-start timeouts on Razorpay webhooks.
  4. **Process Supervision (`scripts/start-render.cjs:34-36`):** If `workerProcess` exits/crashes, `start-render.cjs` logs a warning but **never restarts the worker** and keeps the API healthy.
  5. **In-Memory Rate Limiting:** `express-rate-limit` uses in-memory storage, resetting on every Render restart/deploy.

### 1.2 Vercel (`apps/web/vercel.json`, `apps/admin/vercel.json`)

- Both specify `cd ../.. && npm ci --include=dev` and `cd ../.. && npm run build:packages && npm run build --workspace=@veyora/...`.
- **Risk:** `INTERNAL_CACHE_SECRET` must be explicitly configured on Vercel (`apps/web`) and Render (`worker`) to avoid falling back to `"veyora_internal_revalidation_secret_dev"`.
- **Risk:** `apps/web` uses `cacheComponents: true` with `INTERNAL_API_URL` / `NEXT_PUBLIC_API_URL` baked at build/SSR time (`turbo.json:10`). Ensure `NEXT_PUBLIC_API_URL` is set in Vercel project env before build.

### 1.3 GitHub Actions (`.github/workflows/ci.yml` & `deploy-production.yml`)

- `ci.yml` runs `quality-gate`, `typecheck`, `test-suite`, `build`, `docker-build` (all 4 Dockerfiles), and `e2e`.
- `deploy-production.yml` runs `validate-and-gate` on push to `main`, then dispatches optional `RENDER_API_DEPLOY_HOOK_URL`, `RENDER_WORKER_DEPLOY_HOOK_URL`, `VERCEL_WEB_DEPLOY_HOOK_URL`, `VERCEL_ADMIN_DEPLOY_HOOK_URL` and probes `${PRODUCTION_API_URL}/health/live`.

---

## 2. Dockerfiles & `docker-compose.prod.yml`

### 2.1 Confirmed Deployment Blockers in Web & Admin Dockerfiles

- **`apps/web/Dockerfile:48-49, 61`** and **`apps/admin/Dockerfile:48-49, 61`**:
  - Both set `WORKDIR /app`, copy `.next` to `/app/apps/web/.next` (or `/app/apps/admin/.next`), and execute:
    ```dockerfile
    CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]
    ```
  - **Result:** Next.js looks for `/app/.next` and fails to start! Fix requires either `WORKDIR /app/apps/web` (with root `node_modules` accessible) or passing `apps/web` as the directory argument to `next start`.
  - Note: `ci.yml` `docker-build` job only runs `docker build` (`push: false`) and **never boots the containers**, so this runtime failure passes CI undetected.

### 2.2 `apps/api/Dockerfile` & `apps/worker/Dockerfile`

- Both build cleanly with `npm prune --production` and run as non-root `USER node`.
- `apps/worker/Dockerfile:53` healthcheck is a no-op (`node -e "process.exit(0)"`), which does not verify Redis or MongoDB connectivity.

---

## 3. Future Migration Readiness (Cloud Run / AWS ECS)

- **Google Cloud Run (`infra/cloudrun/service-api.yaml`, `service-worker.yaml`):**
  - `service-worker.yaml` correctly sets `minScale: "1"` and `cpu-throttling: "false"` for continuous BullMQ polling, and `service-api.yaml` configures `/health/live` startup/liveness probes.
  - **Gap:** Both reference placeholder `LOCATION-docker.pkg.dev/PROJECT_ID/...` and have Secret Manager `secretKeyRef` blocks commented out. `service-worker.yaml` has `containerConcurrency: 1` and `timeoutSeconds: 900` (which is HTTP request timeout; Cloud Run Jobs or GKE/Compute Engine is often cleaner if worker has no HTTP server, though `minScale: 1` + `cpu-throttling: false` works if a health port or Cloud Run worker pool is used — note Cloud Run services **require** listening on `$PORT` for startup probes unless using Cloud Run Worker Pools!). **`apps/worker` does NOT open an HTTP port**, so deploying `service-worker.yaml` as a Knative/Cloud Run `Service` without a TCP/HTTP listener will fail Cloud Run's default TCP startup probe on `$PORT`!
- **AWS ECS/Terraform (`infra/ecs/`, `infra/terraform/`):**
  - Contains placeholder AWS account IDs (`123456789012`). `task-def-worker.json:16` sets `WORKER_CONCURRENCY`, whereas `apps/worker` reads `CONCURRENCY`.
