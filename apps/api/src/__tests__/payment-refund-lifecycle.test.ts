import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockOrderFindOne,
  mockOrderFindById,
  mockPaymentFindOne,
  mockPaymentFindById,
  mockProviderInitiateRefund,
  mockProviderFetchRefunds,
} = vi.hoisted(() => ({
  mockOrderFindOne: vi.fn(),
  mockOrderFindById: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockPaymentFindById: vi.fn(),
  mockProviderInitiateRefund: vi.fn(),
  mockProviderFetchRefunds: vi.fn().mockResolvedValue([]),
}));

vi.mock("../modules/checkout/models/order.model", () => ({
  Order: {
    findOne: mockOrderFindOne,
    findById: mockOrderFindById,
  },
}));

vi.mock("../modules/payment/models/payment.model", () => ({
  Payment: {
    findOne: mockPaymentFindOne,
    findById: mockPaymentFindById,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      initiateRefund: mockProviderInitiateRefund,
      fetchRefunds: mockProviderFetchRefunds,
    }),
  },
}));

vi.mock("../modules/notification/services/notification.service", () => ({
  notificationService: { createNotification: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("../modules/notification/services/email.service", () => ({
  emailService: { sendRefundNotification: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("../infrastructure/events/event-publisher", () => ({
  eventPublisher: { publishPaymentUpdate: vi.fn() },
}));

import { paymentService } from "../modules/payment/services/payment.service";
import { RazorpayPaymentProvider } from "../modules/payment/providers/razorpay.provider";

function chainSession<T>(val: T) {
  return {
    session: vi.fn().mockResolvedValue(val),
  };
}

describe("RZP-008 — Refund Lifecycle & Explicit Failure Classification", () => {
  const orderId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();

  function makeOrder() {
    return {
      _id: orderId,
      orderNumber: "VY-2026-5001",
      userId: new Types.ObjectId(),
      guestId: null,
      status: "confirmed",
      total: 1000,
      customerEmail: "buyer@veyora.test",
      customerName: "Meera",
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };
  }

  function makePayment() {
    return {
      _id: paymentId,
      orderId,
      provider: "razorpay" as const,
      gatewayOrderId: "order_rzp_5",
      gatewayPaymentId: "pay_rzp_5",
      amount: 1000,
      currency: "INR",
      status: "successful",
      refundedAmount: 0,
      refunds: [] as Array<{
        refundId: string;
        gatewayRefundId?: string | null;
        idempotencyKey?: string | null;
        amount: number;
        reason?: string;
        status: string;
        error?: string | null;
        createdAt: Date;
      }>,
      save: vi.fn().mockResolvedValue(undefined),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("RazorpayPaymentProvider returns explicit failed status when gateway returns refund.status=failed", async () => {
    const provider = new RazorpayPaymentProvider("rzp_test_1", "sec_1", "wh_1");
    (provider as unknown as { razorpayClient: unknown }).razorpayClient = {
      payments: {
        refund: vi.fn().mockResolvedValueOnce({
          id: "rfnd_failed_1",
          amount: 50000,
          status: "failed",
        }),
      },
    };

    const res = await provider.initiateRefund({ paymentId: "pay_1", amountSubunits: 50000 });
    expect(res).toMatchObject({
      gatewayRefundId: "rfnd_failed_1",
      status: "failed",
    });
  });

  it("persists failed refund status (not ambiguous) when gateway returns status=failed", async () => {
    const order = makeOrder();
    const payment = makePayment();

    mockOrderFindOne.mockReturnValueOnce(chainSession(order));
    mockPaymentFindOne
      .mockReturnValueOnce(chainSession(null)) // conflicting idempotency check
      .mockReturnValueOnce(chainSession(payment)); // payment lookup
    mockPaymentFindById.mockReturnValueOnce(chainSession(payment));
    mockProviderInitiateRefund.mockResolvedValueOnce({
      gatewayRefundId: "rfnd_explicit_fail",
      paymentId: "pay_rzp_5",
      amountSubunits: 50000,
      status: "failed",
    });

    await expect(
      paymentService.initiateRefund(
        orderId.toString(),
        500,
        "Damaged item",
        { id: "admin_1" },
        "rfnd_idem_key_0001"
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      code: ApiPaymentCode.REFUND_CREATION_FAILED,
    });

    expect(payment.refunds[0]?.status).toBe("failed");
    expect(payment.refunds[0]?.gatewayRefundId).toBe("rfnd_explicit_fail");
    expect(order.status).toBe("confirmed");
  });

  it("keeps order in refund_pending (never refunded) when gateway returns pending refund", async () => {
    const order = makeOrder();
    const payment = makePayment();

    mockOrderFindOne.mockReturnValueOnce(chainSession(order));
    mockPaymentFindOne
      .mockReturnValueOnce(chainSession(null))
      .mockReturnValueOnce(chainSession(payment));
    mockPaymentFindById.mockReturnValueOnce(chainSession(payment));
    mockOrderFindById.mockReturnValueOnce(chainSession(order));
    mockProviderInitiateRefund.mockResolvedValueOnce({
      gatewayRefundId: "rfnd_pending_1",
      paymentId: "pay_rzp_5",
      amountSubunits: 100000,
      status: "pending",
    });

    const dto = await paymentService.initiateRefund(
      orderId.toString(),
      1000,
      "Customer return",
      { id: "admin_1" },
      "rfnd_idem_key_0002"
    );

    expect(dto.status).toBe("pending");
    expect(order.status).toBe("refund_pending");
    expect(payment.status).toBe("partially_refunded");
  });
});
