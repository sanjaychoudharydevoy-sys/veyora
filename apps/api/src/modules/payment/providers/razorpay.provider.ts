import crypto from "node:crypto";
import Razorpay from "razorpay";
import {
  IPaymentProvider,
  CreateGatewayOrderParams,
  GatewayOrderResult,
  GatewayPaymentResult,
  GatewayPaymentStatus,
  CapturePaymentParams,
  VerifySignatureParams,
  CreateRefundParams,
  GatewayRefundResult,
} from "./payment-provider.interface";

interface RazorpayRawPayment {
  id: string;
  order_id?: string | null;
  amount?: number | string;
  currency?: string;
  status?: string;
  captured?: boolean;
  amount_refunded?: number | string;
  method?: string;
  error_code?: string | null;
  error_description?: string | null;
  error_reason?: string | null;
  created_at?: number;
}

interface RazorpayRawRefund {
  id: string;
  payment_id?: string;
  amount?: number | string;
  status?: string;
  receipt?: string | null;
  notes?: Record<string, string | number>;
}
import { ApiPaymentCode } from "@veyora/types";
import { env } from "../../../config/env";
import { AppError, logger } from "@veyora/utils";
import {
  classifyProviderError,
  retryIdempotentProviderRead,
  withProviderTimeout,
} from "../services/payment-error-classifier";
import { paymentAuditService } from "../services/payment-audit.service";

export class RazorpayPaymentProvider implements IPaymentProvider {
  public readonly providerName = "razorpay";
  public readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private razorpayClient: Razorpay | null = null;

  constructor(
    keyId: string = env.RAZORPAY_KEY_ID,
    keySecret: string = env.RAZORPAY_KEY_SECRET,
    webhookSecret: string = env.RAZORPAY_WEBHOOK_SECRET
  ) {
    this.keyId = keyId;
    this.keySecret = keySecret;
    this.webhookSecret = webhookSecret;

    try {
      const hasValidConfig = Boolean(this.keyId && this.keySecret && this.webhookSecret);
      if (hasValidConfig) {
        this.razorpayClient = new Razorpay({
          key_id: this.keyId,
          key_secret: this.keySecret,
        });
      }
    } catch (err) {
      logger.error("RAZORPAY", "Could not initialize Razorpay SDK instance.", {
        errorMessage: err instanceof Error ? err.message : "Unknown initialization error",
      });
    }
  }

  private extractGatewayErrorContext(err: unknown): Record<string, unknown> {
    if (err instanceof Error) {
      const anyErr = err as Error & {
        statusCode?: number;
        code?: string;
        error?: { code?: string; description?: string; reason?: string };
      };
      return {
        errorName: anyErr.name,
        errorMessage: anyErr.message,
        gatewayStatusCode: anyErr.statusCode,
        gatewayErrorCode: anyErr.error?.code || anyErr.code,
        gatewayErrorDescription: anyErr.error?.description,
        gatewayErrorReason: anyErr.error?.reason,
      };
    }

    if (typeof err === "object" && err !== null) {
      const obj = err as {
        statusCode?: number;
        code?: string;
        message?: string;
        error?: { code?: string; description?: string; reason?: string };
      };
      return {
        errorMessage: obj.message || "Non-Error gateway exception",
        gatewayStatusCode: obj.statusCode,
        gatewayErrorCode: obj.error?.code || obj.code,
        gatewayErrorDescription: obj.error?.description,
        gatewayErrorReason: obj.error?.reason,
      };
    }

    return { errorMessage: "Unknown gateway error" };
  }

  private normalizeGatewayPaymentStatus(status?: string): GatewayPaymentStatus {
    switch (status) {
      case "created":
      case "authorized":
      case "captured":
      case "refunded":
      case "failed":
        return status;
      default:
        return "unknown";
    }
  }

  private mapRawPayment(raw: RazorpayRawPayment): GatewayPaymentResult {
    const normalizedStatus = this.normalizeGatewayPaymentStatus(raw.status);
    return {
      gatewayPaymentId: raw.id,
      gatewayOrderId: raw.order_id || "",
      amountSubunits: Number(raw.amount ?? 0),
      currency: (raw.currency || "INR").toUpperCase(),
      status: normalizedStatus,
      captured: Boolean(raw.captured) || normalizedStatus === "captured",
      amountRefundedSubunits: Number(raw.amount_refunded ?? 0),
      method: raw.method,
      errorCode: raw.error_code ?? null,
      errorDescription: raw.error_description ?? null,
      errorReason: raw.error_reason ?? null,
      createdAt: raw.created_at,
    };
  }

  private async trackProviderOp<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    try {
      const result = await fn();
      paymentAuditService.recordProviderCall(operation, Date.now() - startedAt, true);
      return result;
    } catch (err) {
      const classified = classifyProviderError(err);
      paymentAuditService.recordProviderCall(
        operation,
        Date.now() - startedAt,
        false,
        classified.category,
        classified.category === "PROVIDER_TIMEOUT"
      );
      throw err;
    }
  }

  public async fetchPayment(paymentId: string): Promise<GatewayPaymentResult> {
    if (!this.razorpayClient) {
      throw new AppError({
        message: "Payment gateway is unavailable for payment lookup.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
      });
    }

    try {
      const payment = await this.trackProviderOp("payments.fetch", () =>
        retryIdempotentProviderRead(() =>
          withProviderTimeout(
            this.razorpayClient!.payments.fetch(
              paymentId
            ) as unknown as Promise<RazorpayRawPayment>,
            15_000,
            "Razorpay payments.fetch"
          )
        )
      );
      if (!payment?.id) {
        throw new Error("Razorpay returned an invalid payment payload without id");
      }
      return this.mapRawPayment(payment);
    } catch (err) {
      const classified = classifyProviderError(err);
      logger.error("RAZORPAY", "Failed fetching payment from Razorpay.", {
        paymentId,
        category: classified.category,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to verify payment status with gateway. Please try again.",
        statusCode: classified.httpStatus,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
        cause: err,
      });
    }
  }

  public async fetchOrderPayments(gatewayOrderId: string): Promise<GatewayPaymentResult[]> {
    if (!this.razorpayClient) {
      throw new AppError({
        message: "Payment gateway is unavailable for order payment lookup.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
      });
    }

    try {
      const res = await retryIdempotentProviderRead(() =>
        withProviderTimeout(
          this.razorpayClient!.orders.fetchPayments(gatewayOrderId) as unknown as Promise<{
            items?: RazorpayRawPayment[];
          }>,
          15_000,
          "Razorpay orders.fetchPayments"
        )
      );
      return (res?.items || []).filter((p) => Boolean(p?.id)).map((p) => this.mapRawPayment(p));
    } catch (err) {
      const classified = classifyProviderError(err);
      logger.error("RAZORPAY", "Failed fetching order payments from Razorpay.", {
        gatewayOrderId,
        category: classified.category,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to fetch order payment attempts from gateway.",
        statusCode: classified.httpStatus,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
        cause: err,
      });
    }
  }

  public async capturePayment(params: CapturePaymentParams): Promise<GatewayPaymentResult> {
    if (!this.razorpayClient) {
      throw new AppError({
        message: "Payment gateway is unavailable for payment capture.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
      });
    }

    try {
      const captured = await this.trackProviderOp(
        "payments.capture",
        () =>
          this.razorpayClient!.payments.capture(
            params.paymentId,
            params.amountSubunits,
            params.currency
          ) as unknown as Promise<RazorpayRawPayment>
      );
      if (!captured?.id) {
        throw new Error("Razorpay returned an invalid capture payload without id");
      }
      return this.mapRawPayment(captured);
    } catch (err) {
      logger.error("RAZORPAY", "Failed capturing payment with Razorpay.", {
        paymentId: params.paymentId,
        amountSubunits: params.amountSubunits,
        currency: params.currency,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to capture payment with gateway. Please try again.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_VERIFICATION_FAILED,
        cause: err,
      });
    }
  }

  public async createPaymentOrder(params: CreateGatewayOrderParams): Promise<GatewayOrderResult> {
    if (!this.razorpayClient) {
      logger.error("RAZORPAY", "Razorpay client is not initialized for order creation.", {
        receipt: params.receipt,
      });
      throw new AppError({
        message: "Payment gateway is unavailable. Please try again later.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED,
      });
    }

    try {
      const order = await withProviderTimeout(
        this.razorpayClient.orders.create({
          amount: params.amountSubunits,
          currency: params.currency,
          receipt: params.receipt,
          notes: params.notes,
        }),
        15_000,
        "Razorpay orders.create"
      );

      if (!order?.id) {
        throw new Error("Razorpay returned an invalid order payload without id");
      }

      return {
        gatewayOrderId: order.id,
        amountSubunits: Number(order.amount),
        currency: order.currency,
        receipt: order.receipt || params.receipt,
      };
    } catch (err) {
      logger.error("RAZORPAY", "Razorpay API error creating payment order.", {
        receipt: params.receipt,
        amountSubunits: params.amountSubunits,
        currency: params.currency,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to create payment order with gateway. Please try again.",
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED,
        cause: err,
      });
    }
  }

  /**
   * Server-Side Signature Verification
   * Computes HMAC-SHA256 of orderId + "|" + paymentId and checks against signature
   * using timing-safe comparison to protect against timing attacks.
   */
  public verifyPaymentSignature(params: VerifySignatureParams): boolean {
    const { orderId, paymentId, signature } = params;
    if (!orderId || !paymentId || !signature) {
      return false;
    }

    try {
      const body = `${orderId}|${paymentId}`;
      const expectedSignature = crypto
        .createHmac("sha256", this.keySecret)
        .update(body)
        .digest("hex");

      const expectedBuffer = Buffer.from(expectedSignature, "utf8");
      const actualBuffer = Buffer.from(signature, "utf8");

      if (expectedBuffer.length !== actualBuffer.length) {
        return false;
      }

      return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
    } catch {
      return false;
    }
  }

  /**
   * Webhook Signature Validation
   * Validates raw body HMAC-SHA256 using the webhook secret.
   */
  public verifyWebhookSignature(rawBody: string, signature: string): boolean {
    if (!rawBody || !signature) {
      return false;
    }

    try {
      const expectedSignature = crypto
        .createHmac("sha256", this.webhookSecret)
        .update(rawBody)
        .digest("hex");

      const expectedBuffer = Buffer.from(expectedSignature, "utf8");
      const actualBuffer = Buffer.from(signature, "utf8");

      if (expectedBuffer.length !== actualBuffer.length) {
        return false;
      }

      return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
    } catch {
      return false;
    }
  }

  public async initiateRefund(params: CreateRefundParams): Promise<GatewayRefundResult> {
    if (!this.razorpayClient) {
      logger.error("RAZORPAY", "Razorpay client is not initialized for refund initiation.", {
        paymentId: params.paymentId,
      });
      throw new AppError({
        message: "Payment gateway is unavailable for refund processing.",
        statusCode: 502,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
      });
    }

    try {
      const requestBody: Record<string, unknown> = {
        amount: params.amountSubunits,
        notes: params.notes,
        ...(params.receipt ? { receipt: params.receipt } : {}),
      };

      const sdkApi = (
        this.razorpayClient as unknown as {
          api?: {
            rq?: {
              post: (
                url: string,
                data: Record<string, unknown>,
                config?: { headers?: Record<string, string> }
              ) => Promise<{ data: RazorpayRawRefund }>;
            };
          };
        }
      ).api;

      let refund: RazorpayRawRefund | undefined;
      if (params.idempotencyKey) {
        if (sdkApi?.rq && typeof sdkApi.rq.post === "function") {
          // Razorpay SDK's `payments.refund` drops custom headers in `api.js` (`allowedHeaders`).
          const response = await sdkApi.rq.post(
            `/v1/payments/${params.paymentId}/refund`,
            requestBody,
            {
              headers: {
                "X-Refund-Idempotency": params.idempotencyKey,
              },
            }
          );
          refund = response?.data;
        } else {
          // Fallback to direct authenticated Razorpay REST call so idempotency header is never dropped.
          const authToken = Buffer.from(`${this.keyId}:${this.keySecret}`).toString("base64");
          const httpRes = await fetch(
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refund`,
            {
              method: "POST",
              headers: {
                Authorization: `Basic ${authToken}`,
                "Content-Type": "application/json",
                "X-Refund-Idempotency": params.idempotencyKey,
              },
              body: JSON.stringify(requestBody),
              signal: AbortSignal.timeout(15_000),
            }
          );
          const payload = (await httpRes.json()) as RazorpayRawRefund & {
            error?: { code?: string; description?: string; reason?: string };
          };
          if (!httpRes.ok) {
            throw Object.assign(new Error(payload.error?.description || "Razorpay refund failed"), {
              statusCode: httpRes.status,
              error: payload.error,
            });
          }
          refund = payload;
        }
      } else {
        refund = (await this.razorpayClient.payments.refund(
          params.paymentId,
          requestBody
        )) as unknown as RazorpayRawRefund;
      }

      if (!refund?.id) {
        throw new Error(
          `Razorpay refund returned invalid payload without id (status: ${refund?.status || "unknown"})`
        );
      }

      return {
        gatewayRefundId: refund.id,
        paymentId: params.paymentId,
        amountSubunits: Number(refund.amount ?? params.amountSubunits ?? 0),
        status: refund.status || "pending",
      };
    } catch (err) {
      logger.error("RAZORPAY", "Razorpay API error processing refund.", {
        paymentId: params.paymentId,
        amountSubunits: params.amountSubunits,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to process refund with payment gateway. Please try again.",
        statusCode: 502,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
        cause: err,
      });
    }
  }

  public async fetchRefund(paymentId: string, refundId: string): Promise<GatewayRefundResult> {
    if (!this.razorpayClient) {
      throw new AppError({
        message: "Payment gateway is unavailable for refund lookup.",
        statusCode: 502,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
      });
    }
    try {
      const refund = (await this.razorpayClient.payments.fetchRefund(
        paymentId,
        refundId
      )) as unknown as RazorpayRawRefund;
      if (!refund?.id) {
        throw new Error("Razorpay returned an invalid refund payload without id");
      }
      return {
        gatewayRefundId: refund.id,
        paymentId,
        amountSubunits: Number(refund.amount ?? 0),
        status: refund.status || "pending",
        receipt: refund.receipt ?? null,
        notes: refund.notes,
      };
    } catch (err) {
      logger.warn("RAZORPAY", "Failed fetching single refund from Razorpay.", {
        paymentId,
        refundId,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to fetch refund details from payment gateway.",
        statusCode: 503,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
        cause: err,
      });
    }
  }

  public async fetchRefunds(paymentId: string): Promise<GatewayRefundResult[]> {
    if (!this.razorpayClient) {
      throw new AppError({
        message: "Payment gateway is unavailable for refund reconciliation.",
        statusCode: 502,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
      });
    }
    try {
      const res = await this.razorpayClient.payments.fetchMultipleRefund(paymentId, {
        count: 50,
      });
      return (res?.items || []).map((refund) => ({
        gatewayRefundId: refund.id,
        paymentId,
        amountSubunits: Number(refund.amount ?? 0),
        status: refund.status || "pending",
        receipt: refund.receipt ?? null,
        notes: refund.notes as Record<string, string | number> | undefined,
      }));
    } catch (err) {
      logger.warn("RAZORPAY", "Failed fetching refunds from Razorpay for reconciliation.", {
        paymentId,
        ...this.extractGatewayErrorContext(err),
      });
      throw new AppError({
        message: "Unable to fetch refunds from payment gateway for reconciliation.",
        statusCode: 503,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
        cause: err,
      });
    }
  }
}
