import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import { releaseExpiredCouponReservations } from "../infrastructure/coupons/coupon-expiration.service";

describe("Worker Coupon Reservation Expiration Sweep", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("releases expired pending reservations and finalizes paid orders crossing expiry", async () => {
    const expiredOrderId = new mongoose.Types.ObjectId();
    const paidOrderId = new mongoose.Types.ObjectId();
    const couponId = new mongoose.Types.ObjectId();

    const usagesCol = {
      find: vi.fn().mockReturnValue({
        limit: vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue([
            {
              _id: new mongoose.Types.ObjectId(),
              couponId,
              orderId: expiredOrderId,
              customerEmail: "abandoned@veyora.test",
              discountAmount: 100,
              orderTotal: 1000,
              status: "reserved",
            },
            {
              _id: new mongoose.Types.ObjectId(),
              couponId,
              orderId: paidOrderId,
              customerEmail: "paid@veyora.test",
              discountAmount: 100,
              orderTotal: 1000,
              status: "reserved",
            },
          ]),
        }),
      }),
      findOneAndUpdate: vi.fn().mockResolvedValue({ ok: 1 }),
    };

    const couponsCol = {
      updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    const ordersCol = {
      findOne: vi.fn(async ({ _id }: { _id: mongoose.Types.ObjectId }) => {
        if (_id.equals(paidOrderId)) return { _id, status: "confirmed" };
        return { _id, status: "pending" };
      }),
    };

    const paymentsCol = {
      findOne: vi.fn().mockResolvedValue(null),
    };

    const fakeDb = {
      collection: (name: string) => {
        if (name === "couponusages") return usagesCol;
        if (name === "coupons") return couponsCol;
        if (name === "orders") return ordersCol;
        return paymentsCol;
      },
    } as unknown as mongoose.mongo.Db;

    const result = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(result).toEqual({ scanned: 2, released: 1, finalized: 1, deferred: 0, failed: 0 });
    expect(usagesCol.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(couponsCol.updateOne).toHaveBeenCalled();
  });
});
