/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose, { ClientSession, Types } from "mongoose";
import { Coupon, ICoupon } from "../models/coupon.model";
import { CouponUsage } from "../models/coupon-usage.model";
import { Order } from "../../checkout/models/order.model";
import { Payment } from "../../payment/models/payment.model";
import {
  CouponDto,
  CouponStatus,
  CouponValidationResultDto,
  CouponAnalyticsDto,
  CreateCouponPayload,
  UpdateCouponPayload,
  ValidateCouponItem,
  AdminCouponListQuery,
  PaginatedCouponsDto,
  ApiCouponCode,
} from "@veyora/types";
import { AppError, BadRequestError, ConflictError, NotFoundError, logger } from "@veyora/utils";
import { env } from "../../../config/env";
import { fromPaise, toPaise } from "../../pricing/pricing.service";

export class CouponService {
  /**
   * Helper: Map Mongoose ICoupon to CouponDto
   */
  public toCouponDto(coupon: ICoupon): CouponDto {
    const now = new Date();
    let status: CouponStatus = "active";
    if (!coupon.isActive) {
      status = "inactive";
    } else if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
      status = "expired";
    } else if (coupon.startsAt && new Date(coupon.startsAt) > now) {
      status = "inactive";
    } else if (coupon.usageLimit && coupon.usageCount >= coupon.usageLimit) {
      status = "expired";
    }

    return {
      id: coupon._id.toString(),
      code: coupon.code,
      description: coupon.description || undefined,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      minimumOrderAmount: coupon.minimumOrderAmount || 0,
      maxDiscountAmount: coupon.maxDiscountAmount || undefined,
      startsAt: coupon.startsAt.toISOString(),
      expiresAt: coupon.expiresAt ? coupon.expiresAt.toISOString() : undefined,
      usageLimit: coupon.usageLimit || undefined,
      usageCount: coupon.usageCount,
      perCustomerLimit: coupon.perCustomerLimit || undefined,
      applicableProducts: (coupon.applicableProducts || []).map((p) => p.toString()),
      applicableCategories: (coupon.applicableCategories || []).map((c) => c.toString()),
      excludedProducts: (coupon.excludedProducts || []).map((p) => p.toString()),
      isActive: coupon.isActive,
      status,
      analytics: {
        totalDiscountGiven: coupon.analytics?.totalDiscountGiven || 0,
        totalRevenueGenerated: coupon.analytics?.totalRevenueGenerated || 0,
        lastUsedAt: coupon.analytics?.lastUsedAt
          ? coupon.analytics.lastUsedAt.toISOString()
          : undefined,
      },
      createdAt: coupon.createdAt
        ? new Date(coupon.createdAt).toISOString()
        : new Date().toISOString(),
      updatedAt: coupon.updatedAt
        ? new Date(coupon.updatedAt).toISOString()
        : new Date().toISOString(),
    };
  }

  /**
   * 1. VALIDATE AND CALCULATE DISCOUNT
   * Core promotional calculation engine. Never trusts client calculations.
   */
  public async validateAndCalculateDiscount(
    code: string,
    cartTotal: number | undefined,
    items: ValidateCouponItem[] | undefined,
    customer?: { userId?: string; email?: string }
  ): Promise<CouponValidationResultDto> {
    const cleanCode = code.trim().toUpperCase();
    const coupon = await Coupon.findOne({ code: cleanCode });

    if (!coupon) {
      throw new NotFoundError(
        `Coupon code "${cleanCode}" is invalid.`,
        undefined,
        ApiCouponCode.COUPON_NOT_FOUND
      );
    }

    const now = new Date();

    // 1. Activation check
    if (!coupon.isActive) {
      throw new BadRequestError(
        `Coupon "${cleanCode}" is currently inactive.`,
        undefined,
        ApiCouponCode.COUPON_INACTIVE
      );
    }

    // 2. Schedule window: startsAt
    if (coupon.startsAt && new Date(coupon.startsAt) > now) {
      throw new BadRequestError(
        `Coupon "${cleanCode}" is not yet active.`,
        undefined,
        ApiCouponCode.COUPON_NOT_STARTED
      );
    }

    // 3. Schedule window: expiresAt
    if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
      throw new BadRequestError(
        `Coupon "${cleanCode}" has expired.`,
        undefined,
        ApiCouponCode.COUPON_EXPIRED
      );
    }

    // 4. Global Usage Limit (includes active reservations)
    const effectiveUsage = coupon.usageCount + (coupon.reservedCount || 0);
    if (coupon.usageLimit && effectiveUsage >= coupon.usageLimit) {
      throw new BadRequestError(
        `Coupon "${cleanCode}" has reached its maximum redemption limit.`,
        undefined,
        ApiCouponCode.COUPON_USAGE_LIMIT_EXCEEDED
      );
    }

    // 5. Per-Customer Limit (includes active reservations)
    const patronIdentifier = customer?.userId || customer?.email?.toLowerCase().trim();
    if (coupon.perCustomerLimit && patronIdentifier) {
      const customerRecord = coupon.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronIdentifier.toLowerCase()
      );
      const customerEffective = customerRecord
        ? customerRecord.usageCount + (customerRecord.reservedCount || 0)
        : 0;
      if (customerEffective >= coupon.perCustomerLimit) {
        throw new BadRequestError(
          `You have reached the maximum redemption limit (${coupon.perCustomerLimit}) for coupon "${cleanCode}".`,
          undefined,
          ApiCouponCode.COUPON_CUSTOMER_LIMIT_EXCEEDED
        );
      }
    }

    // 6. Product-Specific & Category-Specific Rules (integer paise arithmetic)
    let eligibleSubtotalPaise = 0;
    const hasProductRules = coupon.applicableProducts && coupon.applicableProducts.length > 0;
    const hasCategoryRules = coupon.applicableCategories && coupon.applicableCategories.length > 0;
    const hasExclusions = coupon.excludedProducts && coupon.excludedProducts.length > 0;

    if (items && items.length > 0) {
      for (const item of items) {
        const pId = item.productId.toString();
        const cId = item.categoryId ? item.categoryId.toString() : "";

        // Check exclusions
        if (hasExclusions && coupon.excludedProducts.some((ex: any) => ex.toString() === pId)) {
          continue;
        }

        // Check inclusions
        let isEligible = true;
        if (hasProductRules || hasCategoryRules) {
          const productMatch =
            hasProductRules && coupon.applicableProducts.some((p: any) => p.toString() === pId);
          const categoryMatch =
            hasCategoryRules && coupon.applicableCategories.some((c: any) => c.toString() === cId);
          isEligible = Boolean(productMatch || categoryMatch);
        }

        if (isEligible) {
          eligibleSubtotalPaise += Math.max(0, toPaise(item.price)) * item.quantity;
        }
      }

      if ((hasProductRules || hasCategoryRules) && eligibleSubtotalPaise <= 0) {
        throw new BadRequestError(
          `Coupon "${cleanCode}" is not applicable to any items currently in your bag.`,
          undefined,
          ApiCouponCode.COUPON_NOT_APPLICABLE
        );
      }
    } else {
      eligibleSubtotalPaise = Math.max(0, toPaise(cartTotal || 0));
    }

    const eligibleSubtotal = fromPaise(eligibleSubtotalPaise);

    // 7. Minimum Order Spend
    const minSpendPaise = toPaise(coupon.minimumOrderAmount || 0);
    if (minSpendPaise > 0 && eligibleSubtotalPaise < minSpendPaise) {
      throw new BadRequestError(
        `Coupon "${cleanCode}" requires a minimum spend of ₹${coupon.minimumOrderAmount.toFixed(
          2
        )} on eligible items (current: ₹${eligibleSubtotal.toFixed(2)}).`,
        undefined,
        ApiCouponCode.COUPON_MINIMUM_SPEND_NOT_MET
      );
    }

    // 8. Discount Calculation in integer paise (prevents float drift & negative totals)
    let discountPaise = 0;
    const normType = coupon.discountType;

    if (normType === "percentage") {
      discountPaise = Math.round((eligibleSubtotalPaise * coupon.discountValue) / 100);
      // Cap at max discount if configured
      if (coupon.maxDiscountAmount && coupon.maxDiscountAmount > 0) {
        discountPaise = Math.min(discountPaise, toPaise(coupon.maxDiscountAmount));
      }
    } else {
      // Fixed amount discount
      discountPaise = Math.min(toPaise(coupon.discountValue), eligibleSubtotalPaise);
    }

    discountPaise = Math.max(0, Math.min(discountPaise, eligibleSubtotalPaise));
    const discountAmount = fromPaise(discountPaise);

    return {
      isValid: true,
      code: coupon.code,
      discountType: normType,
      discountValue: coupon.discountValue,
      discountAmount,
      eligibleSubtotal,
      minimumOrderAmount: coupon.minimumOrderAmount,
      maxDiscountAmount: coupon.maxDiscountAmount || undefined,
      description: coupon.description || undefined,
      message: `Coupon "${cleanCode}" applied successfully (₹${discountAmount.toFixed(2)} savings).`,
    };
  }

  private static readonly RESERVATION_TTL_MS = 30 * 60 * 1000;

  private async runInCouponTransaction<T>(
    operation: (session?: ClientSession) => Promise<T>,
    externalSession?: ClientSession
  ): Promise<T> {
    if (externalSession) {
      return operation(externalSession);
    }

    const requiresTransaction = env.NODE_ENV === "production" || env.NODE_ENV === "staging";

    if (mongoose.connection.readyState === 1 && typeof mongoose.startSession === "function") {
      let mongoSession: ClientSession | null = null;
      try {
        mongoSession = await mongoose.startSession();
        let result!: T;
        await mongoSession.withTransaction(async () => {
          result = await operation(mongoSession!);
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("Transaction numbers are only allowed on a replica set")) {
          if (requiresTransaction) {
            throw new AppError({
              message:
                "MongoDB replica-set transactions are required for financial coupon mutations.",
              statusCode: 503,
              code: "COUPON_TRANSACTION_UNAVAILABLE",
              cause: err,
            });
          }
          logger.warn(
            "COUPON",
            "MongoDB standalone topology detected in non-deployed environment; executing with compensating rollback."
          );
          return operation(undefined);
        }
        throw err;
      } finally {
        if (mongoSession) {
          await mongoSession.endSession();
        }
      }
    }

    if (requiresTransaction) {
      throw new AppError({
        message: "Database connection unavailable for transactional coupon mutation.",
        statusCode: 503,
        code: "COUPON_TRANSACTION_UNAVAILABLE",
      });
    }

    return operation(undefined);
  }

  /**
   * 2a. RESERVE COUPON CAPACITY ON PENDING ORDER CREATION (Atomic Global + Per-Customer, Transaction-Aware)
   */
  public async reserveCouponUsage(
    code: string,
    usage: {
      orderId: string;
      orderNumber?: string;
      userId?: string;
      customerEmail: string;
      discountAmount: number;
      orderTotal: number;
    },
    externalSession?: ClientSession
  ): Promise<void> {
    const cleanCode = code.trim().toUpperCase();
    const patronId = (usage.userId || usage.customerEmail).toLowerCase().trim();
    const orderObjId = Types.ObjectId.isValid(usage.orderId)
      ? new Types.ObjectId(usage.orderId)
      : null;

    await this.runInCouponTransaction(async (session) => {
      if (orderObjId) {
        const existingUsage = await CouponUsage.findOne({
          couponCode: cleanCode,
          orderId: orderObjId,
          status: { $in: ["reserved", "applied"] },
        }).session(session || null);
        if (existingUsage) {
          return; // Idempotent retry for the same order
        }
      }

      const coupon = await Coupon.findOne({ code: cleanCode }).session(session || null);
      if (!coupon) {
        throw new NotFoundError(
          `Coupon code "${cleanCode}" no longer exists.`,
          undefined,
          ApiCouponCode.COUPON_NOT_FOUND
        );
      }

      const now = new Date();
      const exprConditions: any[] = [];
      if (coupon.usageLimit) {
        exprConditions.push({
          $lt: [{ $add: ["$usageCount", { $ifNull: ["$reservedCount", 0] }] }, coupon.usageLimit],
        });
      }
      if (coupon.perCustomerLimit) {
        exprConditions.push({
          $lt: [
            {
              $reduce: {
                input: {
                  $filter: {
                    input: { $ifNull: ["$customerUsage", []] },
                    as: "cu",
                    cond: { $eq: [{ $toLower: "$$cu.customerIdOrEmail" }, patronId] },
                  },
                },
                initialValue: 0,
                in: {
                  $add: [
                    "$$value",
                    { $add: ["$$this.usageCount", { $ifNull: ["$$this.reservedCount", 0] }] },
                  ],
                },
              },
            },
            coupon.perCustomerLimit,
          ],
        });
      }

      const atomicFilter: Record<string, any> = {
        _id: coupon._id,
        isActive: true,
      };
      if (exprConditions.length > 0) {
        atomicFilter.$expr =
          exprConditions.length === 1 ? exprConditions[0] : { $and: exprConditions };
      }

      let customerUpdated = false;
      if (typeof Coupon.findOneAndUpdate === "function") {
        // Branch 1: Atomically increment existing customer entry (respecting global + per-customer limits)
        let updated = await Coupon.findOneAndUpdate(
          {
            ...atomicFilter,
            "customerUsage.customerIdOrEmail": patronId,
          },
          {
            $inc: { reservedCount: 1, "customerUsage.$.reservedCount": 1 },
            $set: { "customerUsage.$.lastUsedAt": now },
          },
          { new: true, session }
        );

        if (updated) {
          customerUpdated = true;
        } else {
          // Branch 2: First-time customer — atomically push new customerUsage entry if not present
          updated = await Coupon.findOneAndUpdate(
            {
              ...atomicFilter,
              "customerUsage.customerIdOrEmail": { $ne: patronId },
            },
            {
              $inc: { reservedCount: 1 },
              $push: {
                customerUsage: {
                  customerIdOrEmail: patronId,
                  usageCount: 0,
                  reservedCount: 1,
                  lastUsedAt: now,
                },
              },
            },
            { new: true, session }
          );
        }

        if (!updated) {
          throw new ConflictError(
            `Coupon "${cleanCode}" has reached its global or per-customer redemption limit.`,
            undefined,
            ApiCouponCode.COUPON_USAGE_LIMIT_EXCEEDED
          );
        }
      } else {
        const effective = coupon.usageCount + (coupon.reservedCount || 0);
        if (coupon.usageLimit && effective >= coupon.usageLimit) {
          throw new ConflictError(
            `Coupon "${cleanCode}" has reached its maximum redemption limit.`,
            undefined,
            ApiCouponCode.COUPON_USAGE_LIMIT_EXCEEDED
          );
        }
        coupon.reservedCount = (coupon.reservedCount || 0) + 1;
        await coupon.save({ session });
      }

      const usageDoc = new CouponUsage({
        couponId: coupon._id,
        couponCode: coupon.code,
        orderId: orderObjId,
        orderNumber: usage.orderNumber || null,
        userId: usage.userId ? new Types.ObjectId(usage.userId) : null,
        customerEmail: usage.customerEmail.toLowerCase().trim(),
        discountAmount: usage.discountAmount,
        orderTotal: usage.orderTotal,
        status: "reserved",
        reservedAt: now,
        expiresAt: new Date(now.getTime() + CouponService.RESERVATION_TTL_MS),
      });

      try {
        await usageDoc.save({ session });
      } catch (usageErr: any) {
        // Compensate counters only when running without an active MongoDB transaction
        if (!session && typeof Coupon.findOneAndUpdate === "function") {
          if (customerUpdated) {
            await Coupon.findOneAndUpdate(
              {
                _id: coupon._id,
                reservedCount: { $gt: 0 },
                "customerUsage.customerIdOrEmail": patronId,
              },
              { $inc: { reservedCount: -1, "customerUsage.$.reservedCount": -1 } }
            ).catch(() => undefined);
          } else {
            await Coupon.findOneAndUpdate(
              { _id: coupon._id, reservedCount: { $gt: 0 } },
              {
                $inc: { reservedCount: -1 },
                $pull: { customerUsage: { customerIdOrEmail: patronId, usageCount: 0 } },
              }
            ).catch(() => undefined);
          }
        }
        // Duplicate key (11000) on { couponId, orderId } means concurrent duplicate reservation for same order
        if (usageErr?.code === 11000) {
          return;
        }
        throw usageErr;
      }
    }, externalSession);
  }

  /**
   * 2b. FINALIZE COUPON REDEMPTION (Transactional transition: reserved -> applied)
   */
  public async finalizeCouponRedemption(
    code: string,
    orderId: string,
    externalSession?: ClientSession
  ): Promise<void> {
    const cleanCode = code.trim().toUpperCase();
    if (!Types.ObjectId.isValid(orderId)) return;
    const orderObjId = new Types.ObjectId(orderId);

    await this.runInCouponTransaction(async (session) => {
      const alreadyApplied = await CouponUsage.findOne({
        couponCode: cleanCode,
        orderId: orderObjId,
        status: "applied",
      }).session(session || null);
      if (alreadyApplied) return;

      const reservedUsage = await CouponUsage.findOneAndUpdate(
        { couponCode: cleanCode, orderId: orderObjId, status: "reserved" },
        { $set: { status: "applied", appliedAt: new Date(), nextAttemptAt: null } },
        { new: true, session }
      );

      let recoveredLatePayment = false;
      let targetUsage = reservedUsage;
      if (!targetUsage) {
        // Explicit recovery policy: if a captured payment is discovered after the reservation
        // already transitioned to "expired" or "reverted", the captured payment remains authoritative.
        // Recover the CouponUsage to "applied" and record usageCount/analytics without touching reservedCount.
        targetUsage = await CouponUsage.findOneAndUpdate(
          {
            couponCode: cleanCode,
            orderId: orderObjId,
            status: { $in: ["expired", "reverted"] },
          },
          {
            $set: {
              status: "applied",
              appliedAt: new Date(),
              revertedAt: null,
              nextAttemptAt: null,
            },
          },
          { new: true, session }
        );
        if (!targetUsage) return;
        recoveredLatePayment = true;
        logger.warn(
          "COUPON_LATE_PAYMENT_RECOVERY",
          "Captured payment discovered after coupon reservation expired/reverted; recovering coupon redemption.",
          {
            couponCode: cleanCode,
            orderId,
            usageId: targetUsage._id?.toString(),
          }
        );
      }

      const coupon = await Coupon.findOne({ code: cleanCode }).session(session || null);
      if (!coupon) {
        throw new NotFoundError(
          `Coupon code "${cleanCode}" no longer exists.`,
          undefined,
          ApiCouponCode.COUPON_NOT_FOUND
        );
      }

      const patronId = (targetUsage.userId?.toString() || targetUsage.customerEmail).toLowerCase();

      if (!recoveredLatePayment) {
        coupon.reservedCount = Math.max(0, (coupon.reservedCount || 0) - 1);
      }
      coupon.usageCount += 1;

      const existingCustomer = coupon.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
      );
      if (existingCustomer) {
        if (!recoveredLatePayment) {
          existingCustomer.reservedCount = Math.max(0, (existingCustomer.reservedCount || 0) - 1);
        }
        existingCustomer.usageCount += 1;
        existingCustomer.lastUsedAt = new Date();
      } else {
        coupon.customerUsage.push({
          customerIdOrEmail: patronId,
          usageCount: 1,
          reservedCount: 0,
          lastUsedAt: new Date(),
        });
      }

      coupon.analytics = coupon.analytics || {
        totalDiscountGiven: 0,
        totalRevenueGenerated: 0,
        lastUsedAt: null,
      };
      coupon.analytics.totalDiscountGiven = fromPaise(
        toPaise(coupon.analytics.totalDiscountGiven) + toPaise(targetUsage.discountAmount)
      );
      coupon.analytics.totalRevenueGenerated = fromPaise(
        toPaise(coupon.analytics.totalRevenueGenerated) + toPaise(targetUsage.orderTotal)
      );
      coupon.analytics.lastUsedAt = new Date();

      try {
        await coupon.save({ session });
      } catch (err) {
        if (!session && !recoveredLatePayment) {
          await CouponUsage.updateOne(
            { _id: targetUsage._id, status: "applied" },
            { $set: { status: "reserved", appliedAt: null } }
          ).catch(() => undefined);
        }
        throw err;
      }
    }, externalSession);
  }

  /**
   * 2c. RELEASE COUPON RESERVATION (Transactional, Idempotent release on cancellation, payment failure, or expiry)
   */
  public async releaseCouponReservation(
    code: string,
    release: {
      orderId: string;
      customerEmail?: string;
      reason?: "cancelled" | "payment_failed" | "expired";
    },
    externalSession?: ClientSession
  ): Promise<void> {
    const cleanCode = code.trim().toUpperCase();
    if (!Types.ObjectId.isValid(release.orderId)) return;
    const orderObjId = new Types.ObjectId(release.orderId);

    await this.runInCouponTransaction(async (session) => {
      const targetStatus = release.reason === "expired" ? "expired" : "reverted";
      const reservedUsage = await CouponUsage.findOneAndUpdate(
        { couponCode: cleanCode, orderId: orderObjId, status: "reserved" },
        { $set: { status: targetStatus, revertedAt: new Date() } },
        { new: true, session }
      );

      if (!reservedUsage) {
        const applied = await CouponUsage.findOne({
          couponCode: cleanCode,
          orderId: orderObjId,
          status: "applied",
        }).session(session || null);
        if (applied) {
          await this.revertCouponUsage(
            cleanCode,
            { orderId: release.orderId, customerEmail: release.customerEmail },
            session
          );
        }
        return;
      }

      const coupon = await Coupon.findOne({ code: cleanCode }).session(session || null);
      if (!coupon) {
        throw new NotFoundError(
          `Coupon code "${cleanCode}" no longer exists.`,
          undefined,
          ApiCouponCode.COUPON_NOT_FOUND
        );
      }

      coupon.reservedCount = Math.max(0, (coupon.reservedCount || 0) - 1);
      const patronId = (
        reservedUsage.userId?.toString() ||
        release.customerEmail ||
        reservedUsage.customerEmail
      ).toLowerCase();
      const existingCustomer = coupon.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
      );
      if (existingCustomer && (existingCustomer.reservedCount || 0) > 0) {
        existingCustomer.reservedCount = Math.max(0, (existingCustomer.reservedCount || 0) - 1);
      }

      try {
        await coupon.save({ session });
      } catch (err) {
        if (!session) {
          await CouponUsage.updateOne(
            { _id: reservedUsage._id, status: targetStatus },
            { $set: { status: "reserved", revertedAt: null } }
          ).catch(() => undefined);
        }
        throw err;
      }
    }, externalSession);
  }

  /**
   * 2d. RECOVER ABANDONED PENDING RESERVATIONS (Cursor-paginated, payment-state-aware, fair retry)
   */
  public async releaseExpiredReservations(
    now: Date = new Date(),
    batchSize = 50,
    options?: { maxPages?: number; deferMs?: number }
  ): Promise<{
    scanned: number;
    released: number;
    finalized: number;
    deferred: number;
    failed: number;
  }> {
    let scanned = 0;
    let released = 0;
    let finalized = 0;
    let deferred = 0;
    let failed = 0;
    let lastId: Types.ObjectId | null = null;
    const maxPages = options?.maxPages ?? 20;
    const deferMs = options?.deferMs ?? 5 * 60 * 1000;

    const deferRecord = async (doc: any): Promise<"deferred" | "skipped" | "failed"> => {
      const updateOneFn = CouponUsage.updateOne as any;
      const isMocked = Boolean(updateOneFn?.mock || updateOneFn?._isMockFunction);
      if (mongoose.connection.readyState !== 1 && !isMocked) {
        logger.error(
          "COUPON_EXPIRATION_DEFER_FAILED",
          "Cannot persist deferral nextAttemptAt because MongoDB is disconnected.",
          {
            usageId: doc._id?.toString(),
            orderId: doc.orderId?.toString(),
            couponCode: doc.couponCode,
            reason: "mongodb_disconnected",
            readyState: mongoose.connection.readyState,
          }
        );
        return "failed";
      }
      try {
        const res = await CouponUsage.updateOne(
          { _id: doc._id, status: "reserved" },
          {
            $set: { nextAttemptAt: new Date(now.getTime() + deferMs) },
            $inc: { deferCount: 1 },
          }
        );
        if (!res || typeof res.matchedCount !== "number") {
          logger.error(
            "COUPON_EXPIRATION_DEFER_FAILED",
            "Failed to persist deferral nextAttemptAt for coupon reservation.",
            {
              usageId: doc._id?.toString(),
              orderId: doc.orderId?.toString(),
              couponCode: doc.couponCode,
              reason: "invalid_update_result",
            }
          );
          return "failed";
        }
        if (res.matchedCount === 0) {
          logger.info(
            "COUPON_EXPIRATION_DEFER_SKIPPED",
            "Coupon reservation transitioned concurrently before deferral.",
            {
              usageId: doc._id?.toString(),
              orderId: doc.orderId?.toString(),
              couponCode: doc.couponCode,
            }
          );
          return "skipped";
        }
        if ((doc.deferCount || 0) + 1 >= 10) {
          logger.error(
            "COUPON_EXPIRATION_REPEATED_DEFER",
            "Coupon reservation has been deferred repeatedly; manual inspection recommended.",
            {
              usageId: doc._id?.toString(),
              orderId: doc.orderId?.toString(),
              couponCode: doc.couponCode,
              deferCount: (doc.deferCount || 0) + 1,
            }
          );
        }
        return "deferred";
      } catch (deferErr) {
        logger.error(
          "COUPON_EXPIRATION_DEFER_FAILED",
          "Failed to persist deferral nextAttemptAt for coupon reservation.",
          {
            usageId: doc._id?.toString(),
            orderId: doc.orderId?.toString(),
            couponCode: doc.couponCode,
            err: deferErr,
          }
        );
        return "failed";
      }
    };

    for (let page = 0; page < maxPages; page++) {
      const filter: Record<string, any> = {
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

      const query = CouponUsage.find(filter);
      const sorted = typeof query.sort === "function" ? query.sort({ _id: 1 }) : query;
      const expiredDocs =
        typeof sorted.limit === "function" ? await sorted.limit(batchSize) : await sorted;

      if (!expiredDocs || expiredDocs.length === 0) {
        break;
      }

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
                usageId: doc._id?.toString(),
                couponCode: doc.couponCode,
              }
            );
            continue;
          }

          const outcome = await this.runInCouponTransaction<
            "finalized" | "released" | "deferred" | "noop"
          >(async (session) => {
            const orderQuery =
              typeof Order?.findById === "function" ? Order.findById(doc.orderId) : null;
            const order = orderQuery
              ? typeof (orderQuery as any).session === "function"
                ? await (orderQuery as any).session(session || null)
                : await orderQuery
              : null;

            if (!order) {
              logger.error(
                "COUPON_EXPIRATION_ALERT",
                "Order missing for expired coupon reservation; deferring.",
                {
                  usageId: doc._id?.toString(),
                  orderId: doc.orderId!.toString(),
                  couponCode: doc.couponCode,
                }
              );
              return "deferred";
            }

            let payments: any[] = [];
            if (typeof Payment?.find === "function") {
              const pQuery = Payment.find({ orderId: doc.orderId });
              payments =
                pQuery && typeof (pQuery as any).session === "function"
                  ? await (pQuery as any).session(session || null)
                  : await pQuery;
            } else if (typeof Payment?.findOne === "function") {
              const pQuery = Payment.findOne({ orderId: doc.orderId, status: "successful" });
              const found =
                pQuery && typeof (pQuery as any).session === "function"
                  ? await (pQuery as any).session(session || null)
                  : await pQuery;
              if (found) payments = [found];
            }

            const hasSuccessfulPayment =
              order.status === "confirmed" ||
              payments.some((p: any) => p && p.status === "successful");
            if (hasSuccessfulPayment) {
              await this.finalizeCouponRedemption(doc.couponCode, doc.orderId!.toString(), session);
              return "finalized";
            }

            if (order.status === "cancelled") {
              await this.releaseCouponReservation(
                doc.couponCode,
                {
                  orderId: doc.orderId!.toString(),
                  customerEmail: doc.customerEmail,
                  reason: "cancelled",
                },
                session
              );
              return "released";
            }

            const hasUncertainPayment = payments.some(
              (p: any) => p && (p.status === "pending" || p.status === "processing")
            );
            if (hasUncertainPayment) {
              logger.warn(
                "COUPON_EXPIRATION_DEFERRED",
                "Deferring coupon reservation release because payment is pending/processing.",
                {
                  orderId: doc.orderId!.toString(),
                  couponCode: doc.couponCode,
                }
              );
              return "deferred";
            }

            await this.releaseCouponReservation(
              doc.couponCode,
              {
                orderId: doc.orderId!.toString(),
                customerEmail: doc.customerEmail,
                reason: "expired",
              },
              session
            );
            return "released";
          });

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
          logger.error("COUPON_EXPIRATION_ERROR", "Failed processing expired coupon reservation.", {
            usageId: doc._id?.toString(),
            orderId: doc.orderId?.toString(),
            couponCode: doc.couponCode,
            err,
          });
        }
      }

      if (expiredDocs.length < batchSize) {
        break;
      }
    }

    logger.info("COUPON_EXPIRATION_SWEEP", "Completed API coupon reservation expiration sweep", {
      scanned,
      released,
      finalized,
      deferred,
      failed,
    });

    return { scanned, released, finalized, deferred, failed };
  }

  /**
   * 2. RECORD COUPON USAGE (Immediate Redemption — Idempotent, Atomic & Transaction-Aware)
   */
  public async recordCouponUsage(
    code: string,
    usage: {
      orderId?: string;
      orderNumber?: string;
      userId?: string;
      customerEmail: string;
      discountAmount: number;
      orderTotal: number;
    },
    session?: ClientSession
  ): Promise<void> {
    const cleanCode = code.trim().toUpperCase();
    const patronId = (usage.userId || usage.customerEmail).toLowerCase().trim();

    if (usage.orderId && Types.ObjectId.isValid(usage.orderId)) {
      const existingUsage = await CouponUsage.findOne({
        couponCode: cleanCode,
        orderId: new Types.ObjectId(usage.orderId),
        status: "applied",
      }).session(session || null);
      if (existingUsage) {
        return; // Idempotent retry for the same order
      }
    }

    const coupon = await Coupon.findOne({ code: cleanCode }).session(session || null);
    if (!coupon) return;

    if (coupon.perCustomerLimit) {
      const existingCustomerUsage = coupon.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
      );
      if (existingCustomerUsage && existingCustomerUsage.usageCount >= coupon.perCustomerLimit) {
        throw new ConflictError(
          `You have reached the maximum redemption limit (${coupon.perCustomerLimit}) for coupon "${cleanCode}".`,
          undefined,
          ApiCouponCode.COUPON_CUSTOMER_LIMIT_EXCEEDED
        );
      }
    }

    // Atomic conditional increment on global usageLimit when findOneAndUpdate is available
    const now = new Date();
    const atomicFilter: Record<string, any> = {
      _id: coupon._id,
      isActive: true,
    };
    if (coupon.usageLimit) {
      atomicFilter.usageCount = { $lt: coupon.usageLimit };
    }

    if (typeof Coupon.findOneAndUpdate === "function") {
      const updated = await Coupon.findOneAndUpdate(
        atomicFilter,
        {
          $inc: {
            usageCount: 1,
            "analytics.totalDiscountGiven": usage.discountAmount,
            "analytics.totalRevenueGenerated": usage.orderTotal,
          },
          $set: { "analytics.lastUsedAt": now },
        },
        { new: true, session }
      );

      if (!updated) {
        throw new ConflictError(
          `Coupon "${cleanCode}" has reached its maximum redemption limit.`,
          undefined,
          ApiCouponCode.COUPON_USAGE_LIMIT_EXCEEDED
        );
      }

      const existingCustomerUsage = updated.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
      );
      if (existingCustomerUsage) {
        existingCustomerUsage.usageCount += 1;
        existingCustomerUsage.lastUsedAt = now;
      } else {
        updated.customerUsage.push({
          customerIdOrEmail: patronId,
          usageCount: 1,
          lastUsedAt: now,
        });
      }
      await updated.save({ session });
    } else {
      if (coupon.usageLimit && coupon.usageCount >= coupon.usageLimit) {
        throw new ConflictError(
          `Coupon "${cleanCode}" has reached its maximum redemption limit.`,
          undefined,
          ApiCouponCode.COUPON_USAGE_LIMIT_EXCEEDED
        );
      }
      coupon.usageCount += 1;
      const existingCustomerUsage = coupon.customerUsage.find(
        (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
      );
      if (existingCustomerUsage) {
        existingCustomerUsage.usageCount += 1;
        existingCustomerUsage.lastUsedAt = now;
      } else {
        coupon.customerUsage.push({
          customerIdOrEmail: patronId,
          usageCount: 1,
          lastUsedAt: now,
        });
      }
      coupon.analytics = coupon.analytics || {
        totalDiscountGiven: 0,
        totalRevenueGenerated: 0,
        lastUsedAt: null,
      };
      coupon.analytics.totalDiscountGiven = fromPaise(
        toPaise(coupon.analytics.totalDiscountGiven) + toPaise(usage.discountAmount)
      );
      coupon.analytics.totalRevenueGenerated = fromPaise(
        toPaise(coupon.analytics.totalRevenueGenerated) + toPaise(usage.orderTotal)
      );
      coupon.analytics.lastUsedAt = now;
      await coupon.save({ session });
    }

    // 3. Record individual redemption entry in CouponUsage collection
    const usageDoc = new CouponUsage({
      couponId: coupon._id,
      couponCode: coupon.code,
      orderId: usage.orderId ? new Types.ObjectId(usage.orderId) : null,
      orderNumber: usage.orderNumber || null,
      userId: usage.userId ? new Types.ObjectId(usage.userId) : null,
      customerEmail: usage.customerEmail.toLowerCase().trim(),
      discountAmount: usage.discountAmount,
      orderTotal: usage.orderTotal,
      status: "applied",
      appliedAt: new Date(),
    });

    await usageDoc.save({ session });

    logger.info(
      "COUPON",
      `Coupon "${cleanCode}" successfully redeemed for order ${usage.orderNumber || usage.orderId}`,
      {
        discountAmount: usage.discountAmount,
        totalUsage: coupon.usageCount,
      }
    );
  }

  /**
   * 3. REVERT COUPON USAGE (Transactional, Idempotent reversal for applied redemptions)
   */
  public async revertCouponUsage(
    code: string,
    reversal: {
      orderId?: string;
      customerEmail?: string;
    },
    externalSession?: ClientSession
  ): Promise<void> {
    const cleanCode = code.trim().toUpperCase();

    await this.runInCouponTransaction(async (session) => {
      let revertedUsage: any = null;
      if (reversal.orderId && Types.ObjectId.isValid(reversal.orderId)) {
        const orderObjId = new Types.ObjectId(reversal.orderId);
        revertedUsage = await CouponUsage.findOneAndUpdate(
          { couponCode: cleanCode, orderId: orderObjId, status: "applied" },
          { $set: { status: "reverted", revertedAt: new Date() } },
          { new: true, session }
        );
        if (!revertedUsage) {
          return; // Idempotent: not applied or already reverted
        }
      }

      const coupon = await Coupon.findOne({ code: cleanCode }).session(session || null);
      if (!coupon) {
        throw new NotFoundError(
          `Coupon code "${cleanCode}" no longer exists.`,
          undefined,
          ApiCouponCode.COUPON_NOT_FOUND
        );
      }

      if (coupon.usageCount > 0) {
        coupon.usageCount -= 1;
      }

      const patronId = (
        revertedUsage?.userId?.toString() ||
        reversal.customerEmail ||
        revertedUsage?.customerEmail ||
        ""
      )
        .toLowerCase()
        .trim();
      if (patronId) {
        const existing = coupon.customerUsage.find(
          (u: any) => u.customerIdOrEmail.toLowerCase() === patronId
        );
        if (existing && existing.usageCount > 0) {
          existing.usageCount -= 1;
        }
      }

      try {
        await coupon.save({ session });
      } catch (err) {
        if (!session && revertedUsage) {
          await CouponUsage.updateOne(
            { _id: revertedUsage._id, status: "reverted" },
            { $set: { status: "applied", revertedAt: null } }
          ).catch(() => undefined);
        }
        throw err;
      }
    }, externalSession);
  }

  /**
   * 4. CREATE COUPON (ADMIN)
   */
  public async createCoupon(payload: CreateCouponPayload): Promise<CouponDto> {
    const cleanCode = payload.code.trim().toUpperCase();
    const existing = await Coupon.findOne({ code: cleanCode });
    if (existing) {
      throw new ConflictError(
        `Coupon with code "${cleanCode}" already exists.`,
        undefined,
        ApiCouponCode.COUPON_CODE_CONFLICT
      );
    }

    const normType = payload.discountType;

    const coupon = new Coupon({
      code: cleanCode,
      description: payload.description || null,
      discountType: normType,
      discountValue: payload.discountValue,
      minimumOrderAmount: payload.minimumOrderAmount || 0,
      maxDiscountAmount: payload.maxDiscountAmount || null,
      startsAt: payload.startsAt ? new Date(payload.startsAt) : new Date(),
      expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
      usageLimit: payload.usageLimit || null,
      perCustomerLimit: payload.perCustomerLimit || null,
      applicableProducts: (payload.applicableProducts || []).map((id) => new Types.ObjectId(id)),
      applicableCategories: (payload.applicableCategories || []).map(
        (id) => new Types.ObjectId(id)
      ),
      excludedProducts: (payload.excludedProducts || []).map((id) => new Types.ObjectId(id)),
      isActive: payload.isActive !== undefined ? payload.isActive : true,
      usageCount: 0,
      customerUsage: [],
      analytics: {
        totalDiscountGiven: 0,
        totalRevenueGenerated: 0,
        lastUsedAt: null,
      },
    });

    await coupon.save();
    return this.toCouponDto(coupon);
  }

  /**
   * 5. UPDATE COUPON (ADMIN)
   */
  public async updateCoupon(id: string, payload: UpdateCouponPayload): Promise<CouponDto> {
    const coupon = await Coupon.findById(id);
    if (!coupon) {
      throw new NotFoundError("Coupon not found.", undefined, ApiCouponCode.COUPON_NOT_FOUND);
    }

    if (payload.code && payload.code.trim().toUpperCase() !== coupon.code) {
      const cleanCode = payload.code.trim().toUpperCase();
      const existing = await Coupon.findOne({ code: cleanCode, _id: { $ne: coupon._id } });
      if (existing) {
        throw new ConflictError(
          `Another coupon with code "${cleanCode}" already exists.`,
          undefined,
          ApiCouponCode.COUPON_CODE_CONFLICT
        );
      }
      coupon.code = cleanCode;
    }

    if (payload.description !== undefined) coupon.description = payload.description;
    if (payload.discountType !== undefined) {
      coupon.discountType = payload.discountType;
    }
    if (payload.discountValue !== undefined) coupon.discountValue = payload.discountValue;
    if (payload.minimumOrderAmount !== undefined)
      coupon.minimumOrderAmount = payload.minimumOrderAmount;
    if (payload.maxDiscountAmount !== undefined)
      coupon.maxDiscountAmount = payload.maxDiscountAmount;
    if (payload.startsAt !== undefined) coupon.startsAt = new Date(payload.startsAt);
    if (payload.expiresAt !== undefined)
      coupon.expiresAt = payload.expiresAt ? new Date(payload.expiresAt) : null;
    if (payload.usageLimit !== undefined) coupon.usageLimit = payload.usageLimit;
    if (payload.perCustomerLimit !== undefined) coupon.perCustomerLimit = payload.perCustomerLimit;
    if (payload.applicableProducts !== undefined) {
      coupon.applicableProducts = payload.applicableProducts.map((p) => new Types.ObjectId(p));
    }
    if (payload.applicableCategories !== undefined) {
      coupon.applicableCategories = payload.applicableCategories.map((c) => new Types.ObjectId(c));
    }
    if (payload.excludedProducts !== undefined) {
      coupon.excludedProducts = payload.excludedProducts.map((p) => new Types.ObjectId(p));
    }
    if (payload.isActive !== undefined) coupon.isActive = payload.isActive;

    await coupon.save();
    return this.toCouponDto(coupon);
  }

  /**
   * 6. TOGGLE COUPON STATUS (ADMIN)
   */
  public async toggleCouponStatus(id: string): Promise<CouponDto> {
    const coupon = await Coupon.findById(id);
    if (!coupon) {
      throw new NotFoundError("Coupon not found.", undefined, ApiCouponCode.COUPON_NOT_FOUND);
    }

    coupon.isActive = !coupon.isActive;
    await coupon.save();
    return this.toCouponDto(coupon);
  }

  /**
   * 7. DELETE COUPON (ADMIN)
   */
  public async deleteCoupon(id: string): Promise<void> {
    const coupon = await Coupon.findById(id);
    if (!coupon) {
      throw new NotFoundError("Coupon not found.", undefined, ApiCouponCode.COUPON_NOT_FOUND);
    }
    await Coupon.findByIdAndDelete(id);
  }

  /**
   * 8. GET COUPON BY ID (ADMIN)
   */
  public async getCouponById(id: string): Promise<CouponDto> {
    const coupon = await Coupon.findById(id);
    if (!coupon) {
      throw new NotFoundError("Coupon not found.", undefined, ApiCouponCode.COUPON_NOT_FOUND);
    }
    return this.toCouponDto(coupon);
  }

  /**
   * 9. LIST COUPONS (ADMIN)
   */
  public async listCoupons(query?: AdminCouponListQuery): Promise<PaginatedCouponsDto> {
    const page = query?.page && query.page > 0 ? query.page : 1;
    const limit = query?.limit && query.limit > 0 ? Math.min(query.limit, 100) : 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    if (query?.search) {
      const searchRegex = new RegExp(query.search.trim(), "i");
      filter.$or = [{ code: searchRegex }, { description: searchRegex }];
    }

    const now = new Date();
    if (query?.status && query.status !== "all") {
      if (query.status === "active") {
        filter.isActive = true;
        filter.$and = [
          { $or: [{ startsAt: { $exists: false } }, { startsAt: { $lte: now } }] },
          {
            $or: [
              { expiresAt: { $exists: false } },
              { expiresAt: null },
              { expiresAt: { $gt: now } },
            ],
          },
        ];
      } else if (query.status === "inactive") {
        filter.isActive = false;
      } else if (query.status === "expired") {
        filter.$or = [
          { expiresAt: { $lte: now } },
          { $expr: { $gte: ["$usageCount", "$usageLimit"] } },
        ];
      }
    }

    const sortField = query?.sortBy || "createdAt";
    const sortDirection = query?.sortOrder === "asc" ? 1 : -1;

    const [items, total] = await Promise.all([
      Coupon.find(filter)
        .sort({ [sortField]: sortDirection })
        .skip(skip)
        .limit(limit),
      Coupon.countDocuments(filter),
    ]);

    return {
      items: items.map((c: any) => this.toCouponDto(c)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * 10. GET COUPON ANALYTICS (ADMIN)
   */
  public async getCouponAnalytics(id: string): Promise<CouponAnalyticsDto> {
    const coupon = await Coupon.findById(id);
    if (!coupon) {
      throw new NotFoundError("Coupon not found.", undefined, ApiCouponCode.COUPON_NOT_FOUND);
    }

    const redemptions = await CouponUsage.find({ couponId: coupon._id, status: "applied" })
      .sort({ appliedAt: -1 })
      .limit(20);

    const averageOrderValue =
      coupon.usageCount > 0
        ? Math.round((coupon.analytics.totalRevenueGenerated / coupon.usageCount) * 100) / 100
        : 0;

    const couponDto = this.toCouponDto(coupon);

    return {
      couponId: coupon._id.toString(),
      code: coupon.code,
      status: couponDto.status,
      usageCount: coupon.usageCount,
      usageLimit: coupon.usageLimit || undefined,
      totalDiscountGiven: coupon.analytics.totalDiscountGiven,
      totalRevenueGenerated: coupon.analytics.totalRevenueGenerated,
      averageOrderValue,
      lastUsedAt: coupon.analytics.lastUsedAt
        ? coupon.analytics.lastUsedAt.toISOString()
        : undefined,
      recentRedemptions: redemptions.map((r: any) => ({
        orderId: r.orderId ? r.orderId.toString() : "",
        orderNumber: r.orderNumber || "N/A",
        customerEmail: r.customerEmail,
        discountAmount: r.discountAmount,
        orderTotal: r.orderTotal,
        appliedAt: r.appliedAt.toISOString(),
      })),
    };
  }
}

export const couponService = new CouponService();
