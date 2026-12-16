export interface CreateGatewayOrderParams {
  amountSubunits: number; // In paise for INR, cents for USD
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface GatewayOrderResult {
  gatewayOrderId: string;
  amountSubunits: number;
  currency: string;
  receipt: string;
}

export interface VerifySignatureParams {
  orderId: string;
  paymentId: string;
  signature: string;
}

export type GatewayPaymentStatus =
  "created" | "authorized" | "captured" | "refunded" | "failed" | "unknown";

export interface GatewayPaymentResult {
  gatewayPaymentId: string;
  gatewayOrderId: string;
  amountSubunits: number;
  currency: string;
  status: GatewayPaymentStatus;
  captured: boolean;
  amountRefundedSubunits: number;
  method?: string;
  errorCode?: string | null;
  errorDescription?: string | null;
  errorReason?: string | null;
  createdAt?: number;
}

export interface CapturePaymentParams {
  paymentId: string;
  amountSubunits: number;
  currency: string;
}

export interface CreateRefundParams {
  paymentId: string;
  amountSubunits?: number;
  receipt?: string;
  idempotencyKey?: string;
  notes?: Record<string, string>;
}

export interface GatewayRefundResult {
  gatewayRefundId: string;
  paymentId: string;
  amountSubunits: number;
  status: string;
  receipt?: string | null;
  notes?: Record<string, string | number>;
}

export interface IPaymentProvider {
  readonly providerName: string;
  readonly keyId: string;

  createPaymentOrder(params: CreateGatewayOrderParams): Promise<GatewayOrderResult>;
  verifyPaymentSignature(params: VerifySignatureParams): boolean;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  fetchPayment(paymentId: string): Promise<GatewayPaymentResult>;
  fetchOrderPayments(gatewayOrderId: string): Promise<GatewayPaymentResult[]>;
  capturePayment(params: CapturePaymentParams): Promise<GatewayPaymentResult>;
  initiateRefund(params: CreateRefundParams): Promise<GatewayRefundResult>;
  fetchRefund(paymentId: string, refundId: string): Promise<GatewayRefundResult>;
  fetchRefunds?(paymentId: string): Promise<GatewayRefundResult[]>;
}
