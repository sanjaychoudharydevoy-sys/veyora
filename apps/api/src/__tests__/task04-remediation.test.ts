/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import { PricingService, DEFAULT_PRICING_CONFIG } from "../modules/pricing/pricing.service";
import { Setting } from "../modules/system/models/setting.model";
import { CouponService } from "../modules/coupon/services/coupon.service";
import { Coupon } from "../modules/coupon/models/coupon.model";
import { CouponUsage } from "../modules/coupon/models/coupon-usage.model";
import { CheckoutService } from "../modules/checkout/services/checkout.service";
import { Order } from "../modules/checkout/models/order.model";
import { Payment } from "../modules/payment/models/payment.model";
import { Product } from "../modules/catalog/models/product.model";
import { Inventory } from "../modules/inventory/models/inventory.model";
import { cartService } from "../modules/cart/services/cart.service";

describe("Task 04.1 — Financial Config, Coupon Lifecycle, Idempotency & Legacy PROMO Removal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Pricing Configuration Fail-Closed (No Silent Defaults)", () => {
    const pricing = new PricingService();

    it("handles missing/invalid settings, DB outage, and disconnected/connecting/disconnecting states fail-closed", async () => {
      const readySpy = vi.spyOn(mongoose.connection, "readyState", "get");
      try {
        readySpy.mockReturnValue(1);

        vi.spyOn(Setting, "findOne").mockResolvedValueOnce(null);
        await expect(pricing.getPricingConfig()).rejects.toMatchObject({
          statusCode: 422,
          code: "PRICING_CONFIGURATION_MISSING",
        });

        vi.spyOn(Setting, "findOne").mockRejectedValueOnce(new Error("MongoNetworkError"));
        await expect(pricing.getPricingConfig()).rejects.toMatchObject({
          statusCode: 503,
          code: "PRICING_INFRASTRUCTURE_UNAVAILABLE",
        });

        vi.spyOn(Setting, "findOne").mockResolvedValueOnce({
          currency: "INR",
          freeShippingThreshold: 150,
          standardShippingFee: -10,
          expressShippingFee: 25,
          taxRate: 0.08,
          taxInclusive: false,
          enableExpress: true,
        } as any);
        await expect(pricing.getPricingConfig()).rejects.toMatchObject({
          statusCode: 422,
          code: "PRICING_CONFIGURATION_INVALID",
        });

        for (const state of [0, 2, 3] as const) {
          readySpy.mockReturnValue(state);
          await expect(
            pricing.getPricingConfig(undefined, { enforceConnectedDb: true })
          ).rejects.toMatchObject({
            statusCode: 503,
            code: "PRICING_INFRASTRUCTURE_UNAVAILABLE",
          });
        }
      } finally {
        readySpy.mockRestore();
      }

      const injected = new PricingService({ ...DEFAULT_PRICING_CONFIG, taxRate: 0.18 });
      const resolved = await injected.getPricingConfig();
      expect(resolved.taxRate).toBe(0.18);
    });
  });

  describe("2. Coupon Reservation, Finalization, Release & Expiration Lifecycle", () => {
    const couponService = new CouponService();

    it("reserves capacity on pending order, finalizes on payment, and releases idempotently", async () => {
      const couponId = new mongoose.Types.ObjectId();
      const orderId = new mongoose.Types.ObjectId().toString();
      const couponDoc: any = {
        _id: couponId,
        code: "RESERVE10",
        isActive: true,
        usageLimit: 5,
        usageCount: 0,
        reservedCount: 0,
        customerUsage: [],
        analytics: { totalDiscountGiven: 0, totalRevenueGenerated: 0, lastUsedAt: null },
        save: vi.fn().mockResolvedValue(undefined),
      };

      const usageRecords: any[] = [];
      vi.spyOn(CouponUsage, "findOne").mockImplementation(((filter: any) => {
        const match = usageRecords.find((r) => {
          if (filter.couponCode && r.couponCode !== filter.couponCode) return false;
          if (filter.orderId && r.orderId?.toString() !== filter.orderId.toString()) return false;
          if (typeof filter.status === "string" && r.status !== filter.status) return false;
          if (filter.status?.$in && !filter.status.$in.includes(r.status)) return false;
          return true;
        });
        return { session: vi.fn().mockResolvedValue(match || null) } as any;
      }) as any);

      vi.spyOn(CouponUsage.prototype, "save").mockImplementation(async function (this: any) {
        usageRecords.push({
          couponCode: this.couponCode,
          orderId: this.orderId,
          userId: this.userId,
          customerEmail: this.customerEmail,
          discountAmount: this.discountAmount,
          orderTotal: this.orderTotal,
          status: this.status,
        });
        return this;
      });

      vi.spyOn(Coupon, "findOne").mockImplementation((() => ({
        session: vi.fn().mockResolvedValue(couponDoc),
      })) as any);

      vi.spyOn(Coupon, "findOneAndUpdate").mockImplementation((async (_f: any, update: any) => {
        if (update?.$inc?.reservedCount) {
          couponDoc.reservedCount += update.$inc.reservedCount;
        }
        return couponDoc;
      }) as any);

      // 1. Reserve
      await couponService.reserveCouponUsage("RESERVE10", {
        orderId,
        orderNumber: "VY-ORD-1001",
        customerEmail: "patron@veyora.test",
        discountAmount: 100,
        orderTotal: 1000,
      });
      expect(couponDoc.reservedCount).toBe(1);
      expect(couponDoc.usageCount).toBe(0);
      expect(usageRecords[0]?.status).toBe("reserved");

      // Idempotent duplicate reserve for same order does not double-increment
      await couponService.reserveCouponUsage("RESERVE10", {
        orderId,
        orderNumber: "VY-ORD-1001",
        customerEmail: "patron@veyora.test",
        discountAmount: 100,
        orderTotal: 1000,
      });
      expect(couponDoc.reservedCount).toBe(1);

      // 2. Finalize redemption
      vi.spyOn(CouponUsage, "findOneAndUpdate").mockImplementation((async (
        filter: any,
        update: any
      ) => {
        const found = usageRecords.find(
          (r) =>
            r.couponCode === filter.couponCode &&
            r.orderId?.toString() === filter.orderId?.toString() &&
            r.status === filter.status
        );
        if (!found) return null;
        if (update?.$set) Object.assign(found, update.$set);
        return found;
      }) as any);

      await couponService.finalizeCouponRedemption("RESERVE10", orderId);
      expect(couponDoc.reservedCount).toBe(0);
      expect(couponDoc.usageCount).toBe(1);
      expect(usageRecords[0]?.status).toBe("applied");

      // 3. Release expired reservation sweep (abandoned vs already-paid order)
      const expiredOrderId = new mongoose.Types.ObjectId();
      const paidExpiredOrderId = new mongoose.Types.ObjectId();
      usageRecords.push({
        couponCode: "RESERVE10",
        orderId: expiredOrderId,
        customerEmail: "abandoned@veyora.test",
        status: "reserved",
      });
      usageRecords.push({
        couponCode: "RESERVE10",
        orderId: paidExpiredOrderId,
        customerEmail: "paid@veyora.test",
        discountAmount: 100,
        orderTotal: 1000,
        status: "reserved",
      });
      couponDoc.reservedCount = 2;
      vi.spyOn(CouponUsage, "find").mockReturnValueOnce({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValueOnce([
            {
              _id: new mongoose.Types.ObjectId(),
              couponCode: "RESERVE10",
              orderId: expiredOrderId,
              customerEmail: "abandoned@veyora.test",
            } as any,
            {
              _id: new mongoose.Types.ObjectId(),
              couponCode: "RESERVE10",
              orderId: paidExpiredOrderId,
              customerEmail: "paid@veyora.test",
            } as any,
          ]),
        }),
      } as any);
      vi.spyOn(Order, "findById").mockImplementation((async (id: any) => {
        if (id?.toString() === paidExpiredOrderId.toString()) {
          return { _id: paidExpiredOrderId, status: "confirmed" } as any;
        }
        return { _id: expiredOrderId, status: "pending" } as any;
      }) as any);
      vi.spyOn(Payment, "find").mockResolvedValue([]);

      const sweepResult = await couponService.releaseExpiredReservations(new Date());
      expect(sweepResult).toEqual({
        scanned: 2,
        released: 1,
        finalized: 1,
        deferred: 0,
        failed: 0,
      });
      expect(couponDoc.reservedCount).toBe(0);
      expect(couponDoc.usageCount).toBe(2);

      const pendingOrderId = new mongoose.Types.ObjectId();
      usageRecords.push({
        couponCode: "RESERVE10",
        orderId: pendingOrderId,
        customerEmail: "pending@veyora.test",
        status: "reserved",
      });
      couponDoc.reservedCount = 1;
      vi.spyOn(CouponUsage, "find").mockReturnValueOnce({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValueOnce([
            {
              _id: new mongoose.Types.ObjectId(),
              couponCode: "RESERVE10",
              orderId: pendingOrderId,
              customerEmail: "pending@veyora.test",
            } as any,
          ]),
        }),
      } as any);
      vi.spyOn(Order, "findById").mockResolvedValueOnce({
        _id: pendingOrderId,
        status: "pending",
      } as any);
      vi.spyOn(Payment, "find").mockResolvedValueOnce([
        { orderId: pendingOrderId, status: "pending" } as any,
      ]);
      vi.spyOn(CouponUsage, "updateOne").mockResolvedValueOnce({
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
        upsertedCount: 0,
        upsertedId: null,
      } as any);

      const deferredSweep = await couponService.releaseExpiredReservations(new Date());
      expect(deferredSweep).toEqual({
        scanned: 1,
        released: 0,
        finalized: 0,
        deferred: 1,
        failed: 0,
      });
      expect(couponDoc.reservedCount).toBe(1);
    });

    it("handles deferRecord updateOne errors, zero matchedCount, and DB unavailability without swallowing", async () => {
      const pendingOrderId = new mongoose.Types.ObjectId();
      const actionableOrderId = new mongoose.Types.ObjectId();
      const couponId = new mongoose.Types.ObjectId();
      const usagePendingId = new mongoose.Types.ObjectId();
      const usageActionableId = new mongoose.Types.ObjectId();

      const docs = [
        {
          _id: usagePendingId,
          couponId,
          couponCode: "DEFERRAL",
          orderId: pendingOrderId,
          customerEmail: "p@veyora.test",
          discountAmount: 50,
          orderTotal: 500,
          status: "reserved",
          deferCount: 0,
        },
        {
          _id: usageActionableId,
          couponId,
          couponCode: "DEFERRAL",
          orderId: actionableOrderId,
          customerEmail: "a@veyora.test",
          discountAmount: 50,
          orderTotal: 500,
          status: "reserved",
          deferCount: 0,
        },
      ];

      vi.spyOn(CouponUsage, "find").mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue(docs),
        }),
      } as any);
      vi.spyOn(Order, "findById").mockImplementation(((id: any) => {
        if (id.toString() === pendingOrderId.toString()) {
          return Promise.resolve({ _id: pendingOrderId, status: "pending" });
        }
        return Promise.resolve({ _id: actionableOrderId, status: "cancelled" });
      }) as any);
      vi.spyOn(Payment, "find").mockImplementation(((filter: any) => {
        if (filter.orderId.toString() === pendingOrderId.toString()) {
          return Promise.resolve([{ status: "pending" }]);
        }
        return Promise.resolve([]);
      }) as any);
      const releaseSpy = vi
        .spyOn(couponService, "releaseCouponReservation")
        .mockResolvedValue(undefined);

      // 1. updateOne throws during deferral -> failed === 1, deferred === 0, actionable still processed
      vi.spyOn(CouponUsage, "updateOne").mockRejectedValueOnce(new Error("MongoNetworkError"));
      const errResult = await couponService.releaseExpiredReservations(new Date(), 50);
      expect(errResult).toEqual({
        scanned: 2,
        released: 1,
        finalized: 0,
        deferred: 0,
        failed: 1,
      });
      expect(releaseSpy).toHaveBeenCalledTimes(1);

      // 2. updateOne returns matchedCount: 0 (concurrent transition) -> skipped (failed === 0, deferred === 0)
      vi.spyOn(CouponUsage, "updateOne").mockResolvedValueOnce({
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      } as any);
      const concurrentResult = await couponService.releaseExpiredReservations(new Date(), 50);
      expect(concurrentResult).toEqual({
        scanned: 2,
        released: 1,
        finalized: 0,
        deferred: 0,
        failed: 0,
      });

      // 3. MongoDB disconnected (readyState !== 1 and updateOne not mocked) -> failed === 1, deferred === 0
      vi.spyOn(CouponUsage, "updateOne").mockRestore();
      expect(mongoose.connection.readyState).toBe(0);
      const disconnectedResult = await couponService.releaseExpiredReservations(new Date(), 50);
      expect(disconnectedResult).toEqual({
        scanned: 2,
        released: 1,
        finalized: 0,
        deferred: 0,
        failed: 1,
      });
    });
  });

  describe("3. Scoped Checkout Idempotency & Legacy PROMO Removal", () => {
    const checkoutService = new CheckoutService();

    const baseInput: any = {
      customerEmail: "patron@veyora.test",
      customerName: "Aarav Mehta",
      shippingAddress: {
        street: "123 Marine Drive",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "India",
      },
      sameAsShipping: true,
      shippingMethod: "standard",
      idempotencyKey: "idem-key-001",
    };

    it("rejects same owner + same idempotencyKey + different payload/cart/coupon with 409 CHECKOUT_IDEMPOTENCY_CONFLICT", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const prodId = new mongoose.Types.ObjectId();
      const ownerKey = `user:${userId}`;
      const cartStub = {
        items: [{ productId: prodId, variantId: null, quantity: 1 }],
        couponCode: "SAVE10",
      };
      const fingerprint = (checkoutService as any).buildCheckoutFingerprint(
        ownerKey,
        baseInput,
        cartStub
      );

      vi.spyOn(cartService, "getOrCreateCart").mockResolvedValue(cartStub as any);
      vi.spyOn(Order, "findOne").mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        orderNumber: "VY-ORD-777777",
        userId: new mongoose.Types.ObjectId(userId),
        ownerKey,
        customerEmail: "patron@veyora.test",
        customerName: "Aarav Mehta",
        items: [],
        shippingAddress: baseInput.shippingAddress,
        billingAddress: baseInput.shippingAddress,
        shippingMethod: "standard",
        shippingCost: 0,
        subtotal: 200,
        discount: 0,
        tax: 16,
        total: 216,
        status: "pending",
        statusHistory: [],
        requestFingerprint: fingerprint,
      } as any);

      // Different shippingMethod
      await expect(
        checkoutService.createOrder(userId, undefined, {
          ...baseInput,
          shippingMethod: "express",
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CHECKOUT_IDEMPOTENCY_CONFLICT",
      });

      // Changed coupon
      vi.spyOn(cartService, "getOrCreateCart").mockResolvedValueOnce({
        ...cartStub,
        couponCode: "OTHER20",
      } as any);
      await expect(checkoutService.createOrder(userId, undefined, baseInput)).rejects.toMatchObject(
        {
          statusCode: 409,
          code: "CHECKOUT_IDEMPOTENCY_CONFLICT",
        }
      );

      // Changed quantity
      vi.spyOn(cartService, "getOrCreateCart").mockResolvedValueOnce({
        ...cartStub,
        items: [{ productId: prodId, variantId: null, quantity: 2 }],
      } as any);
      await expect(checkoutService.createOrder(userId, undefined, baseInput)).rejects.toMatchObject(
        {
          statusCode: 409,
          code: "CHECKOUT_IDEMPOTENCY_CONFLICT",
        }
      );
    });

    it("scopes idempotency to ownerKey so different users never receive each other's orders", async () => {
      const userB = new mongoose.Types.ObjectId().toString();
      vi.spyOn(cartService, "getOrCreateCart").mockResolvedValueOnce({
        items: [],
      } as any);
      const findOneSpy = vi.spyOn(Order, "findOne").mockResolvedValueOnce(null);

      await expect(checkoutService.createOrder(userB, undefined, baseInput)).rejects.toMatchObject({
        statusCode: 400,
        code: "CHECKOUT_CART_EMPTY",
      });

      expect(findOneSpy).toHaveBeenCalledWith({
        ownerKey: `user:${userB}`,
        idempotencyKey: "idem-key-001",
      });
    });

    it("ignores legacy cart.discountPercent without a persisted couponCode (no PROMO discount)", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const prodId = new mongoose.Types.ObjectId();

      vi.spyOn(Order, "findOne").mockResolvedValue(null);
      vi.spyOn(cartService, "getOrCreateCart").mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(userId),
        items: [
          {
            id: "line-1",
            productId: prodId,
            sku: "SKU-1",
            quantity: 1,
            addedPrice: 200,
          },
        ],
        couponCode: null,
        discountPercent: 50, // Legacy unvalidated discountPercent must be ignored
      } as any);

      vi.spyOn(Product, "find").mockResolvedValueOnce([
        {
          _id: prodId,
          title: "Silk Tunic",
          sku: "SKU-1",
          price: 200,
          status: "active",
          trackQuantity: false,
          variants: [],
          images: [],
        } as any,
      ]);
      vi.spyOn(Inventory, "findOne").mockResolvedValue(null);
      vi.spyOn(Order.prototype, "save").mockResolvedValueOnce(undefined as any);

      const order = await checkoutService.createOrder(userId, undefined, {
        ...baseInput,
        idempotencyKey: undefined,
      });

      expect(order.subtotal).toBe(200);
      expect(order.discount).toBe(0);
      expect(order.couponCode).toBeUndefined();
      expect(order.total).toBe(216);
    });
  });
});
