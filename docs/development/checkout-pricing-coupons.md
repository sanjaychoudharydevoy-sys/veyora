# Veyora Checkout, Pricing, Coupons & Cart Architecture

This document covers the server-authoritative cart, pricing, coupon reservation lifecycle, and checkout idempotency architecture in `@veyora/api`, `@veyora/worker`, and `@veyora/web`.

---

## 1. Cart Identity & Ownership

- **Authenticated users:** Carts are owned by `userId` (`ObjectId`).
- **Guest shoppers:** Carts are owned by the server-issued HMAC-SHA256 signed `HttpOnly` `guest_id` cookie (`verifySignedGuestToken`). Arbitrary client `x-guest-id` values are rejected.
- **Login / Verification Merge:** `CartService.mergeGuestCartToUser` atomically claims the guest cart (`guestId -> merging:<guestId>`), merges items idempotently (`Math.max` per product/variant), and restores `guestId` if persistence fails. `clearGuestCookie` is called only after merge succeeds.

## 2. Canonical Server-Side Pricing & Fail-Closed Configuration

- **Single Source of Truth:** `PricingService` (`apps/api/src/modules/pricing/pricing.service.ts`) performs all cart and checkout calculations in integer minor units (**paise** via `toPaise` / `fromPaise`) with deterministic `Math.round` rounding.
- **Fail-Closed Configuration (`getPricingConfig`):**
  - **Runtime DB Disconnected (`readyState !== 1`):** In `production`, `staging`, and `development` (or when `enforceConnectedDb: true`), throws `503 PRICING_INFRASTRUCTURE_UNAVAILABLE`. Never substitutes financial defaults during a database outage.
  - **Missing/Incomplete `Setting` (`readyState === 1`):** Throws `422 PRICING_CONFIGURATION_MISSING`.
  - **Invalid Bounds:** Throws `422 PRICING_CONFIGURATION_INVALID`.
  - **Test-Only Configuration:** Isolated unit tests may inject `new PricingService(testConfig)` or use `DEFAULT_PRICING_CONFIG` only when `NODE_ENV === "test"` and `readyState !== 1`.

## 3. Coupon Reservation, Finalization & Expiration Lifecycle

- **Models:** `Coupon` tracks `usageCount` (confirmed redemptions) separately from `reservedCount` (pending orders), and `customerUsage` tracks per-customer `usageCount` and `reservedCount`. `CouponUsage` enforces a partial unique index on `{ couponId: 1, orderId: 1 }` and tracks `"reserved" | "applied" | "reverted" | "expired"`.
- **Atomic Reservation (`reserveCouponUsage`):** Runs inside a MongoDB `ClientSession` transaction (with compensating rollback on standalone MongoDB) and enforces **both** global `usageLimit` (`usageCount + reservedCount < usageLimit`) and `perCustomerLimit` inside an atomic `Coupon.findOneAndUpdate` `$expr` filter.
- **Payment Confirmation Finalization (`finalizeCouponRedemption`):** Called idempotently by `PaymentService.verifyPayment` and `PaymentService.handleWebhook` (`payment.captured` / `order.paid`), transitioning `reserved -> applied` and `reservedCount -> usageCount` inside a transaction.
- **Failure / Cancellation Release (`releaseCouponReservation`):** Called idempotently on `CheckoutService.cancelOrder` and `PaymentService.handleWebhook` (`payment.failed` when order is still `pending`).
- **Scheduled Expiration Worker (`@veyora/worker`):** `startWorker()` registers an idempotent BullMQ job scheduler (`coupon-reservation-expiry-sweep`, every 5 minutes on `QUEUES.SYSTEM`) executing `releaseExpiredCouponReservations`. Before releasing an expired `reserved` record in bounded batches (`50`), it re-reads authoritative `Order` and `Payment` state so a paid order crossing expiry is finalized rather than released.

## 4. Scoped Checkout Idempotency & Legacy `PROMO` Removal

- **Scoped Key & Fingerprint:** `Order` enforces a partial unique compound index on `{ ownerKey: 1, idempotencyKey: 1 }`. `CheckoutService.buildCheckoutFingerprint` hashes `{ ownerKey, customerEmail, customerName, shippingMethod, couponCode, customerNote, items (productId, variantId, quantity), shippingAddress, billingAddress }`.
- **Conflict & Race Handling:** Same owner + same key + same fingerprint returns the existing order; changed cart/coupon/address returns `409 CHECKOUT_IDEMPOTENCY_CONFLICT`. Duplicate-key (`11000`) races roll back reserved stock and resolve against the persisted order.
- **No Legacy `PROMO`:** Unvalidated `cart.discountPercent` without a persisted `couponCode` is ignored.
- **Cart-Clearing Boundary:** `CheckoutService.createOrder` preserves the cart while the order is `pending` payment; the storefront clears the cart only after backend payment confirmation.
