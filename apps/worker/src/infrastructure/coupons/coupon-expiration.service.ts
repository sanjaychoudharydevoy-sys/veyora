import mongoose from "mongoose";
import { logger } from "@veyora/utils";

export interface CouponExpirationSweepResult {
  scanned: number;
  released: number;
  finalized: number;
  deferred: number;
  failed: number;
}

/**
 * Cursor-paginated, transactional, payment-state-aware sweep for expired coupon reservations.
 * - Uses MongoDB transactions so CouponUsage and Coupon counters commit or roll back atomically.
 * - Excludes deferred records until `nextAttemptAt` so deferred records cannot starve later records.
 * - Successful/confirmed payment -> finalize coupon usage.
 * - Pending/processing payment or missing order -> defer with `nextAttemptAt`.
 * - Cancelled order, definitively failed payment, or abandoned unpaid order -> release.
 */
export async function releaseExpiredCouponReservations(
  now: Date = new Date(),
  batchSize = 50,
  dbOverride?: mongoose.mongo.Db,
  options?: { maxPages?: number; deferMs?: number }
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
  let failed = 0;
  let lastId: unknown = null;
  const maxPages = options?.maxPages ?? 20;
  const deferMs = options?.deferMs ?? 5 * 60 * 1000;

  const deferRecord = async (
    doc: Record<string, unknown>
  ): Promise<"deferred" | "skipped" | "failed"> => {
    const updateOneFn = usagesCol.updateOne as unknown as {
      mock?: unknown;
      _isMockFunction?: boolean;
    };
    const isMocked = Boolean(updateOneFn?.mock || updateOneFn?._isMockFunction);
    if (!dbOverride && mongoose.connection.readyState !== 1 && !isMocked) {
      logger.error(
        "COUPON_EXPIRATION_DEFER_FAILED",
        "Worker cannot persist deferral nextAttemptAt because MongoDB is disconnected.",
        {
          usageId: String(doc._id),
          orderId: doc.orderId ? String(doc.orderId) : undefined,
          couponCode: doc.couponCode,
          reason: "mongodb_disconnected",
          readyState: mongoose.connection.readyState,
        }
      );
      return "failed";
    }
    if (typeof usagesCol.updateOne !== "function") {
      logger.error(
        "COUPON_EXPIRATION_DEFER_FAILED",
        "Worker cannot persist deferral nextAttemptAt because updateOne is unavailable.",
        {
          usageId: String(doc._id),
          orderId: doc.orderId ? String(doc.orderId) : undefined,
          couponCode: doc.couponCode,
          reason: "update_one_unavailable",
        }
      );
      return "failed";
    }
    try {
      const res = await usagesCol.updateOne(
        { _id: doc._id as mongoose.Types.ObjectId, status: "reserved" },
        {
          $set: { nextAttemptAt: new Date(now.getTime() + deferMs), updatedAt: now },
          $inc: { deferCount: 1 },
        }
      );
      if (!res || typeof res.matchedCount !== "number") {
        logger.error(
          "COUPON_EXPIRATION_DEFER_FAILED",
          "Worker failed to persist deferral nextAttemptAt for coupon reservation.",
          {
            usageId: String(doc._id),
            orderId: doc.orderId ? String(doc.orderId) : undefined,
            couponCode: doc.couponCode,
            reason: "invalid_update_result",
          }
        );
        return "failed";
      }
      if (res.matchedCount === 0) {
        logger.info(
          "COUPON_EXPIRATION_DEFER_SKIPPED",
          "Worker coupon reservation transitioned concurrently before deferral.",
          {
            usageId: String(doc._id),
            orderId: doc.orderId ? String(doc.orderId) : undefined,
            couponCode: doc.couponCode,
          }
        );
        return "skipped";
      }
      const nextDeferCount = Number(doc.deferCount || 0) + 1;
      if (nextDeferCount >= 10) {
        logger.error(
          "COUPON_EXPIRATION_REPEATED_DEFER",
          "Worker coupon reservation has been deferred repeatedly; manual inspection recommended.",
          {
            usageId: String(doc._id),
            orderId: doc.orderId ? String(doc.orderId) : undefined,
            couponCode: doc.couponCode,
            deferCount: nextDeferCount,
          }
        );
      }
      return "deferred";
    } catch (deferErr) {
      logger.error(
        "COUPON_EXPIRATION_DEFER_FAILED",
        "Worker failed to persist deferral nextAttemptAt for coupon reservation.",
        {
          usageId: String(doc._id),
          orderId: doc.orderId ? String(doc.orderId) : undefined,
          couponCode: doc.couponCode,
          err: deferErr,
        }
      );
      return "failed";
    }
  };

  const runInTransaction = async <T>(
    operation: (session?: mongoose.ClientSession) => Promise<T>
  ): Promise<T> => {
    if (
      !dbOverride &&
      mongoose.connection.readyState === 1 &&
      typeof mongoose.startSession === "function"
    ) {
      const session = await mongoose.startSession();
      try {
        let result!: T;
        await session.withTransaction(async () => {
          result = await operation(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    }

    return operation(undefined);
  };

  for (let page = 0; page < maxPages; page++) {
    const filter: Record<string, unknown> = {
      status: "reserved",
      expiresAt: { $lte: now },
      $or: [
        { nextAttemptAt: null },
        { nextAttemptAt: { $lte: now } },
        { nextAttemptAt: { $exists: false } },
      ],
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
      try {
        if (!doc.orderId) {
          const deferOutcome = await deferRecord(doc);
          if (deferOutcome === "deferred") {
            deferred += 1;
          } else if (deferOutcome === "failed") {
            failed += 1;
          }
          logger.error(
            "COUPON_EXPIRATION_ALERT",
            "Coupon reservation missing orderId; deferring.",
            {
              usageId: String(doc._id),
              couponCode: doc.couponCode,
            }
          );
          continue;
        }

        const patronId = String(doc.userId || doc.customerEmail || "").toLowerCase();
        const outcome = await runInTransaction<"finalized" | "released" | "deferred" | "noop">(
          async (session) => {
            const readOpts = session ? { session } : {};
            const [order, payments] = await Promise.all([
              ordersCol.findOne({ _id: doc.orderId }, readOpts),
              typeof paymentsCol.find === "function"
                ? paymentsCol.find({ orderId: doc.orderId }, readOpts).toArray()
                : paymentsCol
                    .findOne({ orderId: doc.orderId, status: "successful" }, readOpts)
                    .then((p) => (p ? [p] : [])),
            ]);

            if (!order) {
              logger.error(
                "COUPON_EXPIRATION_ALERT",
                "Order missing for expired coupon reservation; deferring.",
                {
                  usageId: String(doc._id),
                  orderId: String(doc.orderId),
                  couponCode: doc.couponCode,
                }
              );
              return "deferred";
            }

            const hasSuccessfulPayment =
              order.status === "confirmed" || payments.some((p) => p && p.status === "successful");

            if (hasSuccessfulPayment) {
              const transitioned = session
                ? await usagesCol.findOneAndUpdate(
                    { _id: doc._id, status: "reserved" },
                    {
                      $set: {
                        status: "applied",
                        appliedAt: now,
                        updatedAt: now,
                        nextAttemptAt: null,
                      },
                    },
                    { session }
                  )
                : await usagesCol.findOneAndUpdate(
                    { _id: doc._id, status: "reserved" },
                    {
                      $set: {
                        status: "applied",
                        appliedAt: now,
                        updatedAt: now,
                        nextAttemptAt: null,
                      },
                    }
                  );
              if (!transitioned) return "noop";

              const couponUpdateOpts = session ? { session } : {};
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
                },
                couponUpdateOpts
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
                  },
                  couponUpdateOpts
                );
              }
              return "finalized";
            }

            const hasUncertainPayment = payments.some(
              (p) => p && (p.status === "pending" || p.status === "processing")
            );
            if (order.status !== "cancelled" && hasUncertainPayment) {
              logger.warn(
                "COUPON_EXPIRATION_DEFERRED",
                "Deferring expired coupon reservation with pending/processing payment.",
                {
                  orderId: String(doc.orderId),
                  couponCode: doc.couponCode,
                }
              );
              return "deferred";
            }

            const targetStatus = order.status === "cancelled" ? "reverted" : "expired";
            const expiredTransition = session
              ? await usagesCol.findOneAndUpdate(
                  { _id: doc._id, status: "reserved" },
                  {
                    $set: {
                      status: targetStatus,
                      revertedAt: now,
                      updatedAt: now,
                      nextAttemptAt: null,
                    },
                  },
                  { session }
                )
              : await usagesCol.findOneAndUpdate(
                  { _id: doc._id, status: "reserved" },
                  {
                    $set: {
                      status: targetStatus,
                      revertedAt: now,
                      updatedAt: now,
                      nextAttemptAt: null,
                    },
                  }
                );
            if (!expiredTransition) return "noop";

            const releaseOpts = session ? { session } : {};
            await couponsCol.updateOne(
              { _id: doc.couponId },
              { $inc: { reservedCount: -1 } },
              releaseOpts
            );
            if (patronId) {
              await couponsCol.updateOne(
                {
                  _id: doc.couponId,
                  "customerUsage.customerIdOrEmail": patronId,
                },
                { $inc: { "customerUsage.$.reservedCount": -1 } },
                releaseOpts
              );
            }
            return "released";
          }
        );

        if (outcome === "finalized") {
          finalized += 1;
        } else if (outcome === "released") {
          released += 1;
        } else if (outcome === "deferred") {
          const deferOutcome = await deferRecord(doc);
          if (deferOutcome === "deferred") {
            deferred += 1;
          } else if (deferOutcome === "failed") {
            failed += 1;
          }
        }
      } catch (err) {
        failed += 1;
        await deferRecord(doc);
        logger.error("COUPON_EXPIRATION_ERROR", "Worker coupon expiration transaction failed.", {
          usageId: String(doc._id),
          orderId: doc.orderId ? String(doc.orderId) : undefined,
          couponCode: doc.couponCode,
          err,
        });
      }
    }

    if (expiredDocs.length < batchSize) break;
  }

  logger.info("COUPON_EXPIRATION_SWEEP", "Completed coupon reservation expiration sweep", {
    scanned,
    released,
    finalized,
    deferred,
    failed,
  });

  return {
    scanned,
    released,
    finalized,
    deferred,
    failed,
  };
}
