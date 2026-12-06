import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { Coupon } from "../modules/coupon/models/coupon.model";
import { CouponUsage } from "../modules/coupon/models/coupon-usage.model";
import { Order } from "../modules/checkout/models/order.model";
import { Payment } from "../modules/payment/models/payment.model";
import { WebhookEvent } from "../modules/payment/models/webhook-event.model";
import { couponService } from "../modules/coupon/services/coupon.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Real Infrastructure Integration — MongoDB Replica Set Coupon, Expiry & Transaction Guarantees",
  () => {
    beforeAll(async () => {
      const mongoUri =
        process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test?replicaSet=rs0";
      await mongoose.connect(mongoUri);
      await Promise.all([
        Coupon.syncIndexes(),
        CouponUsage.syncIndexes(),
        Order.syncIndexes(),
        WebhookEvent.syncIndexes(),
      ]);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    it("prevents concurrent reservations from exceeding global usageLimit", async () => {
      const code = `RACE-${Date.now()}`;
      const coupon = await Coupon.create({
        code,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 1,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const orderA = new mongoose.Types.ObjectId().toString();
      const orderB = new mongoose.Types.ObjectId().toString();

      const results = await Promise.allSettled([
        couponService.reserveCouponUsage(code, {
          orderId: orderA,
          customerEmail: "a@veyora.test",
          discountAmount: 100,
          orderTotal: 1000,
        }),
        couponService.reserveCouponUsage(code, {
          orderId: orderB,
          customerEmail: "b@veyora.test",
          discountAmount: 100,
          orderTotal: 1000,
        }),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    });

    it("prevents concurrent reservations from the same customer exceeding perCustomerLimit", async () => {
      const code = `CUST-RACE-${Date.now()}`;
      const coupon = await Coupon.create({
        code,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 10,
        perCustomerLimit: 1,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const orderA = new mongoose.Types.ObjectId().toString();
      const orderB = new mongoose.Types.ObjectId().toString();

      const results = await Promise.allSettled([
        couponService.reserveCouponUsage(code, {
          orderId: orderA,
          customerEmail: "same@veyora.test",
          discountAmount: 100,
          orderTotal: 1000,
        }),
        couponService.reserveCouponUsage(code, {
          orderId: orderB,
          customerEmail: "same@veyora.test",
          discountAmount: 100,
          orderTotal: 1000,
        }),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

      const refreshed = await Coupon.findById(coupon._id);
      expect(refreshed?.reservedCount).toBe(1);

      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    });

    it("handles duplicate reservation for the same order idempotently and rolls back on aborted transaction", async () => {
      const code = `TX-ROLLBACK-${Date.now()}`;
      const coupon = await Coupon.create({
        code,
        discountType: "fixed",
        discountValue: 50,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 5,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const orderId = new mongoose.Types.ObjectId().toString();
      await Promise.all([
        couponService.reserveCouponUsage(code, {
          orderId,
          customerEmail: "idem@veyora.test",
          discountAmount: 50,
          orderTotal: 500,
        }),
        couponService.reserveCouponUsage(code, {
          orderId,
          customerEmail: "idem@veyora.test",
          discountAmount: 50,
          orderTotal: 500,
        }),
      ]);

      let refreshed = await Coupon.findById(coupon._id);
      expect(refreshed?.reservedCount).toBe(1);

      // Explicit transaction abort must roll back reservedCount
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await couponService.reserveCouponUsage(
            code,
            {
              orderId: new mongoose.Types.ObjectId().toString(),
              customerEmail: "abort@veyora.test",
              discountAmount: 50,
              orderTotal: 500,
            },
            session
          );
          throw new Error("Simulated downstream write failure");
        });
      } catch {
        // Expected abort
      } finally {
        await session.endSession();
      }

      refreshed = await Coupon.findById(coupon._id);
      expect(refreshed?.reservedCount).toBe(1);

      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    });

    it("applies payment-state-aware expiry (defers pending, finalizes successful, releases failed/abandoned)", async () => {
      const code = `EXP-STATE-${Date.now()}`;
      const coupon = await Coupon.create({
        code,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 10,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const makeOrder = async (status: "pending" | "confirmed" | "cancelled") =>
        Order.create({
          orderNumber: `VY-RS-${Math.floor(100000 + Math.random() * 899999)}`,
          customerEmail: `${status}@veyora.test`,
          customerName: "Replica Test",
          items: [],
          shippingAddress: {
            firstName: "A",
            lastName: "B",
            street: "123 St",
            city: "Mumbai",
            state: "MH",
            postalCode: "400001",
            country: "IN",
          },
          billingAddress: {
            firstName: "A",
            lastName: "B",
            street: "123 St",
            city: "Mumbai",
            state: "MH",
            postalCode: "400001",
            country: "IN",
          },
          shippingMethod: "standard",
          shippingCost: 0,
          subtotal: 500,
          discount: 100,
          tax: 32,
          total: 432,
          couponCode: code,
          status,
        });

      const pendingOrder = await makeOrder("pending");
      const paidOrder = await makeOrder("confirmed");
      const failedOrder = await makeOrder("pending");

      await Payment.create({
        orderId: pendingOrder._id,
        orderNumber: pendingOrder.orderNumber,
        amount: 432,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: `gw_pend_${Date.now()}`,
        status: "pending",
      });
      await Payment.create({
        orderId: failedOrder._id,
        orderNumber: failedOrder.orderNumber,
        amount: 432,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: `gw_fail_${Date.now()}`,
        status: "failed",
      });

      for (const ord of [pendingOrder, paidOrder, failedOrder]) {
        await couponService.reserveCouponUsage(code, {
          orderId: ord._id.toString(),
          orderNumber: ord.orderNumber,
          customerEmail: ord.customerEmail,
          discountAmount: 100,
          orderTotal: 500,
        });
      }

      await CouponUsage.updateMany(
        { couponId: coupon._id },
        { $set: { expiresAt: new Date(Date.now() - 10_000) } }
      );

      const sweep = await couponService.releaseExpiredReservations(new Date(), 2);
      expect(sweep.deferred).toBeGreaterThanOrEqual(1);
      expect(sweep.finalized).toBe(1);
      expect(sweep.released).toBe(1);

      const refreshed = await Coupon.findById(coupon._id);
      expect(refreshed?.reservedCount).toBe(1); // Only pendingOrder remains reserved
      expect(refreshed?.usageCount).toBe(1); // paidOrder finalized

      await Payment.deleteMany({
        orderId: { $in: [pendingOrder._id, paidOrder._id, failedOrder._id] },
      });
      await Order.deleteMany({ _id: { $in: [pendingOrder._id, paidOrder._id, failedOrder._id] } });
      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    });
  }
);
