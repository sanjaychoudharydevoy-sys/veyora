/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { createApp } from "../app";
import { env } from "../config/env";
import { ApiInventoryCode } from "@veyora/types";

interface MockInventoryDoc {
  _id: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  productTitle: string;
  variantId?: mongoose.Types.ObjectId | null;
  variantName?: string;
  sku: string;
  onHand: number;
  reserved: number;
  lowStockThreshold: number;
  status: "in_stock" | "low_stock" | "out_of_stock";
  trackQuantity: boolean;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<MockInventoryDoc>;
}

interface MockMovementDoc {
  _id: mongoose.Types.ObjectId;
  inventoryId: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  variantId?: mongoose.Types.ObjectId | null;
  sku: string;
  type: string;
  quantity: number;
  previousOnHand: number;
  newOnHand: number;
  previousReserved: number;
  newReserved: number;
  reason: string;
  referenceId?: string;
  operationKey?: string;
  note?: string;
  userId?: mongoose.Types.ObjectId | null;
  userName?: string;
  createdAt: Date;
}

let mockInventory: MockInventoryDoc[] = [];
let mockMovements: any[] = [];
let mockReservations: any[] = [];

function makeInventoryDoc(data: Partial<MockInventoryDoc>): MockInventoryDoc {
  const onHand = data.onHand ?? 0;
  const reserved = data.reserved ?? 0;
  const threshold = data.lowStockThreshold ?? 5;
  const available = Math.max(0, onHand - reserved);
  let status: "in_stock" | "low_stock" | "out_of_stock" = "in_stock";
  if (available <= 0) status = "out_of_stock";
  else if (available <= threshold) status = "low_stock";

  const doc: MockInventoryDoc = {
    _id: data._id || new mongoose.Types.ObjectId(),
    productId: data.productId || new mongoose.Types.ObjectId(),
    productTitle: data.productTitle || "Sample Product",
    variantId: data.variantId || null,
    variantName: data.variantName,
    sku: data.sku || "TEST-SKU-001",
    onHand,
    reserved,
    lowStockThreshold: threshold,
    status,
    trackQuantity: data.trackQuantity ?? true,
    createdAt: data.createdAt || new Date(),
    updatedAt: data.updatedAt || new Date(),
    save: async function () {
      const avail = Math.max(0, this.onHand - this.reserved);
      if (avail <= 0) this.status = "out_of_stock";
      else if (avail <= this.lowStockThreshold) this.status = "low_stock";
      else this.status = "in_stock";
      this.updatedAt = new Date();
      return this;
    },
  };
  return doc;
}

function makeMovementDoc(data: Partial<MockMovementDoc>): MockMovementDoc {
  return {
    _id: data._id || new mongoose.Types.ObjectId(),
    inventoryId: data.inventoryId || new mongoose.Types.ObjectId(),
    productId: data.productId || new mongoose.Types.ObjectId(),
    variantId: data.variantId || null,
    sku: data.sku || "TEST-SKU-001",
    type: data.type || "adjustment",
    quantity: data.quantity ?? 0,
    previousOnHand: data.previousOnHand ?? 0,
    newOnHand: data.newOnHand ?? 0,
    previousReserved: data.previousReserved ?? 0,
    newReserved: data.newReserved ?? 0,
    reason: data.reason || "Manual update",
    referenceId: data.referenceId,
    operationKey: data.operationKey,
    note: data.note,
    userId: data.userId || null,
    userName: data.userName,
    createdAt: data.createdAt || new Date(),
  };
}

function mockQuery<T>(execFn: () => Promise<T> | T) {
  const queryObj: any = {
    populate: vi.fn(() => queryObj),
    sort: vi.fn(() => queryObj),
    skip: vi.fn(() => queryObj),
    limit: vi.fn(() => queryObj),
    then: (resolve: (val: T) => any, reject?: (err: any) => any) => {
      try {
        return Promise.resolve(execFn()).then(resolve, reject);
      } catch (err) {
        if (reject) return Promise.reject(err).catch(reject);
        throw err;
      }
    },
  };
  return queryObj;
}

// Mock Inventory Model
vi.mock("../modules/inventory/models/inventory.model", () => ({
  computeInventoryStatus: (onHand: number, reserved: number, threshold: number) => {
    const avail = Math.max(0, onHand - reserved);
    if (avail <= 0) return "out_of_stock";
    if (avail <= threshold) return "low_stock";
    return "in_stock";
  },
  Inventory: {
    find: vi.fn((filter: any) =>
      mockQuery(() => {
        let items = [...mockInventory];
        if (filter?.status) {
          if (filter.status.$in) {
            items = items.filter((i) => filter.status.$in.includes(i.status));
          } else {
            items = items.filter((i) => i.status === filter.status);
          }
        }
        if (filter?.$or) {
          const search = (filter.$or[0]?.sku?.$regex || "").toLowerCase();
          items = items.filter(
            (i) =>
              i.sku.toLowerCase().includes(search) || i.productTitle.toLowerCase().includes(search)
          );
        }
        return items;
      })
    ),
    findOne: vi.fn((query: any) =>
      mockQuery(() => {
        return (
          mockInventory.find((i) => {
            if (query?.sku && i.sku !== query.sku) return false;
            if (query?._id && i._id.toString() !== query._id.toString()) return false;
            if (query?.$or) {
              const matched = query.$or.some((c: any) => {
                if (c._id && i._id.toString() === c._id.toString()) return true;
                if (c.sku && i.sku === c.sku) return true;
                return false;
              });
              if (!matched) return false;
            }
            return true;
          }) || null
        );
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        return mockInventory.find((i) => i._id.toString() === idStr) || null;
      })
    ),
    create: vi.fn(async (data: any) => {
      const items = Array.isArray(data) ? data : [data];
      const docs = items.map((d) => {
        const doc = makeInventoryDoc(d);
        mockInventory.push(doc);
        return doc;
      });
      return Array.isArray(data) ? docs : docs[0];
    }),
    findOneAndUpdate: vi.fn(async (filter: any, update: any, opts: any = {}) => {
      const item = mockInventory.find((i) => {
        if (filter?._id && i._id.toString() !== filter._id.toString()) return false;
        if (filter?.sku && i.sku !== filter.sku) return false;
        if (filter?.$or) {
          const matched = filter.$or.some((c: any) => {
            if (c._id && i._id.toString() === c._id.toString()) return true;
            if (c.sku && i.sku === c.sku) return true;
            return false;
          });
          if (!matched) return false;
        }
        if (filter?.reserved?.$lte !== undefined && i.reserved > filter.reserved.$lte) return false;
        if (filter?.reserved?.$gte !== undefined && i.reserved < filter.reserved.$gte) return false;
        if (filter?.onHand?.$gte !== undefined && i.onHand < filter.onHand.$gte) return false;
        if (filter?.$expr?.$gte) {
          const needed = filter.$expr.$gte[1];
          if (i.onHand - i.reserved < needed) return false;
        }
        return true;
      });
      if (!item) return null;
      const before = { ...item };

      const evalExpr = (expr: any): number => {
        if (typeof expr === "number") return expr;
        if (expr === "$onHand") return item.onHand;
        if (expr === "$reserved") return item.reserved;
        if (expr?.$add) return evalExpr(expr.$add[0]) + evalExpr(expr.$add[1]);
        if (expr?.$subtract) return evalExpr(expr.$subtract[0]) - evalExpr(expr.$subtract[1]);
        return 0;
      };

      const stages = Array.isArray(update) ? update : [{ $set: update.$set || {} }];
      for (const stage of stages) {
        if (stage.$set) {
          const nextOnHand =
            stage.$set.onHand !== undefined ? evalExpr(stage.$set.onHand) : item.onHand;
          const nextReserved =
            stage.$set.reserved !== undefined ? evalExpr(stage.$set.reserved) : item.reserved;
          const nextThreshold =
            stage.$set.lowStockThreshold !== undefined
              ? stage.$set.lowStockThreshold
              : item.lowStockThreshold;
          item.onHand = nextOnHand;
          item.reserved = nextReserved;
          item.lowStockThreshold = nextThreshold;
          const nextAvailable = Math.max(0, nextOnHand - nextReserved);
          item.status =
            nextAvailable <= 0
              ? "out_of_stock"
              : nextAvailable <= nextThreshold
                ? "low_stock"
                : "in_stock";
          item.updatedAt = new Date();
        }
      }

      return opts?.new === false ? before : item;
    }),
    countDocuments: vi.fn(async (filter: any) => {
      if (filter?.status) {
        if (filter.status.$in) {
          return mockInventory.filter((i) => filter.status.$in.includes(i.status)).length;
        }
        return mockInventory.filter((i) => i.status === filter.status).length;
      }
      return mockInventory.length;
    }),
    aggregate: vi.fn(async (pipeline: any[]) => {
      const hasMatch = pipeline?.find((s) => s.$match);
      if (hasMatch) {
        let items = [...mockInventory];
        const statusFilter = hasMatch.$match.status;
        if (statusFilter?.$in) {
          items = items.filter((i) => statusFilter.$in.includes(i.status));
        }
        return items.sort((a, b) => a.onHand - a.reserved - (b.onHand - b.reserved));
      }
      const totalOnHand = mockInventory.reduce((acc, i) => acc + i.onHand, 0);
      const totalReserved = mockInventory.reduce((acc, i) => acc + i.reserved, 0);
      return [{ totalUnitsOnHand: totalOnHand, totalUnitsReserved: totalReserved }];
    }),
  },
}));

// Mock StockReservation Model
vi.mock("../modules/inventory/models/stock-reservation.model", () => ({
  StockReservation: {
    findOne: vi.fn((filter: any) =>
      mockQuery(
        () =>
          mockReservations.find((r) => {
            if (filter?.referenceId && r.referenceId !== filter.referenceId) return false;
            if (filter?.sku && r.sku !== filter.sku) return false;
            return true;
          }) || null
      )
    ),
    create: vi.fn(async (data: any) => {
      const items = Array.isArray(data) ? data : [data];
      const docs = items.map((d) => {
        const doc = {
          _id: new mongoose.Types.ObjectId(),
          reservationId: `res_${Date.now()}_${Math.random()}`,
          status: "reserved",
          createdAt: new Date(),
          updatedAt: new Date(),
          ...d,
        };
        mockReservations.push(doc);
        return doc;
      });
      return Array.isArray(data) ? docs : docs[0];
    }),
    findOneAndUpdate: vi.fn(async (filter: any, update: any) => {
      const found = mockReservations.find((r) => {
        if (filter?._id && r._id.toString() !== filter._id.toString()) return false;
        if (filter?.status && r.status !== filter.status) return false;
        return true;
      });
      if (!found) return null;
      if (update?.$set) Object.assign(found, update.$set);
      return found;
    }),
  },
}));

// Mock StockMovement Model
vi.mock("../modules/inventory/models/stock-movement.model", () => ({
  StockMovement: {
    findOne: vi.fn((filter: any) =>
      mockQuery(
        () =>
          mockMovements.find((m) =>
            filter?.operationKey ? m.operationKey === filter.operationKey : false
          ) || null
      )
    ),
    find: vi.fn((filter: any) =>
      mockQuery(() => {
        let items = [...mockMovements];
        if (filter?.sku) items = items.filter((m) => m.sku === filter.sku);
        if (filter?.inventoryId)
          items = items.filter((m) => m.inventoryId.toString() === filter.inventoryId.toString());
        return items;
      })
    ),
    countDocuments: vi.fn(async (filter: any) => {
      let items = [...mockMovements];
      if (filter?.sku) items = items.filter((m) => m.sku === filter.sku);
      if (filter?.inventoryId)
        items = items.filter((m) => m.inventoryId.toString() === filter.inventoryId.toString());
      return items.length;
    }),
    create: vi.fn(async (data: any) => {
      const items = Array.isArray(data) ? data : [data];
      const docs = items.map((d) => {
        const doc = makeMovementDoc(d);
        mockMovements.push(doc);
        return doc;
      });
      return Array.isArray(data) ? docs : docs[0];
    }),
  },
}));

// Mock Product Model for sync
vi.mock("../modules/catalog/models/product.model", () => ({
  Product: {
    findById: vi.fn(async () => ({
      _id: new mongoose.Types.ObjectId(),
      stock: 10,
      variants: [],
      save: async () => {},
    })),
    findOne: vi.fn(async () => ({
      _id: new mongoose.Types.ObjectId(),
      title: "Sample Headset",
      trackQuantity: true,
      variants: [],
    })),
  },
}));

// Mock Session model for Auth
const mockSessionId = new mongoose.Types.ObjectId();
const mockInventoryTokenUsers = new Map<string, { role: string; permissions: string[] }>();

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn(async (id: any) => {
      const entry = mockInventoryTokenUsers.get(id?.toString());
      return {
        _id: id,
        email: "inventory-test@veyora.test",
        role: entry?.role || "admin",
        permissions: entry?.permissions || ["*"],
        isActive: true,
      };
    }),
  },
}));

vi.mock("../modules/auth/models/session.model", () => ({
  Session: {
    findById: vi.fn(async (id: any) => {
      if (id?.toString() === mockSessionId.toString()) {
        return {
          _id: mockSessionId,
          isRevoked: false,
          expiresAt: new Date(Date.now() + 86400000),
        };
      }
      return null;
    }),
  },
}));

function createTestToken(role: "customer" | "admin" | "superadmin" = "admin"): string {
  const sub = new mongoose.Types.ObjectId().toString();
  mockInventoryTokenUsers.set(sub, {
    role,
    permissions: role === "customer" ? [] : ["inventory:read", "inventory:write"],
  });
  return jwt.sign(
    {
      sub,
      email: `${role}@veyora.test`,
      role,
      permissions: role === "superadmin" ? ["*"] : role === "admin" ? ["inventory:manage"] : [],
      sessionId: mockSessionId.toString(),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: "1h" }
  );
}

describe("Inventory Module Integration Tests", () => {
  const app = createApp();
  let adminToken: string;
  let customerToken: string;

  beforeEach(() => {
    mockInventory = [];
    mockMovements = [];
    mockReservations = [];

    adminToken = createTestToken("admin");
    customerToken = createTestToken("customer");

    const item1 = makeInventoryDoc({
      sku: "KEYBOARD-RGB-01",
      productTitle: "Mechanical Gaming Keyboard",
      onHand: 20,
      reserved: 2,
      lowStockThreshold: 5,
    });

    const item2 = makeInventoryDoc({
      sku: "MOUSE-WIRELESS-01",
      productTitle: "Wireless Gaming Mouse",
      onHand: 4,
      reserved: 1,
      lowStockThreshold: 5,
    });

    const item3 = makeInventoryDoc({
      sku: "MOUSEPAD-XL-01",
      productTitle: "Desk Mousepad XL",
      onHand: 0,
      reserved: 0,
      lowStockThreshold: 5,
    });

    mockInventory.push(item1, item2, item3);
    mockReservations.push(
      {
        _id: new mongoose.Types.ObjectId(),
        reservationId: "res_seed_1",
        inventoryId: item1._id,
        productId: item1.productId,
        variantId: null,
        sku: "KEYBOARD-RGB-01",
        referenceId: "EXPIRED-CART-01",
        quantity: 2,
        status: "reserved",
      },
      {
        _id: new mongoose.Types.ObjectId(),
        reservationId: "res_seed_2",
        inventoryId: item1._id,
        productId: item1.productId,
        variantId: null,
        sku: "KEYBOARD-RGB-01",
        referenceId: "PAID-ORDER-8820",
        quantity: 2,
        status: "reserved",
      }
    );
  });

  // 1. Authorization & Security
  describe("Security & Access Control", () => {
    it("should reject unauthenticated requests to inventory endpoints with 401", async () => {
      const res = await request(app).get("/api/v1/admin/inventory");
      expect(res.status).toBe(401);
    });

    it("should reject requests from customer accounts with 403 Forbidden", async () => {
      const res = await request(app)
        .get("/api/v1/admin/inventory")
        .set("Authorization", `Bearer ${customerToken}`);
      expect(res.status).toBe(403);
    });

    it("should allow administrators to access inventory endpoints", async () => {
      const res = await request(app)
        .get("/api/v1/admin/inventory")
        .set("Authorization", `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_ITEMS_FETCHED);
      expect(res.body.data.length).toBe(3);
      expect(res.body.meta.total).toBe(3);
      expect(res.body.meta.requestId).toBeDefined();
    });
  });

  // 2. Stock Adjustments (Increase, Decrease, Correction)
  describe("Stock Adjustments & Movements", () => {
    it("should increase stock (restock) and record movement audit log", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 15,
          reason: "Purchase order delivery PO-1029",
          note: "Warehouse rack B-12",
          idempotencyKey: "adj_inc_test_001",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_ADJUSTED);
      expect(res.body.data.onHand).toBe(35);
      expect(res.body.data.available).toBe(33); // 35 onHand - 2 reserved

      // Check movement history
      expect(mockMovements.length).toBe(1);
      expect(mockMovements[0].type).toBe("restock");
      expect(mockMovements[0].quantity).toBe(15);
      expect(mockMovements[0].previousOnHand).toBe(20);
      expect(mockMovements[0].newOnHand).toBe(35);
      expect(mockMovements[0].reason).toContain("PO-1029");
    });

    it("should decrease stock and record adjustment audit log", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "decrease",
          quantity: 5,
          reason: "Damaged in transit",
          idempotencyKey: "adj_dec_test_001",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.onHand).toBe(15);
      expect(res.body.data.available).toBe(13); // 15 - 2
    });

    it("should prevent negative stock when decreasing by more than available quantity", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "decrease",
          quantity: 100, // onHand is 20, reserved is 2 -> available is 18
          reason: "Bulk writeoff",
          idempotencyKey: "adj_dec_over_001",
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_INSUFFICIENT_STOCK);
      expect(res.body.error.message).toContain("Cannot decrease stock");
    });

    it("should perform physical stock correction to reconcile counts", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "correction",
          quantity: 25,
          reason: "Quarterly stock audit count",
          idempotencyKey: "adj_corr_test_001",
        });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_ADJUSTED);
      expect(res.body.data.onHand).toBe(25);
      expect(mockMovements[0].type).toBe("correction");
      expect(mockMovements[0].quantity).toBe(5); // 25 - 20
    });

    it("should reject correction lower than currently reserved units", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "correction",
          quantity: 1, // reserved is 2
          reason: "Invalid recount",
          idempotencyKey: "adj_corr_inv_001",
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID);
      expect(res.body.error.message).toContain("cannot be lower than currently reserved");
    });

    it("should reject missing idempotencyKey with 400, conflicting header/body keys with 409, and replay identically", async () => {
      const missingRes = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 2,
          reason: "Missing key",
        });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.code).toBe(ApiInventoryCode.INVENTORY_ADJUSTMENT_INVALID);

      const mismatchRes = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "adj_header_001")
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 2,
          reason: "Header body conflict",
          idempotencyKey: "adj_body_002",
        });
      expect(mismatchRes.status).toBe(409);
      expect(mismatchRes.body.code).toBe(ApiInventoryCode.INVENTORY_OPERATION_CONFLICT);

      const firstRes = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "adj_replay_stable_001")
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 3,
          reason: "Replay test",
        });
      expect(firstRes.status).toBe(200);
      expect(firstRes.body.data.onHand).toBe(23);

      const replayRes = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "adj_replay_stable_001")
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 3,
          reason: "Replay test",
        });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.data.onHand).toBe(23);
      expect(mockMovements.length).toBe(1);

      const conflictReplay = await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "adj_replay_stable_001")
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 5,
          reason: "Conflicting replay",
        });
      expect(conflictReplay.status).toBe(409);
      expect(conflictReplay.body.code).toBe(ApiInventoryCode.INVENTORY_OPERATION_CONFLICT);
    });
  });

  // 3. Stock Reservations
  describe("Stock Reservation Foundation", () => {
    it("should reserve stock units and reduce available stock", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/reserve")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          quantity: 5,
          referenceId: "CART-SESSION-4881",
        });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_RESERVED);
      expect(res.body.data.reserved).toBe(7); // 2 + 5
      expect(res.body.data.available).toBe(13); // 20 - 7
      expect(mockMovements[0].type).toBe("reservation");
    });

    it("should reject reservation when requested quantity exceeds available stock", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/reserve")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "MOUSE-WIRELESS-01",
          quantity: 10, // available is 3 (4 onHand - 1 reserved)
          referenceId: "ORDER-OVERFLOW",
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_INSUFFICIENT_STOCK);
      expect(res.body.error.message).toContain("Insufficient available stock");
    });

    it("should release reserved stock back into available pool", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/release")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          quantity: 2,
          referenceId: "EXPIRED-CART-01",
        });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_RELEASED);
      expect(res.body.data.reserved).toBe(0); // 2 - 2
      expect(res.body.data.available).toBe(20);
      expect(mockMovements[0].type).toBe("reservation_release");
    });

    it("should commit reservation deducting both on-hand and reserved units", async () => {
      const res = await request(app)
        .post("/api/v1/admin/inventory/commit")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          quantity: 2,
          referenceId: "PAID-ORDER-8820",
        });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_COMMITTED);
      expect(res.body.data.onHand).toBe(18); // 20 - 2
      expect(res.body.data.reserved).toBe(0); // 2 - 2
      expect(res.body.data.available).toBe(18);
      expect(mockMovements[0].type).toBe("reservation_commit");
    });
  });

  // 4. Low Stock View, Thresholds & Stats
  describe("Low Stock & Inventory Metrics", () => {
    it("should accurately return inventory summary stats", async () => {
      const res = await request(app)
        .get("/api/v1/admin/inventory/stats")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_STATS_FETCHED);
      expect(res.body.data.totalTrackedItems).toBe(3);
      expect(res.body.data.totalUnitsOnHand).toBe(24); // 20 + 4 + 0
      expect(res.body.data.totalUnitsReserved).toBe(3); // 2 + 1 + 0
    });

    it("should filter low stock and out of stock items", async () => {
      const res = await request(app)
        .get("/api/v1/admin/inventory/low-stock")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_LOW_STOCK_FETCHED);
      expect(res.body.data.length).toBe(2); // MOUSE-WIRELESS-01 (available 3 <= 5) and MOUSEPAD-XL-01 (available 0)
    });

    it("should update low stock threshold and recalibrate status", async () => {
      const res = await request(app)
        .patch("/api/v1/admin/inventory/KEYBOARD-RGB-01/threshold")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ lowStockThreshold: 25 }); // onHand is 20, so now low_stock!

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_THRESHOLD_UPDATED);
      expect(res.body.data.lowStockThreshold).toBe(25);
      expect(res.body.data.status).toBe("low_stock");
    });

    it("should retrieve chronological stock movement ledger", async () => {
      // First make an adjustment
      await request(app)
        .post("/api/v1/admin/inventory/adjust")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          sku: "KEYBOARD-RGB-01",
          type: "increase",
          quantity: 10,
          reason: "Shipment A",
          idempotencyKey: "adj_ledger_001",
        });

      const res = await request(app)
        .get("/api/v1/admin/inventory/KEYBOARD-RGB-01/movements")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_MOVEMENTS_FETCHED);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].reason).toBe("Shipment A");
      expect(res.body.data[0].sku).toBe("KEYBOARD-RGB-01");
    });

    it("should return 404 with INVENTORY_ITEM_NOT_FOUND when querying non-existent SKU", async () => {
      const res = await request(app)
        .get("/api/v1/admin/inventory/NON-EXISTENT-SKU")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiInventoryCode.INVENTORY_ITEM_NOT_FOUND);
      expect(res.body.success).toBe(false);
    });
  });
});
