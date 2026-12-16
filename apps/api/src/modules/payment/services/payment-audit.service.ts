import { logger } from "../../../config/logger";

export interface PaymentAuditContext {
  orderId?: string;
  paymentId?: string;
  attemptId?: string;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  eventId?: string;
  refundId?: string;
  provider?: string;
  operation?: string;
  durationMs?: number;
  status?: string;
  errorCode?: string;
  eventType?: string;
  [key: string]: unknown;
}

export type PaymentAlertType =
  | "DUPLICATE_CAPTURE_DETECTED"
  | "WEBHOOK_SIGNATURE_FAILURE"
  | "WEBHOOK_PROCESSING_FAILED"
  | "RECONCILIATION_BACKLOG_HIGH"
  | "REFUND_PROCESSING_FAILED"
  | "PROVIDER_TIMEOUT_OR_UNAVAILABLE"
  | "PAYMENT_STATUS_UNKNOWN"
  | "PAYMENT_FAILURE_ALERT";

const SENSITIVE_KEYS = new Set([
  "secret",
  "keysecret",
  "webhooksecret",
  "signature",
  "razorpay_signature",
  "token",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "password",
  "email",
  "customeremail",
  "phone",
  "contact",
  "cvv",
  "card",
]);

export function redactAuditMeta<T extends Record<string, unknown>>(
  meta: T
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      sanitized[key] = "[REDACTED]";
    } else if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      sanitized[key] = redactAuditMeta(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export interface PaymentMetricsSnapshot {
  orderCreationSuccess: number;
  orderCreationFailure: number;
  verificationSuccess: number;
  verificationFailure: number;
  paymentsCaptured: number;
  paymentsFailed: number;
  paymentsUnknown: number;
  webhookSignatureFailures: number;
  webhookDuplicates: number;
  webhookProcessed: number;
  webhookFailed: number;
  refundSuccess: number;
  refundFailure: number;
  reconciliationRuns: number;
  reconciliationRecovered: number;
  duplicateCapturesDetected: number;
  providerRequests: number;
  providerTimeouts: number;
  providerErrors: number;
  avgProviderLatencyMs: number;
  avgWebhookLatencyMs: number;
}

class PaymentAuditService {
  private counters = {
    orderCreationSuccess: 0,
    orderCreationFailure: 0,
    verificationSuccess: 0,
    verificationFailure: 0,
    paymentsCaptured: 0,
    paymentsFailed: 0,
    paymentsUnknown: 0,
    webhookSignatureFailures: 0,
    webhookDuplicates: 0,
    webhookProcessed: 0,
    webhookFailed: 0,
    refundSuccess: 0,
    refundFailure: 0,
    reconciliationRuns: 0,
    reconciliationRecovered: 0,
    duplicateCapturesDetected: 0,
    providerRequests: 0,
    providerTimeouts: 0,
    providerErrors: 0,
    providerLatencyTotalMs: 0,
    providerLatencyCount: 0,
    webhookLatencyTotalMs: 0,
    webhookLatencyCount: 0,
  };

  public recordOrderCreation(success: boolean, ctx: PaymentAuditContext): void {
    if (success) {
      this.counters.orderCreationSuccess += 1;
      logger.info(
        redactAuditMeta({ tag: "PAYMENT_ORDER_CREATED", ...ctx }),
        "Payment order created"
      );
    } else {
      this.counters.orderCreationFailure += 1;
      logger.warn(
        redactAuditMeta({ tag: "PAYMENT_ORDER_FAILED", ...ctx }),
        "Payment order creation failed"
      );
    }
  }

  public recordVerification(success: boolean, ctx: PaymentAuditContext): void {
    if (success) {
      this.counters.verificationSuccess += 1;
      logger.info(
        redactAuditMeta({ tag: "PAYMENT_VERIFIED", ...ctx }),
        "Payment verification succeeded"
      );
    } else {
      this.counters.verificationFailure += 1;
      logger.warn(
        redactAuditMeta({ tag: "PAYMENT_VERIFICATION_FAILED", ...ctx }),
        "Payment verification failed"
      );
    }
  }

  public recordPaymentOutcome(
    outcome: "captured" | "failed" | "unknown",
    ctx: PaymentAuditContext
  ): void {
    if (outcome === "captured") {
      this.counters.paymentsCaptured += 1;
      logger.info(redactAuditMeta({ tag: "PAYMENT_CAPTURED", ...ctx }), "Payment captured");
    } else if (outcome === "failed") {
      this.counters.paymentsFailed += 1;
      this.emitAlert("PAYMENT_FAILURE_ALERT", "Payment entered failed state", ctx, "warn");
    } else {
      this.counters.paymentsUnknown += 1;
      this.emitAlert(
        "PAYMENT_STATUS_UNKNOWN",
        "Payment status requires reconciliation",
        ctx,
        "warn"
      );
    }
  }

  public recordWebhookSignatureFailure(ctx: PaymentAuditContext): void {
    this.counters.webhookSignatureFailures += 1;
    this.emitAlert(
      "WEBHOOK_SIGNATURE_FAILURE",
      "Webhook signature verification failed",
      ctx,
      "warn"
    );
  }

  public recordWebhookDuplicate(ctx: PaymentAuditContext): void {
    this.counters.webhookDuplicates += 1;
    logger.info(redactAuditMeta({ tag: "WEBHOOK_DUPLICATE", ...ctx }), "Duplicate webhook ignored");
  }

  public recordWebhookProcessed(durationMs: number, ctx: PaymentAuditContext): void {
    this.counters.webhookProcessed += 1;
    this.counters.webhookLatencyTotalMs += Math.max(0, durationMs);
    this.counters.webhookLatencyCount += 1;
    logger.info(
      redactAuditMeta({ tag: "WEBHOOK_PROCESSED", durationMs, ...ctx }),
      "Webhook event processed"
    );
  }

  public recordWebhookFailed(ctx: PaymentAuditContext): void {
    this.counters.webhookFailed += 1;
    this.emitAlert("WEBHOOK_PROCESSING_FAILED", "Webhook event processing failed", ctx, "error");
  }

  public recordRefund(success: boolean, ctx: PaymentAuditContext): void {
    if (success) {
      this.counters.refundSuccess += 1;
      logger.info(redactAuditMeta({ tag: "PAYMENT_REFUND_RECORDED", ...ctx }), "Refund recorded");
    } else {
      this.counters.refundFailure += 1;
      this.emitAlert("REFUND_PROCESSING_FAILED", "Refund processing failed", ctx, "error");
    }
  }

  public recordProviderCall(
    operation: string,
    durationMs: number,
    success: boolean,
    errorCode?: string,
    isTimeout = false
  ): void {
    this.counters.providerRequests += 1;
    this.counters.providerLatencyTotalMs += Math.max(0, durationMs);
    this.counters.providerLatencyCount += 1;

    if (!success) {
      this.counters.providerErrors += 1;
      if (isTimeout) {
        this.counters.providerTimeouts += 1;
      }
      this.emitAlert(
        "PROVIDER_TIMEOUT_OR_UNAVAILABLE",
        `Payment provider ${operation} failed`,
        { provider: "razorpay", operation, durationMs, errorCode, isTimeout },
        isTimeout ? "error" : "warn"
      );
    } else {
      logger.debug(
        redactAuditMeta({
          tag: "PAYMENT_PROVIDER_CALL",
          provider: "razorpay",
          operation,
          durationMs,
        }),
        "Payment provider call completed"
      );
    }
  }

  public recordReconciliationOutcome(
    outcome: "captured" | "failed" | "duplicate_capture_detected" | "still_pending" | "no_action",
    ctx: PaymentAuditContext
  ): void {
    this.counters.reconciliationRuns += 1;
    if (outcome === "captured" || outcome === "failed") {
      this.counters.reconciliationRecovered += 1;
      logger.info(
        redactAuditMeta({ tag: "PAYMENT_RECONCILED", outcome, ...ctx }),
        "Payment reconciled from provider state"
      );
    } else if (outcome === "duplicate_capture_detected") {
      this.counters.duplicateCapturesDetected += 1;
      this.emitAlert(
        "DUPLICATE_CAPTURE_DETECTED",
        "Duplicate successful captures detected during reconciliation",
        { outcome, ...ctx },
        "error"
      );
    }
  }

  public emitAlert(
    alertType: PaymentAlertType,
    message: string,
    ctx: PaymentAuditContext,
    severity: "warn" | "error" = "error"
  ): void {
    const payload = redactAuditMeta({
      alert: true,
      alertType,
      severity,
      ...ctx,
    });
    if (severity === "error") {
      logger.error(payload, message);
    } else {
      logger.warn(payload, message);
    }
  }

  public getMetricsSnapshot(): PaymentMetricsSnapshot {
    const avgProviderLatencyMs =
      this.counters.providerLatencyCount > 0
        ? Math.round(this.counters.providerLatencyTotalMs / this.counters.providerLatencyCount)
        : 0;
    const avgWebhookLatencyMs =
      this.counters.webhookLatencyCount > 0
        ? Math.round(this.counters.webhookLatencyTotalMs / this.counters.webhookLatencyCount)
        : 0;

    return {
      orderCreationSuccess: this.counters.orderCreationSuccess,
      orderCreationFailure: this.counters.orderCreationFailure,
      verificationSuccess: this.counters.verificationSuccess,
      verificationFailure: this.counters.verificationFailure,
      paymentsCaptured: this.counters.paymentsCaptured,
      paymentsFailed: this.counters.paymentsFailed,
      paymentsUnknown: this.counters.paymentsUnknown,
      webhookSignatureFailures: this.counters.webhookSignatureFailures,
      webhookDuplicates: this.counters.webhookDuplicates,
      webhookProcessed: this.counters.webhookProcessed,
      webhookFailed: this.counters.webhookFailed,
      refundSuccess: this.counters.refundSuccess,
      refundFailure: this.counters.refundFailure,
      reconciliationRuns: this.counters.reconciliationRuns,
      reconciliationRecovered: this.counters.reconciliationRecovered,
      duplicateCapturesDetected: this.counters.duplicateCapturesDetected,
      providerRequests: this.counters.providerRequests,
      providerTimeouts: this.counters.providerTimeouts,
      providerErrors: this.counters.providerErrors,
      avgProviderLatencyMs,
      avgWebhookLatencyMs,
    };
  }

  public resetMetrics(): void {
    for (const key of Object.keys(this.counters) as Array<keyof typeof this.counters>) {
      this.counters[key] = 0;
    }
  }
}

export const paymentAuditService = new PaymentAuditService();
