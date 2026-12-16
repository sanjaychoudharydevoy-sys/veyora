import { Request, Response, NextFunction } from "express";
import { paymentService } from "../services/payment.service";
import { paymentReconciliationService } from "../services/payment-reconciliation.service";
import { paymentAuditService } from "../services/payment-audit.service";
import { PaymentAttempt } from "../models/payment-attempt.model";
import { WebhookEvent } from "../models/webhook-event.model";
import { ApiPaymentCode } from "@veyora/types";
import { BadRequestError, ConflictError } from "@veyora/utils";
import { refundIdempotencyKeySchema } from "@veyora/validators";
import { sendSuccess } from "../../../utils/response";

export class PaymentController {
  public async initiatePayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId, provider, currency } = req.body;
      const rawIdempotencyKey = req.headers["x-idempotency-key"];
      const idempotencyKey =
        typeof rawIdempotencyKey === "string" && rawIdempotencyKey.trim().length > 0
          ? rawIdempotencyKey.trim()
          : undefined;
      const initDto = await paymentService.initiatePayment(
        orderId,
        req.user?.id,
        req.guestId,
        provider,
        currency,
        idempotencyKey
      );

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_ORDER_CREATED,
        message: "Payment order initiated successfully.",
        data: initDto,
      });
    } catch (error) {
      next(error);
    }
  }

  public async verifyPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await paymentService.verifyPayment(req.user?.id, req.guestId, req.body);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_VERIFIED,
        message: "Payment verified successfully.",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  public async retryPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.body;
      const initDto = await paymentService.retryPayment(orderId, req.user?.id, req.guestId);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_RETRY_INITIATED,
        message: "Payment retry initiated successfully.",
        data: initDto,
      });
    } catch (error) {
      next(error);
    }
  }

  public async getPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      const details = await paymentService.getPaymentDetails(
        orderId!,
        req.user?.id,
        req.guestId,
        req.user?.role === "admin" || req.user?.role === "superadmin"
      );

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_DETAILS_FETCHED,
        message: "Payment details retrieved successfully.",
        data: details,
      });
    } catch (error) {
      next(error);
    }
  }

  public async handleRazorpayWebhook(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const signature = (req.headers["x-razorpay-signature"] as string) || "";
      const providerEventId =
        (req.headers["x-razorpay-event-id"] as string | undefined)?.trim() || undefined;
      const rawBody = (req as Request & { rawBody?: string }).rawBody;

      if (typeof rawBody !== "string" || rawBody.length === 0) {
        throw new BadRequestError(
          "Missing raw webhook body for signature verification.",
          undefined,
          ApiPaymentCode.PAYMENT_WEBHOOK_SIGNATURE_INVALID
        );
      }

      const result = await paymentService.handleWebhook(
        "razorpay",
        rawBody,
        signature,
        req.body,
        providerEventId
      );

      // Provider-protocol compliant acknowledgement adhering to Razorpay webhook semantics
      res.status(200).json({
        status: "ok",
        success: true,
        code: result.duplicate
          ? ApiPaymentCode.PAYMENT_WEBHOOK_IGNORED
          : ApiPaymentCode.PAYMENT_WEBHOOK_PROCESSED,
        message: result.message,
        ...(result.duplicate ? { duplicate: true } : {}),
      });
    } catch (error) {
      next(error);
    }
  }

  public async adminRefundPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId || req.body.orderId;
      const { amount, reason } = req.body;
      const headerKey = (req.headers["x-idempotency-key"] as string | undefined)?.trim();
      const bodyKey =
        typeof req.body.idempotencyKey === "string" ? req.body.idempotencyKey.trim() : undefined;

      if (headerKey && bodyKey && headerKey !== bodyKey) {
        throw new ConflictError(
          "Conflicting refund idempotency keys provided in header and body.",
          undefined,
          "REFUND_IDEMPOTENCY_CONFLICT"
        );
      }

      const rawIdempotencyKey = headerKey || bodyKey;
      const parsedKey = refundIdempotencyKeySchema.safeParse(rawIdempotencyKey);
      if (!parsedKey.success) {
        throw new BadRequestError(
          "A valid refund idempotency key (minimum 10 characters: letters, numbers, hyphens, underscores) is required.",
          undefined,
          "REFUND_IDEMPOTENCY_KEY_INVALID"
        );
      }

      const adminUser = {
        id: req.user?.id || "admin",
        email: req.user?.email,
      };

      const refundDto = await paymentService.initiateRefund(
        orderId,
        amount,
        reason,
        adminUser,
        parsedKey.data
      );

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.REFUND_PROCESSED,
        message: "Refund processed successfully.",
        data: refundDto,
      });
    } catch (error) {
      next(error);
    }
  }

  public async getRecoverableRefundIntents(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const orderId = String(req.params.orderId || "");
      const result = await paymentService.getRecoverableRefundIntents(orderId);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_DETAILS_FETCHED,
        message: "Recoverable refund intents retrieved successfully.",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  public async reconcileOrderPayment(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const orderId = String(req.params.orderId || "");
      const result = await paymentReconciliationService.reconcilePaymentForOrder(orderId);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_DETAILS_FETCHED,
        message: "Payment reconciliation completed.",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  public async getPaymentMetrics(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const [unknownAttempts, failedWebhooks, processingWebhooks] = await Promise.all([
        PaymentAttempt.countDocuments({ status: { $in: ["unknown", "authorized"] } }),
        WebhookEvent.countDocuments({ status: "failed" }),
        WebhookEvent.countDocuments({ status: "processing" }),
      ]);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiPaymentCode.PAYMENT_DETAILS_FETCHED,
        message: "Payment observability metrics retrieved successfully.",
        data: {
          metrics: paymentAuditService.getMetricsSnapshot(),
          backlog: {
            unknownAttempts,
            failedWebhooks,
            processingWebhooks,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }
}

export const paymentController = new PaymentController();
