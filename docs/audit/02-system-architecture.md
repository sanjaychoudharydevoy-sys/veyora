# 02 — System Architecture

## 1. High-Level Topology

Veyora is a Turborepo monorepo consisting of two Next.js 16 frontends (`apps/web` and `apps/admin`), an Express + Socket.IO REST/WebSocket backend (`apps/api`), and a BullMQ background worker (`apps/worker`), backed by MongoDB and Redis.

```mermaid
flowchart LR
    subgraph Clients
        Web["apps/web\nNext.js 16 Storefront\n(Vercel)"]
        Admin["apps/admin\nNext.js 16 Console\n(Vercel)"]
    end

    subgraph Backend["Backend (Render Free Web Service via start-render.cjs OR Separate Containers)"]
        API["apps/api\nExpress + Socket.IO\n(/api/v1, /health/*, /metrics)"]
        Worker["apps/worker\nBullMQ Consumers\n(5 Queues)"]
    end

    subgraph Data["Data & Messaging"]
        Mongo[("MongoDB\n(Atlas / GCE / Docker)")]
        Redis[("Redis\n(Upstash / Docker)\nBullMQ + Cache + Socket Adapter")]
    end

    subgraph External["External Services"]
        RZP["Razorpay\nOrders, Refunds, Webhooks"]
        CLD["Cloudinary\nMedia Storage"]
        Mail["Resend / Brevo / SMTP\nTransactional Email"]
    end

    Web -->|"HTTPS REST + Bearer + Cookies + x-guest-id"| API
    Web <-->|"Socket.IO (withCredentials)"| API
    Admin -->|"HTTPS REST + Bearer + Cookies"| API
    Admin <-->|"Socket.IO (withCredentials)"| API

    API -->|"Mongoose (No Transactions)"| Mongo
    API -->|"ioredis (Cache + BullMQ Enqueue + Socket Adapter)"| Redis
    API -->|"Orders / Refunds"| RZP
    API -->|"Signed Uploads"| CLD
    RZP -->|"POST /payments/webhook/razorpay\n(HMAC rawBody)"| API

    Worker -->|"BullMQ Workers (BRPOPLPUSH)"| Redis
    Worker -->|"Mongoose"| Mongo
    Worker -->|"Socket.IO Redis Emitter"| Redis
    Worker -->|"HTTP POST /api/internal/cache/revalidate"| Web
    Worker -->|"Email Dispatch"| Mail
```

---

## 2. Layer-by-Layer Architecture

### 2.1 Storefront (`apps/web`)

- **Rendering:** Next.js 16 App Router with `cacheComponents: true` (`next.config.mjs`) and `cacheLife` profiles (`taxonomy`, `lookbook`, `garment`, `showcase`).
- **Auth State:** `useAuthStore` (Zustand) holds `accessToken` in memory only; `AuthProvider` calls `POST /api/v1/auth/refresh` on mount (`credentials: "include"`) to restore session from the `httpOnly` `refreshToken` cookie. Multi-tab sync uses `BroadcastChannel("veyora_web_auth")`.
- **Guest Identity:** `ApiClient` generates a UUID `veyora_guest_id` in `localStorage` and sends `x-guest-id` header on every request.
- **Data Fetching:** Server Components use `serverFetch` (`INTERNAL_API_URL`); Client Components use TanStack Query (`useCart`, `useWishlist`, `useCheckout`, `usePayment`, `useNotifications`). Unused `useCartStore` and `useWishlistStore` remain in `src/stores/`.
- **Realtime:** `SocketProvider` connects to API root URL with `withCredentials: true` when authenticated.

### 2.2 Admin Console (`apps/admin`)

- **Rendering:** `cacheComponents: false` to prevent cross-operator server caching.
- **Auth State:** `useAdminAuthStore` (Zustand) holds `accessToken` in memory; `AdminAuthProvider` restores session via `adminAuthApi.refreshToken()` (`adminRefreshToken` cookie). Multi-tab sync via `BroadcastChannel("veyora_admin_auth")`.
- **Route Gating:** `proxy.ts` is a pass-through. Protection is enforced client-side by `AdminProtectedRoute` checking `role === "admin" || role === "superadmin"`.
- **Realtime:** `AdminSocketProvider` listens for `ADMIN_ORDER_NEW`, `ORDER_UPDATED`, `PAYMENT_UPDATED`, `SHIPMENT_UPDATED`, `ADMIN_INVENTORY_UPDATED`.

### 2.3 API Server (`apps/api`)

- **Middleware Chain (`apps/api/src/app.ts`):** `trust proxy` (prod) -> `requestId` -> `helmet` -> `cors` -> `cookieParser` -> `compression` -> `express.json` (with `rawBody` capture) -> `pino-http` -> `apiRateLimiter` -> `/health*`, `/metrics`, `/api/v1/*` -> `notFoundHandler` -> `errorHandler`.
- **Auth & RBAC (`apps/api/src/middleware/auth.ts`):**
  - `requireAuth` validates JWT access token and checks `Session.findById(payload.sessionId)` for `!isRevoked` and `!expired`.
  - `optionalAuth` attempts Bearer auth; if absent, reads `x-guest-id` header or `guest_id` cookie verbatim.
  - `requireRole` and `requirePermission` (bypassed for `superadmin`).
- **Database (`apps/api/src/database/mongodb.ts`):** Mongoose connection with exponential backoff retry (max 5) and pool size `2..15`. **No multi-document ACID transactions are used.**

### 2.4 Background Worker (`apps/worker`)

- **Queues (`packages/config/src/index.ts`):** `veyora-email`, `veyora-notifications`, `veyora-orders`, `veyora-payments`, `veyora-system`.
- **Retry Policy (`apps/worker/src/queues/queue-manager.ts`):** `attempts: 3`, exponential backoff `2000ms`, `removeOnComplete: true`, `removeOnFail: false`.
- **Realtime Bridge:** Uses `@socket.io/redis-emitter` (`redis-emitter.ts`) to emit Socket.IO events via Redis to `apps/api` clients.
- **Cache Revalidation:** `cache-revalidator.ts` sends `POST /api/internal/cache/revalidate` to `apps/web` with `x-internal-secret`.

---

## 3. Payment & Order Event Flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer (Web)
    participant API as Express API
    participant DB as MongoDB
    participant RZP as Razorpay
    participant Q as Redis / BullMQ
    participant W as Worker

    C->>API: POST /checkout/orders (idempotencyKey)
    API->>DB: Non-transactional stock check & reserve + Order.create(pending)
    API->>Q: Enqueue ORDER_CREATED
    API-->>C: 201 Order (paymentStatus: pending)

    C->>API: POST /payments/initiate (orderId)
    API->>RZP: orders.create(amountInPaise, receipt)
    Note right of API: BUG: On RZP error, falls back to mock order_xxx even in prod!
    API->>DB: Upsert Payment (pending, gatewayOrderId)
    API-->>C: 200 { gatewayOrderId, keyId, amount }

    C->>RZP: Razorpay Checkout Modal
    RZP-->>C: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
    C->>API: POST /payments/verify
    API->>API: HMAC SHA256 verify
    API->>DB: Payment=successful, Order=confirmed/paid, Inventory commit
    API->>Q: Enqueue PAYMENT_SUCCEEDED

    RZP->>API: POST /payments/webhook/razorpay (order.paid / payment.captured)
    API->>API: Verify x-razorpay-signature against req.rawBody
    API->>DB: Idempotent check (Payment.status / webhookEvents)
    API->>Q: Enqueue PAYMENT_SUCCEEDED / ORDER_UPDATED
    W->>Q: Consume job -> Email + Notification + Socket emit
```
