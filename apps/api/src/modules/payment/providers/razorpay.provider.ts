import crypto from "node:crypto";
import Razorpay from "razorpay";
import {
  IPaymentProvider,
  CreateGatewayOrderParams,
  GatewayOrderResult,
  VerifySignatureParams,
  CreateRefundParams,
  GatewayRefundResult,
} from "./payment-provider.interface";
import { ApiPaymentCode } from "@veyora/types";
import { env } from "../../../config/env";
import { AppError, logger } from "@veyora/utils";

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
      const order = await this.razorpayClient.orders.create({
        amount: params.amountSubunits,
        currency: params.currency,
        receipt: params.receipt,
        notes: params.notes,
      });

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
              ) => Promise<{ data: any }>;
            };
          };
        }
      ).api;

      let refund: any;
      if (sdkApi?.rq && typeof sdkApi.rq.post === "function" && params.idempotencyKey) {
        // Razorpay SDK's `payments.refund` drops custom headers in `api.js` (`allowedHeaders`).
        // Use the SDK's underlying axios adapter directly to send `X-Refund-Idempotency` as an HTTP header.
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
        refund = await this.razorpayClient.payments.refund(params.paymentId, requestBody);
      }

      if (!refund?.id || refund.status === "failed") {
        throw new Error(
          `Razorpay refund returned invalid or failed status: ${refund?.status || "unknown"}`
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
