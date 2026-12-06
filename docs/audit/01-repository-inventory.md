# 01 — Repository Inventory

**Audit Branch:** `audit/veyora-production-readiness` (branched from clean `develop`)  
**Monorepo Tooling:** npm workspaces + Turborepo (`turbo@^2.4.4`), Node `>=24.13.0`, npm `11.21.0`  
**Total Tracked Files in Subdirectories:** 947 files across `apps/`, `packages/`, `infra/`, `scripts/`, `docs/`, `e2e/`, `.github/`

---

## 1. Root Configuration & Tooling

| File                                                                                                                      | Purpose                                 | Key Observations                                                                                                                                                                             |
| :------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [package.json](file:///c:/Users/Sanjay/Desktop/veyora/package.json)                                                       | Monorepo root scripts & devDependencies | Defines `workspaces: ["apps/*", "packages/*"]`, `build:packages`, `typecheck`, `lint`, `format:check`, `test`, `test:e2e`, `check`.                                                          |
| [turbo.json](file:///c:/Users/Sanjay/Desktop/veyora/turbo.json)                                                           | Turborepo task graph                    | Configures `build` (`dependsOn: ["^build"]`, `env: ["NEXT_PUBLIC_API_URL", "PORT"]`), `lint`, `typecheck`, `test`, `format:check`.                                                           |
| [vitest.config.ts](file:///c:/Users/Sanjay/Desktop/veyora/vitest.config.ts)                                               | Root Vitest workspace config            | Includes `admin`, `api`, `web`, `packages/utils`, `packages/validators`. **Omits `apps/worker/vitest.config.ts`** from root project list (though `npm run test` runs it via `--workspaces`). |
| [playwright.config.ts](file:///c:/Users/Sanjay/Desktop/veyora/playwright.config.ts)                                       | Playwright E2E config                   | Launches `e2e/mock-api-server.cjs` (port 4010), `apps/web` (port 3300), `apps/admin` (port 3301) using `.next-e2e`.                                                                          |
| [render.yaml](file:///c:/Users/Sanjay/Desktop/veyora/render.yaml)                                                         | Render Blueprint IaC                    | Single free-tier `web` service (`veyora-api`) running `node scripts/start-render.cjs` (combined API + embedded Worker).                                                                      |
| [docker-compose.yml](file:///c:/Users/Sanjay/Desktop/veyora/docker-compose.yml)                                           | Local dev infrastructure                | Runs `redis:7-alpine` only on port 6379.                                                                                                                                                     |
| [docker-compose.prod.yml](file:///c:/Users/Sanjay/Desktop/veyora/docker-compose.prod.yml)                                 | Full local/VM production stack          | Defines `mongodb`, `redis`, `api`, `worker`, `web`, `admin` on bridge network `veyora-network`.                                                                                              |
| [.env.example](file:///c:/Users/Sanjay/Desktop/veyora/.env.example)                                                       | Dev environment template                | Documents local Mongo, Redis, ports (`3000`, `3001`, `4000`), and `CONCURRENCY=5`.                                                                                                           |
| [.env.production.example](file:///c:/Users/Sanjay/Desktop/veyora/.env.production.example)                                 | Production environment template         | Documents Atlas, Upstash Redis (`rediss://`), Razorpay Live, Cloudinary, JWT/Cookie settings.                                                                                                |
| [.github/workflows/ci.yml](file:///c:/Users/Sanjay/Desktop/veyora/.github/workflows/ci.yml)                               | GitHub Actions CI                       | Jobs: `quality-gate` (lint + prettier), `typecheck`, `test-suite`, `build`, `docker-build` (matrix of 4 Dockerfiles), `e2e` (Playwright).                                                    |
| [.github/workflows/deploy-production.yml](file:///c:/Users/Sanjay/Desktop/veyora/.github/workflows/deploy-production.yml) | Production CD                           | On push to `main`: runs `validate-and-gate`, then triggers Render & Vercel deploy hooks and probes `/health/live`.                                                                           |

---

## 2. Applications (`apps/*`)

### 2.1 `apps/api` (`@veyora/api`)

- **Framework:** Express `^4.21.2`, Mongoose `^8.10.1`, BullMQ `^5.81.5`, Socket.IO `^4.8.4`, Zod `^3.24.2`, Pino `^9.6.0`, Razorpay `^2.9.8`, Cloudinary `^2.11.0`, Nodemailer `^10.6.1`.
- **Entrypoints:** [apps/api/src/server.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/server.ts), [apps/api/src/app.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/app.ts).
- **Build/Start:** `tsup src/server.ts --format cjs,esm --clean` -> `node dist/server.js`.
- **Modules (21):** `analytics`, `auth`, `cart`, `catalog`, `checkout`, `coupon`, `customer`, `email`, `health`, `inventory`, `newsletter`, `notification`, `payment`, `profile`, `rbac`, `review`, `search`, `shipping`, `storefront`, `system`, `wishlist`.
- **Tests:** 29 test files + `setup.ts` (382 tests passing).

### 2.2 `apps/worker` (`@veyora/worker`)

- **Framework:** BullMQ `^5.41.6` (**version drift vs API `^5.81.5`**), Mongoose `^8.24.10` (**version drift vs API `^8.10.1`**), ioredis `^5.6.0`, `@socket.io/redis-emitter` `^5.1.0`, Nodemailer `^10.6.1`.
- **Entrypoint:** [apps/worker/src/index.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/worker/src/index.ts).
- **Build/Start:** `tsup src/index.ts --format cjs,esm --clean` -> `node dist/index.js`.
- **Processors:** `email.processor.ts`, `notification.processor.ts`, `order.processor.ts`, `payment.processor.ts`, `system.processor.ts`.
- **Tests:** 1 test file (`worker-processors.test.ts`, 10 tests passing).

### 2.3 `apps/web` (`@veyora/web`)

- **Framework:** Next.js `16.4.6` (App Router, `cacheComponents: true`), React `^19.0.0`, TanStack Query `^5.66.0`, Zustand `^5.0.3`, Socket.IO Client `^4.8.4`, Tailwind CSS `^4.0.9`.
- **Key Files:** [apps/web/next.config.mjs](file:///c:/Users/Sanjay/Desktop/veyora/apps/web/next.config.mjs), [apps/web/vercel.json](file:///c:/Users/Sanjay/Desktop/veyora/apps/web/vercel.json), [apps/web/Dockerfile](file:///c:/Users/Sanjay/Desktop/veyora/apps/web/Dockerfile), [apps/web/src/proxy.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/web/src/proxy.ts).
- **Tests:** 21 test files (171 tests passing).

### 2.4 `apps/admin` (`@veyora/admin`)

- **Framework:** Next.js `16.4.6` (App Router, `cacheComponents: false`), React `^19.0.0`, TanStack Query `^5.66.0`, Zustand `^5.0.3`, Recharts `^3.11.0`, Socket.IO Client `^4.8.4`.
- **Key Files:** [apps/admin/next.config.mjs](file:///c:/Users/Sanjay/Desktop/veyora/apps/admin/next.config.mjs), [apps/admin/vercel.json](file:///c:/Users/Sanjay/Desktop/veyora/apps/admin/vercel.json), [apps/admin/Dockerfile](file:///c:/Users/Sanjay/Desktop/veyora/apps/admin/Dockerfile), [apps/admin/src/proxy.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/admin/src/proxy.ts).
- **Tests:** 15 test files (76 tests passing).

---

## 3. Shared Packages (`packages/*`)

| Package               | Purpose                                                                                                           | Test Status       |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------- | :---------------- |
| `packages/config`     | Shared `PORTS`, `QUEUES`, `SOCKET_ROOMS`, `SOCKET_EVENTS`, ESLint flat config, TSConfig presets                   | No tests          |
| `packages/types`      | 25 domain TypeScript contract modules (`api.ts`, `auth.ts`, `order.ts`, `payment.ts`, `rbac.ts`, `jobs.ts`, etc.) | No tests          |
| `packages/utils`      | `AppError` hierarchy, `normalizeApiError`, `getSafeRedirectUrl`, string helpers                                   | 2 files, 57 tests |
| `packages/validators` | Zod schemas for env, auth, checkout, orders, payments, RBAC, catalog, media URLs                                  | 2 files, 50 tests |

---

## 4. Infrastructure, Scripts & E2E

- **`infra/cloudrun/`:** `service-api.yaml`, `service-worker.yaml` (Knative/Cloud Run manifests).
- **`infra/ecs/`:** `task-def-api.json`, `task-def-worker.json`, `task-def-web.json`, `task-def-admin.json` (AWS Fargate task definitions with placeholder `123456789012` account IDs).
- **`infra/gce-mongodb/`:** `docker-compose.yml`, `backup-mongodb.sh`, `restore-mongodb.sh`, `init-mongo.js`, `startup-script.sh`.
- **`infra/terraform/`:** 13 `.tf` files provisioning AWS VPC, ECS, ALB, ECR, S3/CloudFront, Route53/ACM, Secrets Manager, CloudWatch.
- **`scripts/`:** `start-render.cjs` (combined Render API+Worker launcher), `load-test.k6.js` (k6 load test), `migrate-base64-to-cloudinary.ts`.
- **`e2e/`:** `mock-api-server.cjs` + 6 Playwright specs (`admin-product-management.spec.ts`, `cart-checkout.spec.ts`, `catalog-browsing.spec.ts`, `login.spec.ts`, `order-payment.spec.ts`, `registration.spec.ts`).
