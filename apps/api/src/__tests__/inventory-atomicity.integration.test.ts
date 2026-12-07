import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import mongoose from "mongoose";
import { Inventory } from "../modules/inventory/models/inventory.model";
import { StockMovement } from "../modules/inventory/models/stock-movement.model";
import { StockReservation } from "../modules/inventory/models/stock-reservation.model";
import { Product } from "../modules/catalog/models/product.model";
import { Category } from "../modules/catalog/models/category.model";
import { Order } from "../modules/checkout/models/order.model";
import { Cart } from "../modules/cart/models/cart.model";
import { Setting } from "../modules/system/models/setting.model";
import { inventoryService } from "../modules/inventory/services/inventory.service";
import { inventoryReconciliationService } from "../modules/inventory/services/inventory-reconciliation.service";
import { checkoutService } from "../modules/checkout/services/checkout.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Task 05 Real Replica-Set Integration — Inventory Atomicity, Order Lifecycle & Ledger",
  () => {
    let categoryId: mongoose.Types.ObjectId;

    beforeAll(async () => {
      const mongoUri =
        process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test?replicaSet=rs0";
      await mongoose.connect(mongoUri);
      await Promise.all([
        Inventory.syncIndexes(),
        StockMovement.syncIndexes(),
        StockReservation.syncIndexes(),
        Product.syncIndexes(),
        Order.syncIndexes(),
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

      const cat = await Category.create({
        name: `Task05 Cat ${Date.now()}`,
        slug: `task05-cat-${Date.now()}`,
      });
      categoryId = cat._id;
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    async function createProductAndInventory(opts: {
      sku: string;
      onHand?: number;
      reserved?: number;
      createInventory?: boolean;
      trackQuantity?: boolean;
      withVariant?: boolean;
    }) {
      const product = await Product.create({
        title: `Product ${opts.sku}`,
        slug: `prod-${opts.sku.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sku: opts.withVariant ? `BASE-${opts.sku}` : opts.sku,
        description: "Task 05 test garment",
        price: 1000,
        stock: opts.onHand ?? 10,
        trackQuantity: opts.trackQuantity ?? true,
        categoryId: categoryId,
        status: "active",
        variants: opts.withVariant
          ? [
              {
                sku: opts.sku,
                color: "Ivory",
                size: "M",
                price: 1000,
                stock: opts.onHand ?? 10,
              },
            ]
          : [],
      });

      let inventory: any = null;
      if (opts.createInventory !== false) {
        const variantId = opts.withVariant ? (product.variants[0] as any)._id : null;
        inventory = await Inventory.create({
          productId: product._id,
          productTitle: product.title,
          variantId,
          sku: opts.sku,
          onHand: opts.onHand ?? 10,
          reserved: opts.reserved ?? 0,
          lowStockThreshold: 3,
          trackQuantity: opts.trackQuantity ?? true,
        });
      }

      return { product, inventory };
    }

    it("1-3. prevents lost updates on concurrent increases, blocks negative decreases, and prevents reservation oversell", async () => {
      const sku = `CONC-${Date.now()}`;
      const { product, inventory } = await createProductAndInventory({
        sku,
        onHand: 10,
        reserved: 0,
      });

      // Two concurrent increases (+5 and +7) -> must total 22
      await Promise.all([
        inventoryService.adjustStock({ sku, type: "increase", quantity: 5, reason: "Batch A" }),
        inventoryService.adjustStock({ sku, type: "increase", quantity: 7, reason: "Batch B" }),
      ]);
      let updated = await Inventory.findById(inventory._id);
      expect(updated?.onHand).toBe(22);
      expect((await Product.findById(product._id))?.stock).toBe(22);

      // Two concurrent decreases of 15 each against 22 -> only 1 succeeds
      const decResults = await Promise.allSettled([
        inventoryService.adjustStock({ sku, type: "decrease", quantity: 15, reason: "Dec 1" }),
        inventoryService.adjustStock({ sku, type: "decrease", quantity: 15, reason: "Dec 2" }),
      ]);
      expect(decResults.filter((r) => r.status === "fulfilled").length).toBe(1);
      expect(decResults.filter((r) => r.status === "rejected").length).toBe(1);
      updated = await Inventory.findById(inventory._id);
      expect(updated?.onHand).toBe(7);

      // Concurrent reservations of 5 each against 7 available -> only 1 succeeds
      const resResults = await Promise.allSettled([
        inventoryService.reserveStock({ sku, quantity: 5, referenceId: `REF-A-${Date.now()}` }),
        inventoryService.reserveStock({ sku, quantity: 5, referenceId: `REF-B-${Date.now()}` }),
      ]);
      expect(resResults.filter((r) => r.status === "fulfilled").length).toBe(1);
      expect(resResults.filter((r) => r.status === "rejected").length).toBe(1);
      updated = await Inventory.findById(inventory._id);
      expect(updated?.reserved).toBe(5);
      expect(updated?.status).toBe("low_stock");

      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Inventory.deleteOne({ _id: inventory._id });
      await Product.deleteOne({ _id: product._id });
    });

    it("4-8. enforces reservation idempotency, parameter conflict, single release/commit, and rejects correction below reserved", async () => {
      const sku = `IDEM-${Date.now()}`;
      const ref = `ORDER-REF-${Date.now()}`;
      const { product, inventory } = await createProductAndInventory({
        sku,
        onHand: 10,
        reserved: 0,
      });

      // Reserve 4
      await inventoryService.reserveStock({ sku, quantity: 4, referenceId: ref });
      // Repeat same reserve -> idempotent
      const repeatRes = await inventoryService.reserveStock({ sku, quantity: 4, referenceId: ref });
      expect(repeatRes.reserved).toBe(4);
      // Same reference, different quantity -> conflict
      await expect(
        inventoryService.reserveStock({ sku, quantity: 3, referenceId: ref })
      ).rejects.toThrow(/conflict/i);
      // Correction below reserved (4) -> rejected
      await expect(
        inventoryService.adjustStock({ sku, type: "correction", quantity: 3, reason: "Count" })
      ).rejects.toThrow(/cannot be lower/i);

      // Release 4 twice -> only releases once
      await inventoryService.releaseReservation({ sku, quantity: 4, referenceId: ref });
      const repeatRel = await inventoryService.releaseReservation({
        sku,
        quantity: 4,
        referenceId: ref,
      });
      expect(repeatRel.reserved).toBe(0);
      expect(
        await StockMovement.countDocuments({ referenceId: ref, sku, type: "reservation_release" })
      ).toBe(1);

      // Reserve 3 on new ref and commit twice -> decrements onHand/reserved once
      const ref2 = `ORDER-REF2-${Date.now()}`;
      await inventoryService.reserveStock({ sku, quantity: 3, referenceId: ref2 });
      await inventoryService.commitReservation({ sku, quantity: 3, referenceId: ref2 });
      const repeatCommit = await inventoryService.commitReservation({
        sku,
        quantity: 3,
        referenceId: ref2,
      });
      expect(repeatCommit.onHand).toBe(7);
      expect(repeatCommit.reserved).toBe(0);
      expect((await Product.findById(product._id))?.stock).toBe(7);
      expect(
        await StockMovement.countDocuments({ referenceId: ref2, sku, type: "reservation_commit" })
      ).toBe(1);

      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Inventory.deleteOne({ _id: inventory._id });
      await Product.deleteOne({ _id: product._id });
    });

    it("9-10. rolls back multi-document writes on failure and prevents duplicate Inventory creation on concurrent auto-create", async () => {
      const sku = `RACE-INIT-${Date.now()}`;
      const product = await Product.create({
        title: `Race Init ${sku}`,
        slug: `race-init-${Date.now()}`,
        sku,
        description: "Test",
        price: 500,
        stock: 10,
        trackQuantity: true,
        categoryId: categoryId,
        status: "active",
      });

      // Concurrent adjustStock on uninitialized Inventory -> only 1 Inventory doc created, total onHand = 10 + 3 + 4 = 17
      await Promise.all([
        inventoryService.adjustStock({ sku, type: "increase", quantity: 3, reason: "R1" }),
        inventoryService.adjustStock({ sku, type: "increase", quantity: 4, reason: "R2" }),
      ]);
      const invDocs = await Inventory.find({ sku });
      expect(invDocs.length).toBe(1);
      expect(invDocs[0]?.onHand).toBe(17);

      // Inject failure in syncProductStock inside transaction -> Inventory & StockMovement must roll back!
      const syncSpy = vi
        .spyOn(inventoryService, "syncProductStock")
        .mockRejectedValueOnce(new Error("Simulated Product sync failure"));
      await expect(
        inventoryService.adjustStock({ sku, type: "increase", quantity: 5, reason: "FailTx" })
      ).rejects.toThrow("Simulated Product sync failure");
      syncSpy.mockRestore();

      const afterFail = await Inventory.findOne({ sku });
      expect(afterFail?.onHand).toBe(17);
      expect(await StockMovement.countDocuments({ sku, reason: "FailTx" })).toBe(0);

      await StockMovement.deleteMany({ sku });
      await Inventory.deleteMany({ sku });
      await Product.deleteOne({ _id: product._id });
    });

    it("Order lifecycle: checkout reserves once, cancel races with ship, ship commits once, delivered/refunded do not mutate, return restocks once", async () => {
      const sku = `ORD-LIFE-${Date.now()}`;
      const { product, inventory } = await createProductAndInventory({
        sku,
        onHand: 10,
        reserved: 0,
        withVariant: true,
      });
      const userId = new mongoose.Types.ObjectId().toString();
      await Cart.create({
        userId: new mongoose.Types.ObjectId(userId),
        ownerKey: `user:${userId}`,
        items: [
          {
            id: "line_1",
            productId: product._id,
            variantId: (product.variants[0] as any)._id,
            title: product.title,
            sku,
            price: 1000,
            addedPrice: 1000,
            quantity: 2,
            subtotal: 2000,
          },
        ],
        subtotal: 2000,
        discount: 0,
        total: 2000,
      });

      const idemKey = `chk_life_${Date.now()}`;
      const orderDto = await checkoutService.createOrder(userId, undefined, {
        customerEmail: "life@veyora.test",
        customerName: "Life User",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: idemKey,
        shippingAddress: {
          firstName: "L",
          lastName: "U",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      // Duplicate checkout with same idempotencyKey -> no second reservation
      await checkoutService.createOrder(userId, undefined, {
        customerEmail: "life@veyora.test",
        customerName: "Life User",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: idemKey,
        shippingAddress: {
          firstName: "L",
          lastName: "U",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(2);

      // Advance pending -> confirmed -> processing
      const admin = { id: new mongoose.Types.ObjectId().toString(), role: "admin" };
      await checkoutService.updateOrderStatus(orderDto.id, "confirmed", admin);
      await checkoutService.updateOrderStatus(orderDto.id, "processing", admin);
      expect((await Inventory.findById(inventory._id))?.reserved).toBe(2);
      expect((await Inventory.findById(inventory._id))?.onHand).toBe(10);

      // Race cancel vs ship -> only one succeeds!
      const race = await Promise.allSettled([
        checkoutService.updateOrderStatus(orderDto.id, "shipped", admin),
        checkoutService.cancelOrder(orderDto.id, admin.id, undefined, "Race cancel", true),
      ]);
      const fulfilled = race.filter((r) => r.status === "fulfilled");
      expect(fulfilled.length).toBe(1);

      const finalOrder = await Order.findById(orderDto.id);
      if (finalOrder?.status === "shipped") {
        // Ship won -> committed once (onHand: 8, reserved: 0)
        expect((await Inventory.findById(inventory._id))?.onHand).toBe(8);
        expect((await Inventory.findById(inventory._id))?.reserved).toBe(0);
        expect((await Product.findById(product._id))?.stock).toBe(8);

        // Duplicate shipped & delivered & refunded do not mutate stock
        await checkoutService.updateOrderStatus(orderDto.id, "shipped", admin);
        await checkoutService.updateOrderStatus(orderDto.id, "delivered", admin);
        await checkoutService.updateOrderStatus(orderDto.id, "refund_pending", admin);
        await checkoutService.updateOrderStatus(orderDto.id, "refunded", admin);
        expect((await Inventory.findById(inventory._id))?.onHand).toBe(8);

        // Explicit inspected return restock records once
        await inventoryService.restockReturn({
          sku,
          quantity: 2,
          referenceId: orderDto.id,
          reason: "Inspected return",
        });
        await inventoryService.restockReturn({
          sku,
          quantity: 2,
          referenceId: orderDto.id,
          reason: "Inspected return",
        });
        expect((await Inventory.findById(inventory._id))?.onHand).toBe(10);
      } else {
        // Cancel won -> released once (onHand: 10, reserved: 0)
        expect((await Inventory.findById(inventory._id))?.onHand).toBe(10);
        expect((await Inventory.findById(inventory._id))?.reserved).toBe(0);
      }

      await StockMovement.deleteMany({ sku });
      await StockReservation.deleteMany({ sku });
      await Order.deleteOne({ _id: orderDto.id });
      await Cart.deleteMany({ ownerKey: `user:${userId}` });
      await Inventory.deleteOne({ _id: inventory._id });
      await Product.deleteOne({ _id: product._id });
    });

    it("Legacy backfill & Reconciliation: dryRun writes nothing, real backfill is idempotent, reconciliation detects injected drift", async () => {
      const legacySku = `LEG-${Date.now()}`;
      const { product: legacyProd } = await createProductAndInventory({
        sku: legacySku,
        onHand: 12,
        createInventory: false,
      });

      const dryReport = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: true,
      });
      expect(dryReport.missingRecordsDetected).toBeGreaterThanOrEqual(1);
      expect(await Inventory.findOne({ sku: legacySku })).toBeNull();

      const applyReport = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(applyReport.createdRecords).toBeGreaterThanOrEqual(1);
      const createdInv = await Inventory.findOne({ sku: legacySku });
      expect(createdInv?.onHand).toBe(12);

      // Rerun is idempotent
      const rerunReport = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(rerunReport.createdRecords).toBe(0);

      // Inject counter drift and verify reconciliation detects it
      await Inventory.updateOne({ _id: createdInv!._id }, { $set: { reserved: 2 } });
      const recon = await inventoryReconciliationService.reconcileInventoryLedger();
      expect(recon.isHealthy).toBe(false);
      expect(recon.counterVsReservationMismatches.some((m) => m.sku === legacySku)).toBe(true);

      await StockMovement.deleteMany({ sku: legacySku });
      await Inventory.deleteOne({ _id: createdInv!._id });
      await Product.deleteOne({ _id: legacyProd._id });
    });

    it("Review regressions: duplicate-SKU order lines commit/release full sum, missing StockReservation fails closed, legacy order after backfill stays consistent, untracked reserve rejected", async () => {
      // 1. Duplicate SKU order lines in Cart -> checkout reserves sum (5), ship commits all 5
      const dupSku = `DUP-SKU-${Date.now()}`;
      const { product: dupProd, inventory: dupInv } = await createProductAndInventory({
        sku: dupSku,
        onHand: 10,
        reserved: 0,
      });
      const userId = new mongoose.Types.ObjectId().toString();
      await Cart.create({
        userId: new mongoose.Types.ObjectId(userId),
        ownerKey: `user:${userId}`,
        items: [
          {
            id: "line_a",
            productId: dupProd._id,
            title: dupProd.title,
            sku: dupSku,
            price: 500,
            addedPrice: 500,
            quantity: 2,
            subtotal: 1000,
          },
          {
            id: "line_b",
            productId: dupProd._id,
            title: dupProd.title,
            sku: dupSku,
            price: 500,
            addedPrice: 500,
            quantity: 3,
            subtotal: 1500,
          },
        ],
        subtotal: 2500,
        discount: 0,
        total: 2500,
      });
      const dupOrder = await checkoutService.createOrder(userId, undefined, {
        customerEmail: "dup@veyora.test",
        customerName: "Dup User",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `chk_dup_${Date.now()}`,
        shippingAddress: {
          firstName: "D",
          lastName: "U",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      expect((await Inventory.findById(dupInv._id))?.reserved).toBe(5);
      const admin = { id: new mongoose.Types.ObjectId().toString(), role: "admin" };
      await checkoutService.updateOrderStatus(dupOrder.id, "confirmed", admin);
      await checkoutService.updateOrderStatus(dupOrder.id, "processing", admin);
      await checkoutService.updateOrderStatus(dupOrder.id, "shipped", admin);
      const dupInvAfterShip = await Inventory.findById(dupInv._id);
      expect(dupInvAfterShip?.onHand).toBe(5);
      expect(dupInvAfterShip?.reserved).toBe(0);

      // 2. Missing StockReservation fails closed (must not mutate Inventory)
      const orphanSku = `ORPH-${Date.now()}`;
      const { product: orphProd, inventory: orphInv } = await createProductAndInventory({
        sku: orphanSku,
        onHand: 8,
        reserved: 2,
      });
      const orphanOrder = await Order.create({
        orderNumber: `VY-ORPH-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "orphan@veyora.test",
        customerName: "Orphan User",
        items: [
          {
            id: "item_1",
            productId: orphProd._id,
            title: orphProd.title,
            sku: orphanSku,
            price: 500,
            quantity: 2,
            subtotal: 1000,
            stockAllocationSource: "inventory",
          },
        ],
        shippingAddress: {
          firstName: "O",
          lastName: "U",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "O",
          lastName: "U",
          street: "1 St",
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
        status: "processing",
      });
      await expect(
        checkoutService.updateOrderStatus(orphanOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/StockReservation/i);
      await expect(
        checkoutService.cancelOrder(orphanOrder._id.toString(), admin.id, undefined, "Fail", true)
      ).rejects.toThrow(/StockReservation/i);
      expect((await Inventory.findById(orphInv._id))?.reserved).toBe(2);
      expect((await Inventory.findById(orphInv._id))?.onHand).toBe(8);

      // 3. Legacy order created before backfill -> backfill runs -> cancel restores without touching reserved
      const legSku = `LEGBF-${Date.now()}`;
      const { product: legProd } = await createProductAndInventory({
        sku: legSku,
        onHand: 10,
        createInventory: false,
      });
      const legUserId = new mongoose.Types.ObjectId().toString();
      await Cart.create({
        userId: new mongoose.Types.ObjectId(legUserId),
        ownerKey: `user:${legUserId}`,
        items: [
          {
            id: "line_l",
            productId: legProd._id,
            title: legProd.title,
            sku: legSku,
            price: 500,
            addedPrice: 500,
            quantity: 3,
            subtotal: 1500,
          },
        ],
        subtotal: 1500,
        discount: 0,
        total: 1500,
      });
      const legOrder = await checkoutService.createOrder(legUserId, undefined, {
        customerEmail: "leg@veyora.test",
        customerName: "Leg User",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `chk_leg_${Date.now()}`,
        shippingAddress: {
          firstName: "L",
          lastName: "U",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      expect((await Product.findById(legProd._id))?.stock).toBe(7);
      // Backfill now creates Inventory with onHand: 7, reserved: 0
      await inventoryReconciliationService.backfillLegacyInventory({ dryRun: false });
      const backfilledInv = await Inventory.findOne({ sku: legSku });
      expect(backfilledInv?.onHand).toBe(7);
      expect(backfilledInv?.reserved).toBe(0);

      // Cancel legacy order after backfill -> restores onHand & Product.stock to 10 without touching reserved!
      await checkoutService.cancelOrder(legOrder.id, legUserId, undefined, "Legacy cancel", false);
      const afterLegCancel = await Inventory.findOne({ sku: legSku });
      expect(afterLegCancel?.onHand).toBe(10);
      expect(afterLegCancel?.reserved).toBe(0);
      expect((await Product.findById(legProd._id))?.stock).toBe(10);

      // 4. Untracked inventory (trackQuantity: false) rejects reserveStock
      const untrackedSku = `UNTRK-${Date.now()}`;
      const { product: untrkProd, inventory: untrkInv } = await createProductAndInventory({
        sku: untrackedSku,
        onHand: 5,
        reserved: 0,
        trackQuantity: false,
      });
      await expect(
        inventoryService.reserveStock({
          sku: untrackedSku,
          quantity: 2,
          referenceId: `REF-UNTRK-${Date.now()}`,
        })
      ).rejects.toThrow(/tracking is disabled/i);
      expect((await Inventory.findById(untrkInv._id))?.reserved).toBe(0);

      await StockMovement.deleteMany({ sku: { $in: [dupSku, orphanSku, legSku, untrackedSku] } });
      await StockReservation.deleteMany({
        sku: { $in: [dupSku, orphanSku, legSku, untrackedSku] },
      });
      await Order.deleteMany({ _id: { $in: [dupOrder.id, orphanOrder._id, legOrder.id] } });
      await Cart.deleteMany({ ownerKey: { $in: [`user:${userId}`, `user:${legUserId}`] } });
      await Inventory.deleteMany({ sku: { $in: [dupSku, orphanSku, legSku, untrackedSku] } });
      await Product.deleteMany({
        _id: { $in: [dupProd._id, orphProd._id, legProd._id, untrkProd._id] },
      });
    });

    it("Task 05.1 regressions: duplicate-SKU cancel release, unknown historical allocation fail-closed, full StockReservation identity mismatches, transactional backfill rollback/recovery, reconciliation quantity mismatches, concurrent idempotent adjust", async () => {
      const admin = { id: new mongoose.Types.ObjectId().toString(), role: "admin" };

      // A. Duplicate SKU order lines aggregate & release full sum on cancel (and repeat cancel/ship is idempotent)
      const dupRelSku = `DUPREL-${Date.now()}`;
      const { product: dupRelProd, inventory: dupRelInv } = await createProductAndInventory({
        sku: dupRelSku,
        onHand: 12,
        reserved: 0,
      });
      const dupRelUser = new mongoose.Types.ObjectId().toString();
      await Cart.create({
        userId: new mongoose.Types.ObjectId(dupRelUser),
        ownerKey: `user:${dupRelUser}`,
        items: [
          {
            id: "d1",
            productId: dupRelProd._id,
            title: dupRelProd.title,
            sku: dupRelSku,
            price: 400,
            addedPrice: 400,
            quantity: 2,
            subtotal: 800,
          },
          {
            id: "d2",
            productId: dupRelProd._id,
            title: dupRelProd.title,
            sku: dupRelSku,
            price: 400,
            addedPrice: 400,
            quantity: 4,
            subtotal: 1600,
          },
        ],
        subtotal: 2400,
        discount: 0,
        total: 2400,
      });
      const dupRelOrder = await checkoutService.createOrder(dupRelUser, undefined, {
        customerEmail: "duprel@veyora.test",
        customerName: "Dup Rel",
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `chk_duprel_${Date.now()}`,
        shippingAddress: {
          firstName: "D",
          lastName: "R",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      expect((await Inventory.findById(dupRelInv._id))?.reserved).toBe(6);
      await checkoutService.cancelOrder(dupRelOrder.id, dupRelUser, undefined, "Cancel dup", false);
      await checkoutService.cancelOrder(
        dupRelOrder.id,
        dupRelUser,
        undefined,
        "Repeat cancel",
        false
      );
      expect((await Inventory.findById(dupRelInv._id))?.reserved).toBe(0);
      expect((await Inventory.findById(dupRelInv._id))?.onHand).toBe(12);
      expect(
        await StockMovement.countDocuments({
          referenceId: dupRelOrder.id,
          sku: dupRelSku,
          type: "reservation_release",
        })
      ).toBe(1);

      // B. Unknown historical stockAllocationSource (undefined):
      // B1. Missing Inventory -> fails closed on both ship and cancel
      const unkMissSku = `UNKMISS-${Date.now()}`;
      const { product: unkMissProd } = await createProductAndInventory({
        sku: unkMissSku,
        onHand: 9,
        createInventory: false,
      });
      const unkMissOrder = await Order.create({
        orderNumber: `VY-UNKM-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "unkm@veyora.test",
        customerName: "Unk M",
        items: [
          {
            id: "u1",
            productId: unkMissProd._id,
            title: unkMissProd.title,
            sku: unkMissSku,
            price: 300,
            quantity: 2,
            subtotal: 600,
          },
        ],
        shippingAddress: {
          firstName: "U",
          lastName: "M",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "U",
          lastName: "M",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        shippingCost: 0,
        subtotal: 600,
        discount: 0,
        tax: 0,
        total: 600,
        status: "processing",
      });
      await expect(
        checkoutService.updateOrderStatus(unkMissOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/stockAllocationSource/i);
      await expect(
        checkoutService.cancelOrder(
          unkMissOrder._id.toString(),
          admin.id,
          undefined,
          "Cancel unk",
          true
        )
      ).rejects.toThrow(/stockAllocationSource/i);
      expect((await Product.findById(unkMissProd._id))?.stock).toBe(9);
      expect(await StockMovement.countDocuments({ referenceId: unkMissOrder._id.toString() })).toBe(
        0
      );

      // Explicit auditable historical recovery allows safe cancellation afterwards
      await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
        unkMissOrder._id.toString(),
        { dryRun: false, source: "legacy_product", reason: "Verified pre-Task05 legacy order" }
      );
      await checkoutService.cancelOrder(
        unkMissOrder._id.toString(),
        admin.id,
        undefined,
        "Cancel after reconciliation",
        true
      );
      expect((await Product.findById(unkMissProd._id))?.stock).toBe(11);

      // B2. Inventory exists but no StockReservation -> fails closed
      const unkInvSku = `UNKINV-${Date.now()}`;
      const { product: unkInvProd, inventory: unkInvDoc } = await createProductAndInventory({
        sku: unkInvSku,
        onHand: 10,
        reserved: 2,
      });
      const unkInvOrder = await Order.create({
        orderNumber: `VY-UNKI-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "unki@veyora.test",
        customerName: "Unk I",
        items: [
          {
            id: "u2",
            productId: unkInvProd._id,
            title: unkInvProd.title,
            sku: unkInvSku,
            price: 300,
            quantity: 2,
            subtotal: 600,
          },
        ],
        shippingAddress: {
          firstName: "U",
          lastName: "I",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "U",
          lastName: "I",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        shippingCost: 0,
        subtotal: 600,
        discount: 0,
        tax: 0,
        total: 600,
        status: "processing",
      });
      await expect(
        checkoutService.updateOrderStatus(unkInvOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/StockReservation/i);
      await expect(
        checkoutService.cancelOrder(
          unkInvOrder._id.toString(),
          admin.id,
          undefined,
          "Cancel unki",
          true
        )
      ).rejects.toThrow(/StockReservation/i);
      expect((await Inventory.findById(unkInvDoc._id))?.reserved).toBe(2);

      // C. StockReservation identity mismatch checks (inventoryId, productId, variantId, quantity)
      const idMisSku = `IDMIS-${Date.now()}`;
      const varA = new mongoose.Types.ObjectId();
      const { product: idMisProd, inventory: idMisInv } = await createProductAndInventory({
        sku: idMisSku,
        onHand: 10,
        reserved: 2,
      });
      const idMisOrder = await Order.create({
        orderNumber: `VY-IDM-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "idm@veyora.test",
        customerName: "Id Mis",
        items: [
          {
            id: "m1",
            productId: idMisProd._id,
            variantId: null,
            title: idMisProd.title,
            sku: idMisSku,
            price: 500,
            quantity: 2,
            subtotal: 1000,
            stockAllocationSource: "inventory",
          },
        ],
        shippingAddress: {
          firstName: "I",
          lastName: "M",
          street: "1 St",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "I",
          lastName: "M",
          street: "1 St",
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
        status: "processing",
      });
      const resDoc = await StockReservation.create({
        inventoryId: new mongoose.Types.ObjectId(), // wrong inventoryId
        productId: idMisProd._id,
        variantId: null,
        sku: idMisSku,
        referenceId: idMisOrder._id.toString(),
        quantity: 2,
        status: "reserved",
      });
      await expect(
        checkoutService.updateOrderStatus(idMisOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/identity mismatch/i);

      await StockReservation.updateOne(
        { _id: resDoc._id },
        { $set: { inventoryId: idMisInv._id, productId: new mongoose.Types.ObjectId() } }
      );
      await expect(
        checkoutService.updateOrderStatus(idMisOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/identity mismatch/i);

      await StockReservation.updateOne(
        { _id: resDoc._id },
        { $set: { productId: idMisProd._id, variantId: varA } }
      );
      await expect(
        checkoutService.cancelOrder(
          idMisOrder._id.toString(),
          admin.id,
          undefined,
          "Var mismatch",
          true
        )
      ).rejects.toThrow(/identity mismatch/i);

      await StockReservation.updateOne(
        { _id: resDoc._id },
        { $set: { variantId: null, quantity: 3 } }
      );
      await expect(
        checkoutService.updateOrderStatus(idMisOrder._id.toString(), "shipped", admin)
      ).rejects.toThrow(/identity mismatch/i);
      expect((await Inventory.findById(idMisInv._id))?.onHand).toBe(10);
      expect((await Inventory.findById(idMisInv._id))?.reserved).toBe(2);

      // D. Transactional backfill rollback on StockMovement failure + retry recovery + opening movement recovery
      const bfSku = `BFROLL-${Date.now()}`;
      const { product: bfProd } = await createProductAndInventory({
        sku: bfSku,
        onHand: 15,
        createInventory: false,
      });
      const moveCreateSpy = vi
        .spyOn(StockMovement, "create")
        .mockRejectedValueOnce(new Error("Injected opening movement write failure"));
      await expect(
        inventoryReconciliationService.backfillLegacyInventory({ dryRun: false })
      ).rejects.toThrow("Injected opening movement write failure");
      moveCreateSpy.mockRestore();
      // Inventory creation MUST have rolled back!
      expect(await Inventory.findOne({ sku: bfSku })).toBeNull();

      // Retry backfill -> succeeds atomically
      await inventoryReconciliationService.backfillLegacyInventory({ dryRun: false });
      const bfInv = await Inventory.findOne({ sku: bfSku });
      expect(bfInv?.onHand).toBe(15);
      expect(
        await StockMovement.countDocuments({ sku: bfSku, operationKey: `backfill:${bfSku}` })
      ).toBe(1);

      // Existing Inventory missing its opening movement -> recovers cleanly without overwriting onHand
      await StockMovement.deleteMany({ sku: bfSku });
      const recoveryReport = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(recoveryReport.recoveredOpeningMovements).toBeGreaterThanOrEqual(1);
      expect(
        await StockMovement.countDocuments({ sku: bfSku, operationKey: `backfill:${bfSku}` })
      ).toBe(1);

      // E. Reconciliation detects movement quantity mismatches
      const misSku = `RECONQ-${Date.now()}`;
      const { product: misProd, inventory: misInv } = await createProductAndInventory({
        sku: misSku,
        onHand: 10,
        reserved: 2,
      });
      const misRef = `REF-RECONQ-${Date.now()}`;
      const misRes = await StockReservation.create({
        inventoryId: misInv._id,
        productId: misProd._id,
        variantId: null,
        sku: misSku,
        referenceId: misRef,
        quantity: 2,
        status: "reserved",
      });
      await StockMovement.create({
        inventoryId: misInv._id,
        productId: misProd._id,
        variantId: null,
        sku: misSku,
        type: "reservation",
        quantity: 5, // intentional mismatch (expected 2)
        previousOnHand: 10,
        newOnHand: 10,
        previousReserved: 0,
        newReserved: 2,
        reason: "Mismatched test movement",
        referenceId: misRef,
        operationKey: `reserve:${misRef}:${misSku}`,
      });
      const reconQtyReport = await inventoryReconciliationService.reconcileInventoryLedger();
      expect(reconQtyReport.isHealthy).toBe(false);
      expect(
        reconQtyReport.movementQuantityMismatches.some(
          (m) => m.sku === misSku && m.expectedQuantity === 2 && m.actualQuantity === 5
        )
      ).toBe(true);

      // F. Concurrent adjustments with same idempotencyKey cannot double-apply
      const idemAdjSku = `CONCADJ-${Date.now()}`;
      const { product: idemAdjProd, inventory: idemAdjInv } = await createProductAndInventory({
        sku: idemAdjSku,
        onHand: 10,
        reserved: 0,
      });
      const sharedAdjKey = `adj_concurrent_same_${Date.now()}`;
      await Promise.allSettled([
        inventoryService.adjustStock({
          sku: idemAdjSku,
          type: "increase",
          quantity: 5,
          reason: "Concurrent same key",
          idempotencyKey: sharedAdjKey,
        }),
        inventoryService.adjustStock({
          sku: idemAdjSku,
          type: "increase",
          quantity: 5,
          reason: "Concurrent same key",
          idempotencyKey: sharedAdjKey,
        }),
      ]);
      expect((await Inventory.findById(idemAdjInv._id))?.onHand).toBe(15);
      expect(await StockMovement.countDocuments({ operationKey: `adjust:${sharedAdjKey}` })).toBe(
        1
      );

      await StockMovement.deleteMany({
        sku: { $in: [dupRelSku, unkMissSku, unkInvSku, idMisSku, bfSku, misSku, idemAdjSku] },
      });
      await StockReservation.deleteMany({
        _id: { $in: [resDoc._id, misRes._id] },
      });
      await StockReservation.deleteMany({
        sku: { $in: [dupRelSku, unkMissSku, unkInvSku, idMisSku, bfSku, misSku, idemAdjSku] },
      });
      await Order.deleteMany({
        _id: { $in: [dupRelOrder.id, unkMissOrder._id, unkInvOrder._id, idMisOrder._id] },
      });
      await Cart.deleteMany({ ownerKey: `user:${dupRelUser}` });
      await Inventory.deleteMany({
        sku: { $in: [dupRelSku, unkMissSku, unkInvSku, idMisSku, bfSku, misSku, idemAdjSku] },
      });
      await Product.deleteMany({
        _id: {
          $in: [
            dupRelProd._id,
            unkMissProd._id,
            unkInvProd._id,
            idMisProd._id,
            bfProd._id,
            misProd._id,
            idemAdjProd._id,
          ],
        },
      });
    });
  }
);
