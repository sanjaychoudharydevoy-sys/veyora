import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { ShipmentModel } from "../modules/shipping/models/shipment.model";
import { ShippingZoneModel } from "../modules/shipping/models/shipping-zone.model";
import { ShippingMethodModel } from "../modules/shipping/models/shipping-method.model";
import { shippingService } from "../modules/shipping/services/shipping.service";
import { providerRegistry } from "../modules/shipping/providers/provider-registry";
import { Order } from "../modules/checkout/models/order.model";
import { Cart } from "../modules/cart/models/cart.model";
import { Product } from "../modules/catalog/models/product.model";
import { Category } from "../modules/catalog/models/category.model";
import { Inventory } from "../modules/inventory/models/inventory.model";
import { StockReservation } from "../modules/inventory/models/stock-reservation.model";
import { StockMovement } from "../modules/inventory/models/stock-movement.model";
import { Setting } from "../modules/system/models/setting.model";
import { checkoutService } from "../modules/checkout/services/checkout.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Task 08 Real Replica-Set Integration — Shipping, Fulfillment, Idempotency & Lifecycle",
  () => {
    let categoryId: mongoose.Types.ObjectId;
    const adminActor = {
      id: new mongoose.Types.ObjectId().toString(),
      email: "shipping-admin@veyora.test",
      role: "admin",
    };

    beforeAll(async () => {
      const mongoUri =
        process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test?replicaSet=rs0";
      await mongoose.connect(mongoUri);
      await Promise.all([
        ShipmentModel.syncIndexes(),
        ShippingZoneModel.syncIndexes(),
        ShippingMethodModel.syncIndexes(),
        Order.syncIndexes(),
        Cart.syncIndexes(),
        Product.syncIndexes(),
        Inventory.syncIndexes(),
        StockReservation.syncIndexes(),
        StockMovement.syncIndexes(),
        Setting.syncIndexes(),
      ]);

      const existingSetting = await Setting.findOne({});
      if (!existingSetting) {
        await Setting.create({
          currency: "INR",
          freeShippingThreshold: 1999,
          standardShippingFee: 150,
          expressShippingFee: 350,
          taxRate: 0.18,
          taxInclusive: false,
          enableExpress: true,
        });
      }

      const cat = await Category.create({
        name: `Task08 Cat ${Date.now()}`,
        slug: `task08-cat-${Date.now()}`,
      });
      categoryId = cat._id;
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    async function createOrderFixture(sku: string, qty: number, initialOnHand = 10) {
      const product = await Product.create({
        title: `Task08 Product ${sku}`,
        slug: `t08-prod-${sku.toLowerCase()}-${Date.now()}`,
        sku,
        description: "Task 08 test item",
        price: 1000,
        stock: initialOnHand,
        trackQuantity: true,
        categoryId,
        status: "active",
      });
      const inventory = await Inventory.create({
        productId: product._id,
        productTitle: product.title,
        variantId: null,
        sku,
        onHand: initialOnHand,
        reserved: 0,
        lowStockThreshold: 2,
        trackQuantity: true,
      });

      const userId = new mongoose.Types.ObjectId().toString();
      await Cart.create({
        userId: new mongoose.Types.ObjectId(userId),
        ownerKey: `user:${userId}`,
        items: [
          {
            id: `ci_${sku}`,
            productId: product._id,
            title: product.title,
            sku,
            price: 1000,
            addedPrice: 1000,
            quantity: qty,
            subtotal: qty * 1000,
          },
        ],
        subtotal: qty * 1000,
        discount: 0,
        total: qty * 1000,
      });

      const orderDto = await checkoutService.createOrder(userId, undefined, {
        customerEmail: "t08@veyora.test",
        customerName: "Task 08 Patron",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `chk_${sku}_${Date.now()}`,
        shippingAddress: {
          firstName: "Task",
          lastName: "Patron",
          street: "10 Atelier Lane",
          city: "Mumbai",
          state: "Maharashtra",
          postalCode: "400001",
          country: "IN",
          phone: "9999999999",
        },
      });

      await checkoutService.updateOrderStatus(orderDto.id, "confirmed", adminActor, {
        reason: "Payment confirmed",
      });
      await checkoutService.updateOrderStatus(orderDto.id, "processing", adminActor, {
        reason: "Ready for fulfillment",
      });

      const orderDoc = await Order.findById(orderDto.id);
      return { product, inventory, userId, order: orderDoc! };
    }

    it("1-5. enforces shipment idempotency, conflict on different payload, concurrent creation safety, and partial fulfillment limits", async () => {
      const sku = `T08-IDEM-${Date.now()}`;
      const { product, inventory, userId, order } = await createOrderFixture(sku, 5, 10);
      const orderItemId = order.items[0]!.id;
      const idemKey = `shp_idem_${Date.now()}`;

      // 1. Duplicate shipment creation with same idempotencyKey returns existing result
      const [s1, s2] = await Promise.all([
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "delhivery",
            items: [{ orderItemId, quantity: 2 }],
            idempotencyKey: idemKey,
          },
          adminActor
        ),
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "delhivery",
            items: [{ orderItemId, quantity: 2 }],
            idempotencyKey: idemKey,
          },
          adminActor
        ),
      ]);
      expect(s1.trackingNumber).toBe(s2.trackingNumber);
      expect(await ShipmentModel.countDocuments({ orderId: order._id })).toBe(1);

      // 2. Same key with different payload rejects with ConflictError
      await expect(
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "delhivery",
            items: [{ orderItemId, quantity: 3 }],
            idempotencyKey: idemKey,
          },
          adminActor
        )
      ).rejects.toThrow(/different shipment payload/i);

      // 3. Duplicate orderItemId entries in single request aggregate and cannot exceed remaining (3)
      await expect(
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "delhivery",
            items: [
              { orderItemId, quantity: 2 },
              { orderItemId, quantity: 2 },
            ],
          },
          adminActor
        )
      ).rejects.toThrow(/exceeds remaining fulfillable quantity/i);

      // 4. Two concurrent partial shipments racing for remaining 3 units -> total fulfilled <= 5
      const raceResults = await Promise.allSettled([
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "bluedart",
            items: [{ orderItemId, quantity: 3 }],
            idempotencyKey: `shp_race1_${Date.now()}`,
          },
          adminActor
        ),
        shippingService.createShipment(
          {
            orderId: order._id.toString(),
            carrier: "bluedart",
            items: [{ orderItemId, quantity: 3 }],
            idempotencyKey: `shp_race2_${Date.now()}`,
          },
          adminActor
        ),
      ]);
      expect(raceResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(raceResults.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(await ShipmentModel.countDocuments({ orderId: order._id })).toBe(2);

      // Cleanup
      await ShipmentModel.deleteMany({ orderId: order._id });
      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Order.deleteMany({ _id: order._id });
      await Cart.deleteMany({ ownerKey: `user:${userId}` });
      await Inventory.deleteMany({ _id: inventory._id });
      await Product.deleteMany({ _id: product._id });
    });

    it("6-10. enforces production mock fail-closed, commits inventory once on physical dispatch, and prevents cancel/ship race", async () => {
      // Mock disabled in production & unsupported carrier fails closed
      const prevEnv = process.env["NODE_ENV"];
      process.env["NODE_ENV"] = "production";
      try {
        expect(() => providerRegistry.getProvider("delhivery")).toThrow(/live shipping carrier/i);
      } finally {
        process.env["NODE_ENV"] = prevEnv;
      }
      expect(() => providerRegistry.getProvider("nonexistent_carrier")).toThrow(
        /Unsupported shipping carrier/i
      );

      const sku = `T08-INV-${Date.now()}`;
      const { product, inventory, userId, order } = await createOrderFixture(sku, 2, 10);

      // Manifesting keeps order in processing and does NOT prematurely commit stock
      const manifested = await shippingService.createShipment(
        {
          orderId: order._id.toString(),
          carrier: "delhivery",
        },
        adminActor
      );
      expect(manifested.status).toBe("manifested");
      expect((await Order.findById(order._id))?.status).toBe("processing");
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(2);
      expect((await Inventory.findById(inventory._id))?.onHand).toBe(10);

      // Physical pickup advances order -> shipped and commits inventory ONCE
      await shippingService.updateShipmentTracking(
        manifested.id,
        { status: "picked_up", location: "Mumbai Hub", eventId: "evt_pickup_1" },
        adminActor
      );
      await shippingService.updateShipmentTracking(
        manifested.id,
        { status: "in_transit", location: "Delhi Hub", eventId: "evt_transit_2" },
        adminActor
      );

      const invAfterShip = await Inventory.findById(inventory._id);
      expect(invAfterShip?.onHand).toBe(8);
      expect(invAfterShip?.reserved).toBe(0);
      expect(
        (await StockReservation.findOne({ referenceId: order._id.toString(), sku }))?.status
      ).toBe("committed");
      expect(
        await StockMovement.countDocuments({
          referenceId: order._id.toString(),
          type: "reservation_commit",
        })
      ).toBe(1);

      // Cancellation vs already shipped fails closed cleanly
      await expect(
        checkoutService.cancelOrder(
          order._id.toString(),
          adminActor.id,
          undefined,
          "Too late",
          true
        )
      ).rejects.toThrow();

      await ShipmentModel.deleteMany({ orderId: order._id });
      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Order.deleteMany({ _id: order._id });
      await Cart.deleteMany({ ownerKey: `user:${userId}` });
      await Inventory.deleteMany({ _id: inventory._id });
      await Product.deleteMany({ _id: product._id });
    });

    it("11-19. verifies webhook HMAC/replay, event dedupe, out-of-order protection, invalid transitions, PII isolation, and unsupported zones", async () => {
      const sku = `T08-WH-${Date.now()}`;
      const { product, inventory, userId, order } = await createOrderFixture(sku, 2, 10);
      const orderItemId = order.items[0]!.id;

      // Split into 2 partial shipments (1 unit each) to verify multi-shipment delivery gating
      const shp1 = await shippingService.createShipment(
        {
          orderId: order._id.toString(),
          carrier: "delhivery",
          items: [{ orderItemId, quantity: 1 }],
        },
        adminActor
      );
      const shp2 = await shippingService.createShipment(
        {
          orderId: order._id.toString(),
          carrier: "delhivery",
          items: [{ orderItemId, quantity: 1 }],
        },
        adminActor
      );

      // Webhook signature & replay verification
      process.env["SHIPPING_WEBHOOK_SECRET_DELHIVERY"] = "test_delhivery_secret_123";
      const bodyObj = {
        trackingNumber: shp1.trackingNumber,
        status: "in_transit" as const,
        eventId: "wh_evt_1",
        location: "Pune Hub",
      };
      const rawBody = JSON.stringify(bodyObj);
      const ts = String(Math.floor(Date.now() / 1000));
      const validSig = crypto
        .createHmac("sha256", "test_delhivery_secret_123")
        .update(`${ts}.${rawBody}`)
        .digest("hex");

      // Invalid signature rejected (401)
      await expect(
        shippingService.handleCarrierWebhook("delhivery", rawBody, "bad_sig", ts, bodyObj)
      ).rejects.toThrow(/Invalid webhook signature/i);

      // Expired replay timestamp rejected (401)
      const staleTs = String(Math.floor(Date.now() / 1000) - 600);
      await expect(
        shippingService.handleCarrierWebhook("delhivery", rawBody, validSig, staleTs, bodyObj)
      ).rejects.toThrow(/replay window/i);

      // Valid webhook succeeds + duplicate eventId is idempotent
      const wh1 = await shippingService.handleCarrierWebhook(
        "delhivery",
        rawBody,
        validSig,
        ts,
        bodyObj
      );
      const whDup = await shippingService.handleCarrierWebhook(
        "delhivery",
        rawBody,
        validSig,
        ts,
        bodyObj
      );
      expect(wh1.status).toBe("in_transit");
      expect(whDup.trackingEvents.length).toBe(wh1.trackingEvents.length);

      // Out-of-order older event does NOT regress status
      const oldTs = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
      const outOfOrder = await shippingService.updateShipmentTracking(
        shp1.id,
        { status: "picked_up", eventId: "wh_evt_old", timestamp: oldTs },
        adminActor
      );
      expect(outOfOrder.status).toBe("in_transit");

      // Deliver shp1 only -> order stays "shipped" because shp2 is still manifested
      await shippingService.updateShipmentTracking(
        shp1.id,
        { status: "delivered", eventId: "wh_evt_del1" },
        adminActor
      );
      expect((await Order.findById(order._id))?.status).toBe("shipped");

      // Invalid transition from delivered -> in_transit rejected
      await expect(
        shippingService.updateShipmentTracking(
          shp1.id,
          { status: "in_transit", eventId: "wh_evt_invalid" },
          adminActor
        )
      ).rejects.toThrow(/Invalid shipment status transition/i);

      // Deliver shp2 -> now ALL shipments are delivered -> order becomes "delivered"
      await shippingService.updateShipmentTracking(
        shp2.id,
        { status: "in_transit", eventId: "wh_evt_t2" },
        adminActor
      );
      await shippingService.updateShipmentTracking(
        shp2.id,
        { status: "delivered", eventId: "wh_evt_del2" },
        adminActor
      );
      expect((await Order.findById(order._id))?.status).toBe("delivered");

      // Public tracking PII isolation check
      const pubTrack = await shippingService.getPublicTracking(shp1.trackingNumber);
      expect(pubTrack.destination?.city).toBe("Mumbai");
      expect((pubTrack.destination as any).street).toBeUndefined();
      expect((pubTrack.destination as any).phone).toBeUndefined();

      // Unsupported shipping country fails closed (no fallback to domestic zone)
      await expect(
        shippingService.calculateRates({
          destinationPostalCode: "99999",
          destinationCountry: "ZZ",
          subtotal: 5000,
        })
      ).rejects.toThrow(/not currently supported/i);

      // ReDoS-safe regex escaping on destinationState
      const escapedRates = await shippingService.calculateRates({
        destinationPostalCode: "400001",
        destinationCountry: "IN",
        destinationState: "Maharashtra(.*[",
        subtotal: 500,
      });
      expect(escapedRates.quotes.length).toBeGreaterThan(0);

      delete process.env["SHIPPING_WEBHOOK_SECRET_DELHIVERY"];
      await ShipmentModel.deleteMany({ orderId: order._id });
      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Order.deleteMany({ _id: order._id });
      await Cart.deleteMany({ ownerKey: `user:${userId}` });
      await Inventory.deleteMany({ _id: inventory._id });
      await Product.deleteMany({ _id: product._id });
    });
  }
);
