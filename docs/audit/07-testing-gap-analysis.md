# 07 — Testing Gap Analysis

## 1. Current Baseline (Verified by Execution)

Executed `npm run typecheck`, `npm run lint:check`, `npm run format:check`, and `npm run test` on `audit/veyora-production-readiness`:

| Workspace                    | Test Files |  Tests  |   Status   | Notes                                                   |
| :--------------------------- | :--------: | :-----: | :--------: | :------------------------------------------------------ |
| `@veyora/admin`              |     15     |   76    |   Passed   | Component, store, proxy, boundary tests                 |
| `@veyora/api`                |     29     |   382   |   Passed   | `setup.ts` mocks BullMQ, Redis, NotificationModel       |
| `@veyora/web`                |     21     |   171   |   Passed   | `cart-store.test.ts` tests unused `useCartStore`        |
| `@veyora/worker`             |     1      |   10    |   Passed   | `worker-processors.test.ts` (mocked emitter/SMTP/fetch) |
| `@veyora/utils`              |     2      |   57    |   Passed   | Error normalization & string/redirect utils             |
| `@veyora/validators`         |     2      |   50    |   Passed   | Zod schema & media URL tests                            |
| `@veyora/config` / `types`   |     0      |    0    |    N/A     | No tests                                                |
| **Total (Unit/Integration)** |   **70**   | **746** | **Passed** | `vitest.config.ts` omits `apps/worker`                  |

- **E2E (`e2e/*.spec.ts`):** 6 Playwright specs exist (`admin-product-management`, `cart-checkout`, `catalog-browsing`, `login`, `order-payment`, `registration`), running against `e2e/mock-api-server.cjs` and `page.route(...)` mocks — **not** against real API/MongoDB/Redis. (Not executed in this audit).

---

## 2. Critical Missing Test Scenarios

| Scenario                                      | Current Coverage | Gap & Risk                                                                                                                                                                |
| :-------------------------------------------- | :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Concurrent Checkout / Stock Oversell**      | None             | No parallel `POST /checkout/orders` test verifying atomic stock reservation or rollback on partial failure.                                                               |
| **Duplicate Order Creation**                  | None             | No concurrency test for `idempotencyKey` race or `VY-ORD-*` `E11000` collision retry.                                                                                     |
| **Duplicate / Out-of-Order Webhook Delivery** | Partial (mocked) | No test for delayed webhook arriving after `retryPayment` overwrites `gatewayOrderId`, or mismatched `amount`/`currency` in webhook payload.                              |
| **Payment Failure & Retry (E2E + Unit)**      | None             | `checkout/page.tsx` payment failure/dismissal and `retryPayment` are completely untested.                                                                                 |
| **Concurrent Refund / Refund Failure**        | None             | No test for concurrent `adminRefundPayment` double-refund race or Razorpay API failure behavior.                                                                          |
| **Stock Reservation Expiry / Release**        | None             | No test for concurrent `cancelOrder` double-release of `reserved` stock.                                                                                                  |
| **Worker Crash & Recovery**                   | None             | No test for `connectMongo()` startup race, graceful shutdown closing Redis emitter/SMTP, or failed job recovery.                                                          |
| **Unauthorized Access & IDORs**               | Partial          | Missing tests for guest-address IDOR (`updateAddress`/`deleteAddress`), unauthenticated `GET /shipping/orders/:orderId`, and `GET/PUT /admin/settings` permission checks. |
| **Guest-to-User Cart Merge**                  | None             | No test verifying guest cart items merge into authenticated user's cart on login.                                                                                         |
| **Docker Container Runtime Boot**             | None             | `ci.yml` runs `docker build` only; does not boot containers (missed broken `apps/web/Dockerfile` & `apps/admin/Dockerfile` `CMD`).                                        |
