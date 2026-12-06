import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import mongoose from "mongoose";
import crypto from "node:crypto";
import request from "supertest";
import { createApp } from "../app";
import { env } from "../config/env";
import { Coupon } from "../modules/coupon/models/coupon.model";
import { CouponUsage } from "../modules/coupon/models/coupon-usage.model";
import { Order } from "../modules/checkout/models/order.model";
import { Payment } from "../modules/payment/models/payment.model";
import { WebhookEvent } from "../modules/payment/models/webhook-event.model";
import { Product } from "../modules/catalog/models/product.model";
import { Category } from "../modules/catalog/models/category.model";
import { Inventory } from "../modules/inventory/models/inventory.model";
import { StockMovement } from "../modules/inventory/models/stock-movement.model";
import { Cart } from "../modules/cart/models/cart.model";
import { Setting } from "../modules/system/models/setting.model";
import { couponService } from "../modules/coupon/services/coupon.service";
import { checkoutService } from "../modules/checkout/services/checkout.service";
import { paymentService } from "../modules/payment/services/payment.service";
import { PaymentProviderFactory } from "../modules/payment/providers/payment-provider.factory";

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
        Inventory.syncIndexes(),
        Product.syncIndexes(),
        Cart.syncIndexes(),
        Setting.syncIndexes(),
      ]);

      const existingSetting = await Setting.findOne({});
      if (!existingSetting) {
        await Setting.create({
          currency: "INR",
          freeShippingThreshold: 1000,
          standardShippingFee: 100,
          expressShippingFee: 250,
          taxRate: 0.18,
          taxInclusive: false,
          enableExpress: true,
        });
      }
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
    }, 60_000);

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
    }, 60_000);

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
    }, 60_000);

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
    }, 60_000);

    it("fails closed in production mode when transactions are unavailable", async () => {
      const originalEnv = env.NODE_ENV;
      const startSessionSpy = vi
        .spyOn(mongoose, "startSession")
        .mockRejectedValue(new Error("Transaction numbers are only allowed on a replica set"));
      (env as any).NODE_ENV = "production";

      const userId = new mongoose.Types.ObjectId().toString();
      const category = await Category.create({
        name: `Cat-${Date.now()}`,
        slug: `cat-${Date.now()}`,
      });
      const product = await Product.create({
        title: "Fail Closed Silk Gown",
        slug: `fail-closed-${Date.now()}`,
        description: "Test",
        price: 1200,
        sku: `FC-${Date.now()}`,
        stock: 5,
        trackQuantity: true,
        status: "active",
        categoryId: category._id,
      });
      const cart = await Cart.create({
        userId: new mongoose.Types.ObjectId(userId),
        items: [
          {
            id: `line-${Date.now()}`,
            productId: product._id,
            sku: product.sku,
            quantity: 1,
            addedPrice: 1200,
          },
        ],
      });

      try {
        await expect(
          checkoutService.createOrder(userId, undefined, {
            customerEmail: "prod-fail@veyora.test",
            customerName: "Prod Test",
            shippingMethod: "standard",
            sameAsShipping: true,
            shippingAddress: {
              firstName: "A",
              lastName: "B",
              street: "123 St",
              city: "Mumbai",
              state: "MH",
              postalCode: "400001",
              country: "IN",
            },
          })
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "CHECKOUT_TRANSACTION_UNAVAILABLE",
        });

        const orders = await Order.find({ customerEmail: "prod-fail@veyora.test" });
        expect(orders).toHaveLength(0);
      } finally {
        (env as any).NODE_ENV = originalEnv;
        startSessionSpy.mockRestore();
        await Cart.deleteOne({ _id: cart._id });
        await Product.deleteOne({ _id: product._id });
        await Category.deleteOne({ _id: category._id });
      }
    });

    it("prevents concurrent inventory oversell and rolls back stock, movements, order, and coupon on failure", async () => {
      const userA = new mongoose.Types.ObjectId().toString();
      const userB = new mongoose.Types.ObjectId().toString();
      const category = await Category.create({
        name: `InvCat-${Date.now()}`,
        slug: `inv-cat-${Date.now()}`,
      });
      const product = await Product.create({
        title: "Limited Silk Shawl",
        slug: `limited-shawl-${Date.now()}`,
        description: "Test",
        price: 1500,
        sku: `LIM-${Date.now()}`,
        stock: 1,
        trackQuantity: true,
        status: "active",
        categoryId: category._id,
      });
      const inventory = await Inventory.create({
        productId: product._id,
        productTitle: product.title,
        variantId: null,
        sku: product.sku,
        onHand: 1,
        reserved: 0,
        lowStockThreshold: 1,
        trackQuantity: true,
      });

      const cartA = await Cart.create({
        userId: new mongoose.Types.ObjectId(userA),
        items: [
          {
            id: `line-a-${Date.now()}`,
            productId: product._id,
            sku: product.sku,
            quantity: 1,
            addedPrice: 1500,
          },
        ],
      });
      const cartB = await Cart.create({
        userId: new mongoose.Types.ObjectId(userB),
        items: [
          {
            id: `line-b-${Date.now()}`,
            productId: product._id,
            sku: product.sku,
            quantity: 1,
            addedPrice: 1500,
          },
        ],
      });

      const baseCheckout = {
        customerName: "Concurrent Buyer",
        shippingMethod: "standard" as const,
        sameAsShipping: true,
        shippingAddress: {
          firstName: "A",
          lastName: "B",
          street: "123 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      };

      const raceResults = await Promise.allSettled([
        checkoutService.createOrder(userA, undefined, {
          ...baseCheckout,
          customerEmail: "buyer-a@veyora.test",
          idempotencyKey: `idem-a-${Date.now()}`,
        }),
        checkoutService.createOrder(userB, undefined, {
          ...baseCheckout,
          customerEmail: "buyer-b@veyora.test",
          idempotencyKey: `idem-b-${Date.now()}`,
        }),
      ]);

      expect(raceResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(raceResults.filter((r) => r.status === "rejected")).toHaveLength(1);

      const invAfterRace = await Inventory.findById(inventory._id);
      expect(invAfterRace?.reserved).toBe(1);
      const movementsAfterRace = await StockMovement.find({ inventoryId: inventory._id });
      expect(movementsAfterRace).toHaveLength(1);

      // Now test full transaction rollback when coupon reservation fails mid-checkout
      const inv2 = await Inventory.create({
        productId: product._id,
        productTitle: product.title,
        variantId: new mongoose.Types.ObjectId(),
        sku: `LIM2-${Date.now()}`,
        onHand: 5,
        reserved: 0,
        lowStockThreshold: 1,
        trackQuantity: true,
      });
      const coupon = await Coupon.create({
        code: `RB-${Date.now()}`,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 5,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });
      const userC = new mongoose.Types.ObjectId().toString();
      const cartC = await Cart.create({
        userId: new mongoose.Types.ObjectId(userC),
        couponCode: coupon.code,
        items: [
          {
            id: `line-c-${Date.now()}`,
            productId: product._id,
            sku: product.sku,
            quantity: 1,
            addedPrice: 1500,
          },
        ],
      });

      // Reset inv1 to 0 reserved to observe clean rollback on inv1
      await Inventory.updateOne({ _id: inventory._id }, { $set: { reserved: 0 } });
      await StockMovement.deleteMany({ inventoryId: inventory._id });

      const reserveSpy = vi
        .spyOn(couponService, "reserveCouponUsage")
        .mockRejectedValueOnce(new Error("Injected coupon reservation failure"));

      await expect(
        checkoutService.createOrder(userC, undefined, {
          ...baseCheckout,
          customerEmail: "rollback@veyora.test",
          idempotencyKey: `idem-c-${Date.now()}`,
        })
      ).rejects.toThrow("Injected coupon reservation failure");
      reserveSpy.mockRestore();

      const invAfterRollback = await Inventory.findById(inventory._id);
      expect(invAfterRollback?.reserved).toBe(0);
      expect(await StockMovement.countDocuments({ inventoryId: inventory._id })).toBe(0);
      expect(await Order.countDocuments({ customerEmail: "rollback@veyora.test" })).toBe(0);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(0);

      // Cleanup
      const wonOrder = raceResults.find(
        (r) => r.status === "fulfilled"
      ) as PromiseFulfilledResult<any>;
      if (wonOrder) {
        await Order.deleteOne({ _id: wonOrder.value.id });
      }
      await Cart.deleteMany({ _id: { $in: [cartA._id, cartB._id, cartC._id] } });
      await StockMovement.deleteMany({ inventoryId: { $in: [inventory._id, inv2._id] } });
      await Inventory.deleteMany({ _id: { $in: [inventory._id, inv2._id] } });
      await Coupon.deleteOne({ _id: coupon._id });
      await Product.deleteOne({ _id: product._id });
      await Category.deleteOne({ _id: category._id });
    }, 15_000);

    it("recovers pending order coupon reservation on checkout idempotency retry", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const coupon = await Coupon.create({
        code: `RECOVER-${Date.now()}`,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 5,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const idemKey = `recover-idem-${Date.now()}`;
      const order = await Order.create({
        orderNumber: `VY-REC-${Math.floor(100000 + Math.random() * 899999)}`,
        userId: new mongoose.Types.ObjectId(userId),
        ownerKey: `user:${userId}`,
        idempotencyKey: idemKey,
        customerEmail: "recover@veyora.test",
        customerName: "Recover User",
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
        tax: 72,
        total: 472,
        couponCode: coupon.code,
        status: "pending",
      });

      const retried = await checkoutService.createOrder(userId, undefined, {
        customerEmail: "recover@veyora.test",
        customerName: "Recover User",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: idemKey,
        shippingAddress: {
          firstName: "A",
          lastName: "B",
          street: "123 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });

      expect(retried.id).toBe(order._id.toString());
      const repairedUsage = await CouponUsage.findOne({
        orderId: order._id,
        couponCode: coupon.code,
        status: "reserved",
      });
      expect(repairedUsage).toBeTruthy();
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(1);

      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
      await Order.deleteOne({ _id: order._id });
    });

    it("prevents double-counting when concurrent expiry races with payment finalization", async () => {
      const code = `EXP-RACE-${Date.now()}`;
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
      const order = await Order.create({
        orderNumber: `VY-ER-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "exprace@veyora.test",
        customerName: "Exp Race",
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
        tax: 72,
        total: 472,
        couponCode: code,
        status: "confirmed",
      });
      await Payment.create({
        orderId: order._id,
        orderNumber: order.orderNumber,
        amount: 472,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: `gw_er_${Date.now()}`,
        status: "successful",
      });
      await couponService.reserveCouponUsage(code, {
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        customerEmail: order.customerEmail,
        discountAmount: 100,
        orderTotal: 500,
      });
      await CouponUsage.updateMany(
        { orderId: order._id },
        { $set: { expiresAt: new Date(Date.now() - 10_000) } }
      );

      await Promise.all([
        couponService.finalizeCouponRedemption(code, order._id.toString()),
        couponService.releaseExpiredReservations(new Date(), 50),
      ]);

      const updatedCoupon = await Coupon.findById(coupon._id);
      expect(updatedCoupon?.usageCount).toBe(1);
      expect(updatedCoupon?.reservedCount).toBe(0);

      await Payment.deleteMany({ orderId: order._id });
      await Order.deleteOne({ _id: order._id });
      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    }, 60_000);

    it("does not starve actionable expired records behind >1000 deferred records", async () => {
      const code = `FAIR-${Date.now()}`;
      const coupon = await Coupon.create({
        code,
        discountType: "fixed",
        discountValue: 50,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 5000,
        usageCount: 0,
        reservedCount: 1030,
        isActive: true,
      });

      const deferredOrder = await Order.create({
        orderNumber: `VY-DEF-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "deferred@veyora.test",
        customerName: "Deferred",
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
        discount: 50,
        tax: 0,
        total: 450,
        couponCode: code,
        status: "pending",
      });
      await Payment.create({
        orderId: deferredOrder._id,
        orderNumber: deferredOrder.orderNumber,
        amount: 450,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: `gw_def_${Date.now()}`,
        status: "pending",
      });

      const actionableOrder = await Order.create({
        orderNumber: `VY-ACT-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "actionable@veyora.test",
        customerName: "Actionable",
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
        discount: 50,
        tax: 0,
        total: 450,
        couponCode: code,
        status: "pending",
      });

      const pastDate = new Date(Date.now() - 60_000);
      const bulkDocs = Array.from({ length: 1020 }, (_, i) => ({
        couponId: coupon._id,
        couponCode: code,
        orderId: deferredOrder._id,
        customerEmail: `def-${i}@veyora.test`,
        discountAmount: 50,
        orderTotal: 500,
        status: "reserved",
        reservedAt: pastDate,
        expiresAt: pastDate,
      }));
      // Note: partial unique index is on {couponId, orderId} for ObjectId; use distinct ObjectIds for deferred usages
      const distinctDeferredIds = bulkDocs.map(() => new mongoose.Types.ObjectId());
      await Order.insertMany(
        distinctDeferredIds.map((id, i) => ({
          _id: id,
          orderNumber: `VY-BULK-${Date.now()}-${i}`,
          customerEmail: `def-${i}@veyora.test`,
          customerName: "Bulk Deferred",
          items: [],
          shippingAddress: deferredOrder.shippingAddress,
          billingAddress: deferredOrder.billingAddress,
          shippingMethod: "standard",
          shippingCost: 0,
          subtotal: 500,
          discount: 50,
          tax: 0,
          total: 450,
          couponCode: code,
          status: "pending",
        }))
      );
      await Payment.insertMany(
        distinctDeferredIds.map((id, i) => ({
          orderId: id,
          orderNumber: `VY-BULK-${Date.now()}-${i}`,
          amount: 450,
          currency: "INR",
          provider: "razorpay",
          gatewayOrderId: `gw_bulk_${Date.now()}_${i}`,
          status: "pending",
        }))
      );
      await CouponUsage.insertMany(
        distinctDeferredIds.map((id, i) => ({
          couponId: coupon._id,
          couponCode: code,
          orderId: id,
          customerEmail: `def-${i}@veyora.test`,
          discountAmount: 50,
          orderTotal: 500,
          status: "reserved",
          reservedAt: pastDate,
          expiresAt: pastDate,
        }))
      );

      // Insert 10 actionable records AFTER the 1,020 deferred records
      const actionableIds = Array.from({ length: 10 }, () => new mongoose.Types.ObjectId());
      await Order.insertMany(
        actionableIds.map((id, i) => ({
          _id: id,
          orderNumber: `VY-ACT-${Date.now()}-${i}`,
          customerEmail: `act-${i}@veyora.test`,
          customerName: "Bulk Actionable",
          items: [],
          shippingAddress: actionableOrder.shippingAddress,
          billingAddress: actionableOrder.billingAddress,
          shippingMethod: "standard",
          shippingCost: 0,
          subtotal: 500,
          discount: 50,
          tax: 0,
          total: 450,
          couponCode: code,
          status: "pending",
        }))
      );
      await CouponUsage.insertMany(
        actionableIds.map((id, i) => ({
          couponId: coupon._id,
          couponCode: code,
          orderId: id,
          customerEmail: `act-${i}@veyora.test`,
          discountAmount: 50,
          orderTotal: 500,
          status: "reserved",
          reservedAt: pastDate,
          expiresAt: pastDate,
        }))
      );

      // Sweep 1 (bounded to 20 pages * 50 = 1000 records): defers first 1000 with nextAttemptAt
      const sweep1 = await couponService.releaseExpiredReservations(new Date(), 50, {
        maxPages: 20,
      });
      expect(sweep1.deferred).toBe(1000);
      expect(sweep1.released).toBe(0);

      // Sweep 2: skips the 1000 deferred records, defers remaining 20, and releases all 10 actionable!
      const sweep2 = await couponService.releaseExpiredReservations(new Date(), 50, {
        maxPages: 20,
      });
      expect(sweep2.deferred).toBe(20);
      expect(sweep2.released).toBe(10);

      await Payment.deleteMany({ orderId: { $in: [deferredOrder._id, ...distinctDeferredIds] } });
      await Order.deleteMany({
        _id: {
          $in: [deferredOrder._id, actionableOrder._id, ...distinctDeferredIds, ...actionableIds],
        },
      });
      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
    }, 60_000);

    it("handles webhook active-lease rejection, stale-lease recovery, concurrent claims, failed HTTP 500 & retry", async () => {
      const app = createApp();
      const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET || "rzp_webhook_secret_789";

      const sign = (body: string) =>
        crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");

      // 1. Active lease rejection (409)
      const activeEventId = `evt_rs_active_${Date.now()}`;
      await WebhookEvent.create({
        eventId: activeEventId,
        provider: "razorpay",
        eventType: "payment.captured",
        payload: { id: activeEventId },
        status: "processing",
        processingAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        attemptCount: 1,
      });

      const activeBody = JSON.stringify({
        id: activeEventId,
        event: "payment.captured",
        payload: {},
      });
      const activeRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", sign(activeBody))
        .set("Content-Type", "application/json")
        .send(activeBody);
      expect(activeRes.status).toBe(409);

      // 2. Stale lease recovery
      const staleEventId = `evt_rs_stale_${Date.now()}`;
      await WebhookEvent.create({
        eventId: staleEventId,
        provider: "razorpay",
        eventType: "payment.captured",
        payload: { id: staleEventId },
        status: "processing",
        processingAt: new Date(Date.now() - 300_000),
        leaseExpiresAt: new Date(Date.now() - 60_000),
        attemptCount: 1,
      });
      const staleBody = JSON.stringify({
        id: staleEventId,
        event: "payment.captured",
        payload: {},
      });
      const staleRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", sign(staleBody))
        .set("Content-Type", "application/json")
        .send(staleBody);
      expect(staleRes.status).toBe(200);
      const staleDoc = await WebhookEvent.findOne({ eventId: staleEventId });
      expect(staleDoc?.status).toBe("processed");
      expect(staleDoc?.attemptCount).toBe(2);

      // 3. Simultaneous claims on brand-new eventId -> 1 succeeds, 1 gets 409
      const raceEventId = `evt_rs_race_${Date.now()}`;
      const raceBody = JSON.stringify({
        id: raceEventId,
        event: "payment.captured",
        payload: { payment: { entity: { id: "pay_race", order_id: "gw_race_nonexistent" } } },
      });
      const raceSig = sign(raceBody);
      const origPaymentFindOne = Payment.findOne.bind(Payment);
      const paymentDelaySpy = vi.spyOn(Payment, "findOne").mockImplementationOnce(((
        ...args: Parameters<typeof Payment.findOne>
      ) => {
        const q = origPaymentFindOne(...args);
        const origSession = q.session.bind(q);
        q.session = ((...sArgs: Parameters<typeof q.session>) => {
          const inner = origSession(...sArgs);
          const origExec = inner.exec.bind(inner);
          inner.exec = async () => {
            await new Promise((resolve) => setTimeout(resolve, 80));
            return origExec();
          };
          return inner;
        }) as typeof q.session;
        return q;
      }) as typeof Payment.findOne);

      const [r1, r2] = await Promise.all([
        paymentService
          .handleWebhook("razorpay", raceBody, raceSig, JSON.parse(raceBody))
          .then((v) => ({ ok: true as const, v }))
          .catch((e) => ({ ok: false as const, e })),
        paymentService
          .handleWebhook("razorpay", raceBody, raceSig, JSON.parse(raceBody))
          .then((v) => ({ ok: true as const, v }))
          .catch((e) => ({ ok: false as const, e })),
      ]);
      paymentDelaySpy.mockRestore();
      const fulfilled = [r1, r2].filter((x) => x.ok);
      const rejected = [r1, r2].filter((x) => !x.ok);
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as any).e?.code).toBe("WEBHOOK_IN_PROGRESS");

      // 4. Failed webhook returns HTTP 500, and retry transitions failed -> processed with HTTP 200
      const failEventId = `evt_rs_fail_${Date.now()}`;
      const gwOrderId = `gw_wh_fail_${Date.now()}`;
      const order = await Order.create({
        orderNumber: `VY-WH-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "whfail@veyora.test",
        customerName: "WH Fail",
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
        discount: 0,
        tax: 0,
        total: 500,
        status: "pending",
      });
      await Payment.create({
        orderId: order._id,
        orderNumber: order.orderNumber,
        amount: 500,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: gwOrderId,
        status: "pending",
      });

      const failBody = JSON.stringify({
        id: failEventId,
        event: "payment.captured",
        payload: { payment: { entity: { id: `pay_${Date.now()}`, order_id: gwOrderId } } },
      });
      const failSig = sign(failBody);

      const orderSaveSpy = vi
        .spyOn(Order.prototype, "save")
        .mockRejectedValueOnce(new Error("Simulated order save failure"));

      const failHttpRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", failSig)
        .set("Content-Type", "application/json")
        .send(failBody);
      orderSaveSpy.mockRestore();

      expect(failHttpRes.status).toBe(500);
      const failedDoc = await WebhookEvent.findOne({ eventId: failEventId });
      expect(failedDoc?.status).toBe("failed");

      const retryHttpRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", failSig)
        .set("Content-Type", "application/json")
        .send(failBody);
      expect(retryHttpRes.status).toBe(200);
      const retriedDoc = await WebhookEvent.findOne({ eventId: failEventId });
      expect(retriedDoc?.status).toBe("processed");
      expect(retriedDoc?.attemptCount).toBe(2);

      // Duplicate delivery after processed -> HTTP 200 duplicate: true
      const dupRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", failSig)
        .set("Content-Type", "application/json")
        .send(failBody);
      expect(dupRes.status).toBe(200);
      expect(dupRes.body.duplicate).toBe(true);

      await Payment.deleteMany({ orderId: order._id });
      await Order.deleteOne({ _id: order._id });
      await WebhookEvent.deleteMany({
        eventId: { $in: [activeEventId, staleEventId, raceEventId, failEventId] },
      });
    }, 15_000);

    it("keeps order, stock, and coupon state consistent for customer and admin cancellations", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const category = await Category.create({
        name: `CanCat-${Date.now()}`,
        slug: `can-cat-${Date.now()}`,
      });
      const product = await Product.create({
        title: "Cancellable Silk Coat",
        slug: `can-coat-${Date.now()}`,
        description: "Test",
        price: 2000,
        sku: `CAN-${Date.now()}`,
        stock: 10,
        trackQuantity: true,
        status: "active",
        categoryId: category._id,
      });
      const inventory = await Inventory.create({
        productId: product._id,
        productTitle: product.title,
        variantId: null,
        sku: product.sku,
        onHand: 10,
        reserved: 0,
        lowStockThreshold: 2,
        trackQuantity: true,
      });
      const coupon = await Coupon.create({
        code: `CAN-${Date.now()}`,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 10,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });

      const makeOrderWithCart = async (suffix: string) => {
        const cart = await Cart.create({
          userId: new mongoose.Types.ObjectId(userId),
          couponCode: coupon.code,
          items: [
            {
              id: `can-line-${suffix}-${Date.now()}`,
              productId: product._id,
              sku: product.sku,
              quantity: 1,
              addedPrice: 2000,
            },
          ],
        });
        const ord = await checkoutService.createOrder(userId, undefined, {
          customerEmail: `cancel-${suffix}@veyora.test`,
          customerName: "Cancel Tester",
          shippingMethod: "standard",
          sameAsShipping: true,
          idempotencyKey: `can-idem-${suffix}-${Date.now()}`,
          shippingAddress: {
            firstName: "A",
            lastName: "B",
            street: "123 St",
            city: "Mumbai",
            state: "MH",
            postalCode: "400001",
            country: "IN",
          },
        });
        await Cart.deleteOne({ _id: cart._id });
        return ord;
      };

      // 1. Customer cancellation
      const custOrder = await makeOrderWithCart("cust");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(1);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(1);

      const custCancelled = await checkoutService.cancelOrder(
        custOrder.id,
        userId,
        undefined,
        "Changed mind",
        false
      );
      expect(custCancelled.status).toBe("cancelled");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(0);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(0);
      expect((await CouponUsage.findOne({ orderId: custOrder.id }))?.status).toBe("reverted");

      // 2. Admin cancellation
      const adminOrder = await makeOrderWithCart("admin");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(1);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(1);

      const adminCancelled = await checkoutService.updateOrderStatus(
        adminOrder.id,
        "cancelled",
        { id: new mongoose.Types.ObjectId().toString(), email: "admin@veyora.test", role: "admin" },
        { reason: "Admin cancelled" }
      );
      expect(adminCancelled.status).toBe("cancelled");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(0);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(0);
      expect((await CouponUsage.findOne({ orderId: adminOrder.id }))?.status).toBe("reverted");

      await StockMovement.deleteMany({ inventoryId: inventory._id });
      await Inventory.deleteOne({ _id: inventory._id });
      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
      await Order.deleteMany({ _id: { $in: [custOrder.id, adminOrder.id] } });
      await Product.deleteOne({ _id: product._id });
      await Category.deleteOne({ _id: category._id });
    }, 15_000);

    it("uses x-razorpay-event-id as primary webhook identity so distinct events for the same payment are not deduplicated", async () => {
      const app = createApp();
      const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET || "rzp_webhook_secret_789";
      const sign = (body: string) =>
        crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");

      const gwOrderId = `gw_hdr_${Date.now()}`;
      const gwPaymentId = `pay_hdr_${Date.now()}`;
      const order = await Order.create({
        orderNumber: `VY-HDR-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "hdr@veyora.test",
        customerName: "Header Test",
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
        subtotal: 1000,
        discount: 0,
        tax: 0,
        total: 1000,
        status: "pending",
      });
      await Payment.create({
        orderId: order._id,
        orderNumber: order.orderNumber,
        amount: 1000,
        currency: "INR",
        provider: "razorpay",
        gatewayOrderId: gwOrderId,
        status: "pending",
      });

      const eventId1 = `evt_hdr_cap_${Date.now()}`;
      const eventId2 = `evt_hdr_ref_${Date.now()}`;

      // Notice neither payload has top-level `id`; both share `gwPaymentId`
      const captureBody = JSON.stringify({
        event: "payment.captured",
        payload: { payment: { entity: { id: gwPaymentId, order_id: gwOrderId, amount: 100000 } } },
      });
      const refundBody = JSON.stringify({
        event: "refund.processed",
        payload: {
          refund: {
            entity: { id: `rfnd_hdr_${Date.now()}`, payment_id: gwPaymentId, amount: 100000 },
          },
        },
      });

      const res1 = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", sign(captureBody))
        .set("x-razorpay-event-id", eventId1)
        .set("Content-Type", "application/json")
        .send(captureBody);

      expect(res1.status).toBe(200);
      expect(res1.body.duplicate).toBeUndefined();
      expect((await Order.findById(order._id))?.status).toBe("confirmed");

      const res2 = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", sign(refundBody))
        .set("x-razorpay-event-id", eventId2)
        .set("Content-Type", "application/json")
        .send(refundBody);

      expect(res2.status).toBe(200);
      expect(res2.body.duplicate).toBeUndefined();
      expect((await Order.findById(order._id))?.status).toBe("refunded");
      expect((await Payment.findOne({ orderId: order._id }))?.status).toBe("refunded");

      await WebhookEvent.deleteMany({ eventId: { $in: [eventId1, eventId2] } });
      await Payment.deleteMany({ orderId: order._id });
      await Order.deleteOne({ _id: order._id });
    }, 15_000);

    it("prevents double stock/coupon release on concurrent customer vs admin cancellation and duplicate cancellation", async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const category = await Category.create({
        name: `RaceCanCat-${Date.now()}`,
        slug: `race-can-cat-${Date.now()}`,
      });
      const product = await Product.create({
        title: "Concurrent Cancel Silk",
        slug: `race-can-silk-${Date.now()}`,
        description: "Test",
        price: 1500,
        sku: `RCAN-${Date.now()}`,
        stock: 5,
        trackQuantity: true,
        status: "active",
        categoryId: category._id,
      });
      const inventory = await Inventory.create({
        productId: product._id,
        productTitle: product.title,
        variantId: null,
        sku: product.sku,
        onHand: 5,
        reserved: 0,
        lowStockThreshold: 1,
        trackQuantity: true,
      });
      const coupon = await Coupon.create({
        code: `RCAN-${Date.now()}`,
        discountType: "fixed",
        discountValue: 100,
        minimumOrderAmount: 0,
        startsAt: new Date(Date.now() - 60_000),
        usageLimit: 10,
        usageCount: 0,
        reservedCount: 0,
        isActive: true,
      });
      const cart = await Cart.create({
        userId: new mongoose.Types.ObjectId(userId),
        couponCode: coupon.code,
        items: [
          {
            id: `rcan-line-${Date.now()}`,
            productId: product._id,
            sku: product.sku,
            quantity: 2,
            addedPrice: 1500,
          },
        ],
      });

      const order = await checkoutService.createOrder(userId, undefined, {
        customerEmail: "race-cancel@veyora.test",
        customerName: "Race Cancel",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `rcan-idem-${Date.now()}`,
        shippingAddress: {
          firstName: "A",
          lastName: "B",
          street: "123 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(2);

      // Concurrent customer cancel + admin cancel + duplicate customer cancel
      const results = await Promise.allSettled([
        checkoutService.cancelOrder(order.id, userId, undefined, "Customer cancel", false),
        checkoutService.updateOrderStatus(
          order.id,
          "cancelled",
          {
            id: new mongoose.Types.ObjectId().toString(),
            email: "admin@veyora.test",
            role: "admin",
          },
          { reason: "Admin cancel" }
        ),
        checkoutService.cancelOrder(order.id, userId, undefined, "Duplicate cancel", false),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
      expect((await Order.findById(order.id))?.status).toBe("cancelled");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(0);
      expect((await Coupon.findById(coupon._id))?.reservedCount).toBe(0);

      const releaseMovements = await StockMovement.find({
        inventoryId: inventory._id,
        type: "reservation_release",
      });
      expect(releaseMovements).toHaveLength(1);
      expect(releaseMovements[0]?.quantity).toBe(2);

      await Cart.deleteOne({ _id: cart._id });
      await StockMovement.deleteMany({ inventoryId: inventory._id });
      await Inventory.deleteOne({ _id: inventory._id });
      await CouponUsage.deleteMany({ couponId: coupon._id });
      await Coupon.deleteOne({ _id: coupon._id });
      await Order.deleteOne({ _id: order.id });
      await Product.deleteOne({ _id: product._id });
      await Category.deleteOne({ _id: category._id });
    }, 15_000);

    it("enforces durable refund intents, crash recovery, webhook reconciliation, concurrent refund protection & partial/full refunds", async () => {
      const app = createApp();
      const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET || "rzp_webhook_secret_789";
      const sign = (body: string) =>
        crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");

      const makeConfirmedOrder = async (amount: number, suffix: string) => {
        const order = await Order.create({
          orderNumber: `VY-REF-${suffix}-${Math.floor(100000 + Math.random() * 899999)}`,
          customerEmail: `refund-${suffix}@veyora.test`,
          customerName: "Refund Patron",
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
          subtotal: amount,
          discount: 0,
          tax: 0,
          total: amount,
          status: "confirmed",
        });
        const payment = await Payment.create({
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount,
          currency: "INR",
          provider: "razorpay",
          gatewayOrderId: `gw_ord_ref_${suffix}_${Date.now()}`,
          gatewayPaymentId: `pay_ref_${suffix}_${Date.now()}`,
          status: "successful",
        });
        return { order, payment };
      };

      const adminUser = {
        id: new mongoose.Types.ObjectId().toString(),
        email: "admin@veyora.test",
      };

      // 1. Gateway success followed by simulated crash + retry with same idempotencyKey + repeated idempotencyKey
      const { order: crashOrder, payment: crashPayment } = await makeConfirmedOrder(1500, "crash");
      const gatewayCalls: any[] = [];
      const gatewayRefundsStore: any[] = [];
      const mockProvider = {
        providerName: "razorpay",
        keyId: "rzp_test",
        createPaymentOrder: vi.fn(),
        verifyPaymentSignature: vi.fn().mockReturnValue(true),
        verifyWebhookSignature: (rawBody: string, signature: string) => sign(rawBody) === signature,
        initiateRefund: vi.fn(async (params: any) => {
          gatewayCalls.push(params);
          const created = {
            gatewayRefundId: `rfnd_gw_${gatewayCalls.length}_${Date.now()}`,
            paymentId: params.paymentId,
            amountSubunits: params.amountSubunits,
            status: "processed",
            receipt: params.receipt,
            notes: params.notes,
          };
          gatewayRefundsStore.push(created);
          return created;
        }),
        fetchRefunds: vi.fn(async (paymentId: string) =>
          gatewayRefundsStore.filter((r) => r.paymentId === paymentId)
        ),
      };

      const providerSpy = vi
        .spyOn(PaymentProviderFactory, "getProvider")
        .mockReturnValue(mockProvider as any);

      // Simulate crash in Phase 3 (Order.findById throws right after gateway succeeded)
      const crashSpy = vi.spyOn(Order, "findById").mockImplementationOnce((() => {
        throw new Error("Simulated process crash after gateway refund");
      }) as any);

      await expect(
        paymentService.initiateRefund(
          crashOrder._id.toString(),
          1500,
          "Crash test",
          adminUser,
          "refund-idem-crash-1"
        )
      ).rejects.toThrow("Simulated process crash");
      crashSpy.mockRestore();

      // Verify durable "intent" was persisted before crash and gateway was called once
      const afterCrashPayment = await Payment.findById(crashPayment._id);
      expect(afterCrashPayment?.refunds).toHaveLength(1);
      expect(afterCrashPayment?.refunds[0]?.status).toBe("intent");
      expect(gatewayCalls).toHaveLength(1);

      // Retry with same idempotencyKey: reconciles via fetchRefunds WITHOUT calling initiateRefund again
      const recovered = await paymentService.initiateRefund(
        crashOrder._id.toString(),
        1500,
        "Crash test",
        adminUser,
        "refund-idem-crash-1"
      );
      expect(recovered.status).toBe("processed");
      expect(gatewayCalls).toHaveLength(1);

      // Repeated request with same idempotencyKey: returns existing settled refund
      const repeated = await paymentService.initiateRefund(
        crashOrder._id.toString(),
        1500,
        "Crash test",
        adminUser,
        "refund-idem-crash-1"
      );
      expect(repeated.refundId).toBe(recovered.refundId);
      expect(gatewayCalls).toHaveLength(1);

      // 2. Refund webhook arriving BEFORE API response persistence
      const { order: whFirstOrder, payment: whFirstPayment } = await makeConfirmedOrder(
        1000,
        "whfirst"
      );
      const whFirstRefundId = `rfnd_whfirst_${Date.now()}`;
      let webhookSentDuringGateway = false;
      mockProvider.initiateRefund.mockImplementationOnce(async (params: any) => {
        // Simulate refund.processed webhook arriving while API gateway call is returning
        const whBody = JSON.stringify({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: whFirstRefundId,
                payment_id: whFirstPayment.gatewayPaymentId,
                amount: 100000,
                receipt: params.receipt,
                notes: params.notes,
              },
            },
          },
        });
        const whRes = await request(app)
          .post("/api/v1/payments/webhook/razorpay")
          .set("x-razorpay-signature", sign(whBody))
          .set("x-razorpay-event-id", `evt_whfirst_${Date.now()}`)
          .set("Content-Type", "application/json")
          .send(whBody);
        expect(whRes.status).toBe(200);
        webhookSentDuringGateway = true;
        return {
          gatewayRefundId: whFirstRefundId,
          paymentId: params.paymentId,
          amountSubunits: params.amountSubunits,
          status: "processed",
          receipt: params.receipt,
          notes: params.notes,
        };
      });

      const whFirstResult = await paymentService.initiateRefund(
        whFirstOrder._id.toString(),
        1000,
        "Webhook first",
        adminUser,
        "refund-idem-whfirst-1"
      );
      expect(webhookSentDuringGateway).toBe(true);
      expect(whFirstResult.gatewayRefundId).toBe(whFirstRefundId);
      const reloadedWhFirst = await Payment.findById(whFirstPayment._id);
      expect(reloadedWhFirst?.refunds).toHaveLength(1);
      expect(reloadedWhFirst?.status).toBe("refunded");
      expect((await Order.findById(whFirstOrder._id))?.status).toBe("refunded");

      // 3. Two admins attempting concurrent full refunds -> 1 succeeds, 1 rejects, no over-refunding
      const { order: concOrder, payment: concPayment } = await makeConfirmedOrder(1200, "conc");
      const concResults = await Promise.allSettled([
        paymentService.initiateRefund(
          concOrder._id.toString(),
          undefined,
          "Admin 1",
          adminUser,
          "conc-ref-1"
        ),
        paymentService.initiateRefund(
          concOrder._id.toString(),
          undefined,
          "Admin 2",
          adminUser,
          "conc-ref-2"
        ),
      ]);
      expect(concResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(concResults.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect((await Payment.findById(concPayment._id))?.refunds).toHaveLength(1);

      // 4. Partial and full refund reconciliation
      const { order: partOrder, payment: partPayment } = await makeConfirmedOrder(1500, "part");
      const part1 = await paymentService.initiateRefund(
        partOrder._id.toString(),
        500,
        "Partial 1",
        adminUser,
        "part-ref-1"
      );
      expect(part1.amount).toBe(500);
      expect((await Payment.findById(partPayment._id))?.status).toBe("partially_refunded");
      expect((await Order.findById(partOrder._id))?.status).toBe("confirmed");

      const part2 = await paymentService.initiateRefund(
        partOrder._id.toString(),
        1000,
        "Partial 2 (remainder)",
        adminUser,
        "part-ref-2"
      );
      expect(part2.amount).toBe(1000);
      expect((await Payment.findById(partPayment._id))?.status).toBe("refunded");
      expect((await Order.findById(partOrder._id))?.status).toBe("refunded");

      providerSpy.mockRestore();
      await WebhookEvent.deleteMany({ eventId: /^evt_whfirst_/ });
      await Payment.deleteMany({
        _id: { $in: [crashPayment._id, whFirstPayment._id, concPayment._id, partPayment._id] },
      });
      await Order.deleteMany({
        _id: { $in: [crashOrder._id, whFirstOrder._id, concOrder._id, partOrder._id] },
      });
    }, 20_000);
  }
);
