/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose from "mongoose";
import { Inventory, computeInventoryStatus } from "../models/inventory.model";
import { StockMovement } from "../models/stock-movement.model";
import { StockReservation } from "../models/stock-reservation.model";
import { Product } from "../../catalog/models/product.model";
import { Order } from "../../checkout/models/order.model";
import { inventoryService } from "./inventory.service";
import { NotFoundError, logger } from "@veyora/utils";
import { ApiOrderCode } from "@veyora/types";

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
  movementQuantityMismatches: Array<{
    reservationId: string;
    referenceId: string;
    sku: string;
    movementType: string;
    expectedQuantity: number;
    actualQuantity: number;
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
  recoveredOpeningMovements: number;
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
      | "would_create"
      | "created"
      | "recovered_opening_movement"
      | "skipped_existing"
      | "skipped_duplicate"
      | "skipped_invalid";
  }>;
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    ("code" in err ? (err as { code?: number }).code === 11000 : false)
  );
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

    const movementsByKey = new Map<string, any[]>();
    for (const m of movements) {
      const key = `${m.referenceId}::${m.sku}::${m.type}`;
      const list = movementsByKey.get(key) || [];
      list.push(m);
      movementsByKey.set(key, list);
    }

    const missingMovementRecords: InventoryReconciliationReport["missingMovementRecords"] = [];
    const movementQuantityMismatches: InventoryReconciliationReport["movementQuantityMismatches"] =
      [];

    const checkReservationMovement = (
      res: any,
      movementType: "reservation" | "reservation_release" | "reservation_commit",
      expectedQuantity: number
    ) => {
      const key = `${res.referenceId}::${res.sku}::${movementType}`;
      const matching = movementsByKey.get(key) || [];
      if (matching.length === 0) {
        missingMovementRecords.push({
          reservationId: res.reservationId,
          referenceId: res.referenceId,
          sku: res.sku,
          expectedMovementType: movementType,
        });
        return;
      }
      for (const m of matching) {
        if (m.quantity !== expectedQuantity) {
          movementQuantityMismatches.push({
            reservationId: res.reservationId,
            referenceId: res.referenceId,
            sku: res.sku,
            movementType,
            expectedQuantity,
            actualQuantity: m.quantity,
          });
        }
      }
    };

    for (const res of allReservations) {
      checkReservationMovement(res, "reservation", res.quantity);
      if (res.status === "released") {
        checkReservationMovement(res, "reservation_release", -res.quantity);
      }
      if (res.status === "committed") {
        checkReservationMovement(res, "reservation_commit", -res.quantity);
      }
    }

    const duplicateOperationRecords: InventoryReconciliationReport["duplicateOperationRecords"] =
      [];
    for (const [key, matching] of movementsByKey.entries()) {
      if (matching.length > 1) {
        const [referenceId, sku, type] = key.split("::");
        duplicateOperationRecords.push({
          referenceId: referenceId || "",
          sku: sku || "",
          type: type || "",
          count: matching.length,
        });
      }
    }

    const isHealthy =
      counterVsReservationMismatches.length === 0 &&
      negativeOrImpossibleBalances.length === 0 &&
      missingMovementRecords.length === 0 &&
      movementQuantityMismatches.length === 0 &&
      duplicateOperationRecords.length === 0 &&
      productProjectionMismatches.length === 0;

    return {
      checkedAt: new Date().toISOString(),
      totalInventoryItems: inventories.length,
      isHealthy,
      counterVsReservationMismatches,
      negativeOrImpossibleBalances,
      missingMovementRecords,
      movementQuantityMismatches,
      duplicateOperationRecords,
      productProjectionMismatches,
    };
  }

  /**
   * Safe, transactional, idempotent legacy product/variant -> Inventory backfill.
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
      recoveredOpeningMovements: 0,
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
        if (!dryRun && existing.onHand > 0) {
          const recovered = await inventoryService.runInInventoryTransaction(async (session) => {
            const sessionOpt = session ? { session } : {};
            const movementCountQuery = StockMovement.countDocuments({ inventoryId: existing._id });
            const movementCount =
              typeof (movementCountQuery as any).session === "function"
                ? await (movementCountQuery as any).session(session || null)
                : await movementCountQuery;

            if (movementCount > 0) {
              return false;
            }

            await StockMovement.create(
              [
                {
                  inventoryId: existing._id,
                  productId: existing.productId,
                  variantId: existing.variantId || null,
                  sku: entry.sku,
                  type: "restock",
                  quantity: existing.onHand,
                  previousOnHand: 0,
                  newOnHand: existing.onHand,
                  previousReserved: 0,
                  newReserved: 0,
                  reason: "Legacy product stock backfill recovery",
                  operationKey: `backfill:${entry.sku}`,
                },
              ],
              sessionOpt
            );
            return true;
          });

          if (recovered) {
            report.recoveredOpeningMovements += 1;
            report.items.push({
              sku: entry.sku,
              productId: String(entry.productId),
              variantId: entry.variantId ? String(entry.variantId) : undefined,
              beforeInventoryExists: true,
              afterOnHand: existing.onHand,
              action: "recovered_opening_movement",
            });
            continue;
          }
        }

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

      try {
        const txResult = await inventoryService.runInInventoryTransaction(async (session) => {
          const sessionOpt = session ? { session } : {};

          const recheckQuery = Inventory.findOne({ sku: entry.sku });
          const racedExisting =
            recheckQuery && typeof (recheckQuery as any).session === "function"
              ? await (recheckQuery as any).session(session || null)
              : await recheckQuery;

          if (racedExisting) {
            return { created: null, existing: racedExisting };
          }

          const [created] = await Inventory.create(
            [
              {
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
              },
            ],
            sessionOpt
          );

          if (entry.stock > 0 && created) {
            await StockMovement.create(
              [
                {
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
                },
              ],
              sessionOpt
            );
          }

          return { created, existing: null };
        });

        if (txResult.existing) {
          existingBySku.set(entry.sku, txResult.existing);
          report.skippedExisting += 1;
          report.items.push({
            sku: entry.sku,
            productId: String(entry.productId),
            variantId: entry.variantId ? String(entry.variantId) : undefined,
            beforeInventoryExists: true,
            afterOnHand: txResult.existing.onHand,
            action: "skipped_existing",
          });
          continue;
        }

        if (txResult.created) {
          existingBySku.set(entry.sku, txResult.created);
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
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          const raced = await Inventory.findOne({ sku: entry.sku }).lean();
          if (raced) {
            existingBySku.set(entry.sku, raced);
            report.skippedExisting += 1;
            report.items.push({
              sku: entry.sku,
              productId: String(entry.productId),
              variantId: entry.variantId ? String(entry.variantId) : undefined,
              beforeInventoryExists: true,
              afterOnHand: raced.onHand,
              action: "skipped_existing",
            });
            continue;
          }
        }
        throw err;
      }
    }

    return report;
  }

  /**
   * Separate, auditable recovery operation for historical orders whose items have
   * undefined stockAllocationSource. Never runs automatically during checkout/order transitions.
   */
  public async reconcileHistoricalOrderStockAllocation(
    orderIdOrNumber: string,
    options: {
      dryRun?: boolean;
      source: "inventory" | "legacy_product" | "untracked";
      reason: string;
      actor?: string;
    }
  ): Promise<{
    dryRun: boolean;
    orderId: string;
    orderNumber: string;
    updatedItems: number;
    source: "inventory" | "legacy_product" | "untracked";
  }> {
    const dryRun = options.dryRun ?? true;
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery = isObjectId
      ? {
          $or: [
            { _id: new mongoose.Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        `Order "${orderIdOrNumber}" not found.`,
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    const unknownCount = order.items.filter((i) => !i.stockAllocationSource).length;
    if (!dryRun && unknownCount > 0) {
      await Order.updateOne(
        { _id: order._id },
        {
          $set: {
            "items.$[elem].stockAllocationSource": options.source,
          },
          $push: {
            statusHistory: {
              fromStatus: order.status,
              toStatus: order.status,
              changedBy: options.actor || "system-reconciliation",
              role: "admin",
              reason: `Historical stockAllocationSource reconciled to "${options.source}": ${options.reason}`,
              timestamp: new Date(),
            },
          },
        },
        { arrayFilters: [{ "elem.stockAllocationSource": { $exists: false } }] }
      );
      logger.info(
        "HISTORICAL_ORDER_STOCK_ALLOCATION_RECONCILED",
        "Explicitly reconciled historical order stockAllocationSource.",
        {
          orderId: order._id.toString(),
          orderNumber: order.orderNumber,
          source: options.source,
          updatedItems: unknownCount,
          actor: options.actor || "system-reconciliation",
          reason: options.reason,
        }
      );
    }

    return {
      dryRun,
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      updatedItems: unknownCount,
      source: options.source,
    };
  }
}

export const inventoryReconciliationService = new InventoryReconciliationService();
