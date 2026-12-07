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
        {
          dryRun: false,
          actor: admin.id,
          mappings: [{ sku: unkMissSku, source: "legacy_product" }],
          reason: "Verified pre-Task05 legacy order",
        }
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
      ).rejects.toThrow(/stockAllocationSource/i);
      await expect(
        checkoutService.cancelOrder(
          unkInvOrder._id.toString(),
          admin.id,
          undefined,
          "Cancel unki",
          true
        )
      ).rejects.toThrow(/stockAllocationSource/i);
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

      // F. Concurrent adjustments with same idempotencyKey both fulfill with authoritative balance
      const idemAdjSku = `CONCADJ-${Date.now()}`;
      const { product: idemAdjProd, inventory: idemAdjInv } = await createProductAndInventory({
        sku: idemAdjSku,
        onHand: 10,
        reserved: 0,
      });
      const sharedAdjKey = `adj_concurrent_same_${Date.now()}`;
      const [adj1, adj2] = await Promise.all([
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
      expect(adj1.onHand).toBe(15);
      expect(adj2.onHand).toBe(15);
      expect((await Inventory.findById(idemAdjInv._id))?.onHand).toBe(15);
      expect(await StockMovement.countDocuments({ operationKey: `adjust:${sharedAdjKey}` })).toBe(
        1
      );

      // Concurrent same idempotencyKey with conflicting payload rejects the mismatch
      const conflictAdjKey = `adj_concurrent_conflict_${Date.now()}`;
      const conflictResults = await Promise.allSettled([
        inventoryService.adjustStock({
          sku: idemAdjSku,
          type: "increase",
          quantity: 3,
          reason: "Concurrent conflict A",
          idempotencyKey: conflictAdjKey,
        }),
        inventoryService.adjustStock({
          sku: idemAdjSku,
          type: "increase",
          quantity: 7,
          reason: "Concurrent conflict B",
          idempotencyKey: conflictAdjKey,
        }),
      ]);
      const fulfilledAdj = conflictResults.filter((r) => r.status === "fulfilled");
      const rejectedAdj = conflictResults.filter((r) => r.status === "rejected");
      expect(fulfilledAdj).toHaveLength(1);
      expect(rejectedAdj).toHaveLength(1);
      expect(String((rejectedAdj[0] as PromiseRejectedResult).reason?.message || "")).toMatch(
        /different stock adjustment/i
      );
      expect(await StockMovement.countDocuments({ operationKey: `adjust:${conflictAdjKey}` })).toBe(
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

    it("Task 05.2: stockAllocationSource remains authoritative even when trackQuantity changes after checkout", async () => {
      const adminId = new mongoose.Types.ObjectId().toString();
      const adminActor = { id: adminId, role: "admin" };
      const createdProductIds: mongoose.Types.ObjectId[] = [];
      const createdOrderIds: mongoose.Types.ObjectId[] = [];
      const createdCartKeys: string[] = [];
      const createdSkus: string[] = [];

      // 1. Legacy product (variant) order: Product.trackQuantity becomes false after checkout
      const legVarSku = `T052-LEGVAR-${Date.now()}`;
      createdSkus.push(legVarSku);
      const { product: legVarProd } = await createProductAndInventory({
        sku: legVarSku,
        onHand: 10,
        createInventory: false,
        withVariant: true,
      });
      createdProductIds.push(legVarProd._id);
      const legVariantId = (legVarProd.variants[0] as any)!._id;

      const legUser = new mongoose.Types.ObjectId().toString();
      createdCartKeys.push(`user:${legUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(legUser),
        ownerKey: `user:${legUser}`,
        items: [
          {
            id: "t052_leg_1",
            productId: legVarProd._id,
            variantId: legVariantId,
            sku: legVarSku,
            title: legVarProd.title,
            price: 1000,
            addedPrice: 1000,
            quantity: 3,
            subtotal: 3000,
          },
        ],
        subtotal: 3000,
        discount: 0,
        total: 3000,
      });
      const legOrder = await checkoutService.createOrder(legUser, undefined, {
        customerEmail: "t052leg@veyora.test",
        customerName: "T052 Leg",
        shippingAddress: {
          firstName: "T052",
          lastName: "Leg",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_legvar_${Date.now()}`,
      });
      createdOrderIds.push(new mongoose.Types.ObjectId(legOrder.id));
      expect((await Product.findById(legVarProd._id))?.variants[0]?.stock).toBe(7);

      // Disable trackQuantity on Product AFTER checkout
      await Product.updateOne({ _id: legVarProd._id }, { $set: { trackQuantity: false } });

      // Cancel must still restore legacy variant stock (7 -> 10)
      await checkoutService.cancelOrder(
        legOrder.id,
        adminId,
        undefined,
        "Cancel after untracked",
        true
      );
      const restoredLegProd = await Product.findById(legVarProd._id);
      expect(restoredLegProd?.variants[0]?.stock).toBe(10);
      expect(restoredLegProd?.stock).toBe(10);

      // 2. Legacy order backfilled into Inventory after checkout + trackQuantity toggled false
      const bfLegSku = `T052-BFLEG-${Date.now()}`;
      createdSkus.push(bfLegSku);
      const { product: bfLegProd } = await createProductAndInventory({
        sku: bfLegSku,
        onHand: 12,
        createInventory: false,
      });
      createdProductIds.push(bfLegProd._id);

      const bfUser = new mongoose.Types.ObjectId().toString();
      createdCartKeys.push(`user:${bfUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(bfUser),
        ownerKey: `user:${bfUser}`,
        items: [
          {
            id: "t052_bf_1",
            productId: bfLegProd._id,
            sku: bfLegSku,
            title: bfLegProd.title,
            price: 1000,
            addedPrice: 1000,
            quantity: 4,
            subtotal: 4000,
          },
        ],
        subtotal: 4000,
        discount: 0,
        total: 4000,
      });
      const bfOrder = await checkoutService.createOrder(bfUser, undefined, {
        customerEmail: "t052bf@veyora.test",
        customerName: "T052 BF",
        shippingAddress: {
          firstName: "T052",
          lastName: "BF",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_bfleg_${Date.now()}`,
      });
      createdOrderIds.push(new mongoose.Types.ObjectId(bfOrder.id));

      // Backfill creates Inventory with onHand=8, reserved=0, then disable trackQuantity on both
      await inventoryReconciliationService.backfillLegacyInventory({ dryRun: false });
      await Product.updateOne({ _id: bfLegProd._id }, { $set: { trackQuantity: false } });
      await Inventory.updateOne({ sku: bfLegSku }, { $set: { trackQuantity: false } });

      await checkoutService.cancelOrder(bfOrder.id, adminId, undefined, "Cancel backfilled", true);
      const bfInvAfter = await Inventory.findOne({ sku: bfLegSku });
      expect(bfInvAfter?.onHand).toBe(12);
      expect(bfInvAfter?.reserved).toBe(0);
      expect((await Product.findById(bfLegProd._id))?.stock).toBe(12);
      expect(
        await StockMovement.countDocuments({
          operationKey: `legacy-release:${bfOrder.id}:${bfLegSku}`,
        })
      ).toBe(1);

      // 3. Inventory-backed order: Inventory.trackQuantity toggled false after checkout -> commit & release still execute
      const invShipSku = `T052-INVSHIP-${Date.now()}`;
      const invRelSku = `T052-INVREL-${Date.now()}`;
      createdSkus.push(invShipSku, invRelSku);
      const { product: shipProd, inventory: shipInv } = await createProductAndInventory({
        sku: invShipSku,
        onHand: 10,
        reserved: 0,
      });
      const { product: relProd, inventory: relInv } = await createProductAndInventory({
        sku: invRelSku,
        onHand: 10,
        reserved: 0,
      });
      createdProductIds.push(shipProd._id, relProd._id);

      const invUser = new mongoose.Types.ObjectId().toString();
      createdCartKeys.push(`user:${invUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(invUser),
        ownerKey: `user:${invUser}`,
        items: [
          {
            id: "t052_inv_1",
            productId: shipProd._id,
            sku: invShipSku,
            title: shipProd.title,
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
      const shipOrder = await checkoutService.createOrder(invUser, undefined, {
        customerEmail: "t052inv1@veyora.test",
        customerName: "T052 Inv1",
        shippingAddress: {
          firstName: "T052",
          lastName: "Inv1",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_invship_${Date.now()}`,
      });
      createdOrderIds.push(new mongoose.Types.ObjectId(shipOrder.id));

      const invRelUser = new mongoose.Types.ObjectId().toString();
      createdCartKeys.push(`user:${invRelUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(invRelUser),
        ownerKey: `user:${invRelUser}`,
        items: [
          {
            id: "t052_inv_2",
            productId: relProd._id,
            sku: invRelSku,
            title: relProd.title,
            price: 1000,
            addedPrice: 1000,
            quantity: 3,
            subtotal: 3000,
          },
        ],
        subtotal: 3000,
        discount: 0,
        total: 3000,
      });
      const relOrder = await checkoutService.createOrder(invRelUser, undefined, {
        customerEmail: "t052inv2@veyora.test",
        customerName: "T052 Inv2",
        shippingAddress: {
          firstName: "T052",
          lastName: "Inv2",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_invrel_${Date.now()}`,
      });
      createdOrderIds.push(new mongoose.Types.ObjectId(relOrder.id));

      // Disable Inventory.trackQuantity AFTER checkout
      await Inventory.updateMany(
        { _id: { $in: [shipInv._id, relInv._id] } },
        { $set: { trackQuantity: false } }
      );

      await checkoutService.updateOrderStatus(shipOrder.id, "confirmed", adminActor, {
        reason: "Confirm",
      });
      await checkoutService.updateOrderStatus(shipOrder.id, "processing", adminActor, {
        reason: "Process",
      });
      await checkoutService.updateOrderStatus(shipOrder.id, "shipped", adminActor, {
        reason: "Ship",
      });

      const committedInv = await Inventory.findById(shipInv._id);
      expect(committedInv?.onHand).toBe(8);
      expect(committedInv?.reserved).toBe(0);
      expect((await Product.findById(shipProd._id))?.stock).toBe(8);
      expect(
        (await StockReservation.findOne({ referenceId: shipOrder.id, sku: invShipSku }))?.status
      ).toBe("committed");
      expect(
        await StockMovement.countDocuments({
          referenceId: shipOrder.id,
          type: "reservation_commit",
        })
      ).toBe(1);

      await checkoutService.cancelOrder(relOrder.id, adminId, undefined, "Cancel inv", true);
      const releasedInv = await Inventory.findById(relInv._id);
      expect(releasedInv?.onHand).toBe(10);
      expect(releasedInv?.reserved).toBe(0);
      expect(
        (await StockReservation.findOne({ referenceId: relOrder.id, sku: invRelSku }))?.status
      ).toBe("released");
      expect(
        await StockMovement.countDocuments({
          referenceId: relOrder.id,
          type: "reservation_release",
        })
      ).toBe(1);

      // 4. Untracked order remains untracked even if trackQuantity becomes true later
      const untSku = `T052-UNT-${Date.now()}`;
      createdSkus.push(untSku);
      const { product: untProd, inventory: untInv } = await createProductAndInventory({
        sku: untSku,
        onHand: 10,
        reserved: 0,
        trackQuantity: false,
      });
      createdProductIds.push(untProd._id);
      const untUser = new mongoose.Types.ObjectId().toString();
      createdCartKeys.push(`user:${untUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(untUser),
        ownerKey: `user:${untUser}`,
        items: [
          {
            id: "t052_unt_1",
            productId: untProd._id,
            sku: untSku,
            title: untProd.title,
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
      const untOrder = await checkoutService.createOrder(untUser, undefined, {
        customerEmail: "t052unt@veyora.test",
        customerName: "T052 Unt",
        shippingAddress: {
          firstName: "T052",
          lastName: "Unt",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_unt_${Date.now()}`,
      });
      createdOrderIds.push(new mongoose.Types.ObjectId(untOrder.id));

      await Product.updateOne({ _id: untProd._id }, { $set: { trackQuantity: true } });
      await Inventory.updateOne({ _id: untInv._id }, { $set: { trackQuantity: true } });
      await checkoutService.cancelOrder(untOrder.id, adminId, undefined, "Cancel untracked", true);
      expect((await Inventory.findById(untInv._id))?.onHand).toBe(10);
      expect((await Product.findById(untProd._id))?.stock).toBe(10);

      // 5. Historical order with undefined stockAllocationSource fails closed even when trackQuantity is false
      const unkHistOrder = await Order.create({
        orderNumber: `VY-T052UNK-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t052unk@veyora.test",
        customerName: "T052 Unk",
        items: [
          {
            id: "t052_unk_1",
            productId: untProd._id,
            sku: untSku,
            title: untProd.title,
            price: 1000,
            quantity: 1,
            subtotal: 1000,
          },
        ],
        subtotal: 1000,
        shippingCost: 100,
        tax: 180,
        total: 1280,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "processing",
        shippingAddress: {
          firstName: "T052",
          lastName: "Unk",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T052",
          lastName: "Unk",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      createdOrderIds.push(unkHistOrder._id);
      await Inventory.updateOne({ _id: untInv._id }, { $set: { trackQuantity: false } });
      await expect(
        checkoutService.updateOrderStatus(unkHistOrder._id.toString(), "shipped", adminActor, {
          reason: "Ship",
        })
      ).rejects.toThrow(/stockAllocationSource/i);

      await StockMovement.deleteMany({ sku: { $in: createdSkus } });
      await StockReservation.deleteMany({ sku: { $in: createdSkus } });
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
      await Cart.deleteMany({ ownerKey: { $in: createdCartKeys } });
      await Inventory.deleteMany({ sku: { $in: createdSkus } });
      await Product.deleteMany({ _id: { $in: createdProductIds } });
    });

    it("Task 05.2: backfillLegacyInventory opening-movement recovery & historical order per-item reconciliation", async () => {
      const adminId = new mongoose.Types.ObjectId().toString();

      // 1. Backfill opening movement when existing Inventory has totalMovements === 0 -> recovers once
      const recSku = `T052-BFREC-${Date.now()}`;
      const { product: recProd, inventory: recInv } = await createProductAndInventory({
        sku: recSku,
        onHand: 15,
        reserved: 0,
      });

      const bfRec1 = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      const recItem1 = bfRec1.items.find((i) => i.sku === recSku);
      expect(recItem1?.action).toBe("recovered_opening_movement");
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${recSku}` })).toBe(1);

      // Re-run: opening movement exists -> skipped_existing, no duplicate
      const bfRec2 = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(bfRec2.items.find((i) => i.sku === recSku)?.action).toBe("skipped_existing");
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${recSku}` })).toBe(1);

      // 2. Existing Inventory missing backfill:${sku} BUT later movements exist -> manual_reconciliation_required
      const laterSku = `T052-BFLATE-${Date.now()}`;
      const { product: laterProd, inventory: laterInv } = await createProductAndInventory({
        sku: laterSku,
        onHand: 20,
        reserved: 0,
      });
      await StockMovement.create({
        inventoryId: laterInv._id,
        productId: laterProd._id,
        variantId: null,
        sku: laterSku,
        type: "restock",
        quantity: 5,
        previousOnHand: 15,
        newOnHand: 20,
        previousReserved: 0,
        newReserved: 0,
        reason: "Later manual restock",
        operationKey: `adjust:later_${Date.now()}`,
      });
      const bfLater = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(bfLater.manualReconciliationRequired).toBeGreaterThanOrEqual(1);
      expect(bfLater.items.find((i) => i.sku === laterSku)?.action).toBe(
        "manual_reconciliation_required"
      );
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${laterSku}` })).toBe(0);

      // 3. Per-item historical order reconciliation: dry-run, reject ambiguous/unverified, apply valid
      const recOrdInvSku = `T052-ORDINV-${Date.now()}`;
      const recOrdLegSku = `T052-ORDLEG-${Date.now()}`;
      const { product: ordInvProd, inventory: ordInvDoc } = await createProductAndInventory({
        sku: recOrdInvSku,
        onHand: 10,
        reserved: 2,
      });
      const { product: ordLegProd } = await createProductAndInventory({
        sku: recOrdLegSku,
        onHand: 8,
        createInventory: false,
      });

      const histOrder = await Order.create({
        orderNumber: `VY-T052REC-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t052rec@veyora.test",
        customerName: "T052 Rec",
        items: [
          {
            id: "t052_rec_1",
            productId: ordInvProd._id,
            sku: recOrdInvSku,
            title: ordInvProd.title,
            price: 1000,
            quantity: 2,
            subtotal: 2000,
          },
          {
            id: "t052_rec_2",
            productId: ordLegProd._id,
            sku: recOrdLegSku,
            title: ordLegProd.title,
            price: 1000,
            quantity: 1,
            subtotal: 1000,
          },
        ],
        subtotal: 3000,
        shippingCost: 0,
        tax: 0,
        total: 3000,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "pending",
        shippingAddress: {
          firstName: "T052",
          lastName: "Rec",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T052",
          lastName: "Rec",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });

      // Unverified "inventory" mapping (no StockReservation yet) must reject apply
      const dryUnverified =
        await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          histOrder._id.toString(),
          {
            dryRun: true,
            actor: adminId,
            reason: "Check evidence",
            mappings: [
              { sku: recOrdInvSku, source: "inventory" },
              { sku: recOrdLegSku, source: "legacy_product" },
            ],
          }
        );
      expect(dryUnverified.rejectedItems).toBe(1);
      expect(dryUnverified.items.find((i) => i.sku === recOrdInvSku)?.action).toBe(
        "rejected_insufficient_evidence"
      );
      await expect(
        inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          histOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Apply without reservation",
            mappings: [
              { sku: recOrdInvSku, source: "inventory" },
              { sku: recOrdLegSku, source: "legacy_product" },
            ],
          }
        )
      ).rejects.toThrow(/failed validation/i);

      // Ambiguous duplicate mappings reject apply
      const dryAmbiguous =
        await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          histOrder._id.toString(),
          {
            dryRun: true,
            actor: adminId,
            reason: "Ambiguous check",
            mappings: [
              { sku: recOrdLegSku, source: "legacy_product" },
              { sku: recOrdLegSku, source: "untracked" },
            ],
          }
        );
      expect(dryAmbiguous.items.find((i) => i.sku === recOrdLegSku)?.action).toBe(
        "rejected_ambiguous_mapping"
      );

      // Add matching StockReservation and apply per-item mappings
      const resRec = await StockReservation.create({
        inventoryId: ordInvDoc._id,
        productId: ordInvProd._id,
        variantId: null,
        sku: recOrdInvSku,
        referenceId: histOrder._id.toString(),
        quantity: 2,
        status: "reserved",
      });

      const applyReport =
        await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          histOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Verified reservation + legacy item",
            mappings: [
              { sku: recOrdInvSku, source: "inventory" },
              { sku: recOrdLegSku, source: "legacy_product" },
            ],
          }
        );
      expect(applyReport.applied).toBe(true);
      expect(applyReport.updatedItems).toBe(2);
      expect(applyReport.rejectedItems).toBe(0);

      const updatedHistOrder = await Order.findById(histOrder._id);
      expect(updatedHistOrder?.items[0]?.stockAllocationSource).toBe("inventory");
      expect(updatedHistOrder?.items[1]?.stockAllocationSource).toBe("legacy_product");
      expect(updatedHistOrder?.statusHistory.some((h) => h.reason?.includes("reconciled"))).toBe(
        true
      );

      await StockMovement.deleteMany({
        sku: { $in: [recSku, laterSku, recOrdInvSku, recOrdLegSku] },
      });
      await StockReservation.deleteMany({ _id: resRec._id });
      await Order.deleteMany({ _id: histOrder._id });
      await Inventory.deleteMany({ _id: { $in: [recInv._id, laterInv._id, ordInvDoc._id] } });
      await Product.deleteMany({
        _id: { $in: [recProd._id, laterProd._id, ordInvProd._id, ordLegProd._id] },
      });
    });

    it("Task 05.3: legacy restoration fail-closed on deleted product/variant, transactional reconciliation concurrency, and opening movement validation/dry-run", async () => {
      const adminId = new mongoose.Types.ObjectId().toString();
      const cleanupProductIds: mongoose.Types.ObjectId[] = [];
      const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
      const cleanupCartKeys: string[] = [];
      const cleanupSkus: string[] = [];

      // 1A. Legacy variant order: remove variant after checkout -> cancel fails closed and rolls back
      const delVarSku = `T053-DELVAR-${Date.now()}`;
      cleanupSkus.push(delVarSku);
      const { product: delVarProd } = await createProductAndInventory({
        sku: delVarSku,
        onHand: 6,
        createInventory: false,
        withVariant: true,
      });
      cleanupProductIds.push(delVarProd._id);
      const delVariantId = (delVarProd.variants[0] as any)!._id;

      const delVarUser = new mongoose.Types.ObjectId().toString();
      cleanupCartKeys.push(`user:${delVarUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(delVarUser),
        ownerKey: `user:${delVarUser}`,
        items: [
          {
            id: "t053_delvar_1",
            productId: delVarProd._id,
            variantId: delVariantId,
            sku: delVarSku,
            title: delVarProd.title,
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
      const delVarOrder = await checkoutService.createOrder(delVarUser, undefined, {
        customerEmail: "t053delvar@veyora.test",
        customerName: "T053 DelVar",
        shippingAddress: {
          firstName: "T053",
          lastName: "DelVar",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_delvar_${Date.now()}`,
      });
      cleanupOrderIds.push(new mongoose.Types.ObjectId(delVarOrder.id));

      // Remove the ordered variant from the surviving Product
      await Product.updateOne(
        { _id: delVarProd._id },
        { $pull: { variants: { _id: delVariantId } } }
      );

      await expect(
        checkoutService.cancelOrder(delVarOrder.id, adminId, undefined, "Cancel deleted var", true)
      ).rejects.toThrow(new RegExp(delVarSku, "i"));

      const delVarOrderAfter = await Order.findById(delVarOrder.id);
      expect(delVarOrderAfter?.status).toBe("pending");
      expect(delVarOrderAfter?.stockReleasedAt).toBeNull();
      expect(await StockMovement.countDocuments({ referenceId: delVarOrder.id })).toBe(0);

      // 1B. Hard-deleted legacy Product -> cancel fails closed and rolls back
      const delProdSku = `T053-DELPROD-${Date.now()}`;
      cleanupSkus.push(delProdSku);
      const { product: delProd } = await createProductAndInventory({
        sku: delProdSku,
        onHand: 5,
        createInventory: false,
      });
      cleanupProductIds.push(delProd._id);

      const delProdUser = new mongoose.Types.ObjectId().toString();
      cleanupCartKeys.push(`user:${delProdUser}`);
      await Cart.create({
        userId: new mongoose.Types.ObjectId(delProdUser),
        ownerKey: `user:${delProdUser}`,
        items: [
          {
            id: "t053_delprod_1",
            productId: delProd._id,
            sku: delProdSku,
            title: delProd.title,
            price: 1000,
            addedPrice: 1000,
            quantity: 1,
            subtotal: 1000,
          },
        ],
        subtotal: 1000,
        discount: 0,
        total: 1000,
      });
      const delProdOrder = await checkoutService.createOrder(delProdUser, undefined, {
        customerEmail: "t053delprod@veyora.test",
        customerName: "T053 DelProd",
        shippingAddress: {
          firstName: "T053",
          lastName: "DelProd",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        shippingMethod: "standard",
        sameAsShipping: true,
        idempotencyKey: `idem_delprod_${Date.now()}`,
      });
      cleanupOrderIds.push(new mongoose.Types.ObjectId(delProdOrder.id));

      await Product.deleteOne({ _id: delProd._id });

      await expect(
        checkoutService.cancelOrder(
          delProdOrder.id,
          adminId,
          undefined,
          "Cancel deleted prod",
          true
        )
      ).rejects.toThrow(new RegExp(delProd._id.toString(), "i"));

      const delProdOrderAfter = await Order.findById(delProdOrder.id);
      expect(delProdOrderAfter?.status).toBe("pending");
      expect(delProdOrderAfter?.stockReleasedAt).toBeNull();
      expect(await StockMovement.countDocuments({ referenceId: delProdOrder.id })).toBe(0);

      // 2. Historical order reconciliation atomicity & concurrency safeguards
      const concRecSku = `T053-CONCREC-${Date.now()}`;
      cleanupSkus.push(concRecSku);
      const { product: concRecProd, inventory: concRecInv } = await createProductAndInventory({
        sku: concRecSku,
        onHand: 10,
        reserved: 2,
      });
      cleanupProductIds.push(concRecProd._id);

      const concOrder = await Order.create({
        orderNumber: `VY-T053CONC-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t053conc@veyora.test",
        customerName: "T053 Conc",
        items: [
          {
            id: "t053_conc_1",
            productId: concRecProd._id,
            sku: concRecSku,
            title: concRecProd.title,
            price: 1000,
            quantity: 2,
            subtotal: 2000,
          },
        ],
        subtotal: 2000,
        shippingCost: 0,
        tax: 0,
        total: 2000,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "pending",
        shippingAddress: {
          firstName: "T053",
          lastName: "Conc",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T053",
          lastName: "Conc",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      cleanupOrderIds.push(concOrder._id);

      const concRes = await StockReservation.create({
        inventoryId: concRecInv._id,
        productId: concRecProd._id,
        variantId: null,
        sku: concRecSku,
        referenceId: concOrder._id.toString(),
        quantity: 2,
        status: "reserved",
      });

      // 2A. Simulate reservation transitioning to "released" before apply -> rejected
      await StockReservation.updateOne({ _id: concRes._id }, { $set: { status: "released" } });
      await expect(
        inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          concOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Should reject released reservation",
            mappings: [{ sku: concRecSku, source: "inventory" }],
          }
        )
      ).rejects.toThrow(/failed validation/i);
      expect(
        (await Order.findById(concOrder._id))?.items[0]?.stockAllocationSource
      ).toBeUndefined();

      // Restore reservation to "reserved", then simulate order becoming non-reconcilable before apply
      await StockReservation.updateOne({ _id: concRes._id }, { $set: { status: "reserved" } });
      const nonRecOrder = await Order.create({
        orderNumber: `VY-T053SHIP-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t053ship@veyora.test",
        customerName: "T053 Ship",
        items: [
          {
            id: "t053_ship_1",
            productId: concRecProd._id,
            sku: concRecSku,
            title: concRecProd.title,
            price: 1000,
            quantity: 2,
            subtotal: 2000,
          },
        ],
        subtotal: 2000,
        shippingCost: 0,
        tax: 0,
        total: 2000,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "pending",
        shippingAddress: {
          firstName: "T053",
          lastName: "Ship",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T053",
          lastName: "Ship",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      cleanupOrderIds.push(nonRecOrder._id);
      await Order.updateOne(
        { _id: nonRecOrder._id },
        { $set: { status: "shipped", stockCommittedAt: new Date() } }
      );
      await expect(
        inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          nonRecOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Should reject shipped order",
            mappings: [{ sku: concRecSku, source: "legacy_product" }],
          }
        )
      ).rejects.toThrow(/cannot be safely replayed/i);
      expect(
        (await Order.findById(nonRecOrder._id))?.items[0]?.stockAllocationSource
      ).toBeUndefined();

      // 2B. Concurrent source assignment cannot be overwritten
      await Order.updateOne(
        { _id: concOrder._id },
        { $set: { "items.0.stockAllocationSource": "legacy_product" } }
      );
      const alreadySetApply =
        await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          concOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Must not overwrite legacy_product",
            mappings: [{ sku: concRecSku, source: "inventory" }],
          }
        );
      expect(alreadySetApply.updatedItems).toBe(0);
      expect(alreadySetApply.skippedItems).toBe(1);
      expect((await Order.findById(concOrder._id))?.items[0]?.stockAllocationSource).toBe(
        "legacy_product"
      );

      // 3. Backfill opening-movement dry-run, inconsistent movement detection, and concurrent adjustStock
      const dryRecSku = `T053-DRYREC-${Date.now()}`;
      const badOpenSku = `T053-BADOPEN-${Date.now()}`;
      const raceOpenSku = `T053-RACEOPEN-${Date.now()}`;
      cleanupSkus.push(dryRecSku, badOpenSku, raceOpenSku);

      const { product: dryRecProd, inventory: dryRecInv } = await createProductAndInventory({
        sku: dryRecSku,
        onHand: 9,
        reserved: 0,
      });
      const { product: badOpenProd, inventory: badOpenInv } = await createProductAndInventory({
        sku: badOpenSku,
        onHand: 11,
        reserved: 0,
      });
      cleanupProductIds.push(dryRecProd._id, badOpenProd._id);

      // Inconsistent existing opening movement (previousOnHand != 0) -> manual_reconciliation_required
      await StockMovement.create({
        inventoryId: badOpenInv._id,
        productId: badOpenProd._id,
        variantId: null,
        sku: badOpenSku,
        type: "restock",
        quantity: 11,
        previousOnHand: 2,
        newOnHand: 13,
        previousReserved: 0,
        newReserved: 0,
        reason: "Corrupted opening balance",
        operationKey: `backfill:${badOpenSku}`,
      });

      const dryBfReport = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: true,
      });
      expect(dryBfReport.items.find((i) => i.sku === dryRecSku)?.action).toBe(
        "would_recover_opening_movement"
      );
      expect(dryBfReport.items.find((i) => i.sku === badOpenSku)?.action).toBe(
        "manual_reconciliation_required"
      );
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${dryRecSku}` })).toBe(0);

      // Apply recovers dryRecSku and reports skipped_existing on second apply
      const applyBf1 = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(applyBf1.items.find((i) => i.sku === dryRecSku)?.action).toBe(
        "recovered_opening_movement"
      );
      const applyBf2 = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(applyBf2.items.find((i) => i.sku === dryRecSku)?.action).toBe("skipped_existing");
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${dryRecSku}` })).toBe(1);

      // Race adjustStock vs backfillLegacyInventory on raceOpenSku: never produces inconsistent opening movement
      const { product: raceOpenProd, inventory: raceOpenInv } = await createProductAndInventory({
        sku: raceOpenSku,
        onHand: 14,
        reserved: 0,
      });
      cleanupProductIds.push(raceOpenProd._id);

      const [raceBf] = await Promise.all([
        inventoryReconciliationService.backfillLegacyInventory({ dryRun: false }),
        inventoryService.adjustStock({
          sku: raceOpenSku,
          type: "increase",
          quantity: 4,
          reason: "Concurrent adjustment during backfill",
        }),
      ]);
      const raceAction = raceBf.items.find((i) => i.sku === raceOpenSku)?.action;
      expect(["recovered_opening_movement", "manual_reconciliation_required"]).toContain(
        raceAction
      );
      const raceOpening = await StockMovement.findOne({ operationKey: `backfill:${raceOpenSku}` });
      if (raceOpening) {
        expect(raceOpening.previousOnHand).toBe(0);
        expect(raceOpening.quantity).toBe(14);
        expect(raceOpening.newOnHand).toBe(14);
      }

      await StockMovement.deleteMany({ sku: { $in: cleanupSkus } });
      await StockReservation.deleteMany({ _id: concRes._id });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
      await Cart.deleteMany({ ownerKey: { $in: cleanupCartKeys } });
      await Inventory.deleteMany({
        _id: { $in: [concRecInv._id, dryRecInv._id, badOpenInv._id, raceOpenInv._id] },
      });
      await Product.deleteMany({ _id: { $in: cleanupProductIds } });
    });

    it("Task 05.4: reservation-vs-reconciliation concurrency (both orderings), reserved-balance opening safeguards, and strict transaction enforcement", async () => {
      const adminId = new mongoose.Types.ObjectId().toString();
      const cleanupSkus: string[] = [];
      const cleanupProductIds: mongoose.Types.ObjectId[] = [];
      const cleanupOrderIds: mongoose.Types.ObjectId[] = [];
      const cleanupInvIds: mongoose.Types.ObjectId[] = [];

      // 1A. Ordering A: reconcile pauses after reservation validation, concurrent releaseReservation() commits first -> reconcile fails closed
      const raceASku = `T054-RACEA-${Date.now()}`;
      cleanupSkus.push(raceASku);
      const { product: raceAProd, inventory: raceAInv } = await createProductAndInventory({
        sku: raceASku,
        onHand: 10,
        reserved: 2,
      });
      cleanupProductIds.push(raceAProd._id);
      cleanupInvIds.push(raceAInv._id);

      const raceAOrder = await Order.create({
        orderNumber: `VY-T054A-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t054a@veyora.test",
        customerName: "T054 A",
        items: [
          {
            id: "t054_a_1",
            productId: raceAProd._id,
            sku: raceASku,
            title: raceAProd.title,
            price: 1000,
            quantity: 2,
            subtotal: 2000,
          },
        ],
        subtotal: 2000,
        shippingCost: 0,
        tax: 0,
        total: 2000,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "pending",
        shippingAddress: {
          firstName: "T054",
          lastName: "A",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T054",
          lastName: "A",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      cleanupOrderIds.push(raceAOrder._id);

      await StockReservation.create({
        inventoryId: raceAInv._id,
        productId: raceAProd._id,
        variantId: null,
        sku: raceASku,
        referenceId: raceAOrder._id.toString(),
        quantity: 2,
        status: "reserved",
      });

      let triggeredReleaseA = false;
      await expect(
        inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          raceAOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Concurrent release wins before claim",
            mappings: [{ sku: raceASku, source: "inventory" }],
            onAfterReservationValidation: async () => {
              if (!triggeredReleaseA) {
                triggeredReleaseA = true;
                await inventoryService.releaseReservation({
                  sku: raceASku,
                  referenceId: raceAOrder._id.toString(),
                  quantity: 2,
                });
              }
            },
          }
        )
      ).rejects.toThrow(/no longer active|failed validation/i);

      const raceAOrderAfter = await Order.findById(raceAOrder._id);
      expect(raceAOrderAfter?.items[0]?.stockAllocationSource).toBeUndefined();
      expect(
        (await StockReservation.findOne({ referenceId: raceAOrder._id.toString(), sku: raceASku }))
          ?.status
      ).toBe("released");
      const raceAInvAfter = await Inventory.findById(raceAInv._id);
      expect(raceAInvAfter?.onHand).toBe(10);
      expect(raceAInvAfter?.reserved).toBe(0);
      expect(
        await StockMovement.countDocuments({
          referenceId: raceAOrder._id.toString(),
          type: "reservation_release",
        })
      ).toBe(1);

      // 1B. Ordering B: reconcile claims StockReservation first inside tx, pauses, concurrent releaseReservation() waits/retries and succeeds after reconcile commits
      const raceBSku = `T054-RACEB-${Date.now()}`;
      cleanupSkus.push(raceBSku);
      const { product: raceBProd, inventory: raceBInv } = await createProductAndInventory({
        sku: raceBSku,
        onHand: 10,
        reserved: 2,
      });
      cleanupProductIds.push(raceBProd._id);
      cleanupInvIds.push(raceBInv._id);

      const raceBOrder = await Order.create({
        orderNumber: `VY-T054B-${Math.floor(100000 + Math.random() * 899999)}`,
        customerEmail: "t054b@veyora.test",
        customerName: "T054 B",
        items: [
          {
            id: "t054_b_1",
            productId: raceBProd._id,
            sku: raceBSku,
            title: raceBProd.title,
            price: 1000,
            quantity: 2,
            subtotal: 2000,
          },
        ],
        subtotal: 2000,
        shippingCost: 0,
        tax: 0,
        total: 2000,
        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "pending",
        shippingAddress: {
          firstName: "T054",
          lastName: "B",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
        billingAddress: {
          firstName: "T054",
          lastName: "B",
          phone: "9999999999",
          street: "Street 1",
          city: "Mumbai",
          state: "MH",
          postalCode: "400001",
          country: "IN",
        },
      });
      cleanupOrderIds.push(raceBOrder._id);

      await StockReservation.create({
        inventoryId: raceBInv._id,
        productId: raceBProd._id,
        variantId: null,
        sku: raceBSku,
        referenceId: raceBOrder._id.toString(),
        quantity: 2,
        status: "reserved",
      });

      let concurrentReleaseB: Promise<unknown> | null = null;
      const reconcileBResult =
        await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          raceBOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Reconcile claims reservation before release",
            mappings: [{ sku: raceBSku, source: "inventory" }],
            onAfterReservationClaim: async () => {
              if (!concurrentReleaseB) {
                concurrentReleaseB = inventoryService.releaseReservation({
                  sku: raceBSku,
                  referenceId: raceBOrder._id.toString(),
                  quantity: 2,
                });
                // Allow releaseReservation() to enter its transaction and contend on the lock
                await new Promise((resolve) => setTimeout(resolve, 60));
              }
            },
          }
        );

      expect(concurrentReleaseB).not.toBeNull();
      await concurrentReleaseB!;

      expect(reconcileBResult.applied).toBe(true);
      expect((await Order.findById(raceBOrder._id))?.items[0]?.stockAllocationSource).toBe(
        "inventory"
      );
      expect(
        (await StockReservation.findOne({ referenceId: raceBOrder._id.toString(), sku: raceBSku }))
          ?.status
      ).toBe("released");
      const raceBInvAfter = await Inventory.findById(raceBInv._id);
      expect(raceBInvAfter?.onHand).toBe(10);
      expect(raceBInvAfter?.reserved).toBe(0);

      // 2. Opening movement recovery rejected when reserved > 0 or active StockReservation exists
      const resNZSku = `T054-RESNZ-${Date.now()}`;
      const actResSku = `T054-ACTRES-${Date.now()}`;
      cleanupSkus.push(resNZSku, actResSku);

      const { product: resNZProd, inventory: resNZInv } = await createProductAndInventory({
        sku: resNZSku,
        onHand: 10,
        reserved: 2,
      });
      const { product: actResProd, inventory: actResInv } = await createProductAndInventory({
        sku: actResSku,
        onHand: 10,
        reserved: 0,
      });
      cleanupProductIds.push(resNZProd._id, actResProd._id);
      cleanupInvIds.push(resNZInv._id, actResInv._id);

      const orphanRes = await StockReservation.create({
        inventoryId: actResInv._id,
        productId: actResProd._id,
        variantId: null,
        sku: actResSku,
        referenceId: `ORPHAN-${Date.now()}`,
        quantity: 1,
        status: "reserved",
      });

      const dryReservedBf = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: true,
      });
      expect(dryReservedBf.items.find((i) => i.sku === resNZSku)?.action).toBe(
        "manual_reconciliation_required"
      );
      expect(dryReservedBf.items.find((i) => i.sku === actResSku)?.action).toBe(
        "manual_reconciliation_required"
      );

      const applyReservedBf = await inventoryReconciliationService.backfillLegacyInventory({
        dryRun: false,
      });
      expect(applyReservedBf.items.find((i) => i.sku === resNZSku)?.action).toBe(
        "manual_reconciliation_required"
      );
      expect(applyReservedBf.items.find((i) => i.sku === actResSku)?.action).toBe(
        "manual_reconciliation_required"
      );
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${resNZSku}` })).toBe(0);
      expect(await StockMovement.countDocuments({ operationKey: `backfill:${actResSku}` })).toBe(0);
      expect((await Inventory.findById(resNZInv._id))?.reserved).toBe(2);
      expect((await Inventory.findById(actResInv._id))?.reserved).toBe(0);

      // 3. Strict transaction requirement: unsupported tx fails closed for apply, dry-run still works, and tx failure rolls back
      const txMissSku = `T054-TXMISS-${Date.now()}`;
      cleanupSkus.push(txMissSku);
      const { product: txMissProd } = await createProductAndInventory({
        sku: txMissSku,
        onHand: 7,
        createInventory: false,
      });
      cleanupProductIds.push(txMissProd._id);

      const startSessionSpy = vi.spyOn(mongoose, "startSession").mockImplementation(async () => {
        return {
          withTransaction: async () => {
            throw Object.assign(
              new Error("Transaction numbers are only allowed on a replica set member or mongos"),
              { code: 20 }
            );
          },
          endSession: async () => {},
        } as any;
      });

      try {
        // Dry-run succeeds without transaction
        const dryNoTx = await inventoryReconciliationService.backfillLegacyInventory({
          dryRun: true,
        });
        expect(dryNoTx.items.find((i) => i.sku === txMissSku)?.action).toBe("would_create");

        // Apply fails closed with INVENTORY_TRANSACTION_UNAVAILABLE
        await expect(
          inventoryReconciliationService.backfillLegacyInventory({ dryRun: false })
        ).rejects.toMatchObject({ code: "INVENTORY_TRANSACTION_UNAVAILABLE" });
        expect(await Inventory.findOne({ sku: txMissSku })).toBeNull();

        await expect(
          inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
            raceAOrder._id.toString(),
            {
              dryRun: false,
              actor: adminId,
              reason: "Should fail without tx",
              mappings: [{ sku: raceASku, source: "legacy_product" }],
            }
          )
        ).rejects.toMatchObject({ code: "INVENTORY_TRANSACTION_UNAVAILABLE" });
      } finally {
        startSessionSpy.mockRestore();
      }

      // Transaction failure inside apply rolls back all writes
      await expect(
        inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
          raceAOrder._id.toString(),
          {
            dryRun: false,
            actor: adminId,
            reason: "Rollback test",
            mappings: [{ sku: raceASku, source: "legacy_product" }],
            onAfterReservationClaim: async () => {
              throw new Error("Simulated mid-transaction failure");
            },
          }
        )
      ).rejects.toThrow("Simulated mid-transaction failure");
      expect(
        (await Order.findById(raceAOrder._id))?.items[0]?.stockAllocationSource
      ).toBeUndefined();

      await StockMovement.deleteMany({ sku: { $in: cleanupSkus } });
      await StockReservation.deleteMany({
        _id: orphanRes._id,
      });
      await StockReservation.deleteMany({
        referenceId: { $in: [raceAOrder._id.toString(), raceBOrder._id.toString()] },
      });
      await Order.deleteMany({ _id: { $in: cleanupOrderIds } });
      await Inventory.deleteMany({ _id: { $in: cleanupInvIds } });
      await Product.deleteMany({ _id: { $in: cleanupProductIds } });
    });

    it("Task 05.5: strict external session requires active transaction, preserves owner lifecycle, and keeps non-strict fallback intact", async () => {
      const extSku = `T055-EXTTX-${Date.now()}`;
      const { product: extProd, inventory: extInv } = await createProductAndInventory({
        sku: extSku,
        onHand: 10,
        reserved: 0,
      });

      // 1. Inactive external session must fail closed under strict mode and not run callback
      const idleSession = await mongoose.startSession();
      let strictCallbackRan = false;
      try {
        await expect(
          inventoryService.runInStrictInventoryTransaction(async () => {
            strictCallbackRan = true;
            return "should-not-run";
          }, idleSession)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "INVENTORY_TRANSACTION_UNAVAILABLE",
        });
        expect(strictCallbackRan).toBe(false);

        // Non-strict mode preserves existing external-session support
        let nonStrictRan = false;
        await inventoryService.runInInventoryTransaction(async (s) => {
          nonStrictRan = true;
          expect(s).toBe(idleSession);
        }, idleSession);
        expect(nonStrictRan).toBe(true);
      } finally {
        await idleSession.endSession();
      }

      // 2. Active external transaction succeeds, does not auto-commit/abort, and owner can commit
      const commitSession = await mongoose.startSession();
      commitSession.startTransaction();
      try {
        await inventoryService.runInStrictInventoryTransaction(async (s) => {
          expect(s).toBe(commitSession);
          expect(s.inTransaction()).toBe(true);
          await Inventory.updateOne({ _id: extInv._id }, { $inc: { onHand: 5 } }, { session: s });
        }, commitSession);

        // Owner still controls transaction lifecycle
        expect(commitSession.inTransaction()).toBe(true);
        await commitSession.commitTransaction();
      } finally {
        await commitSession.endSession();
      }
      expect((await Inventory.findById(extInv._id))?.onHand).toBe(15);

      // 3. Active external transaction owner can abort normally and roll back writes
      const abortSession = await mongoose.startSession();
      abortSession.startTransaction();
      try {
        await inventoryService.runInStrictInventoryTransaction(async (s) => {
          await Inventory.updateOne({ _id: extInv._id }, { $inc: { onHand: 10 } }, { session: s });
        }, abortSession);
        expect(abortSession.inTransaction()).toBe(true);
        await abortSession.abortTransaction();
      } finally {
        await abortSession.endSession();
      }
      expect((await Inventory.findById(extInv._id))?.onHand).toBe(15);

      await Inventory.deleteMany({ _id: extInv._id });
      await Product.deleteMany({ _id: extProd._id });
    });
  }
);
