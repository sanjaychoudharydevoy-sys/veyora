# Real Local Production-Flow Environment

This guide documents how to run the full Veyora stack locally using the exact same runtime business logic and payment verification paths used in production (with Razorpay **Test Mode** credentials and test-safe email/database services).

---

## 1. Required Services

- **MongoDB** (v7.0+): Local instance or Docker container (replica set recommended if enabling multi-document transactions in future tasks).
- **Redis** (v7-alpine): Provided via [docker-compose.yml](file:///c:/Users/Sanjay/Desktop/veyora/docker-compose.yml).
- **API (`@veyora/api`)**: Port `4000`
- **Worker (`@veyora/worker`)**: BullMQ background processor
- **Storefront (`@veyora/web`)**: Port `3000`
- **Admin Console (`@veyora/admin`)**: Port `3001`

---

## 2. Environment Configuration

Copy [.env.example](file:///c:/Users/Sanjay/Desktop/veyora/.env.example) to `.env` (and configure app-specific `.env` files if needed). Never commit `.env` files.

Mandatory backend payment variables (`NODE_ENV=development`):

```env
PAYMENT_PROVIDER=razorpay
RAZORPAY_MODE=test
RAZORPAY_KEY_ID=rzp_test_your_test_key_id
RAZORPAY_KEY_SECRET=your_test_key_secret
RAZORPAY_WEBHOOK_SECRET=your_local_webhook_secret
```

> [!IMPORTANT]
> `apiEnvSchema` (`packages/validators/src/env/api-env.schema.ts`) rejects placeholder Razorpay defaults whenever `NODE_ENV !== "test"`. Startup fails fast if real Razorpay Test Mode credentials are not configured.

For transactional emails in local development without sending to real customers, configure a sandbox SMTP service (e.g., Mailtrap / Ethereal) via `SMTP_HOST`, `SMTP_PORT`, `SMTP_EMAIL`, `SMTP_PASSWORD`.

---

## 3. Startup Instructions

1. **Start Redis (and local MongoDB if containerized):**
   ```bash
   docker compose up -d redis
   ```
2. **Build shared packages & seed catalog/coupons (optional):**
   ```bash
   npm run build:packages
   npm run db:seed
   ```
3. **Start all 4 services (API, Worker, Web, Admin):**
   ```bash
   npm run dev:full
   ```
   - Storefront: `http://localhost:3000`
   - Admin Console: `http://localhost:3001`
   - API Health: `http://localhost:4000/health/ready`

---

## 4. Troubleshooting

- **API exits immediately with `Invalid API environment configuration`:** Ensure `RAZORPAY_KEY_ID` (`rzp_test_*`), `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are set in `.env` and are not the placeholder defaults.
- **Checkout shows `Payment Gateway Unavailable`:** Verify internet access to `https://checkout.razorpay.com/v1/checkout.js` and disable browser script/ad blockers for `localhost`.
- **Coupons return `COUPON_INVALID`:** Static fallback coupons (`ATELIER10`, etc.) were removed; create active `Coupon` documents in MongoDB via Admin (`/coupons`) or seed script.
