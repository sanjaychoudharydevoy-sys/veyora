# Veyora Checkout, Pricing, Coupons & Cart Architecture

This document covers the server-authoritative cart, pricing, coupon, and checkout flow in `@veyora/api` and `@veyora/web`.

---

## 1. Cart Identity & Ownership

- **Authenticated users:** Carts are owned by `userId` (`ObjectId`).
- **Guest shoppers:** Carts are owned by the server-issued HMAC-SHA256 signed `HttpOnly` `guest_id` cookie (`verifySignedGuestToken`). Arbitrary client `x-guest-id` values are rejected.
- **Login / Verification Merge:** `CartService.mergeGuestCartToUser` atomically claims the guest cart (`guestId -> merging:<guestId>`), merges items idempotently (`Math.max` per product/variant), and restores `guestId` if persistence fails. `clearGuestCookie` is called only after merge succeeds.

## 2. Canonical Server-Side Pricing & Monetary Precision

- **Single Source of Truth:** `PricingService` (`apps/api/src/modules/pricing/pricing.service.ts`) performs all cart and checkout calculations in integer minor units (**paise** via `toPaise` / `fromPaise`) with deterministic `Math.round` rounding.
- **Zero Client Trust:** Product prices, variant prices, discounts, shipping costs, tax, and payable totals are always computed on the server from live `Product` / `Inventory` / `Coupon` / `Setting` records.
- **Guards:** Negative prices/quantities are rejected (`INVALID_PRICE`, `INVALID_QUANTITY`), discounts are clamped to the eligible subtotal (`total >= 0`), and zero-priced items are handled cleanly.

## 3. Shipping & Tax Configuration

- **Persisted Store Configuration (`Setting`):** `PricingService.getPricingConfig()` reads `freeShippingThreshold`, `standardShippingFee`, `expressShippingFee`, `taxRate`, `taxInclusive`, `enableExpress`, and `currency` from `Setting` (`key: "global_settings"`).
- **Tax Modes:** Supports both `taxInclusive: false` (tax added on top of discounted subtotal) and `taxInclusive: true` (tax extracted from discounted subtotal without double-charging).

## 4. Coupon Engine & Concurrency Protection

- **Database-Backed Validation:** `CouponService.validateAndCalculateDiscount` validates persisted `Coupon` records (active status, `startsAt` / `expiresAt`, `usageLimit`, `perCustomerLimit`, product/category/exclusion rules, and `minimumOrderAmount`) in integer paise.
- **Live Cart Coupon Calculation:** `CartService.toCartDto` and `CheckoutService.createOrder` validate the applied `couponCode` directly against live product/variant prices and categories (no `discountPercent` rounding approximation for fixed or capped coupons).
- **Atomic Redemption & Idempotency:**
  - `CouponUsage` enforces a partial unique index on `{ couponId: 1, orderId: 1 }` (`orderId` of type `objectId`) so an order cannot redeem a coupon twice.
  - `CouponService.recordCouponUsage` checks for existing `"applied"` usage on the `orderId`, performs an atomic conditional `Coupon.findOneAndUpdate` (`usageCount < usageLimit`, `isActive: true`), and throws `409 COUPON_USAGE_LIMIT_EXCEEDED` on concurrent exhaustion. `CheckoutService.createOrder` rolls back the pending order if coupon usage recording fails.

## 5. Checkout Idempotency, Pricing Snapshots & Cart Clearing

- **Idempotency:** `CheckoutService.createOrder` deduplicates retries using `Order.findOne({ idempotencyKey })`.
- **Pricing Snapshot:** `Order.pricingSnapshot` (`PricingSnapshotDto`) persists the exact `currency`, `itemsSubtotal`, `couponDiscount`, `couponCode`, `couponDiscountType`, `shippingCost`, `freeShippingThreshold`, `taxRate`, `taxInclusive`, `taxAmount`, `totalPayable`, and `computedAt` used at order placement.
- **Cart-Clearing Boundary:** `CheckoutService.createOrder` **preserves** the shopping bag while the order is `pending` payment. The storefront (`apps/web/src/app/checkout/page.tsx`) clears the cart only after backend payment verification (`verifyPaymentAsync`) or status confirmation (`successful`) confirms settlement.

## 6. Testing

Run pricing, coupon, cart, and checkout tests:

```powershell
npm run build:packages
npx vitest run src/__tests__/pricing-service.test.ts src/__tests__/coupon.test.ts src/__tests__/cart.test.ts src/__tests__/checkout.test.ts --workspace=@veyora/api
```
