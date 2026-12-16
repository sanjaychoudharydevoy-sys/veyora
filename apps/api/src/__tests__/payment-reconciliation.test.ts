import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";

const {
  mockOrderFindOne,
  mockPaymentFindOne,
  mockAttemptFind,
  mockAttemptUpdateOne,
  mockFetchOrderPayments,
  mockFetchRefunds,
  mockClearCart,
} = vi.hoisted(() => ({
  mockOrderFindOne: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockAttemptFind: vi.fn(),
  mockAttemptUpdateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
  mockFetchOrderPayments: vi.fn(),
  mockFetchRefunds: vi.fn(),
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
    find: mockAttemptFind,
    updateOne: mockAttemptUpdateOne,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      fetchOrderPayments: mockFetchOrderPayments,
      fetchRefunds: mockFetchRefunds,
    }),
  },
}));

vi.mock("../modules/cart/services/cart.service", () => ({
  cartService: { clearCart: mockClearCart },
}));

vi.mock("../infrastructure/events/event-publisher", () => ({
  eventPublisher: { publishPaymentUpdate: vi.fn() },
}));

import { paymentReconciliationService } from "../modules/payment/services/payment-reconciliation.service";

function makeSortQuery(val: unknown) {
  return {
    sort: vi.fn().mockResolvedValue(val),
  };
}

function makeSortLimitQuery(val: unknown) {
  return {
    sort: vi.fn().mockReturnValue({
      limit: vi.fn().mockResolvedValue(val),
    }),
  };
}

describe("RZP-009 — Payment & Refund Reconciliation Service", () => {
  const orderId = new Types.ObjectId();
  const userId = new Types.ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recovers a captured payment that timed out during verification and confirms the order", async () => {
    const order = {
      _id: orderId,
      orderNumber: "VY-2026-6001",
      userId,
      guestId: null,
      status: "pending" as const,
      total: 1299,
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      provider: "razorpay" as const,
      gatewayOrderId: "order_rzp_timeout",
      gatewayPaymentId: null as string | null,
      amount: 1299,
      currency: "INR",
      status: "processing" as const,
      verificationStatus: "verification_required",
      capturedAmount: 0,
      refunds: [],
      error: null as unknown,
      save: vi.fn().mockResolvedValue(undefined),
    };

    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockReturnValueOnce(makeSortQuery(payment));
    mockAttemptFind.mockReturnValueOnce(
      makeSortQuery([{ gatewayOrderId: "order_rzp_timeout", attemptNumber: 1 }])
    );
    mockFetchOrderPayments.mockResolvedValueOnce([
      {
        gatewayPaymentId: "pay_recovered_1",
        gatewayOrderId: "order_rzp_timeout",
        amountSubunits: 129900,
        currency: "INR",
        status: "captured",
        captured: true,
        amountRefundedSubunits: 0,
      },
    ]);

    const res = await paymentReconciliationService.reconcilePaymentForOrder(orderId.toString());

    expect(res).toEqual({
      orderId: orderId.toString(),
      reconciled: true,
      outcome: "captured",
      paymentStatus: "successful",
      orderStatus: "confirmed",
    });
    expect(payment.gatewayPaymentId).toBe("pay_recovered_1");
    expect(mockClearCart).toHaveBeenCalledWith(userId.toString(), undefined);
  });

  it("reconciles pending refunds on settled payments when gateway confirms processed", async () => {
    const order = {
      _id: orderId,
      orderNumber: "VY-2026-6002",
      userId,
      guestId: null,
      status: "refund_pending" as const,
      total: 1299,
      statusHistory: [] as unknown[],
      save: vi.fn().mockResolvedValue(undefined),
    };
    const payment = {
      _id: new Types.ObjectId(),
      orderId,
      provider: "razorpay" as const,
      gatewayOrderId: "order_rzp_ref",
      gatewayPaymentId: "pay_rzp_ref",
      amount: 1299,
      currency: "INR",
      status: "partially_refunded" as const,
      refundedAmount: 0,
      refunds: [
        {
          refundId: "ref_pend_1",
          gatewayRefundId: "rfnd_pend_1",
          amount: 1299,
          status: "pending" as const,
          error: null as string | null,
          createdAt: new Date(),
        },
      ],
      save: vi.fn().mockResolvedValue(undefined),
    };

    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockReturnValueOnce(makeSortQuery(payment));
    mockFetchRefunds.mockResolvedValueOnce([
      {
        gatewayRefundId: "rfnd_pend_1",
        paymentId: "pay_rzp_ref",
        amountSubunits: 129900,
        status: "processed",
        receipt: "ref_pend_1",
      },
    ]);

    const res = await paymentReconciliationService.reconcilePaymentForOrder(orderId.toString());

    expect(res).toEqual({
      orderId: orderId.toString(),
      reconciled: true,
      outcome: "refund_reconciled",
      paymentStatus: "refunded",
      orderStatus: "refunded",
    });
    expect(payment.refundedAmount).toBe(1299);
  });

  it("batch reconciliation deduplicates orderIds and isolates per-order errors", async () => {
    const oid1 = new Types.ObjectId();
    const oid2 = new Types.ObjectId();
    mockAttemptFind.mockReturnValueOnce(
      makeSortLimitQuery([{ orderId: oid1 }, { orderId: oid1 }, { orderId: oid2 }])
    );

    const spy = vi
      .spyOn(paymentReconciliationService, "reconcilePaymentForOrder")
      .mockResolvedValueOnce({
        orderId: oid1.toString(),
        reconciled: true,
        outcome: "captured",
        paymentStatus: "successful",
        orderStatus: "confirmed",
      })
      .mockRejectedValueOnce(new Error("Razorpay timeout"));

    const summary = await paymentReconciliationService.reconcileUncertainPaymentsBatch(10);
    expect(summary).toEqual({ scanned: 2, reconciled: 1, failed: 1 });
    spy.mockRestore();
  });
});
