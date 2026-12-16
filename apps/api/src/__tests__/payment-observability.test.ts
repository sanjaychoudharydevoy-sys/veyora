import { describe, it, expect, vi, beforeEach } from "vitest";
import { logger } from "../config/logger";
import {
  paymentAuditService,
  redactAuditMeta,
} from "../modules/payment/services/payment-audit.service";
import { paymentController } from "../modules/payment/controllers/payment.controller";
import { PaymentAttempt } from "../modules/payment/models/payment-attempt.model";
import { WebhookEvent } from "../modules/payment/models/webhook-event.model";

describe("RZP-014 — Payment Observability & Operational Alerts", () => {
  beforeEach(() => {
    paymentAuditService.resetMetrics();
    vi.restoreAllMocks();
  });

  it("redacts secrets, signatures, and PII from structured audit metadata", () => {
    const sanitized = redactAuditMeta({
      orderId: "ord-1",
      paymentId: "pay-1",
      razorpay_signature: "sig_secret_123",
      keySecret: "rzp_live_secret",
      customerEmail: "alice@example.com",
      nested: {
        token: "tok_123",
        gatewayOrderId: "order_abc",
      },
    });

    expect(sanitized.orderId).toBe("ord-1");
    expect(sanitized.paymentId).toBe("pay-1");
    expect(sanitized.razorpay_signature).toBe("[REDACTED]");
    expect(sanitized.keySecret).toBe("[REDACTED]");
    expect(sanitized.customerEmail).toBe("[REDACTED]");
    expect(sanitized.nested).toEqual({
      token: "[REDACTED]",
      gatewayOrderId: "order_abc",
    });
  });

  it("tracks payment, webhook, provider latency, and reconciliation metrics accurately", () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => logger);
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);

    paymentAuditService.recordOrderCreation(true, { orderId: "ord-1", paymentId: "pay-1" });
    paymentAuditService.recordVerification(true, { orderId: "ord-1", paymentId: "pay-1" });
    paymentAuditService.recordPaymentOutcome("captured", { orderId: "ord-1", paymentId: "pay-1" });
    paymentAuditService.recordWebhookSignatureFailure({ eventId: "evt-bad" });
    paymentAuditService.recordWebhookDuplicate({ eventId: "evt-dup" });
    paymentAuditService.recordWebhookProcessed(120, { eventId: "evt-ok" });
    paymentAuditService.recordProviderCall("payments.fetch", 100, true);
    paymentAuditService.recordProviderCall("payments.fetch", 200, false, "PROVIDER_TIMEOUT", true);
    paymentAuditService.recordReconciliationOutcome("duplicate_capture_detected", {
      orderId: "ord-2",
    });

    const snapshot = paymentAuditService.getMetricsSnapshot();
    expect(snapshot.orderCreationSuccess).toBe(1);
    expect(snapshot.verificationSuccess).toBe(1);
    expect(snapshot.paymentsCaptured).toBe(1);
    expect(snapshot.webhookSignatureFailures).toBe(1);
    expect(snapshot.webhookDuplicates).toBe(1);
    expect(snapshot.webhookProcessed).toBe(1);
    expect(snapshot.avgWebhookLatencyMs).toBe(120);
    expect(snapshot.providerRequests).toBe(2);
    expect(snapshot.providerTimeouts).toBe(1);
    expect(snapshot.providerErrors).toBe(1);
    expect(snapshot.avgProviderLatencyMs).toBe(150);
    expect(snapshot.duplicateCapturesDetected).toBe(1);

    expect(infoSpy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ alert: true, alertType: "WEBHOOK_SIGNATURE_FAILURE" }),
      expect.any(String)
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ alert: true, alertType: "DUPLICATE_CAPTURE_DETECTED" }),
      expect.any(String)
    );
  });

  it("returns payment metrics and backlog counts from getPaymentMetrics", async () => {
    vi.spyOn(PaymentAttempt, "countDocuments").mockResolvedValue(3 as never);
    vi.spyOn(WebhookEvent, "countDocuments")
      .mockResolvedValueOnce(2 as never)
      .mockResolvedValueOnce(1 as never);

    paymentAuditService.recordVerification(true, { orderId: "ord-1" });

    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
    const res = { status: statusMock } as never;
    const next = vi.fn();

    await paymentController.getPaymentMetrics({} as never, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(statusMock).toHaveBeenCalledWith(200);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          metrics: expect.objectContaining({ verificationSuccess: 1 }),
          backlog: {
            unknownAttempts: 3,
            failedWebhooks: 2,
            processingWebhooks: 1,
          },
        }),
      })
    );
  });
});
