# Veyora Razorpay Production Deployment & Rollback Runbook

## 1. Environment & Credential Separation

All production API and Worker instances validate environment variables at startup via `@veyora/validators` (`apiEnvSchema` / `workerEnvSchema`) and fail closed if any required secret or mode constraint is violated.

### Required Production API Variables

- `NODE_ENV=production`
- `PAYMENT_PROVIDER=razorpay` (`mock` is rejected in production)
- `RAZORPAY_MODE=live`
- `RAZORPAY_KEY_ID=rzp_live_...` (test keys `rzp_test_*` are rejected in production; live keys `rzp_live_*` are rejected in `development`)
- `RAZORPAY_KEY_SECRET=<live key secret>` (server-only)
- `RAZORPAY_WEBHOOK_SECRET=<dedicated webhook secret>` (must be distinct from API key secret)
- `MONGODB_URI=<MongoDB Atlas / replica-set URI>` (replica set required for multi-document ACID transactions)
- `REDIS_URL=<Redis TLS/TCP URL>` (required for BullMQ queues and Socket.IO Redis adapter)
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET` (non-default 32+ char secrets)

### Required Storefront (`apps/web`) Variables

- `NEXT_PUBLIC_API_URL=https://<api-domain>/api/v1`
- `NEXT_PUBLIC_RAZORPAY_KEY_ID=rzp_live_...` (public key ID only; never expose `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET`)

## 2. Razorpay Webhook Configuration

1. In the Razorpay Dashboard (**Settings → Webhooks**), configure:
   - **Webhook URL**: `https://<api-domain>/api/v1/payments/webhook/razorpay`
   - **Secret**: Set to match `RAZORPAY_WEBHOOK_SECRET`
2. Subscribe to the following events:
   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `order.paid`
   - `refund.created`
   - `refund.processed`
   - `refund.failed`

## 3. Pre-Deploy & Post-Deploy Smoke Tests

1. **Readiness Check**:
   - `GET /api/v1/health/ready`
   - Verify HTTP `200`, `checks.mongodb.status === "connected"`, `checks.mongodb.transactionsSupported === true`, `checks.redis.status === "connected"`, `checks.payment.mode === "live"`, and `checks.payment.configured === true`.
2. **Webhook Signature Rejection Check**:
   - Send `POST /api/v1/payments/webhook/razorpay` with an invalid `x-razorpay-signature` header.
   - Verify HTTP `401` (`PAYMENT_WEBHOOK_SIGNATURE_INVALID`) and structured `WEBHOOK_SIGNATURE_FAILURE` alert log.
3. **Observability Metrics Check**:
   - Authenticated admin `GET /api/v1/admin/payments/metrics` returns HTTP `200` with `metrics` counters and `backlog` counts (`unknownAttempts`, `failedWebhooks`, `processingWebhooks`).
4. **Checkout & Capture Check**:
   - Place a live ₹1 verification order or verify `POST /api/v1/payments/initiate` returns a valid `rzp_live_*` key and `order_*` ID, and verify `POST /api/v1/payments/verify` confirms `captured` status before marking order `confirmed`.

## 4. Operational Recovery & Rollback

- **Ambiguous / Stuck Payments (`unknown` / `authorized`)**:
  - Trigger `POST /api/v1/admin/payments/:orderId/reconcile` from Admin Order Details (`/orders` or `/orders/:id`), or allow the background reconciliation batch (`reconcileUncertainPaymentsBatch`) to synchronize authoritative Razorpay state.
- **Duplicate Captures (`DUPLICATE_CAPTURE_DETECTED`)**:
  - Duplicate captures are logged as `error` alerts with correlation IDs (`orderId`, `paymentId`, `existingGatewayPaymentId`, `duplicateGatewayPaymentId`) without overwriting the primary captured payment. Issue a refund on the duplicate gateway payment ID via Razorpay Dashboard / Admin Refund workflow.
- **Application Rollback**:
  - Revert the Render/Vercel deployment to the previous verified release. Do **not** drop or mutate `payments`, `paymentattempts`, or `webhookevents` collections during rollback; financial ledger records are append-only/idempotent.
