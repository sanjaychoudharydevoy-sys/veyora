import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import mongoose from "mongoose";
import { releaseExpiredCouponReservations } from "../infrastructure/coupons/coupon-expiration.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Real Infrastructure Integration — Worker Transactional Coupon Expiry & Rollback",
  () => {
    beforeAll(async () => {
      const mongoUri =
        process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test?replicaSet=rs0";
      await mongoose.connect(mongoUri);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    it("rolls back CouponUsage status when Coupon counter update fails inside the transaction", async () => {
      const db = mongoose.connection.db!;
      const couponsCol = db.collection("coupons");
      const usagesCol = db.collection("couponusages");
      const ordersCol = db.collection("orders");

      const couponId = new mongoose.Types.ObjectId();
      const orderId = new mongoose.Types.ObjectId();
      const usageId = new mongoose.Types.ObjectId();
      const code = `WRB-${Date.now()}`;
      const past = new Date(Date.now() - 60_000);

      await couponsCol.insertOne({
        _id: couponId,
        code,
        discountType: "fixed",
        discountValue: 50,
        minimumOrderAmount: 0,
        startsAt: past,
        usageCount: 0,
        reservedCount: 1,
        isActive: true,
        customerUsage: [{ customerIdOrEmail: "wrb@veyora.test", usageCount: 0, reservedCount: 1 }],
        analytics: { totalDiscountGiven: 0, totalRevenueGenerated: 0, lastUsedAt: null },
      });
      await ordersCol.insertOne({
        _id: orderId,
        orderNumber: `VY-WRB-${Date.now()}`,
        customerEmail: "wrb@veyora.test",
        status: "pending",
      });
      await usagesCol.insertOne({
        _id: usageId,
        couponId,
        couponCode: code,
        orderId,
        customerEmail: "wrb@veyora.test",
        discountAmount: 50,
        orderTotal: 500,
        status: "reserved",
        reservedAt: past,
        expiresAt: past,
      });

      // Inject a write failure on the coupons collection during the sweep
      const origCollection = db.collection.bind(db);
      const collectionSpy = vi.spyOn(db, "collection").mockImplementation((name: string) => {
        const col = origCollection(name);
        if (name === "coupons") {
          return new Proxy(col, {
            get(target, prop) {
              if (prop === "updateOne") {
                return vi
                  .fn()
                  .mockRejectedValueOnce(new Error("Injected coupon counter write failure"));
              }
              return Reflect.get(target, prop);
            },
          });
        }
        return col;
      });

      try {
        const res = await releaseExpiredCouponReservations(new Date(), 50);
        expect(res.failed).toBe(1);
        expect(res.released).toBe(0);

        const usageAfter = await usagesCol.findOne({ _id: usageId });
        const couponAfter = await couponsCol.findOne({ _id: couponId });
        expect(usageAfter?.status).toBe("reserved");
        expect(couponAfter?.reservedCount).toBe(1);
      } finally {
        collectionSpy.mockRestore();
        await usagesCol.deleteOne({ _id: usageId });
        await ordersCol.deleteOne({ _id: orderId });
        await couponsCol.deleteOne({ _id: couponId });
      }
    });
  }
);
