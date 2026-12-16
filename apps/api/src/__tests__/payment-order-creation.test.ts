import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockOrderFindOne,
  mockPaymentFindOne,
  mockAttemptFindOne,
  mockAttemptCreate,
  mockProviderCreateOrder,
} = vi.hoisted(() => ({
  mockOrderFindOne: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockAttemptFindOne: vi.fn(),
  mockAttemptCreate: vi.fn(),
  mockProviderCreateOrder: vi.fn(),
}));

vi.mock("../modules/checkout/models/order.model", () => ({
  Order: {
    findOne: mockOrderFindOne,
  },
}));

vi.mock("../modules/payment/models/payment.model", () => {
  const MockPayment = vi.fn().mockImplementation((doc) => ({
    ...doc,
    _id: new Types.ObjectId(),
    save: vi.fn().mockResolvedValue(undefined),
  }));
  (MockPayment as unknown as { findOne: typeof mockPaymentFindOne }).findOne = mockPaymentFindOne;
  return { Payment: MockPayment };
});

vi.mock("../modules/payment/models/payment-attempt.model", () => ({
  PaymentAttempt: {
    findOne: mockAttemptFindOne,
    create: mockAttemptCreate,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      keyId: "rzp_test_key_123",
      createPaymentOrder: mockProviderCreateOrder,
    }),
  },
}));

import { paymentService } from "../modules/payment/services/payment.service";

function makeSortQuery(result: unknown) {
  return {
    sort: vi.fn().mockResolvedValue(result),
  };
}

describe("RZP-003 — Secure Razorpay Order Creation & PaymentAttempt", () => {
  const userId = new Types.ObjectId();
  const orderId = new Types.ObjectId();
  const baseOrder = {
    _id: orderId,
    orderNumber: "VY-2026-1001",
    userId,
    guestId: null,
    status: "pending",
    total: 1499,
    pricingSnapshot: { currency: "INR" },
    customerEmail: "buyer@veyora.test",
    customerName: "Aarav Sharma",
    shippingAddress: { phone: "9876543210" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockOrderFindOne.mockResolvedValue(baseOrder);
  });

  it("rejects tampered currency before calling Razorpay", async () => {
    await expect(
      paymentService.initiatePayment(
        orderId.toString(),
        userId.toString(),
        undefined,
        "razorpay",
        "USD"
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      code: ApiPaymentCode.PAYMENT_CURRENCY_MISMATCH,
    });
    expect(mockProviderCreateOrder).not.toHaveBeenCalled();
  });

  it("reuses active created PaymentAttempt idempotently without creating duplicate Razorpay orders", async () => {
    const paymentId = new Types.ObjectId();
    mockPaymentFindOne
      .mockResolvedValueOnce(null) // settled check
      .mockResolvedValueOnce({ _id: paymentId, status: "pending" }); // existing payment

    mockAttemptFindOne.mockReturnValueOnce(
      makeSortQuery({
        attemptId: "att_existing_01",
        gatewayOrderId: "order_rzp_existing",
        amountSubunits: 149900,
        currency: "INR",
        provider: "razorpay",
        status: "created",
      })
    );

    const res = await paymentService.initiatePayment(
      orderId.toString(),
      userId.toString(),
      undefined,
      "razorpay",
      "INR"
    );

    expect(res.gatewayOrderId).toBe("order_rzp_existing");
    expect(res.attemptId).toBe("att_existing_01");
    expect(mockProviderCreateOrder).not.toHaveBeenCalled();
    expect(mockAttemptCreate).not.toHaveBeenCalled();
  });

  it("rejects concurrent in-flight initiation when active attempt has no gatewayOrderId yet", async () => {
    mockPaymentFindOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: new Types.ObjectId(), status: "pending" });

    mockAttemptFindOne.mockReturnValueOnce(
      makeSortQuery({
        attemptId: "att_inflight",
        gatewayOrderId: null,
        status: "created",
      })
    );

    await expect(
      paymentService.initiatePayment(
        orderId.toString(),
        userId.toString(),
        undefined,
        "razorpay",
        "INR"
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_ALREADY_PROCESSED,
    });
    expect(mockProviderCreateOrder).not.toHaveBeenCalled();
  });

  it("rejects concurrent race on duplicate attemptNumber (Mongo E11000) before calling Razorpay", async () => {
    mockPaymentFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      _id: new Types.ObjectId(),
      status: "pending",
      save: vi.fn().mockResolvedValue(undefined),
    });

    mockAttemptFindOne
      .mockReturnValueOnce(makeSortQuery(null)) // activeAttempt
      .mockReturnValueOnce(makeSortQuery(null)); // latestAttempt

    mockAttemptCreate.mockRejectedValueOnce({ code: 11000 });

    await expect(
      paymentService.initiatePayment(
        orderId.toString(),
        userId.toString(),
        undefined,
        "razorpay",
        "INR"
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_ALREADY_PROCESSED,
    });
    expect(mockProviderCreateOrder).not.toHaveBeenCalled();
  });

  it("marks reserved PaymentAttempt as failed when Razorpay order creation fails", async () => {
    mockPaymentFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      _id: new Types.ObjectId(),
      status: "pending",
      save: vi.fn().mockResolvedValue(undefined),
    });

    mockAttemptFindOne
      .mockReturnValueOnce(makeSortQuery(null))
      .mockReturnValueOnce(makeSortQuery(null));

    const attemptDoc = {
      status: "created",
      failureCode: null as string | null,
      failureDescription: null as string | null,
      save: vi.fn().mockResolvedValue(undefined),
    };
    mockAttemptCreate.mockResolvedValueOnce(attemptDoc);
    mockProviderCreateOrder.mockRejectedValueOnce(new Error("Razorpay 502"));

    await expect(
      paymentService.initiatePayment(
        orderId.toString(),
        userId.toString(),
        undefined,
        "razorpay",
        "INR"
      )
    ).rejects.toThrow("Razorpay 502");

    expect(attemptDoc.status).toBe("failed");
    expect(attemptDoc.failureCode).toBe(ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED);
    expect(attemptDoc.save).toHaveBeenCalledTimes(1);
  });

  it("enforces order ownership and rejects settled orders", async () => {
    const otherUserId = new Types.ObjectId();
    await expect(
      paymentService.initiatePayment(orderId.toString(), otherUserId.toString(), undefined)
    ).rejects.toMatchObject({ statusCode: 404 });

    mockPaymentFindOne.mockResolvedValueOnce({ _id: new Types.ObjectId(), status: "successful" });
    await expect(
      paymentService.initiatePayment(orderId.toString(), userId.toString(), undefined)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_ALREADY_SETTLED,
    });
  });
});
