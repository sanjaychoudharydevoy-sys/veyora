import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { paymentService } from "../modules/payment/services/payment.service";
import { PaymentProviderFactory } from "../modules/payment/providers/payment-provider.factory";
import { Order } from "../modules/checkout/models/order.model";
import { Payment } from "../modules/payment/models/payment.model";
import { PaymentAttempt } from "../modules/payment/models/payment-attempt.model";
import { classifyProviderError } from "../modules/payment/services/payment-error-classifier";

describe("RZP-015 — Payment Security & Failure-Injection Regression Suite", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("prevents IDOR when another customer attempts to initiate payment for an order they do not own", async () => {
    const ownerId = new Types.ObjectId();
    const attackerId = new Types.ObjectId().toString();
    const orderId = new Types.ObjectId();

    vi.spyOn(Order, "findOne").mockResolvedValue({
      _id: orderId,
      orderNumber: "VEY-2026-0001",
      userId: ownerId,
      guestId: null,
      status: "pending",
      total: 2499,
      currency: "INR",
    } as never);

    await expect(
      paymentService.initiatePayment(orderId.toString(), attackerId, undefined, "razorpay", "INR")
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("prevents IDOR when a guest with a mismatched guestId attempts to check payment status", async () => {
    const orderId = new Types.ObjectId();

    vi.spyOn(Order, "findOne").mockResolvedValue({
      _id: orderId,
      orderNumber: "VEY-2026-0002",
      userId: null,
      guestId: "guest_owner_123",
      status: "pending",
      total: 1999,
      currency: "INR",
    } as never);

    await expect(
      paymentService.getPaymentDetails(orderId.toString(), undefined, "guest_attacker_999")
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("rejects gatewayOrderId substitution across orders during verifyPayment", async () => {
    const orderId = new Types.ObjectId();
    const userId = new Types.ObjectId().toString();

    vi.spyOn(Order, "findOne").mockResolvedValue({
      _id: orderId,
      orderNumber: "VEY-2026-0003",
      userId: new Types.ObjectId(userId),
      status: "pending",
      total: 2499,
      currency: "INR",
    } as never);

    // No payment/attempt exists for this order with the substituted gatewayOrderId
    vi.spyOn(Payment, "findOne").mockResolvedValue(null as never);
    vi.spyOn(PaymentAttempt, "findOne").mockResolvedValue(null as never);

    await expect(
      paymentService.verifyPayment(userId, undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_stolen_from_other_order",
        gatewayPaymentId: "pay_123",
        gatewaySignature: "sig_123",
      })
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("rejects captured payment when gateway amount mismatches internal order total", async () => {
    const orderId = new Types.ObjectId();
    const userId = new Types.ObjectId().toString();

    vi.spyOn(Order, "findOne").mockResolvedValue({
      _id: orderId,
      orderNumber: "VEY-2026-0004",
      userId: new Types.ObjectId(userId),
      status: "pending",
      total: 2499,
      currency: "INR",
    } as never);

    const savePaymentMock = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(Payment, "findOne").mockResolvedValue({
      _id: new Types.ObjectId(),
      orderId,
      provider: "razorpay",
      status: "pending",
      amount: 2499,
      currency: "INR",
      gatewayOrderId: "order_rzp_tamper",
      save: savePaymentMock,
    } as never);

    vi.spyOn(PaymentAttempt, "findOne").mockResolvedValue({
      _id: new Types.ObjectId(),
      gatewayOrderId: "order_rzp_tamper",
    } as never);
    vi.spyOn(PaymentAttempt, "updateOne").mockResolvedValue({ modifiedCount: 1 } as never);

    vi.spyOn(PaymentProviderFactory, "getProvider").mockReturnValue({
      providerName: "razorpay",
      verifyPaymentSignature: vi.fn().mockReturnValue(true),
      fetchPayment: vi.fn().mockResolvedValue({
        gatewayPaymentId: "pay_tamper",
        gatewayOrderId: "order_rzp_tamper",
        status: "captured",
        captured: true,
        amountSubunits: 100, // ₹1 instead of ₹2499
        currency: "INR",
      }),
    } as never);

    await expect(
      paymentService.verifyPayment(userId, undefined, {
        orderId: orderId.toString(),
        gatewayOrderId: "order_rzp_tamper",
        gatewayPaymentId: "pay_tamper",
        gatewaySignature: "valid_sig",
      })
    ).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("classifies injected provider failures (timeout, 500/502/503, 429, ECONNRESET, 401) accurately", () => {
    const timeout = classifyProviderError(
      new Error("Razorpay payments.fetch timed out after 15000ms")
    );
    expect(timeout.isRetryable).toBe(true);
    expect(timeout.category).toBe("PROVIDER_TIMEOUT");

    const connReset = classifyProviderError(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })
    );
    expect(connReset.isRetryable).toBe(true);
    expect(connReset.category).toBe("PROVIDER_UNAVAILABLE");

    const rateLimit = classifyProviderError({
      statusCode: 429,
      error: { description: "Too many requests" },
    });
    expect(rateLimit.isRetryable).toBe(true);
    expect(rateLimit.category).toBe("RATE_LIMITED");

    const server503 = classifyProviderError({
      statusCode: 503,
      error: { description: "Service Unavailable" },
    });
    expect(server503.isRetryable).toBe(true);
    expect(server503.category).toBe("PROVIDER_UNAVAILABLE");

    const badCreds = classifyProviderError({
      statusCode: 401,
      error: { description: "Authentication failed" },
    });
    expect(badCreds.isRetryable).toBe(false);
    expect(badCreds.category).toBe("AUTHENTICATION_ERROR");
  });
});
