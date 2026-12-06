# Real Razorpay Webhook & Payment Testing Locally

This runbook verifies the end-to-end Razorpay Test Mode flow locally with **no simulated payments or mock fallbacks**.

---

## Prerequisites

1. MongoDB and Redis running (`docker compose up -d redis`).
2. `npm run dev:full` running API (`:4000`), Worker, Web (`:3000`), and Admin (`:3001`).
3. Razorpay Dashboard switched to **Test Mode** with Test API Keys (`rzp_test_*`) configured in `.env`.
4. An HTTPS tunnel forwarding to `http://localhost:4000` (e.g., `ngrok http 4000` or Cloudflare Tunnel).

---

## Step-by-Step Verification Workflow

1. **Configure Razorpay Test Webhook:**
   - In Razorpay Test Dashboard -> **Developers -> Webhooks -> Add New Webhook**:
     - **Webhook URL:** `https://<your-tunnel-domain>/api/v1/payments/webhook/razorpay`
     - **Secret:** Set a strong secret and copy it to `RAZORPAY_WEBHOOK_SECRET` in `.env` (restart API).
     - **Active Events:** `order.paid`, `payment.captured`, `payment.failed`, `refund.processed`.
2. **Create Real Razorpay Test Order:**
   - Add an in-stock product to bag on `http://localhost:3000`, proceed to `/checkout`, and submit the order.
   - Verify `POST /api/v1/checkout/orders` creates an `Order` (`status: "pending"`) in MongoDB and `POST /api/v1/payments/initiate` creates a real Razorpay order (`order_*`) via Razorpay's Test API.
3. **Complete Test Payment:**
   - In the Razorpay Checkout modal, complete payment using Razorpay's official Test UPI (`success@razorpay`) or Test Card.
   - Verify browser callback invokes `POST /api/v1/payments/verify` with `razorpay_order_id`, `razorpay_payment_id`, and `razorpay_signature`.
4. **Verify Backend Signature & Webhook:**
   - Confirm API validates HMAC-SHA256 signature and updates `Payment.status = "successful"` and `Order.status = "confirmed"` (`paymentStatus = "paid"`).
   - Confirm Razorpay delivers the webhook to `/api/v1/payments/webhook/razorpay`, raw body signature passes, and `WebhookEvent` records it idempotently.
5. **Verify Inventory, Worker Jobs & Notifications:**
   - Check MongoDB `Inventory` / `Product` stock levels, `Notification` collection, and worker logs for `veyora-orders`, `veyora-payments`, `veyora-notifications`, and `veyora-email`.
6. **Test Failed / Dismissed Payment & Retry:**
   - Start a new checkout and dismiss the Razorpay modal or use Razorpay's failure test flow (`failure@razorpay`).
   - Confirm the order remains `pending` / `failed`, no fake success is shown, and **Retry Razorpay Payment** + **Refresh Status** work against the backend.
7. **Test Refund Initiation & Confirmation:**
   - In Admin (`http://localhost:3001/orders`), issue a refund on the paid test order.
   - Confirm `POST /api/v1/admin/payments/:orderId/refund` calls `razorpayClient.payments.refund` and records the real `rfnd_*` ID and gateway status (`processed` or `pending` until `refund.processed` webhook arrives).
