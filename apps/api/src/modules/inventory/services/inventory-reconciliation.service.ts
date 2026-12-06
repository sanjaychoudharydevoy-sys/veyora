/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose from "mongoose";
import { Inventory, computeInventoryStatus } from "../models/inventory.model";
import { StockMovement } from "../models/stock-movement.model";
import { StockReservation } from "../models/stock-reservation.model";
import { Product } from "../../catalog/models/product.model";

export interface InventoryReconciliationReport {
  checkedAt: string;
  totalInventoryItems: number;
  isHealthy: boolean;
  counterVsReservationMismatches: Array<{
    sku: string;
    inventoryReserved: number;
    activeReservationSum: number;
  }>;
  negativeOrImpossibleBalances: Array<{
    sku: string;
    onHand: number;
    reserved: number;
  }>;
  missingMovementRecords: Array<{
    reservationId: string;
    referenceId: string;
    sku: string;
    expectedMovementType: string;
  }>;
  duplicateOperationRecords: Array<{
    referenceId: string;
    sku: string;
    type: string;
    count: number;
  }>;
  productProjectionMismatches: Array<{
    productId: string;
    sku: string;
    inventoryOnHand: number;
    productStock: number;
  }>;
}

export interface LegacyBackfillReport {
  dryRun: boolean;
  scannedProducts: number;
  missingRecordsDetected: number;
  createdRecords: number;
  skippedExisting: number;
  duplicateSkus: string[];
  mappingErrors: Array<{ productId: string; sku: string; reason: string }>;
  items: Array<{
    sku: string;
    productId: string;
    variantId?: string;
    beforeInventoryExists: boolean;
    afterOnHand: number;
    action:
      "would_create" | "created" | "skipped_existing" | "skipped_duplicate" | "skipped_invalid";
  }>;
}

export class InventoryReconciliationService {
  /**
   * Read-only reconciliation audit across Inventory, StockReservation, StockMovement, and Product projections.
   */
  public async reconcileInventoryLedger(): Promise<InventoryReconciliationReport> {
    const [inventories, activeReservations, allReservations, products] = await Promise.all([
      Inventory.find({}).lean(),
      StockReservation.aggregate([
        { $match: { status: "reserved" } },
        { $group: { _id: "$inventoryId", totalReserved: { $sum: "$quantity" } } },
      ]),
      StockReservation.find({}).lean(),
      Product.find({}).lean(),
    ]);

    const reservedSumByInv = new Map<string, number>();
    for (const row of activeReservations) {
      reservedSumByInv.set(String(row._id), row.totalReserved || 0);
    }

    const counterVsReservationMismatches: InventoryReconciliationReport["counterVsReservationMismatches"] =
      [];
    const negativeOrImpossibleBalances: InventoryReconciliationReport["negativeOrImpossibleBalances"] =
      [];
    const productProjectionMismatches: InventoryReconciliationReport["productProjectionMismatches"] =
      [];

    const productById = new Map<string, any>();
    for (const p of products) {
      productById.set(String(p._id), p);
    }

    for (const inv of inventories) {
      const invId = String(inv._id);
      const onHand = inv.onHand ?? 0;
      const reserved = inv.reserved ?? 0;

      if (onHand < 0 || reserved < 0 || reserved > onHand) {
        negativeOrImpossibleBalances.push({ sku: inv.sku, onHand, reserved });
      }

      const expectedReserved = reservedSumByInv.get(invId) || 0;
      if (reserved !== expectedReserved) {
        counterVsReservationMismatches.push({
          sku: inv.sku,
          inventoryReserved: reserved,
          activeReservationSum: expectedReserved,
        });
      }

      const product = productById.get(String(inv.productId));
      if (product) {
        if (inv.variantId) {
          const variant = (product.variants || []).find(
            (v: any) =>
              String(v._id) === String(inv.variantId) ||
              String(v.sku || "").toUpperCase() === inv.sku
          );
          if (variant && variant.stock !== onHand) {
            productProjectionMismatches.push({
              productId: String(product._id),
              sku: inv.sku,
              inventoryOnHand: onHand,
              productStock: variant.stock,
            });
          }
        } else if (product.stock !== onHand) {
          productProjectionMismatches.push({
            productId: String(product._id),
            sku: inv.sku,
            inventoryOnHand: onHand,
            productStock: product.stock,
          });
        }
      }
    }

    const movements = await StockMovement.find({
      referenceId: { $exists: true, $ne: null },
      type: { $in: ["reservation", "reservation_release", "reservation_commit"] },
    }).lean();

    const movementCounts = new Map<string, number>();
    for (const m of movements) {
      const key = `${m.referenceId}::${m.sku}::${m.type}`;
      movementCounts.set(key, (movementCounts.get(key) || 0) + 1);
    }

    const missingMovementRecords: InventoryReconciliationReport["missingMovementRecords"] = [];
    for (const res of allReservations) {
      const reserveKey = `${res.referenceId}::${res.sku}::reservation`;
      if (!movementCounts.has(reserveKey)) {
        missingMovementRecords.push({
          reservationId: res.reservationId,
          referenceId: res.referenceId,
          sku: res.sku,
          expectedMovementType: "reservation",
        });
      }
      if (res.status === "released") {
        const releaseKey = `${res.referenceId}::${res.sku}::reservation_release`;
        if (!movementCounts.has(releaseKey)) {
          missingMovementRecords.push({
            reservationId: res.reservationId,
            referenceId: res.referenceId,
            sku: res.sku,
            expectedMovementType: "reservation_release",
          });
        }
      }
      if (res.status === "committed") {
        const commitKey = `${res.referenceId}::${res.sku}::reservation_commit`;
        if (!movementCounts.has(commitKey)) {
          missingMovementRecords.push({
            reservationId: res.reservationId,
            referenceId: res.referenceId,
            sku: res.sku,
            expectedMovementType: "reservation_commit",
          });
        }
      }
    }

    const duplicateOperationRecords: InventoryReconciliationReport["duplicateOperationRecords"] =
      [];
    for (const [key, count] of movementCounts.entries()) {
      if (count > 1) {
        const [referenceId, sku, type] = key.split("::");
        duplicateOperationRecords.push({
          referenceId: referenceId || "",
          sku: sku || "",
          type: type || "",
          count,
        });
      }
    }

    const isHealthy =
      counterVsReservationMismatches.length === 0 &&
      negativeOrImpossibleBalances.length === 0 &&
      missingMovementRecords.length === 0 &&
      duplicateOperationRecords.length === 0 &&
      productProjectionMismatches.length === 0;

    return {
      checkedAt: new Date().toISOString(),
      totalInventoryItems: inventories.length,
      isHealthy,
      counterVsReservationMismatches,
      negativeOrImpossibleBalances,
      missingMovementRecords,
      duplicateOperationRecords,
      productProjectionMismatches,
    };
  }

  /**
   * Safe, idempotent legacy product/variant -> Inventory backfill.
   * Defaults to dryRun=true and never resets existing stock to zero.
   */
  public async backfillLegacyInventory(
    options: { dryRun?: boolean } = {}
  ): Promise<LegacyBackfillReport> {
    const dryRun = options.dryRun ?? true;
    const products = await Product.find({}).lean();
    const existingInventories = await Inventory.find({}).lean();

    const existingBySku = new Map<string, any>();
    for (const inv of existingInventories) {
      existingBySku.set(String(inv.sku).toUpperCase(), inv);
    }

    const seenCatalogSkus = new Map<string, number>();
    const candidateEntries: Array<{
      sku: string;
      productId: mongoose.Types.ObjectId;
      productTitle: string;
      variantId: mongoose.Types.ObjectId | null;
      variantName?: string;
      stock: number;
      trackQuantity: boolean;
    }> = [];

    for (const p of products) {
      if (p.trackQuantity === false) {
        continue;
      }

      if (p.variants && p.variants.length > 0) {
        for (const v of p.variants as any[]) {
          const sku = String(v.sku || "")
            .toUpperCase()
            .trim();
          seenCatalogSkus.set(sku, (seenCatalogSkus.get(sku) || 0) + 1);
          candidateEntries.push({
            sku,
            productId: p._id,
            productTitle: p.title,
            variantId: v._id,
            variantName: v.name || v.color || v.size,
            stock: Number(v.stock ?? 0),
            trackQuantity: true,
          });
        }
      } else {
        const sku = String(p.sku || "")
          .toUpperCase()
          .trim();
        seenCatalogSkus.set(sku, (seenCatalogSkus.get(sku) || 0) + 1);
        candidateEntries.push({
          sku,
          productId: p._id,
          productTitle: p.title,
          variantId: null,
          stock: Number(p.stock ?? 0),
          trackQuantity: true,
        });
      }
    }

    const duplicateSkus: string[] = [];
    for (const [sku, count] of seenCatalogSkus.entries()) {
      if (sku && count > 1) {
        duplicateSkus.push(sku);
      }
    }
    const duplicateSet = new Set(duplicateSkus);

    const report: LegacyBackfillReport = {
      dryRun,
      scannedProducts: products.length,
      missingRecordsDetected: 0,
      createdRecords: 0,
      skippedExisting: 0,
      duplicateSkus,
      mappingErrors: [],
      items: [],
    };

    for (const entry of candidateEntries) {
      if (!entry.sku || entry.stock < 0) {
        report.mappingErrors.push({
          productId: String(entry.productId),
          sku: entry.sku,
          reason: !entry.sku ? "Missing SKU" : "Negative legacy stock",
        });
        report.items.push({
          sku: entry.sku,
          productId: String(entry.productId),
          variantId: entry.variantId ? String(entry.variantId) : undefined,
          beforeInventoryExists: false,
          afterOnHand: entry.stock,
          action: "skipped_invalid",
        });
        continue;
      }

      if (duplicateSet.has(entry.sku)) {
        report.mappingErrors.push({
          productId: String(entry.productId),
          sku: entry.sku,
          reason: "Duplicate SKU in catalog",
        });
        report.items.push({
          sku: entry.sku,
          productId: String(entry.productId),
          variantId: entry.variantId ? String(entry.variantId) : undefined,
          beforeInventoryExists: existingBySku.has(entry.sku),
          afterOnHand: entry.stock,
          action: "skipped_duplicate",
        });
        continue;
      }

      const existing = existingBySku.get(entry.sku);
      if (existing) {
        report.skippedExisting += 1;
        report.items.push({
          sku: entry.sku,
          productId: String(entry.productId),
          variantId: entry.variantId ? String(entry.variantId) : undefined,
          beforeInventoryExists: true,
          afterOnHand: existing.onHand,
          action: "skipped_existing",
        });
        continue;
      }

      report.missingRecordsDetected += 1;
      if (dryRun) {
        report.items.push({
          sku: entry.sku,
          productId: String(entry.productId),
          variantId: entry.variantId ? String(entry.variantId) : undefined,
          beforeInventoryExists: false,
          afterOnHand: entry.stock,
          action: "would_create",
        });
        continue;
      }

      const created = await Inventory.create({
        productId: entry.productId,
        productTitle: entry.productTitle,
        variantId: entry.variantId,
        variantName: entry.variantName,
        sku: entry.sku,
        onHand: entry.stock,
        reserved: 0,
        lowStockThreshold: 5,
        status: computeInventoryStatus(entry.stock, 0, 5),
        trackQuantity: true,
      });

      if (entry.stock > 0) {
        await StockMovement.create({
          inventoryId: created._id,
          productId: entry.productId,
          variantId: entry.variantId,
          sku: entry.sku,
          type: "restock",
          quantity: entry.stock,
          previousOnHand: 0,
          newOnHand: entry.stock,
          previousReserved: 0,
          newReserved: 0,
          reason: "Legacy product stock backfill",
          operationKey: `backfill:${entry.sku}`,
        });
      }

      existingBySku.set(entry.sku, created);
      report.createdRecords += 1;
      report.items.push({
        sku: entry.sku,
        productId: String(entry.productId),
        variantId: entry.variantId ? String(entry.variantId) : undefined,
        beforeInventoryExists: false,
        afterOnHand: entry.stock,
        action: "created",
      });
    }

    return report;
  }
}

export const inventoryReconciliationService = new InventoryReconciliationService();
