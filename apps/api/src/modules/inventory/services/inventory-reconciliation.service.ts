/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose from "mongoose";
import { Inventory, computeInventoryStatus } from "../models/inventory.model";
import { StockMovement } from "../models/stock-movement.model";
import { StockReservation } from "../models/stock-reservation.model";
import { Product } from "../../catalog/models/product.model";
import { Order } from "../../checkout/models/order.model";
import { inventoryService } from "./inventory.service";
import { BadRequestError, ConflictError, NotFoundError, logger } from "@veyora/utils";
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
  manualReconciliationRequired: number;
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
      | "would_recover_opening_movement"
      | "recovered_opening_movement"
      | "manual_reconciliation_required"
      | "skipped_existing"
      | "skipped_duplicate"
      | "skipped_invalid";
  }>;
}

export type StockAllocationSource = "inventory" | "legacy_product" | "untracked";

export interface HistoricalOrderItemMapping {
  itemId?: string;
  sku?: string;
  variantId?: string | null;
  source: StockAllocationSource;
}

export interface HistoricalOrderReconcileItemReport {
  itemId: string;
  sku: string;
  variantId: string | null;
  quantity: number;
  existingSource: StockAllocationSource | undefined;
  proposedSource: StockAllocationSource | null;
  evidence: string;
  action:
    | "already_set"
    | "would_update"
    | "updated"
    | "rejected_missing_mapping"
    | "rejected_ambiguous_mapping"
    | "rejected_insufficient_evidence";
}

export interface HistoricalOrderReconcileReport {
  dryRun: boolean;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  updatedItems: number;
  skippedItems: number;
  rejectedItems: number;
  applied: boolean;
  items: HistoricalOrderReconcileItemReport[];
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
      manualReconciliationRequired: 0,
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
        const openingKey = `backfill:${entry.sku}`;
        const openingFind = StockMovement.findOne({ operationKey: openingKey });
        const openingMovement =
          openingFind && typeof (openingFind as any).lean === "function"
            ? await (openingFind as any).lean()
            : await openingFind;

        if (openingMovement) {
          const expectedVariantId = existing.variantId ? String(existing.variantId) : null;
          const movementVariantId = openingMovement.variantId
            ? String(openingMovement.variantId)
            : null;
          const isValidOpening =
            openingMovement.type === "restock" &&
            openingMovement.operationKey === openingKey &&
            String(openingMovement.sku || "").toUpperCase() === entry.sku &&
            String(openingMovement.inventoryId) === String(existing._id) &&
            String(openingMovement.productId) === String(existing.productId) &&
            movementVariantId === expectedVariantId &&
            openingMovement.previousOnHand === 0 &&
            openingMovement.quantity > 0 &&
            openingMovement.newOnHand === openingMovement.quantity &&
            openingMovement.previousReserved === 0 &&
            openingMovement.newReserved === 0;

          if (!isValidOpening) {
            report.manualReconciliationRequired += 1;
            report.mappingErrors.push({
              productId: String(entry.productId),
              sku: entry.sku,
              reason: `Inconsistent or mismatched opening backfill movement "${openingKey}"`,
            });
            report.items.push({
              sku: entry.sku,
              productId: String(entry.productId),
              variantId: entry.variantId ? String(entry.variantId) : undefined,
              beforeInventoryExists: true,
              afterOnHand: existing.onHand,
              action: "manual_reconciliation_required",
            });
            continue;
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

        const totalMovements = await StockMovement.countDocuments({ inventoryId: existing._id });
        if (totalMovements > 0) {
          report.manualReconciliationRequired += 1;
          report.mappingErrors.push({
            productId: String(entry.productId),
            sku: entry.sku,
            reason: `Later StockMovement records (${totalMovements}) exist without verifiable opening movement "${openingKey}"`,
          });
          report.items.push({
            sku: entry.sku,
            productId: String(entry.productId),
            variantId: entry.variantId ? String(entry.variantId) : undefined,
            beforeInventoryExists: true,
            afterOnHand: existing.onHand,
            action: "manual_reconciliation_required",
          });
          continue;
        }

        const activeReservationsCount = await StockReservation.countDocuments({
          inventoryId: existing._id,
          status: "reserved",
        });
        if (existing.reserved > 0 || activeReservationsCount > 0) {
          report.manualReconciliationRequired += 1;
          report.mappingErrors.push({
            productId: String(entry.productId),
            sku: entry.sku,
            reason: `Cannot recover zero-reserved opening movement when reserved=${existing.reserved} or activeReservations=${activeReservationsCount} without ledger history`,
          });
          report.items.push({
            sku: entry.sku,
            productId: String(entry.productId),
            variantId: entry.variantId ? String(entry.variantId) : undefined,
            beforeInventoryExists: true,
            afterOnHand: existing.onHand,
            action: "manual_reconciliation_required",
          });
          continue;
        }

        if (dryRun && existing.onHand > 0) {
          report.items.push({
            sku: entry.sku,
            productId: String(entry.productId),
            variantId: entry.variantId ? String(entry.variantId) : undefined,
            beforeInventoryExists: true,
            afterOnHand: existing.onHand,
            action: "would_recover_opening_movement",
          });
          continue;
        }

        if (!dryRun && existing.onHand > 0) {
          const txOutcome = await inventoryService.runInStrictInventoryTransaction(
            async (session) => {
              // Touch the Inventory document inside the transaction so concurrent adjustStock()
              // or reserveStock() mutations serialize on the same document lock.
              const lockedInv = await Inventory.findOneAndUpdate(
                { _id: existing._id },
                { $set: { updatedAt: new Date() } },
                { new: true, session }
              );
              if (!lockedInv || lockedInv.onHand <= 0) {
                return "skipped" as const;
              }

              const existingOpening = await StockMovement.findOne({
                operationKey: openingKey,
              }).session(session);
              if (existingOpening) {
                return "skipped" as const;
              }

              const movementCount = await StockMovement.countDocuments({
                inventoryId: lockedInv._id,
              }).session(session);
              if (movementCount > 0) {
                return "manual_reconciliation_required" as const;
              }

              const txActiveReservations = await StockReservation.countDocuments({
                inventoryId: lockedInv._id,
                status: "reserved",
              }).session(session);
              if (lockedInv.reserved !== 0 || txActiveReservations > 0) {
                return "manual_reconciliation_required" as const;
              }

              await StockMovement.create(
                [
                  {
                    inventoryId: lockedInv._id,
                    productId: lockedInv.productId,
                    variantId: lockedInv.variantId || null,
                    sku: entry.sku,
                    type: "restock",
                    quantity: lockedInv.onHand,
                    previousOnHand: 0,
                    newOnHand: lockedInv.onHand,
                    previousReserved: 0,
                    newReserved: 0,
                    reason: "Legacy product stock backfill recovery",
                    operationKey: openingKey,
                  },
                ],
                { session }
              );
              return "recovered" as const;
            }
          );

          if (txOutcome === "recovered") {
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
          if (txOutcome === "manual_reconciliation_required") {
            report.manualReconciliationRequired += 1;
            report.mappingErrors.push({
              productId: String(entry.productId),
              sku: entry.sku,
              reason: `Reserved stock, active reservation, or concurrent StockMovement prevents safe opening recovery for "${openingKey}"`,
            });
            report.items.push({
              sku: entry.sku,
              productId: String(entry.productId),
              variantId: entry.variantId ? String(entry.variantId) : undefined,
              beforeInventoryExists: true,
              afterOnHand: existing.onHand,
              action: "manual_reconciliation_required",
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
        const txResult = await inventoryService.runInStrictInventoryTransaction(async (session) => {
          const sessionOpt = { session };

          const racedExisting = await Inventory.findOne({ sku: entry.sku }).session(session);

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
      mappings: HistoricalOrderItemMapping[];
      reason: string;
      actor: string;
      onAfterReservationValidation?: () => Promise<void>;
      onAfterReservationClaim?: () => Promise<void>;
    }
  ): Promise<HistoricalOrderReconcileReport> {
    const dryRun = options.dryRun ?? true;
    const actor = String(options.actor || "").trim();
    const reason = String(options.reason || "").trim();
    if (!actor) {
      throw new BadRequestError("Historical order reconciliation requires a non-empty actor.");
    }
    if (!reason) {
      throw new BadRequestError("Historical order reconciliation requires a non-empty reason.");
    }
    if (!Array.isArray(options.mappings) || options.mappings.length === 0) {
      throw new BadRequestError(
        "Historical order reconciliation requires explicit per-item mappings."
      );
    }

    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery = isObjectId
      ? {
          $or: [
            { _id: new mongoose.Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const nonReconcilableStatuses = new Set([
      "shipped",
      "delivered",
      "cancelled",
      "refund_pending",
      "refunded",
    ]);

    const executeReconciliation = async (
      session?: mongoose.ClientSession
    ): Promise<HistoricalOrderReconcileReport> => {
      const orderFind = Order.findOne(orderQuery);
      const order =
        orderFind && typeof (orderFind as any).session === "function"
          ? await (orderFind as any).session(session || null)
          : await orderFind;
      if (!order) {
        throw new NotFoundError(
          `Order "${orderIdOrNumber}" not found.`,
          undefined,
          ApiOrderCode.ORDER_NOT_FOUND
        );
      }

      if (
        order.stockCommittedAt ||
        order.stockReleasedAt ||
        nonReconcilableStatuses.has(order.status)
      ) {
        throw new ConflictError(
          `Cannot reconcile order "${order.orderNumber}": order is in state "${order.status}" (stockCommittedAt=${Boolean(order.stockCommittedAt)}, stockReleasedAt=${Boolean(order.stockReleasedAt)}) and cannot be safely replayed.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const aggregatedQtyByKey = new Map<string, number>();
      for (const item of order.items) {
        const key = `${String(item.productId)}::${item.variantId ? String(item.variantId) : "none"}`;
        aggregatedQtyByKey.set(
          key,
          (aggregatedQtyByKey.get(key) || 0) + Number(item.quantity || 0)
        );
      }

      const itemReports: HistoricalOrderReconcileItemReport[] = [];
      const updatesByIndex: Array<{ index: number; source: StockAllocationSource }> = [];
      const reservationClaims: Array<{
        reservationId: mongoose.Types.ObjectId;
        inventoryId: mongoose.Types.ObjectId;
        productId: mongoose.Types.ObjectId;
        variantId: mongoose.Types.ObjectId | null;
        sku: string;
        quantity: number;
      }> = [];

      for (let idx = 0; idx < order.items.length; idx++) {
        const item = order.items[idx] as any;
        const itemId = item._id ? String(item._id) : String(idx);
        const itemVariantId = item.variantId ? String(item.variantId) : null;
        const itemSku = String(item.sku || "")
          .toUpperCase()
          .trim();

        if (item.stockAllocationSource) {
          itemReports.push({
            itemId,
            sku: itemSku,
            variantId: itemVariantId,
            quantity: item.quantity,
            existingSource: item.stockAllocationSource,
            proposedSource: item.stockAllocationSource,
            evidence: "Order item already has explicit stockAllocationSource",
            action: "already_set",
          });
          continue;
        }

        const matchingMappings = options.mappings.filter((m) => {
          if (m.itemId) {
            if (m.itemId !== itemId) return false;
            if (m.sku && m.sku.toUpperCase().trim() !== itemSku) return false;
            return true;
          }
          if (!m.sku || m.sku.toUpperCase().trim() !== itemSku) {
            return false;
          }
          if (m.variantId !== undefined) {
            const mapVariant = m.variantId ? String(m.variantId) : null;
            return mapVariant === itemVariantId;
          }
          return true;
        });

        if (matchingMappings.length === 0) {
          itemReports.push({
            itemId,
            sku: itemSku,
            variantId: itemVariantId,
            quantity: item.quantity,
            existingSource: undefined,
            proposedSource: null,
            evidence: "No explicit mapping matched this item",
            action: "rejected_missing_mapping",
          });
          continue;
        }

        if (matchingMappings.length > 1) {
          itemReports.push({
            itemId,
            sku: itemSku,
            variantId: itemVariantId,
            quantity: item.quantity,
            existingSource: undefined,
            proposedSource: null,
            evidence: `Ambiguous: ${matchingMappings.length} mappings matched this item`,
            action: "rejected_ambiguous_mapping",
          });
          continue;
        }

        const proposedSource = matchingMappings[0]!.source;
        if (proposedSource === "inventory") {
          const invQuery = Inventory.findOne({
            productId: item.productId,
            variantId: item.variantId ? item.variantId : null,
          });
          const inv =
            invQuery && typeof (invQuery as any).session === "function"
              ? await (invQuery as any).session(session || null).lean()
              : await invQuery.lean();

          const normalizedSku = (inv?.sku || itemSku).toUpperCase();
          const resQuery = StockReservation.findOne({
            referenceId: order._id.toString(),
            sku: normalizedSku,
          });
          const reservation =
            resQuery && typeof (resQuery as any).session === "function"
              ? await (resQuery as any).session(session || null).lean()
              : await resQuery.lean();

          const aggKey = `${String(item.productId)}::${itemVariantId ?? "none"}`;
          const expectedQty = aggregatedQtyByKey.get(aggKey) ?? item.quantity;

          const hasValidEvidence = Boolean(
            inv &&
            reservation &&
            reservation.status === "reserved" &&
            String(reservation.referenceId) === order._id.toString() &&
            String(reservation.sku || "").toUpperCase() === normalizedSku &&
            String(reservation.inventoryId) === String(inv._id) &&
            String(reservation.productId) === String(item.productId) &&
            (reservation.variantId ? String(reservation.variantId) : null) === itemVariantId &&
            reservation.quantity === expectedQty
          );

          if (!hasValidEvidence) {
            itemReports.push({
              itemId,
              sku: itemSku,
              variantId: itemVariantId,
              quantity: item.quantity,
              existingSource: undefined,
              proposedSource,
              evidence:
                "Insufficient evidence for inventory allocation: missing or mismatched Inventory / active StockReservation",
              action: "rejected_insufficient_evidence",
            });
            continue;
          }

          reservationClaims.push({
            reservationId: reservation!._id,
            inventoryId: inv!._id,
            productId: item.productId,
            variantId: item.variantId ? item.variantId : null,
            sku: normalizedSku,
            quantity: expectedQty,
          });
          updatesByIndex.push({ index: idx, source: proposedSource });
          itemReports.push({
            itemId,
            sku: itemSku,
            variantId: itemVariantId,
            quantity: item.quantity,
            existingSource: undefined,
            proposedSource,
            evidence: `Verified Inventory (${String(inv!._id)}) and active StockReservation (${reservation!.reservationId})`,
            action: dryRun ? "would_update" : "updated",
          });
          continue;
        }

        updatesByIndex.push({ index: idx, source: proposedSource });
        itemReports.push({
          itemId,
          sku: itemSku,
          variantId: itemVariantId,
          quantity: item.quantity,
          existingSource: undefined,
          proposedSource,
          evidence: `Explicit operator mapping to "${proposedSource}" by ${actor}`,
          action: dryRun ? "would_update" : "updated",
        });
      }

      const rejectedItems = itemReports.filter((r) => r.action.startsWith("rejected_")).length;
      const skippedItems = itemReports.filter((r) => r.action === "already_set").length;

      if (!dryRun && rejectedItems > 0) {
        throw new ConflictError(
          `Cannot apply historical reconciliation for order "${order.orderNumber}": ${rejectedItems} item(s) failed validation.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      let applied = false;
      if (!dryRun && updatesByIndex.length > 0) {
        if (options.onAfterReservationValidation) {
          await options.onAfterReservationValidation();
        }

        // Conditionally claim/lock every verified StockReservation inside the same transaction
        // so concurrent releaseReservation() / commitReservation() operations conflict and serialize.
        for (const claim of reservationClaims) {
          const claimedRes = await StockReservation.findOneAndUpdate(
            {
              _id: claim.reservationId,
              referenceId: order._id.toString(),
              sku: claim.sku,
              inventoryId: claim.inventoryId,
              productId: claim.productId,
              variantId: claim.variantId,
              quantity: claim.quantity,
              status: "reserved",
            },
            { $set: { updatedAt: new Date() } },
            { new: true, session }
          );
          if (!claimedRes) {
            throw new ConflictError(
              `Cannot apply historical reconciliation for order "${order.orderNumber}": StockReservation for SKU "${claim.sku}" is no longer active or changed concurrently.`,
              undefined,
              ApiOrderCode.ORDER_STATUS_INVALID
            );
          }
        }

        if (options.onAfterReservationClaim) {
          await options.onAfterReservationClaim();
        }

        const updateFilter: Record<string, any> = {
          _id: order._id,
          status: order.status,
          stockCommittedAt: { $in: [null] },
          stockReleasedAt: { $in: [null] },
        };
        const setPayload: Record<string, StockAllocationSource> = {};
        for (const upd of updatesByIndex) {
          updateFilter[`items.${upd.index}.stockAllocationSource`] = { $in: [null] };
          setPayload[`items.${upd.index}.stockAllocationSource`] = upd.source;
        }

        const updatedDetails = itemReports
          .filter((r) => r.action === "updated")
          .map((r) => `${r.sku}[${r.itemId}]=${r.proposedSource} (${r.evidence})`)
          .join("; ");

        const updatedOrder = await Order.findOneAndUpdate(
          updateFilter,
          {
            $set: setPayload,
            $push: {
              statusHistory: {
                fromStatus: order.status,
                toStatus: order.status,
                changedBy: actor,
                role: "admin",
                reason: `Historical stockAllocationSource reconciled (${updatesByIndex.length} item(s)) by ${actor}: ${reason} | Items: ${updatedDetails}`,
                timestamp: new Date(),
              },
            },
          },
          { new: true, session }
        );

        if (!updatedOrder) {
          throw new ConflictError(
            `Cannot apply historical reconciliation for order "${order.orderNumber}": order or item allocation changed concurrently.`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }

        applied = true;
        logger.info(
          "HISTORICAL_ORDER_STOCK_ALLOCATION_RECONCILED",
          "Explicitly reconciled historical order stockAllocationSource.",
          {
            orderId: order._id.toString(),
            orderNumber: order.orderNumber,
            updatedItems: updatesByIndex.length,
            actor,
            reason,
            items: itemReports.filter((r) => r.action === "updated"),
          }
        );
      }

      return {
        dryRun,
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        orderStatus: order.status,
        updatedItems: updatesByIndex.length,
        skippedItems,
        rejectedItems,
        applied,
        items: itemReports,
      };
    };

    if (dryRun) {
      return executeReconciliation(undefined);
    }

    return inventoryService.runInStrictInventoryTransaction(async (session) => {
      return executeReconciliation(session);
    });
  }
}

export const inventoryReconciliationService = new InventoryReconciliationService();
