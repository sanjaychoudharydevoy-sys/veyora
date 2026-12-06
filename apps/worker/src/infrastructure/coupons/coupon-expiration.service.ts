import mongoose from "mongoose";
import { logger } from "@veyora/utils";

export interface CouponExpirationSweepResult {
  scanned: number;
  released: number;
  finalized: number;
  deferred: number;
}

/**
 * Cursor-paginated, payment-state-aware sweep for expired coupon reservations.
 * - Successful/confirmed payment -> finalize coupon usage.
 * - Pending/processing payment or missing order -> defer (never release).
 * - Cancelled order, definitively failed payment, or abandoned unpaid order -> release.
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

  let scanned = 0;
  let released = 0;
  let finalized = 0;
  let deferred = 0;
  let lastId: unknown = null;
  const maxPages = 20;

  for (let page = 0; page < maxPages; page++) {
    const filter: Record<string, unknown> = {
      status: "reserved",
      expiresAt: { $lte: now },
    };
    if (lastId) {
      filter._id = { $gt: lastId };
    }

    const cursor = usagesCol.find(filter);
    const sorted = typeof cursor.sort === "function" ? cursor.sort({ _id: 1 }) : cursor;
    const expiredDocs = await sorted.limit(batchSize).toArray();

    if (expiredDocs.length === 0) break;
    scanned += expiredDocs.length;

    for (const doc of expiredDocs) {
      lastId = doc._id;
      if (!doc.orderId) {
        deferred += 1;
        logger.error("COUPON_EXPIRATION_ALERT", "Coupon reservation missing orderId; deferring.", {
          usageId: String(doc._id),
          couponCode: doc.couponCode,
        });
        continue;
      }

      const [order, payments] = await Promise.all([
        ordersCol.findOne({ _id: doc.orderId }),
        typeof paymentsCol.find === "function"
          ? paymentsCol.find({ orderId: doc.orderId }).toArray()
          : paymentsCol
              .findOne({ orderId: doc.orderId, status: "successful" })
              .then((p) => (p ? [p] : [])),
      ]);

      if (!order) {
        deferred += 1;
        logger.error(
          "COUPON_EXPIRATION_ALERT",
          "Order missing for expired coupon reservation; deferring.",
          {
            usageId: String(doc._id),
            orderId: String(doc.orderId),
            couponCode: doc.couponCode,
          }
        );
        continue;
      }

      const patronId = String(doc.userId || doc.customerEmail || "").toLowerCase();
      const hasSuccessfulPayment =
        order.status === "confirmed" || payments.some((p) => p && p.status === "successful");

      if (hasSuccessfulPayment) {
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

      const hasUncertainPayment = payments.some(
        (p) => p && (p.status === "pending" || p.status === "processing")
      );
      if (order.status !== "cancelled" && hasUncertainPayment) {
        deferred += 1;
        logger.warn(
          "COUPON_EXPIRATION_DEFERRED",
          "Deferring expired coupon reservation with pending/processing payment.",
          {
            orderId: String(doc.orderId),
            couponCode: doc.couponCode,
          }
        );
        continue;
      }

      const targetStatus = order.status === "cancelled" ? "reverted" : "expired";
      const expiredTransition = await usagesCol.findOneAndUpdate(
        { _id: doc._id, status: "reserved" },
        { $set: { status: targetStatus, revertedAt: now, updatedAt: now } }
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

    if (expiredDocs.length < batchSize) break;
  }

  logger.info("COUPON_EXPIRATION_SWEEP", "Completed coupon reservation expiration sweep", {
    scanned,
    released,
    finalized,
    deferred,
  });

  return {
    scanned,
    released,
    finalized,
    deferred,
  };
}
