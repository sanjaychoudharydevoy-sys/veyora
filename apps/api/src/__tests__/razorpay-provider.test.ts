import { describe, it, expect, beforeEach, vi } from "vitest";
import crypto from "node:crypto";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockOrdersCreate,
  mockOrdersFetchPayments,
  mockPaymentsFetch,
  mockPaymentsCapture,
  mockPaymentsRefund,
  mockPaymentsFetchRefund,
  mockEnv,
} = vi.hoisted(() => ({
  mockOrdersCreate: vi.fn(),
  mockOrdersFetchPayments: vi.fn(),
  mockPaymentsFetch: vi.fn(),
  mockPaymentsCapture: vi.fn(),
  mockPaymentsRefund: vi.fn(),
  mockPaymentsFetchRefund: vi.fn(),
  mockEnv: {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PAYMENT_PROVIDER: "razorpay",
    RAZORPAY_MODE: "test",
    RAZORPAY_KEY_ID: "rzp_test_key_123",
    RAZORPAY_KEY_SECRET: "rzp_test_secret_123",
    RAZORPAY_WEBHOOK_SECRET: "rzp_webhook_secret_123",
  },
}));

vi.mock("razorpay", () => ({
  default: vi.fn().mockImplementation(() => ({
    orders: {
      create: mockOrdersCreate,
      fetchPayments: mockOrdersFetchPayments,
    },
    payments: {
      fetch: mockPaymentsFetch,
      capture: mockPaymentsCapture,
      refund: mockPaymentsRefund,
      fetchRefund: mockPaymentsFetchRefund,
    },
  })),
}));

vi.mock("../config/env", () => ({
  env: mockEnv,
}));

import { RazorpayPaymentProvider } from "../modules/payment/providers/razorpay.provider";
import { PaymentProviderFactory } from "../modules/payment/providers/payment-provider.factory";

describe("RazorpayPaymentProvider — P0 Security & Gateway Error Guardrails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.NODE_ENV = "test";
    mockEnv.RAZORPAY_MODE = "test";
  });

  it("creates a Razorpay order successfully when gateway responds", async () => {
    mockOrdersCreate.mockResolvedValueOnce({
      id: "order_real_999",
      amount: 250000,
      currency: "INR",
      receipt: "VY-ORD-1001",
    });

    const provider = new RazorpayPaymentProvider();
    const result = await provider.createPaymentOrder({
      amountSubunits: 250000,
      currency: "INR",
      receipt: "VY-ORD-1001",
    });

    expect(result).toEqual({
      gatewayOrderId: "order_real_999",
      amountSubunits: 250000,
      currency: "INR",
      receipt: "VY-ORD-1001",
    });
  });

  it("propagates normalized 502 error on Razorpay order API failure without fake order IDs", async () => {
    mockOrdersCreate.mockRejectedValueOnce({
      statusCode: 500,
      error: { code: "SERVER_ERROR", description: "Gateway failure" },
    });

    const provider = new RazorpayPaymentProvider();
    await expect(
      provider.createPaymentOrder({
        amountSubunits: 100000,
        currency: "INR",
        receipt: "VY-ORD-1002",
      })
    ).rejects.toMatchObject({
      statusCode: 502,
      code: ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED,
    });
  });

  it("propagates normalized 502 error on Razorpay order timeout", async () => {
    mockOrdersCreate.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    const provider = new RazorpayPaymentProvider();
    await expect(
      provider.createPaymentOrder({
        amountSubunits: 100000,
        currency: "INR",
        receipt: "VY-ORD-1003",
      })
    ).rejects.toMatchObject({
      statusCode: 502,
      code: ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED,
    });
  });

  it("processes a Razorpay refund successfully when gateway confirms", async () => {
    mockPaymentsRefund.mockResolvedValueOnce({
      id: "rfnd_real_777",
      amount: 150000,
      status: "processed",
    });

    const provider = new RazorpayPaymentProvider();
    const result = await provider.initiateRefund({
      paymentId: "pay_real_123",
      amountSubunits: 150000,
    });

    expect(result).toEqual({
      gatewayRefundId: "rfnd_real_777",
      paymentId: "pay_real_123",
      amountSubunits: 150000,
      status: "processed",
    });
  });

  it("propagates normalized 502 error on Razorpay refund failure without fake refund IDs", async () => {
    mockPaymentsRefund.mockRejectedValueOnce({
      statusCode: 400,
      error: { code: "BAD_REQUEST_ERROR", description: "Refund failed" },
    });

    const provider = new RazorpayPaymentProvider();
    await expect(
      provider.initiateRefund({
        paymentId: "pay_real_123",
        amountSubunits: 150000,
      })
    ).rejects.toMatchObject({
      statusCode: 502,
      code: ApiPaymentCode.REFUND_CREATION_FAILED,
    });
  });

  it("never generates fake order IDs in development or production when gateway fails", async () => {
    for (const nodeEnv of ["development", "production"] as const) {
      mockEnv.NODE_ENV = nodeEnv;
      mockOrdersCreate.mockRejectedValueOnce(new Error("Gateway unreachable"));

      const provider = new RazorpayPaymentProvider();
      await expect(
        provider.createPaymentOrder({
          amountSubunits: 100000,
          currency: "INR",
          receipt: `VY-ORD-${nodeEnv}`,
        })
      ).rejects.toMatchObject({
        statusCode: 502,
        code: ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED,
      });
    }
    expect(mockOrdersCreate).toHaveBeenCalledTimes(2);
  });

  it("never generates fake refund IDs in development or production when gateway fails", async () => {
    for (const nodeEnv of ["development", "production"] as const) {
      mockEnv.NODE_ENV = nodeEnv;
      mockPaymentsRefund.mockRejectedValueOnce(new Error("Gateway unreachable"));

      const provider = new RazorpayPaymentProvider();
      await expect(
        provider.initiateRefund({
          paymentId: "pay_123",
          amountSubunits: 50000,
        })
      ).rejects.toMatchObject({
        statusCode: 502,
        code: ApiPaymentCode.REFUND_CREATION_FAILED,
      });
    }
    expect(mockPaymentsRefund).toHaveBeenCalledTimes(2);
  });

  it("rejects dev_simulated_ signature in all environments", () => {
    for (const nodeEnv of ["development", "test", "production"] as const) {
      mockEnv.NODE_ENV = nodeEnv;
      const provider = new RazorpayPaymentProvider();
      const isValid = provider.verifyPaymentSignature({
        orderId: "order_123",
        paymentId: "pay_456",
        signature: "dev_simulated_order_123_pay_456",
      });

      expect(isValid).toBe(false);
    }
  });

  it("verifies valid HMAC signature in production", () => {
    mockEnv.NODE_ENV = "production";
    const provider = new RazorpayPaymentProvider();
    const signature = crypto
      .createHmac("sha256", mockEnv.RAZORPAY_KEY_SECRET)
      .update("order_123|pay_456")
      .digest("hex");

    expect(
      provider.verifyPaymentSignature({
        orderId: "order_123",
        paymentId: "pay_456",
        signature,
      })
    ).toBe(true);
  });

  it("sends X-Refund-Idempotency as an HTTP header (not in JSON body) and preserves receipt/notes", async () => {
    const provider = new RazorpayPaymentProvider();
    const rqPost = vi.fn().mockResolvedValueOnce({
      data: {
        id: "rfnd_hdr_123",
        amount: 50000,
        status: "processed",
      },
    });
    const fetchMultipleRefund = vi
      .fn()
      .mockRejectedValueOnce(new Error("Gateway timeout on lookup"));

    (provider as unknown as { razorpayClient: unknown }).razorpayClient = {
      api: { rq: { post: rqPost } },
      payments: {
        refund: mockPaymentsRefund,
        fetchMultipleRefund,
      },
    };

    const res = await provider.initiateRefund({
      paymentId: "pay_hdr_123",
      amountSubunits: 50000,
      receipt: "ref_stable_123",
      idempotencyKey: "rfnd_idem_key_012345",
      notes: { refundId: "ref_stable_123", orderId: "ord_1" },
    });

    expect(res.gatewayRefundId).toBe("rfnd_hdr_123");
    expect(rqPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = rqPost.mock.calls[0]!;
    expect(url).toBe("/v1/payments/pay_hdr_123/refund");
    expect(body).toEqual({
      amount: 50000,
      receipt: "ref_stable_123",
      notes: { refundId: "ref_stable_123", orderId: "ord_1" },
    });
    expect(body).not.toHaveProperty("idempotencyKey");
    expect(body).not.toHaveProperty("X-Refund-Idempotency");
    expect(config).toEqual({
      headers: {
        "X-Refund-Idempotency": "rfnd_idem_key_012345",
      },
    });

    // fetchRefunds must propagate errors instead of returning []
    await expect(provider.fetchRefunds("pay_hdr_123")).rejects.toMatchObject({
      statusCode: 503,
      code: ApiPaymentCode.REFUND_CREATION_FAILED,
    });
  });

  it("fetches and normalizes payment details, order payments, captures, and single refunds", async () => {
    const provider = new RazorpayPaymentProvider();

    mockPaymentsFetch.mockResolvedValueOnce({
      id: "pay_auth_1",
      order_id: "order_rzp_1",
      amount: 199900,
      currency: "inr",
      status: "authorized",
      captured: false,
      amount_refunded: 0,
      method: "upi",
    });

    const fetched = await provider.fetchPayment("pay_auth_1");
    expect(fetched).toMatchObject({
      gatewayPaymentId: "pay_auth_1",
      gatewayOrderId: "order_rzp_1",
      amountSubunits: 199900,
      currency: "INR",
      status: "authorized",
      captured: false,
      amountRefundedSubunits: 0,
      method: "upi",
    });

    mockPaymentsCapture.mockResolvedValueOnce({
      id: "pay_auth_1",
      order_id: "order_rzp_1",
      amount: 199900,
      currency: "INR",
      status: "captured",
      captured: true,
      amount_refunded: 0,
    });

    const captured = await provider.capturePayment({
      paymentId: "pay_auth_1",
      amountSubunits: 199900,
      currency: "INR",
    });
    expect(captured.status).toBe("captured");
    expect(captured.captured).toBe(true);
    expect(mockPaymentsCapture).toHaveBeenCalledWith("pay_auth_1", 199900, "INR");

    mockOrdersFetchPayments.mockResolvedValueOnce({
      items: [
        {
          id: "pay_auth_1",
          order_id: "order_rzp_1",
          amount: 199900,
          currency: "INR",
          status: "captured",
          captured: true,
        },
      ],
    });
    const orderPayments = await provider.fetchOrderPayments("order_rzp_1");
    expect(orderPayments).toHaveLength(1);
    expect(orderPayments[0]?.gatewayPaymentId).toBe("pay_auth_1");

    mockPaymentsFetchRefund.mockResolvedValueOnce({
      id: "rfnd_single_1",
      amount: 50000,
      status: "processed",
    });
    const refund = await provider.fetchRefund("pay_auth_1", "rfnd_single_1");
    expect(refund).toMatchObject({
      gatewayRefundId: "rfnd_single_1",
      paymentId: "pay_auth_1",
      amountSubunits: 50000,
      status: "processed",
    });
  });

  it("fails closed when provider credentials are missing or unsupported provider is requested", async () => {
    const unconfigured = new RazorpayPaymentProvider("", "", "");
    await expect(
      unconfigured.createPaymentOrder({
        amountSubunits: 10000,
        currency: "INR",
        receipt: "VY-ORD-UNCONF",
      })
    ).rejects.toMatchObject({ statusCode: 502 });
    await expect(unconfigured.fetchPayment("pay_1")).rejects.toMatchObject({ statusCode: 502 });
    await expect(unconfigured.fetchOrderPayments("ord_1")).rejects.toMatchObject({
      statusCode: 502,
    });
    await expect(
      unconfigured.capturePayment({ paymentId: "pay_1", amountSubunits: 10000, currency: "INR" })
    ).rejects.toMatchObject({ statusCode: 502 });

    expect(PaymentProviderFactory.getSupportedProviders()).toEqual(["razorpay"]);
    expect(() => PaymentProviderFactory.getProvider("stripe")).toThrow(
      /Unsupported payment provider/
    );
    expect(() => PaymentProviderFactory.getProvider("cod")).toThrow(/Unsupported payment provider/);
  });
});
