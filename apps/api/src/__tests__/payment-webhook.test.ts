import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockWebhookFindOne,
  mockWebhookFindOneAndUpdate,
  mockPaymentFindOne,
  mockPaymentFindById,
  mockOrderFindById,
  mockAttemptFindOne,
  mockAttemptUpdateOne,
  mockVerifyWebhookSignature,
  mockClearCart,
} = vi.hoisted(() => ({
  mockWebhookFindOne: vi.fn(),
  mockWebhookFindOneAndUpdate: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockPaymentFindById: vi.fn(),
  mockOrderFindById: vi.fn(),
  mockAttemptFindOne: vi.fn(),
  mockAttemptUpdateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
  mockVerifyWebhookSignature: vi.fn(),
  mockClearCart: vi.fn().mockResolvedValue({}),
}));

vi.mock("../modules/payment/models/webhook-event.model", () => {
  const MockWebhook = vi.fn().mockImplementation((doc) => ({
    ...doc,
    _id: new Types.ObjectId(),
    save: vi.fn().mockResolvedValue(undefined),
  }));
  (MockWebhook as unknown as { findOne: typeof mockWebhookFindOne }).findOne = mockWebhookFindOne;
  (
    MockWebhook as unknown as { findOneAndUpdate: typeof mockWebhookFindOneAndUpdate }
  ).findOneAndUpdate = mockWebhookFindOneAndUpdate;
  return { WebhookEvent: MockWebhook };
});

vi.mock("../modules/payment/models/payment.model", () => ({
  Payment: {
    findOne: mockPaymentFindOne,
    findById: mockPaymentFindById,
  },
}));

vi.mock("../modules/payment/models/payment-attempt.model", () => ({
  PaymentAttempt: {
    findOne: mockAttemptFindOne,
    updateOne: mockAttemptUpdateOne,
  },
}));

vi.mock("../modules/checkout/models/order.model", () => ({
  Order: {
    findById: mockOrderFindById,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      verifyWebhookSignature: mockVerifyWebhookSignature,
    }),
  },
}));

vi.mock("../modules/cart/services/cart.service", () => ({
  cartService: { clearCart: mockClearCart },
}));

vi.mock("../modules/notification/services/email.service", () => ({
  emailService: { sendPaymentConfirmation: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("../infrastructure/events/event-publisher", () => ({
  eventPublisher: { publishPaymentUpdate: vi.fn() },
}));

import { paymentService } from "../modules/payment/services/payment.service";
import { PaymentController } from "../modules/payment/controllers/payment.controller";

function chainSession<T>(val: T) {
  return {
    session: vi.fn().mockResolvedValue(val),
  };
}

describe("RZP-005 — Secure & Idempotent Webhooks", () => {
  const orderId = new Types.ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyWebhookSignature.mockReturnValue(true);
    mockWebhookFindOne.mockResolvedValue(null);
    mockAttemptFindOne.mockReturnValue(chainSession(null));
    mockWebhookFindOneAndUpdate.mockResolvedValue({
      _id: new Types.ObjectId(),
      status: "processing",
    });
  });

  it("controller rejects webhook requests missing rawBody instead of serializing req.body", async () => {
    const controller = new PaymentController();
    const next = vi.fn();
    await controller.handleRazorpayWebhook(
      {
        headers: { "x-razorpay-signature": "sig_123" },
        body: { event: "payment.captured" },
      } as never,
      { status: vi.fn().mockReturnThis(), json: vi.fn() } as never,
      next
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.[0]).toMatchObject({
      statusCode: 400,
      code: ApiPaymentCode.PAYMENT_WEBHOOK_SIGNATURE_INVALID,
    });
  });

  it("rejects invalid webhook signature with 401", async () => {
    mockVerifyWebhookSignature.mockReturnValueOnce(false);
    await expect(
      paymentService.handleWebhook("razorpay", '{"event":"payment.captured"}', "bad_sig", {})
    ).rejects.toMatchObject({
      statusCode: 401,
      code: ApiPaymentCode.PAYMENT_WEBHOOK_SIGNATURE_INVALID,
    });
  });

  it("acknowledges duplicate processed webhook idempotently without re-processing", async () => {
    mockWebhookFindOne.mockResolvedValueOnce({ eventId: "evt_dup_1", status: "processed" });

    const res = await paymentService.handleWebhook(
      "razorpay",
      '{"event":"payment.captured"}',
      "sig_ok",
      { event: "payment.captured" },
      "evt_dup_1"
    );

    expect(res).toEqual({
      success: true,
      message: "Webhook already processed.",
      duplicate: true,
    });
    expect(mockPaymentFindOne).not.toHaveBeenCalled();
  });

  it("does not overwrite gatewayPaymentId with order_* on order.paid and validates amount", async () => {
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: null as string | null,
      amount: 1499,
      currency: "INR",
      status: "pending",
      verificationStatus: "unverified",
      capturedAmount: 0,
      save: vi.fn().mockResolvedValue(undefined),
    };
    const order = {
      _id: orderId,
      orderNumber: "VY-2026-3001",
      userId: new Types.ObjectId(),
      guestId: null,
      status: "pending",
      customerEmail: "buyer@veyora.test",
      customerName: "Riya",
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };

    mockPaymentFindOne.mockReturnValueOnce(chainSession(payment));
    mockOrderFindById.mockReturnValueOnce(chainSession(order));

    await paymentService.handleWebhook(
      "razorpay",
      '{"event":"order.paid"}',
      "sig_ok",
      {
        event: "order.paid",
        payload: {
          order: { entity: { id: "order_rzp_1", amount: 149900, currency: "INR" } },
        },
      },
      "evt_order_paid_1"
    );

    expect(payment.status).toBe("successful");
    expect(payment.gatewayPaymentId).toBeNull();
    expect(order.status).toBe("confirmed");
    expect(mockClearCart).toHaveBeenCalledTimes(1);

    // Amount mismatch fails closed
    mockPaymentFindOne.mockReturnValueOnce(chainSession(payment));
    await expect(
      paymentService.handleWebhook(
        "razorpay",
        '{"event":"payment.captured"}',
        "sig_ok",
        {
          event: "payment.captured",
          payload: {
            payment: {
              entity: { id: "pay_1", order_id: "order_rzp_1", amount: 500, currency: "INR" },
            },
          },
        },
        "evt_amt_mismatch"
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_AMOUNT_MISMATCH,
    });
  });

  it("prevents out-of-order payment.captured from overwriting refunded payment", async () => {
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: "pay_rzp_1",
      amount: 1499,
      currency: "INR",
      status: "refunded",
      verificationStatus: "verified",
      capturedAmount: 1499,
      save: vi.fn().mockResolvedValue(undefined),
    };
    mockPaymentFindOne.mockReturnValueOnce(chainSession(payment));
    mockOrderFindById.mockReturnValueOnce(chainSession({ _id: orderId, status: "refunded" }));

    await paymentService.handleWebhook(
      "razorpay",
      '{"event":"payment.captured"}',
      "sig_ok",
      {
        event: "payment.captured",
        payload: {
          payment: {
            entity: { id: "pay_rzp_1", order_id: "order_rzp_1", amount: 149900, currency: "INR" },
          },
        },
      },
      "evt_late_capture"
    );

    expect(payment.status).toBe("refunded");
    expect(payment.save).not.toHaveBeenCalled();
  });

  it("handles payment.authorized without confirming order", async () => {
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: null as string | null,
      amount: 1499,
      currency: "INR",
      status: "pending",
      verificationStatus: "unverified",
      save: vi.fn().mockResolvedValue(undefined),
    };
    mockPaymentFindOne.mockReturnValueOnce(chainSession(payment));

    await paymentService.handleWebhook(
      "razorpay",
      '{"event":"payment.authorized"}',
      "sig_ok",
      {
        event: "payment.authorized",
        payload: {
          payment: { entity: { id: "pay_auth_1", order_id: "order_rzp_1" } },
        },
      },
      "evt_auth_1"
    );

    expect(payment.status).toBe("processing");
    expect(payment.verificationStatus).toBe("pending_verification");
    expect(mockOrderFindById).not.toHaveBeenCalled();
  });

  it("handles refund.failed and reverts refund_pending order to confirmed", async () => {
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      gatewayPaymentId: "pay_rzp_1",
      amount: 1499,
      refundedAmount: 0,
      status: "partially_refunded",
      refunds: [
        {
          refundId: "ref_1",
          gatewayRefundId: "rfnd_gw_1",
          amount: 1499,
          status: "pending" as const,
          error: null as string | null,
        },
      ],
      save: vi.fn().mockResolvedValue(undefined),
    };
    const order = {
      _id: orderId,
      total: 1499,
      status: "refund_pending",
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };

    mockPaymentFindOne.mockReturnValueOnce(chainSession(payment));
    mockOrderFindById.mockReturnValueOnce(chainSession(order));

    await paymentService.handleWebhook(
      "razorpay",
      '{"event":"refund.failed"}',
      "sig_ok",
      {
        event: "refund.failed",
        payload: {
          refund: {
            entity: {
              id: "rfnd_gw_1",
              payment_id: "pay_rzp_1",
              error_description: "Insufficient balance",
            },
          },
        },
      },
      "evt_refund_fail_1"
    );

    expect(payment.refunds[0]?.status).toBe("failed");
    expect(payment.refunds[0]?.error).toBe("Insufficient balance");
    expect(order.status).toBe("confirmed");
  });

  it("flags duplicateCaptureDetected without overwriting existing gatewayPaymentId on second capture", async () => {
    const paymentId = new Types.ObjectId();
    const payment = {
      _id: paymentId,
      orderId,
      gatewayOrderId: "order_rzp_2",
      gatewayPaymentId: "pay_first_captured",
      amount: 1499,
      currency: "INR",
      status: "successful",
      verificationStatus: "verified",
      capturedAmount: 1499,
      save: vi.fn().mockResolvedValue(undefined),
    };
    mockAttemptFindOne.mockReturnValueOnce(
      chainSession({ paymentId, gatewayOrderId: "order_rzp_1" })
    );
    mockPaymentFindOne.mockReturnValueOnce(chainSession(null));
    mockPaymentFindById.mockReturnValueOnce(chainSession(payment));
    mockOrderFindById.mockReturnValueOnce(chainSession({ _id: orderId, status: "confirmed" }));

    await paymentService.handleWebhook(
      "razorpay",
      '{"event":"payment.captured"}',
      "sig_ok",
      {
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_second_captured",
              order_id: "order_rzp_1",
              amount: 149900,
              currency: "INR",
            },
          },
        },
      },
      "evt_dup_cap_1"
    );

    expect(payment.gatewayPaymentId).toBe("pay_first_captured");
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { orderId, gatewayOrderId: "order_rzp_1" },
      expect.objectContaining({
        $set: expect.objectContaining({
          duplicateCaptureDetected: true,
          gatewayPaymentId: "pay_second_captured",
        }),
      }),
      expect.anything()
    );
  });
});
