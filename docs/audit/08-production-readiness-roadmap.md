# 08 — Production Readiness Roadmap

Recommended implementation order prior to production launch (for Task 02+ planning; no code modified in Task 01).

---

## Phase 1: Critical Security & Payment Integrity (P0 — Launch Blockers)

1. **[DONE in Task 02] Remove Production Razorpay Mock Fallbacks (`apps/api`):** `razorpay.provider.ts` now fails with 502 `AppError` when Razorpay `orders.create` or `payments.refund` errors, never generating fake IDs in production.
2. **[DONE in Task 02] Disable Test Payments in `render.yaml` & Env Schema:** `ALLOW_TEST_PAYMENTS: "false"` in `render.yaml`; `api-env.schema.ts` rejects `ALLOW_TEST_PAYMENTS=true` and test keys in production.
3. **[DONE in Task 02] Fix Critical IDORs (`apps/api`):**
   - `checkout.service.ts` (`assertAddressOwnership`): Strictly isolates authenticated `userId` and guest `guestId` addresses.
   - `shipping.router.ts` & `shipping.service.ts`: `GET /shipping/orders/:orderId` requires `requireAuth` + owner/admin (`shipping:read`) verification; `GET /shipping/track/:identifier` returns `PublicShipmentTrackingDto` with zero PII.
4. **Remove Hardcoded Cache Secret Fallbacks:** Require `INTERNAL_CACHE_SECRET` in `apps/web` and `apps/worker` (fail closed if missing in production).
5. **Sign/Validate `x-guest-id` & Fix Auth Gaps:**
   - Issue HMAC-signed `httpOnly` guest cookie or signed guest token; reject arbitrary `x-guest-id` spoofing.
   - Fix `auth.service.ts` 15s refresh grace window so stolen token replay revokes the session family.
   - Add `requirePermission` to `system.router.ts` (`/admin/settings`) and `customer.router.ts` (`/admin/customers/:id/activity`).
   - Check `User.isActive` in `requireAuth` and revoke active `Session`s when staff are deactivated or roles change.

## Phase 2: Concurrency, Atomicity & Business Logic Fixes (P1)

1. **Atomic Inventory & Transactions:** Use MongoDB transactions (Atlas replica set) or atomic `findOneAndUpdate` (`$inc` + `$expr`) for checkout stock reservation, rollback on partial failure, and `cancelOrder` idempotent stock release.
2. **Payment & Refund Hardening:**
   - Verify `amount` and `currency` in Razorpay webhook handler.
   - Preserve historical `gatewayOrderId`s on payment retry (e.g., array or `PaymentAttempt` subdocuments).
   - Add atomic guard on `initiateRefund` to prevent concurrent double-refunds; fix `statusHistory.fromStatus` mutation order; reject `verifyPayment` on cancelled/refunded orders.
3. **Cart & Coupon Integrity:**
   - Store fixed-amount coupon discount cleanly instead of converting to `discountPercent`; pass `categoryId` in `cartService.applyCoupon`; re-validate coupon at `createOrder`; remove hardcoded fallback coupons in production; fix `revertCouponUsage` for logged-in users; implement guest-to-user cart merge on login.
4. **Frontend Checkout & Realtime Fixes:**
   - Wire `retryPaymentAsync` UI on `/checkout` and `/orders/[id]`; fix `$` -> `₹` on order confirmation; fix `SocketProvider` query key `["notifications", "unread-count"]`.

## Phase 3: Deployment, Worker & Scalability Hardening (P1/P2)

1. **Fix `apps/web/Dockerfile` & `apps/admin/Dockerfile`:** Pass `apps/web` / `apps/admin` directory to `next start` (and test container boot in CI).
2. **Fix Cross-Origin Cookie Config:** Align `COOKIE_SAME_SITE` (`none` if cross-domain `*.vercel.app` <-> `*.onrender.com`, or `lax` under shared `.veyora.com` custom domain).
3. **Worker Reliability:** `await connectMongo()` before starting BullMQ workers; close `getRedisEmitter()` and `cachedTransporter` on shutdown; add worker restart supervision in `start-render.cjs` (or run dedicated worker service).
4. **Redis-Backed Rate Limiting & Metrics Auth:** Move `express-rate-limit` to Redis store; protect `/metrics`; restrict Next.js `images.remotePatterns` and add security headers/CSP.

## Phase 4: Test Coverage & Cloud Run Migration Prep (P2)

1. Add integration tests for concurrent checkout, duplicate webhooks, double refunds, IDORs, and cart merge.
2. Align `bullmq`, `mongoose`, and `vitest` versions across workspaces and include `apps/worker` in root `vitest.config.ts`.
3. For Cloud Run worker migration: add lightweight HTTP health server in `apps/worker` (or use Cloud Run Worker Pools) and configure Secret Manager bindings.
