import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockOrderFindOne,
  mockPaymentFindOne,
  mockAttemptUpdateOne,
  mockVerifySignature,
  mockFetchPayment,
  mockClearCart,
} = vi.hoisted(() => ({
  mockOrderFindOne: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockAttemptUpdateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
  mockVerifySignature: vi.fn(),
  mockFetchPayment: vi.fn(),
  mockClearCart: vi.fn().mockResolvedValue({}),
}));

vi.mock("../modules/checkout/models/order.model", () => ({
  Order: {
    findOne: mockOrderFindOne,
  },
}));

vi.mock("../modules/payment/models/payment.model", () => ({
  Payment: {
    findOne: mockPaymentFindOne,
  },
}));

vi.mock("../modules/payment/models/payment-attempt.model", () => ({
  PaymentAttempt: {
    updateOne: mockAttemptUpdateOne,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      keyId: "rzp_test_key_123",
      verifyPaymentSignature: mockVerifySignature,
      fetchPayment: mockFetchPayment,
    }),
  },
}));

vi.mock("../modules/cart/services/cart.service", () => ({
  cartService: {
    clearCart: mockClearCart,
  },
}));

vi.mock("../modules/notification/services/notification.service", () => ({
  notificationService: { createNotification: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("../modules/notification/services/email.service", () => ({
  emailService: { sendPaymentConfirmation: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("../infrastructure/events/event-publisher", () => ({
  eventPublisher: { publishPaymentUpdate: vi.fn() },
}));

import { paymentService } from "../modules/payment/services/payment.service";

describe("RZP-004 — Secure Payment Signature Verification & Capture Confirmation", () => {
  const userId = new Types.ObjectId();
  const orderId = new Types.ObjectId();

  function makeOrder(status = "pending") {
    return {
      _id: orderId,
      orderNumber: "VY-2026-2001",
      userId,
      guestId: null,
      status,
      total: 1499,
      customerEmail: "buyer@veyora.test",
      customerName: "Aarav Sharma",
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };
  }

  function makePayment(status = "pending") {
    return {
      _id: new Types.ObjectId(),
      orderId,
      provider: "razorpay" as const,
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: null as string | null,
      gatewaySignature: null as string | null,
      amount: 1499,
      currency: "INR",
      status,
      verificationStatus: "unverified",
      capturedAmount: 0,
      error: null as unknown,
      updatedAt: new Date("2026-12-16T05:00:00.000Z"),
      save: vi.fn().mockResolvedValue(undefined),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects verification when order is already cancelled or refunded", async () => {
    mockOrderFindOne.mockResolvedValueOnce(makeOrder("cancelled"));

    await expect(
      paymentService.verifyPayment(userId.toString(), undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_1",
        gatewayPaymentId: "pay_rzp_1",
        gatewaySignature: "sig_1",
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_ALREADY_PROCESSED,
    });
    expect(mockVerifySignature).not.toHaveBeenCalled();
  });

  it("short-circuits idempotently when payment is already successful", async () => {
    mockOrderFindOne.mockResolvedValueOnce(makeOrder("confirmed"));
    const settled = makePayment("successful");
    settled.gatewayPaymentId = "pay_rzp_1";
    mockPaymentFindOne.mockResolvedValueOnce(settled);

    const res = await paymentService.verifyPayment(userId.toString(), undefined, {
      orderId: orderId.toString(),
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: "pay_rzp_1",
      gatewaySignature: "sig_1",
    });

    expect(res.success).toBe(true);
    expect(res.status).toBe("successful");
    expect(mockFetchPayment).not.toHaveBeenCalled();
    expect(mockClearCart).not.toHaveBeenCalled();
  });

  it("does NOT mark order paid when signature is valid but Razorpay status is only authorized", async () => {
    const order = makeOrder("pending");
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockResolvedValueOnce(payment);
    mockVerifySignature.mockReturnValueOnce(true);
    mockFetchPayment.mockResolvedValueOnce({
      gatewayPaymentId: "pay_rzp_auth",
      gatewayOrderId: "order_rzp_1",
      amountSubunits: 149900,
      currency: "INR",
      status: "authorized",
      captured: false,
      amountRefundedSubunits: 0,
    });

    await expect(
      paymentService.verifyPayment(userId.toString(), undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_1",
        gatewayPaymentId: "pay_rzp_auth",
        gatewaySignature: "sig_valid",
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_NOT_CAPTURED,
    });

    expect(payment.status).toBe("processing");
    expect(payment.verificationStatus).toBe("pending_verification");
    expect(order.status).toBe("pending");
    expect(mockClearCart).not.toHaveBeenCalled();
  });

  it("rejects gateway amount or order mismatch even when HMAC signature is valid", async () => {
    mockOrderFindOne.mockResolvedValueOnce(makeOrder("pending"));
    mockPaymentFindOne.mockResolvedValueOnce(makePayment("pending"));
    mockVerifySignature.mockReturnValueOnce(true);
    mockFetchPayment.mockResolvedValueOnce({
      gatewayPaymentId: "pay_rzp_1",
      gatewayOrderId: "order_rzp_1",
      amountSubunits: 100, // mismatch!
      currency: "INR",
      status: "captured",
      captured: true,
      amountRefundedSubunits: 0,
    });

    await expect(
      paymentService.verifyPayment(userId.toString(), undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_1",
        gatewayPaymentId: "pay_rzp_1",
        gatewaySignature: "sig_valid",
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: ApiPaymentCode.PAYMENT_AMOUNT_MISMATCH,
    });
    expect(mockClearCart).not.toHaveBeenCalled();
  });

  it("confirms order, updates PaymentAttempt to captured, and clears cart only after confirmed capture", async () => {
    const order = makeOrder("pending");
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockResolvedValueOnce(payment);
    mockVerifySignature.mockReturnValueOnce(true);
    mockFetchPayment.mockResolvedValueOnce({
      gatewayPaymentId: "pay_rzp_cap",
      gatewayOrderId: "order_rzp_1",
      amountSubunits: 149900,
      currency: "INR",
      status: "captured",
      captured: true,
      amountRefundedSubunits: 0,
    });

    const res = await paymentService.verifyPayment(userId.toString(), undefined, {
      orderId: orderId.toString(),
      gatewayOrderId: "order_rzp_1",
      gatewayPaymentId: "pay_rzp_cap",
      gatewaySignature: "sig_valid",
    });

    expect(res.success).toBe(true);
    expect(res.status).toBe("successful");
    expect(payment.status).toBe("successful");
    expect(payment.verificationStatus).toBe("verified");
    expect(payment.capturedAmount).toBe(1499);
    expect(order.status).toBe("confirmed");
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { orderId, gatewayOrderId: "order_rzp_1" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "captured",
          verificationStatus: "verified",
          gatewayPaymentId: "pay_rzp_cap",
        }),
      }),
      expect.anything()
    );
    expect(mockClearCart).toHaveBeenCalledWith(userId.toString(), undefined);
  });

  it("marks payment and attempt failed when signature verification fails", async () => {
    const order = makeOrder("pending");
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockResolvedValueOnce(payment);
    mockVerifySignature.mockReturnValueOnce(false);

    await expect(
      paymentService.verifyPayment(userId.toString(), undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_1",
        gatewayPaymentId: "pay_rzp_1",
        gatewaySignature: "bad_sig",
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: ApiPaymentCode.PAYMENT_SIGNATURE_INVALID,
    });

    expect(payment.status).toBe("failed");
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { orderId, gatewayOrderId: "order_rzp_1" },
      expect.objectContaining({
        $set: expect.objectContaining({ status: "failed", verificationStatus: "failed" }),
      })
    );
  });

  it("preserves attempt as unknown/verification_required (never failed) when fetchPayment times out", async () => {
    const order = makeOrder("pending");
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockResolvedValueOnce(payment);
    mockVerifySignature.mockReturnValueOnce(true);
    mockFetchPayment.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    await expect(
      paymentService.verifyPayment(userId.toString(), undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_1",
        gatewayPaymentId: "pay_rzp_timeout",
        gatewaySignature: "sig_valid",
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ApiPaymentCode.PAYMENT_STATUS_UNKNOWN,
    });

    expect(payment.status).toBe("processing");
    expect(payment.verificationStatus).toBe("verification_required");
    expect(order.status).toBe("pending");
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { orderId, gatewayOrderId: "order_rzp_1" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "unknown",
          verificationStatus: "verification_required",
        }),
      })
    );
  });
});
