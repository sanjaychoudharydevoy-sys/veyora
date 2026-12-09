/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose, { ClientSession } from "mongoose";
import { Inventory, IInventory, computeInventoryStatus } from "../models/inventory.model";
import { StockMovement, IStockMovement } from "../models/stock-movement.model";
import { StockReservation } from "../models/stock-reservation.model";
import { Product } from "../../catalog/models/product.model";
import {
  AdjustStockInput,
  ReserveStockInput,
  ReleaseReservationInput,
  CommitReservationInput,
  RestockReturnInput,
  InventoryQueryInput,
} from "@veyora/validators";
import {
  InventoryItem,
  StockMovement as StockMovementDto,
  InventoryStats,
  StockMovementType,
  ApiInventoryCode,
} from "@veyora/types";
import {
  AppError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  escapeRegex,
  logger,
} from "@veyora/utils";
import { env } from "../../../config/env";

export interface PaginatedInventory {
  items: InventoryItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface PaginatedMovements {
  items: StockMovementDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

function buildStatusPipelineExpr(onHandExpr: any, reservedExpr: any) {
  return {
    $switch: {
      branches: [
        {
          case: { $lte: [{ $subtract: [onHandExpr, reservedExpr] }, 0] },
          then: "out_of_stock",
        },
        {
          case: { $lte: [{ $subtract: [onHandExpr, reservedExpr] }, "$lowStockThreshold"] },
          then: "low_stock",
        },
      ],
      default: "in_stock",
    },
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    ("code" in err ? (err as { code?: number }).code === 11000 : false)
  );
}

function isTransactionUnsupportedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err || "");
  return (
    message.includes("Transaction numbers are only allowed on a replica set") ||
    message.includes("does not support transactions") ||
    (typeof err === "object" &&
      err !== null &&
      "codeName" in err &&
      (err as { codeName?: string }).codeName === "IllegalOperation")
  );
}

export class InventoryService {
  private toInventoryDto(doc: IInventory): InventoryItem {
    const onHand = doc.onHand || 0;
    const reserved = doc.reserved || 0;
    return {
      id: doc._id.toString(),
      productId: doc.productId.toString(),
      productTitle: doc.productTitle,
      variantId: doc.variantId ? doc.variantId.toString() : undefined,
      variantName: doc.variantName,
      sku: doc.sku,
      onHand,
      reserved,
      available: Math.max(0, onHand - reserved),
      lowStockThreshold: doc.lowStockThreshold,
      status: doc.status || computeInventoryStatus(onHand, reserved, doc.lowStockThreshold ?? 5),
      trackQuantity: doc.trackQuantity,
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    };
  }

  private toMovementDto(doc: IStockMovement): StockMovementDto {
    return {
      id: doc._id.toString(),
      inventoryId: doc.inventoryId.toString(),
      productId: doc.productId.toString(),
      variantId: doc.variantId ? doc.variantId.toString() : undefined,
      sku: doc.sku,
      type: doc.type,
      quantity: doc.quantity,
      previousOnHand: doc.previousOnHand,
      newOnHand: doc.newOnHand,
      previousReserved: doc.previousReserved,
      newReserved: doc.newReserved,
      reason: doc.reason,
      referenceId: doc.referenceId,
      operationKey: doc.operationKey,
      note: doc.note,
      userId: doc.userId ? doc.userId.toString() : undefined,
      userName: doc.userName,
      createdAt: doc.createdAt.toISOString(),
    };
  }

  public async runInInventoryTransaction<T>(
    operation: (session?: ClientSession) => Promise<T>,
    externalSession?: ClientSession,
    options?: { requireTransaction?: boolean }
  ): Promise<T> {
    if (externalSession) {
      if (options?.requireTransaction) {
        const inTx =
          typeof externalSession.inTransaction === "function" &&
          externalSession.inTransaction() === true;
        if (!inTx) {
          throw new AppError(
            "External MongoDB session must be inside an active transaction for strict inventory operations.",
            503,
            "INVENTORY_TRANSACTION_UNAVAILABLE"
          );
        }
      }
      return operation(externalSession);
    }

    const requiresTransaction =
      Boolean(options?.requireTransaction) ||
      env.NODE_ENV === "production" ||
      env.NODE_ENV === "staging";
    const isConnected = mongoose.connection.readyState === 1;

    if (!isConnected) {
      if (requiresTransaction) {
        throw new AppError(
          "MongoDB replica-set connection with active transaction support is required.",
          503,
          "INVENTORY_TRANSACTION_UNAVAILABLE"
        );
      }
      return operation(undefined);
    }

    if (typeof mongoose.startSession !== "function") {
      if (requiresTransaction) {
        throw new AppError(
          "MongoDB replica-set sessions are unavailable for transactional operations.",
          503,
          "INVENTORY_TRANSACTION_UNAVAILABLE"
        );
      }
      return operation(undefined);
    }

    const session = await mongoose.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await operation(session);
      });
      return result;
    } catch (err) {
      if (isTransactionUnsupportedError(err)) {
        if (requiresTransaction) {
          logger.error(
            "INVENTORY_TRANSACTION_UNAVAILABLE",
            "Replica-set transactions are required for this operation.",
            { err }
          );
          throw new AppError(
            "MongoDB replica-set transactions are required for this operation.",
            503,
            "INVENTORY_TRANSACTION_UNAVAILABLE"
          );
        }
        return operation(undefined);
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  public async runInStrictInventoryTransaction<T>(
    operation: (session: ClientSession) => Promise<T>,
    externalSession?: ClientSession
  ): Promise<T> {
    return this.runInInventoryTransaction(
      (session) => {
        if (!session) {
          throw new AppError(
            "MongoDB replica-set transaction session is required for apply operations.",
            503,
            "INVENTORY_TRANSACTION_UNAVAILABLE"
          );
        }
        return operation(session);
      },
      externalSession,
      { requireTransaction: true }
    );
  }

  public async syncProductStock(doc: IInventory, session?: ClientSession): Promise<void> {
    const sessionOpt = session ? { session } : {};

    if (doc.variantId) {
      let updatedProduct =
        typeof Product.findOneAndUpdate === "function"
          ? await Product.findOneAndUpdate(
              { _id: doc.productId, "variants._id": doc.variantId },
              { $set: { "variants.$.stock": doc.onHand } },
              { new: true, ...sessionOpt }
            )
          : null;

      if (!updatedProduct && typeof Product.findOneAndUpdate === "function") {
        updatedProduct = await Product.findOneAndUpdate(
          { _id: doc.productId, "variants.sku": doc.sku.toUpperCase() },
          { $set: { "variants.$.stock": doc.onHand } },
          { new: true, ...sessionOpt }
        );
      }

      if (updatedProduct) {
        const totalVariantStock = (updatedProduct.variants || []).reduce(
          (acc: number, v: any) => acc + (v.stock || 0),
          0
        );
        if (typeof Product.updateOne === "function") {
          await Product.updateOne(
            { _id: doc.productId },
            { $set: { stock: totalVariantStock } },
            sessionOpt
          );
        }
        return;
      }
    }

    if (typeof Product.updateOne === "function") {
      await Product.updateOne({ _id: doc.productId }, { $set: { stock: doc.onHand } }, sessionOpt);
      return;
    }

    // Fallback for lightweight unit-test mocks that only stub findById + save
    const product = await Product.findById(doc.productId);
    if (!product) return;
    if (doc.variantId) {
      const variant = product.variants?.find((v) => v.sku.toUpperCase() === doc.sku.toUpperCase());
      if (variant) {
        variant.stock = doc.onHand;
      }
      product.stock = (product.variants || []).reduce((acc, v) => acc + (v.stock || 0), 0);
    } else {
      product.stock = doc.onHand;
    }
    await product.save();
  }

  private async getOrInitializeInventoryFromProduct(
    sku: string,
    session?: ClientSession
  ): Promise<IInventory> {
    const sessionOpt = session ? { session } : {};
    const existingQuery = Inventory.findOne({ sku });
    const existing =
      existingQuery && typeof (existingQuery as any).session === "function"
        ? await (existingQuery as any).session(session || null)
        : await existingQuery;

    if (existing) {
      return existing;
    }

    const productQuery = Product.findOne({
      $or: [{ sku }, { "variants.sku": sku }],
    });
    const product =
      productQuery && typeof (productQuery as any).session === "function"
        ? await (productQuery as any).session(session || null)
        : await productQuery;

    if (!product) {
      throw new NotFoundError(
        `No product or variant found with SKU "${sku}".`,
        undefined,
        ApiInventoryCode.INVENTORY_PRODUCT_NOT_FOUND
      );
    }

    const matchedVariant = product.variants?.find((v: any) => v.sku.toUpperCase() === sku);
    const initialOnHand = Math.max(
      0,
      Number(matchedVariant ? matchedVariant.stock : product.stock) || 0
    );

    try {
      const created = await Inventory.create(
        [
          {
            productId: product._id,
            productTitle: product.title,
            variantId: matchedVariant ? matchedVariant._id : null,
            variantName: matchedVariant ? matchedVariant.name : undefined,
            sku,
            onHand: initialOnHand,
            reserved: 0,
            lowStockThreshold: 5,
            status: computeInventoryStatus(initialOnHand, 0, 5),
            trackQuantity: product.trackQuantity ?? true,
          },
        ],
        sessionOpt
      );
      return Array.isArray(created) ? created[0]! : created;
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const retryQuery = Inventory.findOne({ sku });
        const raced =
          retryQuery && typeof (retryQuery as any).session === "function"
            ? await (retryQuery as any).session(session || null)
            : await retryQuery;
        if (raced) {
          return raced;
        }
      }
      throw err;
    }
  }

  async getInventoryBySkuOrId(skuOrId: string): Promise<InventoryItem> {
    const isObjectId = mongoose.Types.ObjectId.isValid(skuOrId);
    const query = isObjectId
      ? { $or: [{ _id: skuOrId }, { sku: skuOrId.toUpperCase() }] }
      : { sku: skuOrId.toUpperCase() };

    const item = await Inventory.findOne(query);
    if (!item) {
      throw new NotFoundError(
        `Inventory item "${skuOrId}" not found.`,
        undefined,
        ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
      );
    }

    return this.toInventoryDto(item);
  }

  async getInventoryItems(query: InventoryQueryInput): Promise<PaginatedInventory> {
    const filter: Record<string, unknown> = {};

    if (query.status && query.status !== "all") {
      filter["status"] = query.status;
    }

    if (query.lowStockOnly) {
      filter["status"] = { $in: ["low_stock", "out_of_stock"] };
    }

    if (query.search) {
      const safeSearch = escapeRegex(query.search);
      filter["$or"] = [
        { sku: { $regex: safeSearch, $options: "i" } },
        { productTitle: { $regex: safeSearch, $options: "i" } },
      ];
    }

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const sortField = query.sortBy || "updatedAt";
    const sortOrder = query.sortOrder === "asc" ? 1 : -1;

    if (sortField === "available" && typeof Inventory.aggregate === "function") {
      const [docs, total] = await Promise.all([
        Inventory.aggregate([
          { $match: filter },
          {
            $addFields: {
              availableSort: { $max: [0, { $subtract: ["$onHand", "$reserved"] }] },
            },
          },
          { $sort: { availableSort: sortOrder, _id: 1 } },
          { $skip: skip },
          { $limit: limit },
        ]),
        Inventory.countDocuments(filter),
      ]);

      return {
        items: docs.map((d: any) =>
          this.toInventoryDto({
            ...d,
            _id: d._id,
            createdAt:
              d.createdAt instanceof Date ? d.createdAt : new Date(d.createdAt || Date.now()),
            updatedAt:
              d.updatedAt instanceof Date ? d.updatedAt : new Date(d.updatedAt || Date.now()),
          } as IInventory)
        ),
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      };
    }

    const sortOptions: Record<string, 1 | -1> = { [sortField]: sortOrder };
    const [items, total] = await Promise.all([
      Inventory.find(filter).sort(sortOptions).skip(skip).limit(limit),
      Inventory.countDocuments(filter),
    ]);

    return {
      items: items.map((i) => this.toInventoryDto(i)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async adjustStock(
    input: AdjustStockInput,
    user?: { id?: string; email?: string },
    externalSession?: ClientSession
  ): Promise<InventoryItem> {
    const sku = input.sku.toUpperCase().trim();
    if (!Number.isInteger(input.quantity) || input.quantity < 0) {
      throw new BadRequestError(
        "Stock adjustment quantity must be a non-negative integer.",
        undefined,
        ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
      );
    }
    if ((input.type === "increase" || input.type === "decrease") && input.quantity <= 0) {
      throw new BadRequestError(
        `Quantity for stock ${input.type} must be greater than 0.`,
        undefined,
        ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
      );
    }

    const expectedMovementType: StockMovementType =
      input.type === "increase"
        ? "restock"
        : input.type === "decrease"
          ? "adjustment"
          : "correction";
    const operationKey = input.idempotencyKey ? `adjust:${input.idempotencyKey.trim()}` : undefined;

    try {
      return await this.runInInventoryTransaction(async (session) => {
        const sessionOpt = session ? { session } : {};

        if (operationKey) {
          const existingMoveQuery = StockMovement.findOne({ operationKey });
          const existingMove =
            existingMoveQuery && typeof (existingMoveQuery as any).session === "function"
              ? await (existingMoveQuery as any).session(session || null)
              : await existingMoveQuery;

          if (existingMove) {
            const sameSku = existingMove.sku === sku;
            const sameType = existingMove.type === expectedMovementType;
            const sameAmount =
              input.type === "increase"
                ? existingMove.quantity === input.quantity
                : input.type === "decrease"
                  ? existingMove.quantity === -input.quantity
                  : existingMove.newOnHand === input.quantity;

            if (!sameSku || !sameType || !sameAmount) {
              throw new ConflictError(
                "Idempotency key has already been used for a different stock adjustment.",
                undefined,
                ApiInventoryCode.INVENTORY_OPERATION_CONFLICT
              );
            }

            const currentInvQuery = Inventory.findById(existingMove.inventoryId);
            const currentInv =
              currentInvQuery && typeof (currentInvQuery as any).session === "function"
                ? await (currentInvQuery as any).session(session || null)
                : await currentInvQuery;
            if (!currentInv) {
              throw new NotFoundError(
                `Inventory item "${sku}" not found.`,
                undefined,
                ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
              );
            }
            return this.toInventoryDto(currentInv);
          }
        }

        const inventory = await this.getOrInitializeInventoryFromProduct(sku, session);

        let filter: Record<string, any> = { _id: inventory._id };
        let updatePipeline: any[];

        if (input.type === "increase") {
          updatePipeline = [
            {
              $set: {
                onHand: { $add: ["$onHand", input.quantity] },
                status: buildStatusPipelineExpr({ $add: ["$onHand", input.quantity] }, "$reserved"),
              },
            },
          ];
        } else if (input.type === "decrease") {
          filter = {
            _id: inventory._id,
            $expr: { $gte: [{ $subtract: ["$onHand", "$reserved"] }, input.quantity] },
          };
          updatePipeline = [
            {
              $set: {
                onHand: { $subtract: ["$onHand", input.quantity] },
                status: buildStatusPipelineExpr(
                  { $subtract: ["$onHand", input.quantity] },
                  "$reserved"
                ),
              },
            },
          ];
        } else {
          filter = {
            _id: inventory._id,
            reserved: { $lte: input.quantity },
          };
          updatePipeline = [
            {
              $set: {
                onHand: input.quantity,
                status: buildStatusPipelineExpr(input.quantity, "$reserved"),
              },
            },
          ];
        }

        // Return document BEFORE update so previousOnHand & previousReserved are exact even under concurrency
        const preUpdateDoc = await Inventory.findOneAndUpdate(filter, updatePipeline, {
          new: false,
          ...sessionOpt,
        });

        if (!preUpdateDoc) {
          if (input.type === "decrease") {
            throw new ConflictError(
              `Cannot decrease stock for ${sku} by ${input.quantity}. Insufficient available stock.`,
              undefined,
              ApiInventoryCode.INVENTORY_INSUFFICIENT_STOCK
            );
          }
          throw new ConflictError(
            `Correction quantity (${input.quantity}) for ${sku} cannot be lower than currently reserved units.`,
            undefined,
            ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
          );
        }

        const prevOnHand = preUpdateDoc.onHand || 0;
        const prevReserved = preUpdateDoc.reserved || 0;
        const newOnHand =
          input.type === "increase"
            ? prevOnHand + input.quantity
            : input.type === "decrease"
              ? prevOnHand - input.quantity
              : input.quantity;
        const delta = newOnHand - prevOnHand;

        const updatedQuery = Inventory.findById(inventory._id);
        const updatedDoc =
          updatedQuery && typeof (updatedQuery as any).session === "function"
            ? await (updatedQuery as any).session(session || null)
            : await updatedQuery;

        const effectiveDoc = updatedDoc || preUpdateDoc;

        await StockMovement.create(
          [
            {
              inventoryId: inventory._id,
              productId: inventory.productId,
              variantId: inventory.variantId,
              sku: inventory.sku,
              type: expectedMovementType,
              quantity: delta,
              previousOnHand: prevOnHand,
              newOnHand,
              previousReserved: prevReserved,
              newReserved: prevReserved,
              reason: input.reason,
              referenceId: input.referenceId,
              operationKey,
              note: input.note,
              userId: user?.id ? new mongoose.Types.ObjectId(user.id) : null,
              userName: user?.email,
            },
          ],
          sessionOpt
        );

        await this.syncProductStock(effectiveDoc, session);

        return this.toInventoryDto(effectiveDoc);
      }, externalSession);
    } catch (err) {
      if (operationKey && isDuplicateKeyError(err)) {
        const existingMove = await StockMovement.findOne({ operationKey });
        if (existingMove) {
          const sameSku = existingMove.sku === sku;
          const sameType = existingMove.type === expectedMovementType;
          const sameAmount =
            input.type === "increase"
              ? existingMove.quantity === input.quantity
              : input.type === "decrease"
                ? existingMove.quantity === -input.quantity
                : existingMove.newOnHand === input.quantity;
          if (!sameSku || !sameType || !sameAmount) {
            throw new ConflictError(
              "Idempotency key has already been used for a different stock adjustment.",
              undefined,
              ApiInventoryCode.INVENTORY_OPERATION_CONFLICT
            );
          }
          const currentInv = await Inventory.findById(existingMove.inventoryId);
          if (currentInv) {
            return this.toInventoryDto(currentInv);
          }
        }
      }
      throw err;
    }
  }

  async reserveStock(
    input: ReserveStockInput,
    user?: { id?: string; email?: string },
    externalSession?: ClientSession
  ): Promise<InventoryItem> {
    const sku = input.sku.toUpperCase().trim();
    const referenceId = input.referenceId.trim();

    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new BadRequestError(
        "Reservation quantity must be a positive integer.",
        undefined,
        ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
      );
    }

    return this.runInInventoryTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};

      const existingResQuery = StockReservation.findOne({ referenceId, sku });
      const existingRes =
        existingResQuery && typeof (existingResQuery as any).session === "function"
          ? await (existingResQuery as any).session(session || null)
          : await existingResQuery;

      if (existingRes) {
        if (existingRes.quantity !== input.quantity || existingRes.status !== "reserved") {
          throw new ConflictError(
            `Reservation conflict for SKU "${sku}" and reference "${referenceId}".`,
            undefined,
            ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
          );
        }
        const invQuery = Inventory.findById(existingRes.inventoryId);
        const invDoc =
          invQuery && typeof (invQuery as any).session === "function"
            ? await (invQuery as any).session(session || null)
            : await invQuery;
        if (!invDoc) {
          throw new NotFoundError(
            `Inventory item "${sku}" not found.`,
            undefined,
            ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
          );
        }
        return this.toInventoryDto(invDoc);
      }

      const invQuery = Inventory.findOne({ sku });
      const inventory =
        invQuery && typeof (invQuery as any).session === "function"
          ? await (invQuery as any).session(session || null)
          : await invQuery;

      if (!inventory) {
        throw new NotFoundError(
          `Inventory item "${sku}" not found.`,
          undefined,
          ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
        );
      }

      if (inventory.trackQuantity === false) {
        throw new ConflictError(
          `Cannot reserve stock for "${sku}" because quantity tracking is disabled.`,
          undefined,
          ApiInventoryCode.INVENTORY_OPERATION_CONFLICT
        );
      }

      const reserveFilter = {
        _id: inventory._id,
        $expr: { $gte: [{ $subtract: ["$onHand", "$reserved"] }, input.quantity] },
      };

      const updated = await Inventory.findOneAndUpdate(
        reserveFilter,
        [
          {
            $set: {
              reserved: { $add: ["$reserved", input.quantity] },
              status: buildStatusPipelineExpr("$onHand", { $add: ["$reserved", input.quantity] }),
            },
          },
        ],
        { new: true, ...sessionOpt }
      );

      if (!updated) {
        throw new ConflictError(
          `Insufficient available stock for "${sku}" to reserve ${input.quantity} units.`,
          undefined,
          ApiInventoryCode.INVENTORY_INSUFFICIENT_STOCK
        );
      }

      const prevReserved = (updated.reserved || 0) - input.quantity;

      await StockReservation.create(
        [
          {
            inventoryId: inventory._id,
            productId: inventory.productId,
            variantId: inventory.variantId || null,
            sku,
            referenceId,
            quantity: input.quantity,
            status: "reserved",
          },
        ],
        sessionOpt
      );

      await StockMovement.create(
        [
          {
            inventoryId: inventory._id,
            productId: inventory.productId,
            variantId: inventory.variantId,
            sku: inventory.sku,
            type: "reservation",
            quantity: input.quantity,
            previousOnHand: updated.onHand,
            newOnHand: updated.onHand,
            previousReserved: prevReserved,
            newReserved: updated.reserved,
            reason: "Order stock reservation",
            referenceId,
            operationKey: `reserve:${referenceId}:${sku}`,
            userId: user?.id ? new mongoose.Types.ObjectId(user.id) : null,
            userName: user?.email,
          },
        ],
        sessionOpt
      );

      return this.toInventoryDto(updated);
    }, externalSession);
  }

  async releaseReservation(
    input: ReleaseReservationInput,
    user?: { id?: string; email?: string },
    externalSession?: ClientSession
  ): Promise<InventoryItem> {
    const sku = input.sku.toUpperCase().trim();
    const referenceId = input.referenceId.trim();

    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new BadRequestError(
        "Release quantity must be a positive integer.",
        undefined,
        ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
      );
    }

    return this.runInInventoryTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};

      const resQuery = StockReservation.findOne({ referenceId, sku });
      const reservation =
        resQuery && typeof (resQuery as any).session === "function"
          ? await (resQuery as any).session(session || null)
          : await resQuery;

      if (!reservation) {
        throw new NotFoundError(
          `No active reservation found for SKU "${sku}" and reference "${referenceId}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_NOT_FOUND
        );
      }

      if (reservation.quantity !== input.quantity) {
        throw new ConflictError(
          `Release quantity (${input.quantity}) does not match reserved quantity (${reservation.quantity}) for "${sku}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      if (reservation.status === "released") {
        const invQuery = Inventory.findById(reservation.inventoryId);
        const invDoc =
          invQuery && typeof (invQuery as any).session === "function"
            ? await (invQuery as any).session(session || null)
            : await invQuery;
        if (!invDoc) {
          throw new NotFoundError(
            `Inventory item "${sku}" not found.`,
            undefined,
            ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
          );
        }
        return this.toInventoryDto(invDoc);
      }

      if (reservation.status !== "reserved") {
        throw new ConflictError(
          `Cannot release reservation for "${sku}" because it is already "${reservation.status}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      const claimed = await StockReservation.findOneAndUpdate(
        { _id: reservation._id, status: "reserved" },
        { $set: { status: "released", releasedAt: new Date() } },
        { new: true, ...sessionOpt }
      );

      if (!claimed) {
        throw new ConflictError(
          `Reservation for "${sku}" and reference "${referenceId}" transitioned concurrently.`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      const updated = await Inventory.findOneAndUpdate(
        { _id: reservation.inventoryId, reserved: { $gte: reservation.quantity } },
        [
          {
            $set: {
              reserved: { $subtract: ["$reserved", reservation.quantity] },
              status: buildStatusPipelineExpr("$onHand", {
                $subtract: ["$reserved", reservation.quantity],
              }),
            },
          },
        ],
        { new: true, ...sessionOpt }
      );

      if (!updated) {
        throw new ConflictError(
          `Cannot release ${reservation.quantity} reserved units for "${sku}": insufficient reserved balance.`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      await StockMovement.create(
        [
          {
            inventoryId: updated._id,
            productId: updated.productId,
            variantId: updated.variantId,
            sku: updated.sku,
            type: "reservation_release",
            quantity: -reservation.quantity,
            previousOnHand: updated.onHand,
            newOnHand: updated.onHand,
            previousReserved: (updated.reserved || 0) + reservation.quantity,
            newReserved: updated.reserved,
            reason: "Reservation released",
            referenceId,
            operationKey: `release:${referenceId}:${sku}`,
            userId: user?.id ? new mongoose.Types.ObjectId(user.id) : null,
            userName: user?.email,
          },
        ],
        sessionOpt
      );

      return this.toInventoryDto(updated);
    }, externalSession);
  }

  async commitReservation(
    input: CommitReservationInput,
    user?: { id?: string; email?: string },
    externalSession?: ClientSession
  ): Promise<InventoryItem> {
    const sku = input.sku.toUpperCase().trim();
    const referenceId = input.referenceId.trim();

    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new BadRequestError(
        "Commit quantity must be a positive integer.",
        undefined,
        ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID
      );
    }

    return this.runInInventoryTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};

      const resQuery = StockReservation.findOne({ referenceId, sku });
      const reservation =
        resQuery && typeof (resQuery as any).session === "function"
          ? await (resQuery as any).session(session || null)
          : await resQuery;

      if (!reservation) {
        throw new NotFoundError(
          `No active reservation found for SKU "${sku}" and reference "${referenceId}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_NOT_FOUND
        );
      }

      if (reservation.quantity !== input.quantity) {
        throw new ConflictError(
          `Commit quantity (${input.quantity}) does not match reserved quantity (${reservation.quantity}) for "${sku}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      if (reservation.status === "committed") {
        const invQuery = Inventory.findById(reservation.inventoryId);
        const invDoc =
          invQuery && typeof (invQuery as any).session === "function"
            ? await (invQuery as any).session(session || null)
            : await invQuery;
        if (!invDoc) {
          throw new NotFoundError(
            `Inventory item "${sku}" not found.`,
            undefined,
            ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
          );
        }
        return this.toInventoryDto(invDoc);
      }

      if (reservation.status !== "reserved") {
        throw new ConflictError(
          `Cannot commit reservation for "${sku}" because it is already "${reservation.status}".`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      const claimed = await StockReservation.findOneAndUpdate(
        { _id: reservation._id, status: "reserved" },
        { $set: { status: "committed", committedAt: new Date() } },
        { new: true, ...sessionOpt }
      );

      if (!claimed) {
        throw new ConflictError(
          `Reservation for "${sku}" and reference "${referenceId}" transitioned concurrently.`,
          undefined,
          ApiInventoryCode.INVENTORY_RESERVATION_CONFLICT
        );
      }

      const updated = await Inventory.findOneAndUpdate(
        {
          _id: reservation.inventoryId,
          reserved: { $gte: reservation.quantity },
          onHand: { $gte: reservation.quantity },
        },
        [
          {
            $set: {
              onHand: { $subtract: ["$onHand", reservation.quantity] },
              reserved: { $subtract: ["$reserved", reservation.quantity] },
              status: buildStatusPipelineExpr(
                { $subtract: ["$onHand", reservation.quantity] },
                { $subtract: ["$reserved", reservation.quantity] }
              ),
            },
          },
        ],
        { new: true, ...sessionOpt }
      );

      if (!updated) {
        throw new ConflictError(
          `Cannot commit ${reservation.quantity} units for "${sku}": insufficient reserved or on-hand balance.`,
          undefined,
          ApiInventoryCode.INVENTORY_INSUFFICIENT_STOCK
        );
      }

      await StockMovement.create(
        [
          {
            inventoryId: updated._id,
            productId: updated.productId,
            variantId: updated.variantId,
            sku: updated.sku,
            type: "reservation_commit",
            quantity: -reservation.quantity,
            previousOnHand: (updated.onHand || 0) + reservation.quantity,
            newOnHand: updated.onHand,
            previousReserved: (updated.reserved || 0) + reservation.quantity,
            newReserved: updated.reserved,
            reason: "Reservation committed (Order Shipped)",
            referenceId,
            operationKey: `commit:${referenceId}:${sku}`,
            userId: user?.id ? new mongoose.Types.ObjectId(user.id) : null,
            userName: user?.email,
          },
        ],
        sessionOpt
      );

      await this.syncProductStock(updated, session);

      return this.toInventoryDto(updated);
    }, externalSession);
  }

  async restockReturn(
    input: RestockReturnInput,
    user?: { id?: string; email?: string },
    externalSession?: ClientSession
  ): Promise<InventoryItem> {
    const sku = input.sku.toUpperCase().trim();
    const referenceId = input.referenceId.trim();
    const operationKey = input.idempotencyKey
      ? `return:${input.idempotencyKey.trim()}`
      : `return:${referenceId}:${sku}`;

    return this.runInInventoryTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};

      const existingMoveQuery = StockMovement.findOne({ operationKey });
      const existingMove =
        existingMoveQuery && typeof (existingMoveQuery as any).session === "function"
          ? await (existingMoveQuery as any).session(session || null)
          : await existingMoveQuery;

      if (existingMove) {
        if (
          existingMove.sku !== sku ||
          existingMove.type !== "return" ||
          existingMove.quantity !== input.quantity
        ) {
          throw new ConflictError(
            "Return restock operation key has already been used with different parameters.",
            undefined,
            ApiInventoryCode.INVENTORY_OPERATION_CONFLICT
          );
        }
        const invQuery = Inventory.findById(existingMove.inventoryId);
        const invDoc =
          invQuery && typeof (invQuery as any).session === "function"
            ? await (invQuery as any).session(session || null)
            : await invQuery;
        if (!invDoc) {
          throw new NotFoundError(
            `Inventory item "${sku}" not found.`,
            undefined,
            ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
          );
        }
        return this.toInventoryDto(invDoc);
      }

      const invQuery = Inventory.findOne({ sku });
      const inventory =
        invQuery && typeof (invQuery as any).session === "function"
          ? await (invQuery as any).session(session || null)
          : await invQuery;

      if (!inventory) {
        throw new NotFoundError(
          `Inventory item "${sku}" not found.`,
          undefined,
          ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
        );
      }

      const updated = await Inventory.findOneAndUpdate(
        { _id: inventory._id },
        [
          {
            $set: {
              onHand: { $add: ["$onHand", input.quantity] },
              status: buildStatusPipelineExpr({ $add: ["$onHand", input.quantity] }, "$reserved"),
            },
          },
        ],
        { new: true, ...sessionOpt }
      );

      if (!updated) {
        throw new NotFoundError(
          `Inventory item "${sku}" not found.`,
          undefined,
          ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
        );
      }

      await StockMovement.create(
        [
          {
            inventoryId: updated._id,
            productId: updated.productId,
            variantId: updated.variantId,
            sku: updated.sku,
            type: "return",
            quantity: input.quantity,
            previousOnHand: (updated.onHand || 0) - input.quantity,
            newOnHand: updated.onHand,
            previousReserved: updated.reserved,
            newReserved: updated.reserved,
            reason: input.reason || "Inspected customer return",
            referenceId,
            operationKey,
            note: input.note,
            userId: user?.id ? new mongoose.Types.ObjectId(user.id) : null,
            userName: user?.email,
          },
        ],
        sessionOpt
      );

      await this.syncProductStock(updated, session);

      return this.toInventoryDto(updated);
    }, externalSession);
  }

  async updateThreshold(skuOrId: string, lowStockThreshold: number): Promise<InventoryItem> {
    const isObjectId = mongoose.Types.ObjectId.isValid(skuOrId);
    const query = isObjectId
      ? { $or: [{ _id: skuOrId }, { sku: skuOrId.toUpperCase() }] }
      : { sku: skuOrId.toUpperCase() };

    const updated = await Inventory.findOneAndUpdate(
      query,
      [
        {
          $set: {
            lowStockThreshold,
            status: {
              $switch: {
                branches: [
                  {
                    case: { $lte: [{ $subtract: ["$onHand", "$reserved"] }, 0] },
                    then: "out_of_stock",
                  },
                  {
                    case: {
                      $lte: [{ $subtract: ["$onHand", "$reserved"] }, lowStockThreshold],
                    },
                    then: "low_stock",
                  },
                ],
                default: "in_stock",
              },
            },
          },
        },
      ],
      { new: true }
    );

    if (!updated) {
      throw new NotFoundError(
        `Inventory item "${skuOrId}" not found.`,
        undefined,
        ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND
      );
    }

    return this.toInventoryDto(updated);
  }

  async getMovements(skuOrId: string, page = 1, limit = 20): Promise<PaginatedMovements> {
    const isObjectId = mongoose.Types.ObjectId.isValid(skuOrId);
    const filter = isObjectId
      ? { $or: [{ inventoryId: skuOrId }, { sku: skuOrId.toUpperCase() }] }
      : { sku: skuOrId.toUpperCase() };

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;

    const [movements, total] = await Promise.all([
      StockMovement.find(filter).sort({ createdAt: -1 }).skip(skip).limit(safeLimit),
      StockMovement.countDocuments(filter),
    ]);

    return {
      items: movements.map((m) => this.toMovementDto(m)),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit) || 1,
    };
  }

  async getInventoryStats(): Promise<InventoryStats> {
    const [totalTrackedItems, inStockCount, lowStockCount, outOfStockCount, aggregation] =
      await Promise.all([
        Inventory.countDocuments(),
        Inventory.countDocuments({ status: "in_stock" }),
        Inventory.countDocuments({ status: "low_stock" }),
        Inventory.countDocuments({ status: "out_of_stock" }),
        Inventory.aggregate([
          {
            $group: {
              _id: null,
              totalUnitsOnHand: { $sum: "$onHand" },
              totalUnitsReserved: { $sum: "$reserved" },
            },
          },
        ]),
      ]);

    const totals = aggregation[0] || { totalUnitsOnHand: 0, totalUnitsReserved: 0 };

    return {
      totalTrackedItems,
      inStockCount,
      lowStockCount,
      outOfStockCount,
      totalUnitsOnHand: totals.totalUnitsOnHand || 0,
      totalUnitsReserved: totals.totalUnitsReserved || 0,
    };
  }
}

export const inventoryService = new InventoryService();
