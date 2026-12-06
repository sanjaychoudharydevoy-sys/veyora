import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { Coupon } from "../modules/coupon/models/coupon.model";
import { CouponUsage } from "../modules/coupon/models/coupon-usage.model";
import { couponService } from "../modules/coupon/services/coupon.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Real Infrastructure Integration — MongoDB Replica Set Coupon Concurrency",
  () => {
    beforeAll(async () => {
      const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test";
      await mongoose.connect(mongoUri);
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
  }
);
