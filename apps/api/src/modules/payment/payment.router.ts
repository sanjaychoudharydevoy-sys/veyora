import { Router } from "express";
import { paymentController } from "./controllers/payment.controller";
import { optionalAuth, requireAuth, requireRole, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate-request";
import { paymentRateLimiter } from "../../middleware/rate-limiter";
import {
  initiatePaymentSchema,
  verifyPaymentSchema,
  retryPaymentSchema,
  refundPaymentSchema,
  razorpayWebhookHeaderSchema,
} from "@veyora/validators";

const router = Router();

// ==========================================
// STOREFRONT & CUSTOMER PAYMENT ENDPOINTS
// ==========================================

router.post(
  "/payments/initiate",
  paymentRateLimiter,
  optionalAuth,
  validate({ body: initiatePaymentSchema }),
  paymentController.initiatePayment.bind(paymentController)
);

router.post(
  "/payments/verify",
  paymentRateLimiter,
  optionalAuth,
  validate({ body: verifyPaymentSchema }),
  paymentController.verifyPayment.bind(paymentController)
);

router.post(
  "/payments/retry",
  paymentRateLimiter,
  optionalAuth,
  validate({ body: retryPaymentSchema }),
  paymentController.retryPayment.bind(paymentController)
);

router.get(
  "/payments/status/:orderId",
  optionalAuth,
  paymentController.getPaymentStatus.bind(paymentController)
);

// ==========================================
// PAYMENT WEBHOOKS (IDEMPOTENT & SIGNED)
// ==========================================

router.post(
  "/payments/webhook/razorpay",
  validate({ headers: razorpayWebhookHeaderSchema }),
  paymentController.handleRazorpayWebhook.bind(paymentController)
);

// ==========================================
// ADMINISTRATOR REFUND & OBSERVABILITY ENDPOINTS
// ==========================================

router.get(
  "/admin/payments/metrics",
  requireAuth,
  requireRole("admin", "superadmin"),
  requirePermission("payments:refund"),
  paymentController.getPaymentMetrics.bind(paymentController)
);

router.get(
  "/admin/payments/:orderId/refund-intents/recoverable",
  requireAuth,
  requireRole("admin", "superadmin"),
  requirePermission("payments:refund"),
  paymentController.getRecoverableRefundIntents.bind(paymentController)
);

router.post(
  "/admin/payments/:orderId/reconcile",
  requireAuth,
  requireRole("admin", "superadmin"),
  requirePermission("payments:refund"),
  paymentController.reconcileOrderPayment.bind(paymentController)
);

router.post(
  "/admin/payments/:orderId/refund",
  requireAuth,
  requireRole("admin", "superadmin"),
  requirePermission("payments:refund"),
  validate({ body: refundPaymentSchema }),
  paymentController.adminRefundPayment.bind(paymentController)
);

export const paymentRouter = router;
