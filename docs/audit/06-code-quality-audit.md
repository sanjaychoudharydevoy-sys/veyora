# 06 — Code Quality & Scalability Audit

## 1. Duplicate & Dead Code

1. **Unused Client Stores (`apps/web/src/stores/cart-store.ts`, `wishlist-store.ts`):** Persist to `localStorage` (`veyora-cart-store`, `veyora-wishlist-store`), but are never imported by any app component or hook. All UI uses `useCart()` and `useWishlist()`.
2. **Unused Admin Server Actions (`apps/admin/src/actions/*.actions.ts`):** `catalog.actions.ts`, `customer.actions.ts`, `order.actions.ts` are dead code; `catalog.actions.ts` and `server-api-client.ts:240` also reference non-existent `/admin/catalog/products` paths (vs `/admin/products`).
3. **Unused Payment Retry Hooks (`apps/web/src/lib/hooks/use-payment.ts:35-40`, `payment-api.ts:29-31`):** Implemented in API client/hooks but never wired into `checkout/page.tsx` or `orders/[id]`.
4. **Unused Cart Sync API (`apps/web/src/lib/api/cart-api.ts:39-41`):** `syncCart` is never called after login.

---

## 2. State Synchronization & Frontend Bugs

1. **Socket.IO Query Key Mismatches (`apps/web/src/providers/socket-provider.tsx:65-89`):**
   - `NOTIFICATION_UNREAD_COUNT` invalidates `["notifications-unread-count"]` instead of `["notifications", "unread-count"]` (`query-keys.ts:81`).
   - `ORDER_UPDATED` / `SHIPMENT_UPDATED` invalidate `["order"]` (singular) instead of `["orders", "detail", id]` (`["orders"]` covers it, `["order"]` is dead).
2. **Admin Socket Hook Dependency & Auth (`apps/admin/src/providers/socket-provider.tsx:31-37, 98`):** References `socket` in `useEffect` without listing it in the dependency array, and omits `accessToken` in `auth: { token }` (relies solely on cookies).
3. **Admin Local `useState`/`useEffect` vs TanStack Query:** `coupons/page.tsx`, `roles/page.tsx`, `staff/page.tsx` bypass TanStack Query and use manual `useState`/`useEffect` fetching + `window.confirm` + `/* eslint-disable @typescript-eslint/no-explicit-any */`.
4. **Type Drift (`packages/types/src/auth.ts:9-16` vs `rbac.ts:6-47`):** `UserPermission` uses legacy strings (`"read:users"`, `"manage:catalog"`) whereas `StandardPermission` and `standardPermissionEnum` use `"products:read"`, `"orders:update_status"`.

---

## 3. Large Services, Missing Atomicity & Scalability Bottlenecks

1. **Monolithic Services:**
   - `apps/api/src/modules/checkout/services/checkout.service.ts` handles addresses, checkout validation, order creation, stock reservation/release, order listing, status transitions, and cancellation in one large file.
   - `apps/api/src/modules/payment/services/payment.service.ts` handles initiation, verification, retries, webhooks, and refunds without transactional boundaries.
2. **No MongoDB ACID Transactions:** Multi-document mutations (checkout stock reservation + order creation + cart clearing + coupon usage; payment verification + order update + stock commit; refund + order update) execute sequentially without `mongoose.startSession()` / `withTransaction()`.
3. **Read-Modify-Write Inventory (`inventory.service.ts:162-384`):** Should use atomic `findOneAndUpdate` with `$inc` and `$expr` guards.
4. **Worker Resource Leaks (`apps/worker/src/index.ts:27-29, 126-159`):**
   - `connectMongo()` is not awaited before starting BullMQ workers.
   - `getRedisEmitter()` (`redis-emitter.ts`) and `cachedTransporter` (`email.processor.ts`) are never closed during `shutdown()`.
5. **Dependency Version Drift:** `bullmq` (`^5.81.5` in `api` vs `^5.41.6` in `worker`), `mongoose` (`^8.10.1` in `api` vs `^8.24.10` in `worker`), `vitest` (`^3.0.5` vs `^3.2.7`).
6. **Silent Error Swallowing (`apps/web/src/lib/api/notification-api.ts:43-52`):** `listNotifications` catches errors and returns empty pagination instead of surfacing failures to TanStack Query.
