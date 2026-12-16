import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { ApiPaymentCode } from "@veyora/types";

const {
  mockOrderFindOne,
  mockPaymentFindOne,
  mockAttemptFindOne,
  mockAttemptCreate,
  mockAttemptUpdateOne,
  mockFetchOrderPayments,
  mockCreatePaymentOrder,
  mockClearCart,
} = vi.hoisted(() => ({
  mockOrderFindOne: vi.fn(),
  mockPaymentFindOne: vi.fn(),
  mockAttemptFindOne: vi.fn(),
  mockAttemptCreate: vi.fn(),
  mockAttemptUpdateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
  mockFetchOrderPayments: vi.fn(),
  mockCreatePaymentOrder: vi.fn(),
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
    findOne: mockAttemptFindOne,
    create: mockAttemptCreate,
    updateOne: mockAttemptUpdateOne,
  },
}));

vi.mock("../modules/payment/providers/payment-provider.factory", () => ({
  PaymentProviderFactory: {
    getProvider: () => ({
      providerName: "razorpay",
      keyId: "rzp_test_key_123",
      fetchOrderPayments: mockFetchOrderPayments,
      createPaymentOrder: mockCreatePaymentOrder,
    }),
  },
}));

vi.mock("../modules/cart/services/cart.service", () => ({
  cartService: { clearCart: mockClearCart },
}));

import { paymentService } from "../modules/payment/services/payment.service";

function makeSortQuery(val: unknown) {
  return {
    sort: vi.fn().mockResolvedValue(val),
  };
}

describe("RZP-007 — Payment Retry & Multi-Attempt Management", () => {
  const userId = new Types.ObjectId();
  const orderId = new Types.ObjectId();

  function makeOrder() {
    return {
      _id: orderId,
      orderNumber: "VY-2026-4001",
      userId,
      guestId: null,
      status: "pending",
      total: 1999,
      pricingSnapshot: { currency: "INR" },
      customerEmail: "buyer@veyora.test",
      customerName: "Ananya",
      shippingAddress: { phone: "9876543210" },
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
      amount: 1999,
      currency: "INR",
      status,
      verificationStatus: "unverified",
      capturedAmount: 0,
      attemptCount: 1,
      activeAttemptId: "att_1",
      error: null as unknown,
      save: vi.fn().mockResolvedValue(undefined),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reconciles prior captured payment on retry instead of creating a duplicate Razorpay order", async () => {
    const order = makeOrder();
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne
      .mockResolvedValueOnce(null) // settled check
      .mockResolvedValueOnce(payment); // active payment
    mockAttemptFindOne.mockReturnValueOnce(
      makeSortQuery({
        _id: new Types.ObjectId(),
        attemptId: "att_1",
        attemptNumber: 1,
        gatewayOrderId: "order_rzp_1",
        status: "created",
      })
    );
    mockFetchOrderPayments.mockResolvedValueOnce([
      {
        gatewayPaymentId: "pay_captured_late",
        gatewayOrderId: "order_rzp_1",
        amountSubunits: 199900,
        currency: "INR",
        status: "captured",
        captured: true,
        amountRefundedSubunits: 0,
      },
    ]);

    await expect(
      paymentService.retryPayment(orderId.toString(), userId.toString(), undefined)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_ALREADY_SETTLED,
    });

    expect(payment.status).toBe("successful");
    expect(order.status).toBe("confirmed");
    expect(mockClearCart).toHaveBeenCalledTimes(1);
    expect(mockCreatePaymentOrder).not.toHaveBeenCalled();
  });

  it("blocks retry when prior attempt is authorized and awaiting capture", async () => {
    const order = makeOrder();
    const payment = makePayment("pending");
    mockOrderFindOne.mockResolvedValueOnce(order);
    mockPaymentFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(payment);
    mockAttemptFindOne.mockReturnValueOnce(
      makeSortQuery({
        _id: new Types.ObjectId(),
        attemptId: "att_1",
        attemptNumber: 1,
        gatewayOrderId: "order_rzp_1",
        status: "created",
      })
    );
    mockFetchOrderPayments.mockResolvedValueOnce([
      {
        gatewayPaymentId: "pay_auth_only",
        gatewayOrderId: "order_rzp_1",
        amountSubunits: 199900,
        currency: "INR",
        status: "authorized",
        captured: false,
        amountRefundedSubunits: 0,
      },
    ]);

    await expect(
      paymentService.retryPayment(orderId.toString(), userId.toString(), undefined)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ApiPaymentCode.PAYMENT_NOT_CAPTURED,
    });

    expect(payment.status).toBe("processing");
    expect(mockCreatePaymentOrder).not.toHaveBeenCalled();
  });

  it("fails closed (503) without superseding if Razorpay lookup fails during retry", async () => {
    mockOrderFindOne.mockResolvedValueOnce(makeOrder());
    mockPaymentFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(makePayment("pending"));
    mockAttemptFindOne.mockReturnValueOnce(
      makeSortQuery({
        _id: new Types.ObjectId(),
        attemptId: "att_1",
        attemptNumber: 1,
        gatewayOrderId: "order_rzp_1",
        status: "created",
      })
    );
    mockFetchOrderPayments.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    await expect(
      paymentService.retryPayment(orderId.toString(), userId.toString(), undefined)
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ApiPaymentCode.PAYMENT_STATUS_UNKNOWN,
    });

    expect(mockAttemptUpdateOne).not.toHaveBeenCalled();
    expect(mockCreatePaymentOrder).not.toHaveBeenCalled();
  });

  it("supersedes unpaid prior attempt and creates a new attempt linked via supersededByAttemptId", async () => {
    const order = makeOrder();
    const payment = makePayment("pending");
    const priorAttemptId = new Types.ObjectId();

    mockOrderFindOne.mockResolvedValueOnce(order).mockResolvedValueOnce(order);
    mockPaymentFindOne
      .mockResolvedValueOnce(null) // retryPayment settled check
      .mockResolvedValueOnce(payment) // retryPayment payment lookup
      .mockResolvedValueOnce(null) // initiatePayment settled check
      .mockResolvedValueOnce(payment); // initiatePayment payment lookup

    mockAttemptFindOne
      .mockReturnValueOnce(
        makeSortQuery({
          _id: priorAttemptId,
          attemptId: "att_1",
          attemptNumber: 1,
          gatewayOrderId: "order_rzp_1",
          status: "created",
        })
      )
      .mockReturnValueOnce(makeSortQuery(null)) // initiatePayment activeAttempt
      .mockReturnValueOnce(makeSortQuery({ attemptNumber: 1 })); // initiatePayment latestAttempt

    mockFetchOrderPayments.mockResolvedValueOnce([]);
    const newAttemptDoc = {
      gatewayOrderId: null as string | null,
      save: vi.fn().mockResolvedValue(undefined),
    };
    mockAttemptCreate.mockResolvedValueOnce(newAttemptDoc);
    mockCreatePaymentOrder.mockResolvedValueOnce({
      gatewayOrderId: "order_rzp_2",
      amountSubunits: 199900,
      currency: "INR",
      receipt: "VY-2026-4001",
    });

    const res = await paymentService.retryPayment(orderId.toString(), userId.toString(), undefined);

    expect(res.gatewayOrderId).toBe("order_rzp_2");
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { _id: priorAttemptId },
      { $set: { status: "superseded" } }
    );
    expect(mockAttemptUpdateOne).toHaveBeenCalledWith(
      { _id: priorAttemptId },
      { $set: { supersededByAttemptId: res.attemptId } }
    );
  });
});
