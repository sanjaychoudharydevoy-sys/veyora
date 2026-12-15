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

  it("handles worker deferRecord DB failure and zero matchedCount without swallowing errors", async () => {
    const pendingOrderId = new mongoose.Types.ObjectId();
    const cancelledOrderId = new mongoose.Types.ObjectId();
    const couponId = new mongoose.Types.ObjectId();

    const usagesCol = {
      find: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([
              {
                _id: new mongoose.Types.ObjectId(),
                couponId,
                couponCode: "WRK-DEF",
                orderId: pendingOrderId,
                customerEmail: "pend@veyora.test",
                discountAmount: 50,
                orderTotal: 500,
                status: "reserved",
                deferCount: 0,
              },
              {
                _id: new mongoose.Types.ObjectId(),
                couponId,
                couponCode: "WRK-DEF",
                orderId: cancelledOrderId,
                customerEmail: "can@veyora.test",
                discountAmount: 50,
                orderTotal: 500,
                status: "reserved",
                deferCount: 0,
              },
            ]),
          }),
        }),
      }),
      updateOne: vi.fn().mockRejectedValueOnce(new Error("DB unavailable during defer")),
      findOneAndUpdate: vi.fn().mockResolvedValue({ ok: 1 }),
    };
    const couponsCol = { updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const ordersCol = {
      findOne: vi.fn(async ({ _id }: { _id: mongoose.Types.ObjectId }) =>
        _id.equals(cancelledOrderId) ? { _id, status: "cancelled" } : { _id, status: "pending" }
      ),
    };
    const paymentsCol = {
      find: vi.fn(({ orderId }: { orderId: mongoose.Types.ObjectId }) => ({
        toArray: vi
          .fn()
          .mockResolvedValue(orderId.equals(pendingOrderId) ? [{ status: "pending" }] : []),
      })),
    };
    const fakeDb = {
      collection: (name: string) => {
        if (name === "couponusages") return usagesCol;
        if (name === "coupons") return couponsCol;
        if (name === "orders") return ordersCol;
        return paymentsCol;
      },
    } as unknown as mongoose.mongo.Db;

    // 1. updateOne throws -> failed === 1, deferred === 0, cancelled record still released
    const errRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(errRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 0, failed: 1 });

    // 2. updateOne returns matchedCount: 0 (concurrent transition) -> skipped (deferred === 0, failed === 0)
    usagesCol.updateOne = vi.fn().mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });
    const concRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(concRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 0, failed: 0 });

    // 3. updateOne returns matchedCount: 1 -> deferred === 1, failed === 0
    usagesCol.updateOne = vi.fn().mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
    const okRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(okRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 1, failed: 0 });

    // 4. updateOne unavailable -> failed === 1, deferred === 0
    const noUpdateDb = {
      collection: (name: string) => {
        if (name === "couponusages") {
          return { find: usagesCol.find, findOneAndUpdate: usagesCol.findOneAndUpdate };
        }
        if (name === "coupons") return couponsCol;
        if (name === "orders") return ordersCol;
        return paymentsCol;
      },
    } as unknown as mongoose.mongo.Db;
    const unavailRes = await releaseExpiredCouponReservations(new Date(), 50, noUpdateDb);
    expect(unavailRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 0, failed: 1 });
  });

  it("returns failed (never deferred) when MongoDB is disconnected without dbOverride", async () => {
    const orderId = new mongoose.Types.ObjectId();
    const couponId = new mongoose.Types.ObjectId();
    const usagesCol = {
      find: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([
              {
                _id: new mongoose.Types.ObjectId(),
                couponId,
                couponCode: "DISCONN",
                orderId,
                customerEmail: "d@veyora.test",
                discountAmount: 50,
                orderTotal: 500,
                status: "reserved",
                deferCount: 0,
              },
            ]),
          }),
        }),
      }),
      updateOne: async () => ({ matchedCount: 1 }),
    };
    const ordersCol = {
      findOne: vi.fn().mockResolvedValue({ _id: orderId, status: "pending" }),
    };
    const paymentsCol = {
      find: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ status: "pending" }]),
      }),
    };
    const fakeConnDb = {
      collection: (name: string) => {
        if (name === "couponusages") return usagesCol;
        if (name === "orders") return ordersCol;
        if (name === "payments") return paymentsCol;
        return { updateOne: vi.fn() };
      },
    } as unknown as mongoose.mongo.Db;

    let readyStateReads = 0;
    const readySpy = vi.spyOn(mongoose.connection, "readyState", "get").mockImplementation(() => {
      readyStateReads += 1;
      return readyStateReads === 1 ? 1 : 0;
    });
    const connWithMutableDb = mongoose.connection as unknown as {
      db: mongoose.mongo.Db | undefined;
    };
    const prevDb = connWithMutableDb.db;
    connWithMutableDb.db = fakeConnDb;
    try {
      const res = await releaseExpiredCouponReservations(new Date(), 50);
      expect(res).toEqual({ scanned: 1, released: 0, finalized: 0, deferred: 0, failed: 1 });
    } finally {
      readySpy.mockRestore();
      connWithMutableDb.db = prevDb;
    }
  });

  it("handles missing orderId deferral outcomes (matchedCount 1, throws, matchedCount 0) while processing other actionable records", async () => {
    const couponId = new mongoose.Types.ObjectId();
    const cancelledOrderId = new mongoose.Types.ObjectId();
    const missingOrderUsage = {
      _id: new mongoose.Types.ObjectId(),
      couponId,
      couponCode: "MISSING-OID",
      orderId: undefined,
      customerEmail: "missing@veyora.test",
      discountAmount: 50,
      orderTotal: 500,
      status: "reserved",
      deferCount: 0,
    };
    const actionableUsage = {
      _id: new mongoose.Types.ObjectId(),
      couponId,
      couponCode: "MISSING-OID",
      orderId: cancelledOrderId,
      customerEmail: "actionable@veyora.test",
      discountAmount: 50,
      orderTotal: 500,
      status: "reserved",
      deferCount: 0,
    };

    const usagesCol = {
      find: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([missingOrderUsage, actionableUsage]),
          }),
        }),
      }),
      updateOne: vi.fn(),
      findOneAndUpdate: vi.fn().mockResolvedValue({ ok: 1 }),
    };
    const couponsCol = { updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const ordersCol = {
      findOne: vi.fn().mockResolvedValue({ _id: cancelledOrderId, status: "cancelled" }),
    };
    const paymentsCol = {
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
    };
    const fakeDb = {
      collection: (name: string) => {
        if (name === "couponusages") return usagesCol;
        if (name === "coupons") return couponsCol;
        if (name === "orders") return ordersCol;
        return paymentsCol;
      },
    } as unknown as mongoose.mongo.Db;

    // 1. Missing orderId + updateOne matchedCount: 1 -> deferred: 1, failed: 0, actionable released: 1
    usagesCol.updateOne = vi.fn().mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
    const deferredRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(deferredRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 1, failed: 0 });

    // 2. Missing orderId + updateOne throws -> deferred: 0, failed: 1, actionable released: 1
    usagesCol.updateOne = vi.fn().mockRejectedValueOnce(new Error("DB error on missing orderId"));
    const failedRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(failedRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 0, failed: 1 });

    // 3. Missing orderId + updateOne matchedCount: 0 -> skipped (deferred: 0, failed: 0), actionable released: 1
    usagesCol.updateOne = vi.fn().mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });
    const skippedRes = await releaseExpiredCouponReservations(new Date(), 50, fakeDb);
    expect(skippedRes).toEqual({ scanned: 2, released: 1, finalized: 0, deferred: 0, failed: 0 });
  });
});
