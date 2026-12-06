# 03 — Complete Business Logic Audit

This document traces all 20 core workflows from frontend entry point to backend, database, worker, and back, documenting confirmed breakpoints and race conditions.

---

## 1. Registration & Login

- **Entry Points:** `apps/web/src/app/register/page.tsx`, `apps/web/src/app/login/page.tsx`, `apps/admin/src/app/login/page.tsx`.
- **API & Service:** `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/admin/login` -> `auth.controller.ts` -> `auth.service.ts`.
- **DB Models:** `User`, `Session`, `Otp`.
- **Breakpoints:**
  - `register/page.tsx:52-53` appends `otp` to the `/verify-otp` URL query string if returned by API (`auth.controller.ts:43` returns plaintext `otp` whenever `NODE_ENV !== "production"`).
  - Unverified login returns `EMAIL_NOT_VERIFIED` and redirects to `/verify-otp`.

## 2. OTP Verification

- **Entry Point:** `apps/web/src/app/verify-otp/page.tsx` (`authApi.verifyEmail`, `authApi.resendOtp`).
- **API & Service:** `POST /auth/verify-email`, `POST /auth/resend-otp` (`otpRateLimiter`: 5 req / 15m in-memory) -> `otp.service.ts` + `auth.service.ts`.
- **Breakpoints:** `otp.service.ts:9` uses `crypto.randomInt(100000, 999999)` (excludes `999999`). Rate limiter is in-memory only (not shared across API replicas).

## 3. Refresh Token & Logout

- **Entry Points:** `AuthProvider` (`apps/web/src/providers/auth-provider.tsx`), `AdminAuthProvider` (`apps/admin/src/providers/auth-provider.tsx`), `ApiClient` 401 single-flight mutex (`refreshPromise`).
- **API & Service:** `POST /auth/refresh`, `POST /auth/logout` -> `auth.service.ts`.
- **Breakpoints:**
  - **Confirmed Bug (`auth.service.ts:357-390`):** 15s refresh grace window looks up `activeSession` by `familyId` and overwrites `activeSession.refreshTokenHash`, invalidating a legitimate concurrent request's new token and allowing stolen-token replay within 15s.
  - **Confirmed Bug (`auth.router.ts:55`, `auth.controller.ts:175`):** `POST /auth/logout` has no `requireAuth` middleware, so `req.sessionId` is always `undefined`; logout fails to revoke the session if the refresh cookie/body is omitted.
  - **Deployment Cookie Mismatch:** `.env.production.example` and `render.yaml` default `COOKIE_SAME_SITE=lax` and `COOKIE_DOMAIN=.veyora.com`, which breaks cross-origin cookie transmission if Web/Admin are on `*.vercel.app` and API is on `onrender.com`.

## 4. Guest & Authenticated Cart

- **Entry Point:** `useCart()` (`apps/web/src/lib/hooks/use-cart.ts`) -> `cartApi`.
- **API & Service:** `GET/POST/PATCH/DELETE /cart` (`optionalAuth`) -> `cart.service.ts`.
- **DB Models:** `Cart` (keyed by `userId` or `guestId`), `Product`.
- **Breakpoints:**
  - **Confirmed Dead Code:** `useCartStore` (`apps/web/src/stores/cart-store.ts`) persists to `localStorage` but is never used by any UI component.
  - **Confirmed Missing Merge:** `cartApi.syncCart` (`apps/web/src/lib/api/cart-api.ts:39-41`) is never called on login, and `cart.service.ts:39-59` ignores any existing `guestId` cart when an authenticated user already has a `Cart` document.

## 5. Product & Variant Selection

- **Entry Point:** `apps/web/src/app/products/[slug]/product-details-client.tsx` + `variant-selector.tsx`.
- **API & Service:** `GET /products/:slug`, `GET /products` -> `catalog.service.ts`.
- **DB Models:** `Product`, `Category`, `Collection`, `Brand`, `Inventory`.
- **Behavior:** Selects first in-stock variant by default (`L62-64`), computes variant/product discount pricing, and calls `addToCartAsync({ productId, quantity, variantId })`.

## 6. Coupon Application

- **Entry Point:** `apps/web/src/app/cart/page.tsx` (`applyCoupon`, `removeCoupon`).
- **API & Service:** `POST /cart/coupon`, `DELETE /cart/coupon`, `POST /coupons/validate` -> `cart.service.ts` + `coupon.service.ts`.
- **Breakpoints:**
  - **Confirmed Bug (`cart.service.ts:474-482`):** Fixed-amount coupons are converted to `cart.discountPercent = discountAmount / eligibleSubtotal`. Adding more items later scales the discount linearly beyond the fixed amount and bypasses `maxDiscountAmount`.
  - **Confirmed Bug (`cart.service.ts:447-464`):** `applyCoupon` omits `categoryId` when passing cart items to `couponService.validateAndCalculateDiscount`, breaking category-restricted coupons.
  - **Confirmed Risk (`cart.service.ts:17-22, 494-505`):** Hardcoded fallback coupons (`ATELIER10`, `VEYORA10`, `HAUTE15`, `FESTIVE20`) are active even if not in DB.

## 7. Checkout & Pricing Calculation

- **Entry Point:** `apps/web/src/app/checkout/page.tsx` -> `useCheckout(shippingMethod)`.
- **API & Service:** `GET /checkout/validate` -> `checkout.service.ts`.
- **Breakpoints:**
  - **Confirmed Bug (`checkout.service.ts:534-535`):** `createOrder` trusts `cartDoc.discountPercent` stored on the cart without re-validating coupon expiry, `usageLimit`, `perCustomerLimit`, or `isActive` at order-placement time.
  - **Confirmed Bug (`apps/web/src/app/checkout/page.tsx:461`):** Order confirmation UI renders `$` instead of `₹`.

## 8. Stock Reservation

- **API & Service:** `checkout.service.ts:458-530` & `inventory.service.ts:162-384`.
- **DB Models:** `Inventory` (`stock`, `reserved`, `available`), `Product`.
- **Breakpoints:**
  - **Confirmed Race Condition:** `createOrder` reads `inventoryDoc`, checks `availableStock` in JS, and mutates `reserved += item.quantity` in a loop without MongoDB transactions or atomic `$inc` + `$expr` conditions. Concurrent checkouts can oversell.
  - **Confirmed Partial-Failure Leak:** If item #2 in a multi-item order fails stock check, item #1's `reserved` increment is not rolled back.

## 9. Order Creation

- **Entry Point:** `checkout/page.tsx` (`placeOrderAsync` with `idempotencyKey`).
- **API & Service:** `POST /checkout/orders` -> `checkout.service.ts:createOrder`.
- **DB Models:** `Order`, `Cart`, `Inventory`, `Coupon`.
- **Status Transition:** Initial `status: "pending"`, `paymentStatus: "pending"`.
- **Breakpoints:**
  - `orderNumber` (`VY-ORD-${6-digit-random}`) has `unique: true` (`checkout.service.ts:549-550`) with no retry on `E11000` collision.
  - Enqueues `ORDER_CREATED` to BullMQ `ORDERS` queue.

## 10. Razorpay Order Creation

- **Entry Point:** `checkout/page.tsx` (`launchPayment` -> `initiatePaymentAsync`).
- **API & Service:** `POST /payments/initiate` -> `payment.service.ts:initiatePayment` -> `razorpay.provider.ts:createPaymentOrder`.
- **DB Models:** `Payment`, `Order`.
- **Breakpoints:**
  - **Confirmed Critical Bug (`razorpay.provider.ts:59-75`):** `createPaymentOrder` catches ANY error from `razorpayClient.orders.create(...)` and returns a simulated `order_<hex>` **even in `NODE_ENV=production`**.

## 11. Payment Verification

- **Entry Point:** Razorpay Checkout handler in `checkout/page.tsx` -> `verifyPaymentAsync`.
- **API & Service:** `POST /payments/verify` -> `payment.service.ts:verifyPayment` -> `razorpay.provider.ts:verifyPaymentSignature`.
- **Breakpoints:**
  - **Confirmed Risk (`razorpay.provider.ts:89-91`):** Accepts `dev_simulated_${orderId}_${paymentId}` whenever `NODE_ENV !== "production"`.
  - **Confirmed Risk (`apps/web/src/app/checkout/page.tsx:340-376`):** Unconditional simulated payment modal opens in client UI if `loadRazorpayScript()` fails.
  - **Confirmed Bug (`payment.service.ts:246-251`):** `verifyPayment` does not reject if `order.status` is already `"cancelled"` or `"refunded"`.

## 12. Payment Webhook

- **Entry Point:** Razorpay -> `POST /api/v1/payments/webhook/razorpay`.
- **API & Service:** `payment.controller.ts:handleRazorpayWebhook` -> `payment.service.ts:handleWebhook`.
- **Verification:** HMAC SHA-256 against `req.rawBody` (`app.ts:100-102`).
- **Breakpoints:**
  - **Confirmed Bug (`payment.service.ts:364-403`):** `order.paid` / `payment.captured` webhook handlers do not verify `paymentEntity.amount` or `paymentEntity.currency` against `payment.amount` / `order.total`.
  - **Confirmed Bug (`payment.service.ts:109-121`):** Retrying payment overwrites `Payment.gatewayOrderId`; delayed webhooks for the earlier Razorpay order ID will not match any `Payment` record.

## 13. Payment Retry & Failure

- **API & Service:** `POST /payments/retry` (`payment.service.ts:retryPayment`).
- **Breakpoints:**
  - **Confirmed Breakpoint (`apps/web/src/app/checkout/page.tsx`):** `usePayment().retryPaymentAsync` and `paymentApi.retryPayment` are **never called**. Because `createOrder` invalidates/clears the cart, dismissing or failing Razorpay leaves the customer with an empty cart and no retry UI on `/checkout` or `/orders/[id]`.

## 14. Refund Initiation & Confirmation

- **Entry Point:** `apps/admin/src/app/orders/orders-list-client.tsx` (`adminPaymentApi.refundPayment`).
- **API & Service:** `POST /admin/payments/:orderId/refund` -> `payment.service.ts:initiateRefund` -> `razorpay.provider.ts:initiateRefund`.
- **Breakpoints:**
  - **Confirmed Critical Bug (`razorpay.provider.ts:156-168`):** On Razorpay API error, `initiateRefund` returns a simulated `rfnd_<hex>` with `status: "processed"` even in `production`.
  - **Confirmed Race Condition (`payment.service.ts:485-585`):** Concurrent refund requests can read the same `remainingBalance` and double-refund.
  - **Confirmed Bug (`payment.service.ts:447-450, 570-578`):** `order.status` is mutated before pushing `{ fromStatus: order.status }` to `statusHistory`, corrupting audit history.
  - **Missing Customer Flow:** `apps/web` has no customer-facing return/refund request UI.

## 15. Order Cancellation

- **Entry Points:** `apps/web/src/app/orders/[id]/order-detail-client.tsx`, `apps/admin/src/app/orders/orders-list-client.tsx`.
- **API & Service:** `POST /orders/:orderId/cancel`, `POST /admin/orders/:orderId/cancel` -> `checkout.service.ts:cancelOrder`.
- **Breakpoints:**
  - **Confirmed Race Condition (`checkout.service.ts:890-965`):** Non-atomic status check allows concurrent cancel requests to call `releaseOrderStock(order)` twice.
  - **Confirmed Bug (`coupon.service.ts:247 vs 325-333`):** `revertCouponUsage` searches `customerUsage` by `customerEmail`, failing to decrement usage for logged-in users whose usage was recorded under `userId`.

## 16. Inventory Updates

- **Entry Point:** `apps/admin/src/app/inventory/inventory-list-client.tsx` -> `POST /admin/inventory/adjust`.
- **API & Service:** `inventory.service.ts` (`adjustStock`, `reserveStock`, `releaseReservation`, `commitReservation`).
- **Breakpoints:** All stock mutations use read-modify-write (`findOne` -> JS math -> `save()`) without atomic `$inc` + `$expr`, risking lost updates under concurrency.

## 17. Shipment Creation & Tracking

- **Entry Points:** `apps/admin/src/app/shipments/page.tsx` (`POST /admin/shipments`, `PATCH /admin/shipments/:id/tracking`), `apps/web/src/app/tracking/page.tsx` (`GET /shipping/track/:identifier`).
- **API & Service:** `shipping.router.ts` -> `shipping.controller.ts` -> `shipping.service.ts`.
- **Breakpoints:**
  - **Confirmed High IDOR (`shipping.router.ts:34-37`, `shipping.controller.ts:45-58`):** `GET /shipping/orders/:orderId` is completely unauthenticated and leaks customer shipping address, phone, and tracking details for any `orderId`.

## 18. Email & Notifications

- **Producer:** `apps/api` enqueues jobs to `QUEUES.EMAIL` and `QUEUES.NOTIFICATIONS`.
- **Consumer:** `apps/worker/src/processors/email.processor.ts` (Resend / Brevo / Nodemailer SMTP), `notification.processor.ts` (MongoDB `Notification` + `workerSocketEmitter`).
- **Frontend:** `apps/web` `NotificationBell` + `SocketProvider`.
- **Breakpoints:**
  - **Confirmed Bug (`apps/web/src/providers/socket-provider.tsx:72, 80`):** `NOTIFICATION_UNREAD_COUNT` invalidates `["notifications-unread-count"]` instead of `["notifications", "unread-count"]`.
  - **Worker Startup Race (`apps/worker/src/index.ts:27-29`):** `connectMongo()` is not awaited before starting BullMQ workers.

## 19. Admin Order Management

- **Entry Point:** `apps/admin/src/app/orders/orders-list-client.tsx`.
- **API & Service:** `GET /admin/orders`, `PATCH /admin/orders/:orderId/status`, `POST /admin/orders/:orderId/cancel`.
- **Breakpoints:**
  - `OrdersListClient` cancels orders via `updateOrderStatus` (`status: "cancelled"`) instead of `adminOrdersApi.cancelOrder`.
  - `adminListOrders` (`checkout.service.ts:756`) builds `new RegExp(query.search.trim(), "i")` without escaping regex metacharacters.

## 20. Admin Payment & Refund Management

- **Entry Point:** `apps/admin/src/app/orders/orders-list-client.tsx` (refund dialog) -> `POST /admin/payments/:orderId/refund`.
- **Breakpoints:** Subject to `razorpay.provider.ts` production mock fallback on error, concurrent double-refund race, and `statusHistory.fromStatus` corruption noted in #14.
