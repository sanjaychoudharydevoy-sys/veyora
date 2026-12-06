# 04 — Security Audit

All findings below are verified directly against source files. No actual secrets, keys, tokens, or credentials are printed.

---

## Summary by Severity

| Severity     | Count | Highlights                                                                                                                                                                                                                                                                          |
| :----------- | :---: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Critical** |   4   | Razorpay mock fallback in production; Test payments enabled in `render.yaml`; Guest-address IDOR; Unauthenticated shipping PII IDOR                                                                                                                                                 |
| **High**     |   7   | Hardcoded cache revalidation secret fallback; Unauthenticated `x-guest-id` spoofing; Refresh token 15s grace replay; Missing RBAC permission checks on admin routes; Stale JWT permissions after staff deactivation; Double-refund & non-atomic stock races; Unescaped RegExp ReDoS |
| **Medium**   |   7   | In-memory rate limiter; Open image proxy wildcards (`**`); Missing CSP/security headers; Webhook missing amount/currency check; Client-side simulated payment modal; Hardcoded production fallback coupons; OTP in URL/dev response                                                 |
| **Low**      |   4   | Unauthenticated `/metrics` endpoint; Unauthenticated/unthrottled `POST /reviews/:id/helpful`; `logout` missing `req.sessionId`; `otp.service` excluding `999999`                                                                                                                    |

---

## Critical Findings (Resolved on `fix/p0-critical-security-payment-guardrails`)

1. **[FIXED] Razorpay Production Mock Fallback on Gateway Errors**
   - **Original Issue / Root Cause:** [razorpay.provider.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/payment/providers/razorpay.provider.ts) caught any SDK error in `createPaymentOrder` / `initiateRefund` and silently returned simulated `order_*` / `rfnd_*` IDs (`status: "processed"`), even in `NODE_ENV=production`. `payment.service.ts` also hardcoded `status: "processed"` on refunds.
   - **Changed Files:** `apps/api/src/modules/payment/providers/razorpay.provider.ts`, `apps/api/src/modules/payment/services/payment.service.ts`.
   - **Implemented Mitigation:** Removed automatic fallback on gateway errors; propagates normalized 502 `AppError` (`PAYMENT_ORDER_CREATION_FAILED` / `REFUND_CREATION_FAILED`) with sanitized structured logging; mock payments require `NODE_ENV !== "production" && ALLOW_TEST_PAYMENTS === true`; refund status respects gateway response (`processed` vs `pending`).
   - **Regression Tests:** `apps/api/src/__tests__/razorpay-provider.test.ts` (9 tests passed), `apps/api/src/__tests__/payment.test.ts` (16 tests passed).

2. **[FIXED] `ALLOW_TEST_PAYMENTS: "true"` in Production Render Blueprint**
   - **Original Issue / Root Cause:** [render.yaml](file:///c:/Users/Sanjay/Desktop/veyora/render.yaml#L56-L57) set `ALLOW_TEST_PAYMENTS: "true"`, and `api-env.schema.ts` used `z.coerce.boolean()` (which coerces `"false"` to `true`) and skipped Razorpay key checks when `ALLOW_TEST_PAYMENTS` was enabled.
   - **Changed Files:** `render.yaml`, `packages/validators/src/env/api-env.schema.ts`.
   - **Implemented Mitigation:** Set `ALLOW_TEST_PAYMENTS: "false"` in `render.yaml`; replaced `z.coerce.boolean()` with explicit string-to-boolean preprocessing; rejected `ALLOW_TEST_PAYMENTS=true` and test/fallback Razorpay credentials in `NODE_ENV=production`.
   - **Regression Tests:** `packages/validators/src/__tests__/api-env.test.ts` (5 tests passed).

3. **[FIXED] Address Update/Delete IDOR (Authenticated User Targeting Guest Address)**
   - **Original Issue / Root Cause:** [checkout.service.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/checkout/services/checkout.service.ts) (`updateAddress`, `deleteAddress`) only checked `userId && address.userId && ...` and `!userId && guestId && ...`, allowing an authenticated user to edit or delete any guest address (`address.userId === null`).
   - **Changed Files:** `apps/api/src/modules/checkout/services/checkout.service.ts`.
   - **Implemented Mitigation:** Extracted `assertAddressOwnership` enforcing strict separation between authenticated `userId` ownership and guest `guestId` (`!address.userId`) ownership.
   - **Regression Tests:** `apps/api/src/__tests__/checkout.test.ts` (7 new ownership/IDOR tests; 26 total tests passed).

4. **[FIXED] Unauthenticated Customer PII Exposure via Shipping Endpoint**
   - **Original Issue / Root Cause:** `GET /api/v1/shipping/orders/:orderId` in [shipping.router.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/shipping/shipping.router.ts) had no auth or ownership check, and `GET /api/v1/shipping/track/:identifier` returned full `ShipmentDto` containing customer name, street address, and phone number.
   - **Changed Files:** `packages/types/src/shipping.ts`, `apps/api/src/modules/shipping/shipping.router.ts`, `apps/api/src/modules/shipping/controllers/shipping.controller.ts`, `apps/api/src/modules/shipping/services/shipping.service.ts`, `apps/web/src/lib/api/shipping-api.ts`, `apps/web/src/app/tracking/page.tsx`.
   - **Implemented Mitigation:** Protected `GET /shipping/orders/:orderId` with `requireAuth` and order-owner or admin (`shipping:read` / `superadmin`) checks; introduced `PublicShipmentTrackingDto` (`toPublicTrackingDto`) for `GET /shipping/track/:identifier` exposing only tracking progress and coarse `destination` (`city`, `state`, `country`).
   - **Regression Tests:** `apps/api/src/__tests__/shipping.test.ts` (16 tests passed).

---

## High Findings

5. **Hardcoded Fallback Secret for Internal Cache Revalidation**
   - **Location:** [apps/web/src/app/api/internal/cache/revalidate/route.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/web/src/app/api/internal/cache/revalidate/route.ts) (L45-48), [apps/worker/src/infrastructure/cache/cache-revalidator.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/worker/src/infrastructure/cache/cache-revalidator.ts) (L28-30)
   - **Evidence:** Both default to `"veyora_internal_revalidation_secret_dev"` if `INTERNAL_CACHE_SECRET` and `INTERNAL_REVALIDATION_SECRET` are unset.
   - **Impact:** Anyone can forge `x-internal-secret` to trigger arbitrary Next.js cache revalidations if the env var is omitted in production.

6. **Unsanitized / Unsigned Guest Session Identifier (`x-guest-id`)**
   - **Location:** [apps/api/src/middleware/auth.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/middleware/auth.ts) (`optionalAuth` L86-94)
   - **Evidence:** Accepts arbitrary `req.headers["x-guest-id"]` or `req.cookies["guest_id"]` without HMAC signature, format validation, or entropy checks.
   - **Impact:** Attackers can impersonate any guest session to read/modify guest carts, addresses, or orders.

7. **Refresh Token 15s Grace Window Replay & Race Vulnerability**
   - **Location:** [apps/api/src/modules/auth/services/auth.service.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/auth/services/auth.service.ts) (`refreshTokens` L357-390)
   - **Evidence:** Presenting a revoked refresh token within 15s of rotation finds the `activeSession` in the same `familyId` and overwrites `activeSession.refreshTokenHash`.
   - **Impact:** A stolen refresh token replayed within 15s mints new tokens instead of triggering family-wide revocation.

8. **Missing Granular Permission Checks on Admin Routes**
   - **Location:** [apps/api/src/modules/system/system.router.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/system/system.router.ts) (L13-26), [apps/api/src/modules/customer/customer.router.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/customer/customer.router.ts) (L68-73)
   - **Evidence:** `GET/PUT /admin/settings` only checks `requireRole("admin", "superadmin")` without `requirePermission("settings:read" | "settings:write")`. `GET /admin/customers/:id/activity` omits `requirePermission("customers:read")`.
   - **Impact:** Horizontal privilege escalation across staff roles (e.g., support staff modifying global store settings).

9. **Stale JWT Permissions & Unrevoked Sessions on Staff Deactivation / Role Edit**
   - **Location:** [apps/api/src/middleware/auth.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/middleware/auth.ts) (`requireAuth` L12-52), [staff.service.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/rbac/services/staff.service.ts) (L438), [role.service.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/rbac/services/role.service.ts) (L310)
   - **Evidence:** `requireAuth` trusts JWT `payload.permissions` and does not check `User.isActive`; `updateStaff` does not revoke active `Session`s on deactivation.

10. **Non-Atomic Inventory & Concurrent Refund Races**
    - **Location:** `checkout.service.ts:458-530`, `inventory.service.ts:162-384`, `payment.service.ts:485-585`
    - **Impact:** Concurrent checkouts can oversell stock; concurrent admin refunds can double-refund.

11. **Unescaped RegExp in Admin Order Search (ReDoS)**
    - **Location:** [apps/api/src/modules/checkout/services/checkout.service.ts](file:///c:/Users/Sanjay/Desktop/veyora/apps/api/src/modules/checkout/services/checkout.service.ts) (`adminListOrders` L756)
    - **Evidence:** `new RegExp(query.search.trim(), "i")` without `escapeRegex()`.

---

## Medium & Low Findings

- **Medium — In-Memory Rate Limiter (`rate-limiter.ts`):** Not backed by Redis; bypassed across multiple API replicas or Render restarts.
- **Medium — Open Next.js Image Wildcards (`apps/web/next.config.mjs:68-74`, `apps/admin/next.config.mjs:34-40`):** `hostname: "**"` on `http` and `https` exposes `/_next/image` as an open SSRF/image proxy.
- **Medium — Missing Security Headers / CSP (`apps/web`, `apps/admin`):** No CSP, `X-Frame-Options`, `X-Content-Type-Options`, or `Referrer-Policy` in `next.config.mjs`, `vercel.json`, or `proxy.ts`.
- **Medium — Webhook Missing Amount & Currency Verification (`payment.service.ts:364-403`):** `order.paid` / `payment.captured` do not verify `paymentEntity.amount` or `currency`.
- **Medium — Client Simulated Payment Modal (`apps/web/src/app/checkout/page.tsx:340-376`):** Rendered unconditionally when Razorpay script fails to load (relies on backend rejecting `dev_simulated_` in `NODE_ENV=production`).
- **Medium — Hardcoded Fallback Coupons (`cart.service.ts:17-22, 494-505`):** `ATELIER10`, `VEYORA10`, `HAUTE15`, `FESTIVE20` active in code.
- **Medium — OTP Exposure in URL & Non-Prod Responses (`register/page.tsx:52-53`, `auth.controller.ts:43,85,206`):** OTP leaked in URL query and JSON if `NODE_ENV !== "production"`.
- **Low — Unauthenticated `/metrics` (`app.ts:114`):** Exposes operational metrics publicly.
- **Low — Unauthenticated/Unthrottled `POST /reviews/:id/helpful` (`review.router.ts:29`).**
- **Low — `POST /auth/logout` lacks `requireAuth` (`auth.router.ts:55`):** `req.sessionId` is always `undefined`.
- **Low — `otp.service.ts:9`:** `crypto.randomInt(100000, 999999)` excludes `999999`.
