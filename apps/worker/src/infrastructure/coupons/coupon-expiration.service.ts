import mongoose from "mongoose";
import { logger } from "@veyora/utils";

export interface CouponExpirationSweepResult {
  scanned: number;
  released: number;
  finalized: number;
}

/**
 * Bounded, idempotent sweep for expired coupon reservations.
 * Re-reads authoritative Order and Payment state before releasing any reservation
 * so a captured payment crossing the expiry boundary is finalized rather than released.
 */
export async function releaseExpiredCouponReservations(
  now: Date = new Date(),
  batchSize = 50,
  dbOverride?: mongoose.mongo.Db
): Promise<CouponExpirationSweepResult> {
  const db = dbOverride || (mongoose.connection.readyState === 1 ? mongoose.connection.db : null);
  if (!db) {
    throw new Error("MongoDB is not connected in worker for coupon expiration sweep");
  }
  const usagesCol = db.collection("couponusages");
  const couponsCol = db.collection("coupons");
  const ordersCol = db.collection("orders");
  const paymentsCol = db.collection("payments");

  const expiredDocs = await usagesCol
    .find({
      status: "reserved",
      expiresAt: { $lte: now },
    })
    .limit(batchSize)
    .toArray();

  let released = 0;
  let finalized = 0;

  for (const doc of expiredDocs) {
    if (!doc.orderId) continue;

    const [order, successfulPayment] = await Promise.all([
      ordersCol.findOne({ _id: doc.orderId }),
      paymentsCol.findOne({ orderId: doc.orderId, status: "successful" }),
    ]);

    const patronId = String(doc.userId || doc.customerEmail || "").toLowerCase();

    if (order?.status === "confirmed" || successfulPayment) {
      const transitioned = await usagesCol.findOneAndUpdate(
        { _id: doc._id, status: "reserved" },
        { $set: { status: "applied", appliedAt: now, updatedAt: now } }
      );
      if (transitioned) {
        await couponsCol.updateOne(
          { _id: doc.couponId },
          {
            $inc: {
              usageCount: 1,
              reservedCount: -1,
              "analytics.totalDiscountGiven": Number(doc.discountAmount || 0),
              "analytics.totalRevenueGenerated": Number(doc.orderTotal || 0),
            },
            $set: { "analytics.lastUsedAt": now },
          }
        );
        await couponsCol.updateOne(
          { _id: doc.couponId, reservedCount: { $lt: 0 } },
          { $set: { reservedCount: 0 } }
        );
        if (patronId) {
          await couponsCol.updateOne(
            { _id: doc.couponId, "customerUsage.customerIdOrEmail": patronId },
            {
              $inc: {
                "customerUsage.$.usageCount": 1,
                "customerUsage.$.reservedCount": -1,
              },
              $set: { "customerUsage.$.lastUsedAt": now },
            }
          );
        }
        finalized += 1;
      }
      continue;
    }

    const expiredTransition = await usagesCol.findOneAndUpdate(
      { _id: doc._id, status: "reserved" },
      { $set: { status: "expired", revertedAt: now, updatedAt: now } }
    );

    if (expiredTransition) {
      await couponsCol.updateOne(
        { _id: doc.couponId, reservedCount: { $gt: 0 } },
        { $inc: { reservedCount: -1 } }
      );
      if (patronId) {
        await couponsCol.updateOne(
          {
            _id: doc.couponId,
            "customerUsage.customerIdOrEmail": patronId,
            "customerUsage.reservedCount": { $gt: 0 },
          },
          { $inc: { "customerUsage.$.reservedCount": -1 } }
        );
      }
      released += 1;
    }
  }

  logger.info("COUPON_EXPIRATION_SWEEP", "Completed coupon reservation expiration sweep", {
    scanned: expiredDocs.length,
    released,
    finalized,
  });

  return {
    scanned: expiredDocs.length,
    released,
    finalized,
  };
}
