import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import { Order } from "../modules/checkout/models/order.model";
import { Payment } from "../modules/payment/models/payment.model";
import { PaymentAttempt } from "../modules/payment/models/payment-attempt.model";
import { WebhookEvent } from "../modules/payment/models/webhook-event.model";
import { paymentService } from "../modules/payment/services/payment.service";
import { paymentReconciliationService } from "../modules/payment/services/payment-reconciliation.service";
import { PaymentProviderFactory } from "../modules/payment/providers/payment-provider.factory";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "RZP-015 Real Replica-Set Integration — Payment Concurrency, Idempotency & Races",
  () => {
    beforeAll(async () => {
      const mongoUri =
        process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test?replicaSet=rs0";
      await mongoose.connect(mongoUri);
      await Promise.all([
        Order.syncIndexes(),
        Payment.syncIndexes(),
        PaymentAttempt.syncIndexes(),
        WebhookEvent.syncIndexes(),
      ]);
    });

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    async function createPendingOrder(total = 2500) {
      const userId = new Types.ObjectId();
      const order = await Order.create({
        orderNumber: `VEY-RZP-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        userId,
        customerEmail: "rzp-test@veyora.test",
        customerName: "RZP Concurrency User",
        items: [
          {
            productId: new Types.ObjectId(),
            title: "Test Kurta",
            sku: "SKU-RZP-1",
            price: total,
            quantity: 1,
            subtotal: total,
          },
        ],
        subtotal: total,
        discount: 0,
        shippingFee: 0,
        tax: 0,
        total,
        currency: "INR",
        status: "pending",
        paymentMethod: "razorpay",
        paymentStatus: "pending",
        shippingAddress: {
          firstName: "Test",
          lastName: "User",
          street: "123 Test St",
          city: "Jaipur",
          state: "RJ",
          postalCode: "302001",
          country: "IN",
          phone: "9999999999",
        },
      });
      return { order, userId: userId.toString() };
    }

    it("deduplicates concurrent initiatePayment requests for the same order", async () => {
      const { order, userId } = await createPendingOrder(2500);
      let createCalls = 0;

      vi.spyOn(PaymentProviderFactory, "getProvider").mockReturnValue({
        providerName: "razorpay",
        keyId: "rzp_test_123",
        createPaymentOrder: vi.fn().mockImplementation(async () => {
          createCalls += 1;
          return {
            gatewayOrderId: `order_rzp_${createCalls}_${Date.now()}`,
            amountSubunits: 250000,
            currency: "INR",
          };
        }),
      } as never);

      const [r1, r2] = await Promise.allSettled([
        paymentService.initiatePayment(order._id.toString(), userId, undefined, "razorpay", "INR"),
        paymentService.initiatePayment(order._id.toString(), userId, undefined, "razorpay", "INR"),
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);

      const attempts = await PaymentAttempt.find({ orderId: order._id });
      expect(attempts.length).toBe(1);
    });

    it("prevents two concurrent refunds from exceeding the captured payment amount", async () => {
      const { order, userId } = await createPendingOrder(1000);
      const payment = await Payment.create({
        orderId: order._id,
        userId: new Types.ObjectId(userId),
        provider: "razorpay",
        amount: 1000,
        capturedAmount: 1000,
        refundedAmount: 0,
        currency: "INR",
        status: "successful",
        gatewayOrderId: `order_ref_${Date.now()}`,
        gatewayPaymentId: `pay_ref_${Date.now()}`,
      });
      order.status = "confirmed";
      await order.save();

      vi.spyOn(PaymentProviderFactory, "getProvider").mockReturnValue({
        providerName: "razorpay",
        initiateRefund: vi.fn().mockImplementation(async (params) => ({
          gatewayRefundId: `rfnd_${crypto.randomBytes(4).toString("hex")}`,
          status: "processed",
          amountSubunits: params.amountSubunits,
        })),
      } as never);

      const [ref1, ref2] = await Promise.allSettled([
        paymentService.initiateRefund(
          order._id.toString(),
          700,
          "Partial 1",
          { id: "admin-1", email: "admin@veyora.test" },
          "key-ref-1"
        ),
        paymentService.initiateRefund(
          order._id.toString(),
          700,
          "Partial 2",
          { id: "admin-1", email: "admin@veyora.test" },
          "key-ref-2"
        ),
      ]);

      const successes = [ref1, ref2].filter((r) => r.status === "fulfilled");
      const failures = [ref1, ref2].filter((r) => r.status === "rejected");
      expect(successes.length).toBe(1);
      expect(failures.length).toBe(1);

      const updated = await Payment.findById(payment._id);
      const totalCommitted = (updated?.refunds || [])
        .filter((r) => r.status === "processed" || r.status === "pending")
        .reduce((s, r) => s + r.amount, 0);
      expect(totalCommitted).toBe(700);
    });

    it("handles duplicate webhook delivery idempotently under concurrency", async () => {
      const { order, userId } = await createPendingOrder(1500);
      const gwOrderId = `order_wh_${Date.now()}`;
      const gwPaymentId = `pay_wh_${Date.now()}`;
      await Payment.create({
        orderId: order._id,
        userId: new Types.ObjectId(userId),
        provider: "razorpay",
        amount: 1500,
        currency: "INR",
        status: "pending",
        gatewayOrderId: gwOrderId,
      });
      await PaymentAttempt.create({
        attemptId: `att_${Date.now()}`,
        orderId: order._id,
        gatewayOrderId: gwOrderId,
        amount: 1500,
        currency: "INR",
        status: "created",
      });

      vi.spyOn(PaymentProviderFactory, "getProvider").mockReturnValue({
        providerName: "razorpay",
        verifyWebhookSignature: vi.fn().mockReturnValue(true),
      } as never);

      const eventPayload = {
        id: `evt_conc_${Date.now()}`,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: gwPaymentId,
              order_id: gwOrderId,
              amount: 150000,
              currency: "INR",
              status: "captured",
              captured: true,
            },
          },
        },
      };
      const rawBody = JSON.stringify(eventPayload);

      const [w1, w2] = await Promise.allSettled([
        paymentService.handleWebhook("razorpay", rawBody, "sig", eventPayload, eventPayload.id),
        paymentService.handleWebhook("razorpay", rawBody, "sig", eventPayload, eventPayload.id),
      ]);

      const fulfilled = [w1, w2].filter((r) => r.status === "fulfilled");
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);

      const updatedOrder = await Order.findById(order._id);
      expect(updatedOrder?.status).toBe("confirmed");
      expect(await WebhookEvent.countDocuments({ eventId: eventPayload.id })).toBe(1);
    });

    it("keeps state consistent when reconciliation races with webhook capture", async () => {
      const { order, userId } = await createPendingOrder(1800);
      const gwOrderId = `order_race_${Date.now()}`;
      const gwPaymentId = `pay_race_${Date.now()}`;
      await Payment.create({
        orderId: order._id,
        userId: new Types.ObjectId(userId),
        provider: "razorpay",
        amount: 1800,
        currency: "INR",
        status: "pending",
        gatewayOrderId: gwOrderId,
      });
      await PaymentAttempt.create({
        attemptId: `att_race_${Date.now()}`,
        orderId: order._id,
        gatewayOrderId: gwOrderId,
        amount: 1800,
        currency: "INR",
        status: "unknown",
      });

      vi.spyOn(PaymentProviderFactory, "getProvider").mockReturnValue({
        providerName: "razorpay",
        verifyWebhookSignature: vi.fn().mockReturnValue(true),
        fetchOrderPayments: vi.fn().mockResolvedValue([
          {
            gatewayPaymentId: gwPaymentId,
            gatewayOrderId: gwOrderId,
            status: "captured",
            captured: true,
            amountSubunits: 180000,
            currency: "INR",
          },
        ]),
      } as never);

      const eventPayload = {
        id: `evt_race_${Date.now()}`,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: gwPaymentId,
              order_id: gwOrderId,
              amount: 180000,
              currency: "INR",
              status: "captured",
              captured: true,
            },
          },
        },
      };

      await Promise.allSettled([
        paymentReconciliationService.reconcilePaymentForOrder(order._id.toString()),
        paymentService.handleWebhook(
          "razorpay",
          JSON.stringify(eventPayload),
          "sig",
          eventPayload,
          eventPayload.id
        ),
      ]);

      const finalOrder = await Order.findById(order._id);
      const finalPayment = await Payment.findOne({ orderId: order._id });
      expect(finalOrder?.status).toBe("confirmed");
      expect(finalPayment?.status).toBe("successful");
    });
  }
);
