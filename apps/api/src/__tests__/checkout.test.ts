/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { createApp } from "../app";
import { env } from "../config/env";
import { createSignedGuestToken } from "../modules/auth/services/guest-session.service";

const mockUserASessionId = new mongoose.Types.ObjectId();
const mockUserBSessionId = new mongoose.Types.ObjectId();

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn(async (id: any) => ({
      _id: id,
      email: "checkout-test@veyora.test",
      role: "customer",
      permissions: [],
      isActive: true,
    })),
  },
}));

vi.mock("../modules/auth/models/session.model", () => ({
  Session: {
    findById: vi.fn((id: any) => {
      const idStr = id?.toString ? id.toString() : String(id);
      if (idStr === mockUserASessionId.toString() || idStr === mockUserBSessionId.toString()) {
        return Promise.resolve({
          _id: new mongoose.Types.ObjectId(idStr),
          isRevoked: false,
          expiresAt: new Date(Date.now() + 1000 * 60 * 60),
        });
      }
      return Promise.resolve(null);
    }),
  },
}));

// In-memory data store for tests
let mockProducts: any[] = [];
let mockCarts: any[] = [];
let mockInventory: any[] = [];
let mockAddresses: any[] = [];
let mockOrders: any[] = [];
let mockStockMovements: any[] = [];

function mockQuery<T>(execFn: () => Promise<T> | T) {
  const queryObj: any = {
    populate: vi.fn(() => queryObj),
    sort: vi.fn(() => queryObj),
    skip: vi.fn(() => queryObj),
    limit: vi.fn(() => queryObj),
    session: vi.fn(() => queryObj),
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

// Mock Product
vi.mock("../modules/catalog/models/product.model", () => ({
  Product: {
    find: vi.fn((filter: any) =>
      mockQuery(() => {
        let items = [...mockProducts];
        if (filter?._id?.$in) {
          const ids = filter._id.$in.map((id: any) => id.toString());
          items = items.filter((p) => ids.includes(p._id.toString()));
        }
        return items;
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        return mockProducts.find((p) => p._id.toString() === idStr) || null;
      })
    ),
  },
}));

// Mock Inventory
vi.mock("../modules/inventory/models/inventory.model", () => ({
  Inventory: {
    find: vi.fn((filter: any) =>
      mockQuery(() => {
        let items = [...mockInventory];
        if (filter?.productId?.$in) {
          const ids = filter.productId.$in.map((id: any) => id.toString());
          items = items.filter((inv) => ids.includes(inv.productId.toString()));
        }
        return items;
      })
    ),
    findOne: vi.fn((filter: any) =>
      mockQuery(() => {
        return (
          mockInventory.find((inv) => {
            if (filter?.productId && inv.productId.toString() !== filter.productId.toString()) {
              return false;
            }
            if (filter?.variantId !== undefined) {
              const vId = filter.variantId ? filter.variantId.toString() : null;
              const invVId = inv.variantId ? inv.variantId.toString() : null;
              if (vId !== invVId) return false;
            }
            return true;
          }) || null
        );
      })
    ),
    findOneAndUpdate: vi.fn(async (filter: any, update: any) => {
      const inv = mockInventory.find((item) => {
        if (filter?._id && item._id.toString() !== filter._id.toString()) return false;
        if (filter?.productId && item.productId.toString() !== filter.productId.toString()) {
          return false;
        }
        if (filter?.variantId !== undefined) {
          const vId = filter.variantId ? filter.variantId.toString() : null;
          const invVId = item.variantId ? item.variantId.toString() : null;
          if (vId !== invVId) return false;
        }
        if (filter?.$expr?.$gte) {
          const requested = filter.$expr.$gte[1];
          if (item.onHand - item.reserved < requested) return false;
        }
        if (filter?.reserved?.$gte !== undefined && item.reserved < filter.reserved.$gte) {
          return false;
        }
        return true;
      });
      if (!inv) return null;
      if (update?.$inc?.reserved !== undefined) {
        inv.reserved += update.$inc.reserved;
      }
      return inv;
    }),
  },
}));

// Mock StockMovement
vi.mock("../modules/inventory/models/stock-movement.model", () => {
  const MockStockMovement: any = function (data: any) {
    const doc = { ...data, _id: new mongoose.Types.ObjectId(), createdAt: new Date() };
    return {
      ...doc,
      save: async () => {
        mockStockMovements.push(doc);
        return doc;
      },
    };
  };

  MockStockMovement.create = vi.fn(async (data: any) => {
    if (Array.isArray(data)) {
      const docs = data.map((d) => ({
        ...d,
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
      }));
      mockStockMovements.push(...docs);
      return docs;
    }
    const doc = { ...data, _id: new mongoose.Types.ObjectId(), createdAt: new Date() };
    mockStockMovements.push(doc);
    return doc;
  });

  return {
    StockMovement: MockStockMovement,
  };
});

// Mock Cart
vi.mock("../modules/cart/models/cart.model", () => {
  const MockCartModel: any = function (data: any) {
    const doc: any = {
      _id: data._id || new mongoose.Types.ObjectId(),
      userId: data.userId || null,
      guestId: data.guestId || null,
      items: data.items || [],
      couponCode: data.couponCode || null,
      discountPercent: data.discountPercent || 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        const idx = mockCarts.findIndex((c) => c._id.toString() === doc._id.toString());
        doc.updatedAt = new Date();
        if (idx > -1) {
          mockCarts[idx] = doc;
        } else {
          mockCarts.push(doc);
        }
        return doc;
      },
    };
    return doc;
  };

  MockCartModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return (
        mockCarts.find((c) => {
          if (filter?.userId && c.userId && c.userId.toString() === filter.userId.toString()) {
            return true;
          }
          if (filter?.guestId && c.guestId === filter.guestId) {
            return true;
          }
          return false;
        }) || null
      );
    })
  );

  return {
    Cart: MockCartModel,
  };
});

// Mock Address
vi.mock("../modules/checkout/models/address.model", () => {
  const MockAddressModel: any = function (data: any) {
    const doc: any = {
      ...data,
      _id: data._id || new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        const idx = mockAddresses.findIndex((a) => a._id.toString() === doc._id.toString());
        doc.updatedAt = new Date();
        if (idx > -1) {
          mockAddresses[idx] = doc;
        } else {
          mockAddresses.push(doc);
        }
        return doc;
      },
    };
    return doc;
  };

  MockAddressModel.find = vi.fn((filter: any) =>
    mockQuery(() => {
      return mockAddresses.filter((a) => {
        if (filter?.userId && (!a.userId || a.userId.toString() !== filter.userId.toString()))
          return false;
        if (filter?.guestId && a.guestId !== filter.guestId) return false;
        return true;
      });
    })
  );

  MockAddressModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return (
        mockAddresses.find((a) => {
          if (filter?._id && a._id.toString() !== filter._id.toString()) return false;
          if (filter?.userId && (!a.userId || a.userId.toString() !== filter.userId.toString()))
            return false;
          if (filter?.guestId && a.guestId !== filter.guestId) return false;
          return true;
        }) || null
      );
    })
  );

  MockAddressModel.findById = vi.fn((id: any) =>
    mockQuery(() => {
      const idStr = id?.toString ? id.toString() : String(id);
      return mockAddresses.find((a) => a._id.toString() === idStr) || null;
    })
  );

  MockAddressModel.deleteOne = vi.fn(async (filter: any) => {
    const idStr = filter?._id?.toString ? filter._id.toString() : String(filter?._id);
    const idx = mockAddresses.findIndex((a) => a._id.toString() === idStr);
    if (idx > -1) {
      mockAddresses.splice(idx, 1);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  });

  MockAddressModel.updateMany = vi.fn(async (filter: any, update: any) => {
    let count = 0;
    mockAddresses.forEach((a) => {
      let match = true;
      if (filter?.userId && (!a.userId || a.userId.toString() !== filter.userId.toString()))
        match = false;
      if (filter?.guestId && a.guestId !== filter.guestId) match = false;
      if (match && update?.$set) {
        Object.assign(a, update.$set);
        count++;
      }
    });
    return { modifiedCount: count };
  });

  MockAddressModel.countDocuments = vi.fn(async (filter: any) => {
    return mockAddresses.filter((a) => {
      if (filter?.userId && (!a.userId || a.userId.toString() !== filter.userId.toString()))
        return false;
      if (filter?.guestId && a.guestId !== filter.guestId) return false;
      return true;
    }).length;
  });

  return {
    Address: MockAddressModel,
  };
});

// Mock Order
vi.mock("../modules/checkout/models/order.model", () => {
  const MockOrderModel: any = function (data: any) {
    const doc: any = {
      ...data,
      _id: data._id || new mongoose.Types.ObjectId(),
      status: data.status || "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        const idx = mockOrders.findIndex((o) => o._id.toString() === doc._id.toString());
        doc.updatedAt = new Date();
        if (idx > -1) {
          mockOrders[idx] = doc;
        } else {
          mockOrders.push(doc);
        }
        return doc;
      },
    };
    return doc;
  };

  MockOrderModel.find = vi.fn((filter: any) =>
    mockQuery(() => {
      return mockOrders.filter((o) => {
        if (filter?.userId && (!o.userId || o.userId.toString() !== filter.userId.toString()))
          return false;
        if (filter?.guestId && o.guestId !== filter.guestId) return false;
        return true;
      });
    })
  );

  MockOrderModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return (
        mockOrders.find((o) => {
          if (filter?.idempotencyKey && o.idempotencyKey === filter.idempotencyKey) return true;
          if (filter?._id && o._id.toString() === filter._id.toString()) return true;
          if (filter?.orderNumber && o.orderNumber === filter.orderNumber) return true;
          if (filter?.$or && Array.isArray(filter.$or)) {
            return filter.$or.some((sub: any) => {
              if (sub?._id && o._id.toString() === sub._id.toString()) return true;
              if (sub?.orderNumber && o.orderNumber === sub.orderNumber) return true;
              return false;
            });
          }
          return false;
        }) || null
      );
    })
  );

  MockOrderModel.findById = vi.fn((id: any) =>
    mockQuery(() => {
      const idStr = id?.toString ? id.toString() : String(id);
      return mockOrders.find((o) => o._id.toString() === idStr) || null;
    })
  );

  return {
    Order: MockOrderModel,
  };
});

describe("Phase I — Checkout & Address System Integration Tests", () => {
  let app: any;
  const { guestId: checkoutGuestId, signedToken: checkoutGuestToken } = createSignedGuestToken(
    "22222222-2222-4222-8222-222222222222"
  );
  const guestHeader = { "x-guest-id": checkoutGuestToken };

  let testProduct: any;
  let testInventory: any;

  beforeEach(() => {
    app = createApp();
    mockProducts = [];
    mockCarts = [];
    mockInventory = [];
    mockAddresses = [];
    mockOrders = [];
    mockStockMovements = [];

    // Seed Luxury Kurti
    testProduct = {
      _id: new mongoose.Types.ObjectId(),
      title: "Royal Banarasi Brocade Kurti",
      slug: "royal-banarasi-brocade-kurti",
      sku: "VYR-BAN-001",
      price: 200,
      stock: 10,
      trackQuantity: true,
      status: "active",
      variants: [],
      images: [{ url: "https://example.com/kurti.jpg" }],
    };
    mockProducts.push(testProduct);

    // Seed Inventory for testProduct
    testInventory = {
      _id: new mongoose.Types.ObjectId(),
      productId: testProduct._id,
      variantId: null,
      sku: "VYR-BAN-001",
      onHand: 10,
      reserved: 0,
      save: async function () {
        return this;
      },
    };
    mockInventory.push(testInventory);

    // Seed guest cart with 1 kurti ($200)
    mockCarts.push({
      _id: new mongoose.Types.ObjectId(),
      guestId: checkoutGuestId,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          productId: testProduct._id,
          variantId: null,
          sku: "VYR-BAN-001",
          quantity: 1,
        },
      ],
      discountPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        return this;
      },
    });
  });

  describe("1. Address Management API", () => {
    it("should allow guest to create a delivery address with canonical envelope", async () => {
      const res = await request(app).post("/api/v1/addresses").set(guestHeader).send({
        firstName: "Ananya",
        lastName: "Roy",
        street: "74 Park Street, Flat 4B",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        phone: "+91 98300 12345",
        isDefault: true,
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CUSTOMER_ADDRESS_CREATED");
      expect(res.body.message).toBe("Address created successfully.");
      expect(res.body.meta.requestId).toBeDefined();
      expect(res.body.data.firstName).toBe("Ananya");
      expect(res.body.data.city).toBe("Kolkata");
      expect(res.body.data.isDefault).toBe(true);
      expect(mockAddresses.length).toBe(1);
    });

    it("should reject address creation if required fields are missing", async () => {
      const res = await request(app).post("/api/v1/addresses").set(guestHeader).send({
        firstName: "Ananya",
        // missing street, city, state, postalCode
      });

      expect(res.status).toBe(422);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should list addresses for guest session with canonical envelope", async () => {
      mockAddresses.push({
        _id: new mongoose.Types.ObjectId(),
        guestId: checkoutGuestId,
        firstName: "Ananya",
        lastName: "Roy",
        street: "74 Park Street",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        isDefault: true,
      });

      const res = await request(app).get("/api/v1/addresses").set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CUSTOMER_ADDRESSES_FETCHED");
      expect(res.body.message).toBe("Addresses retrieved successfully.");
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(1);
    });

    it("should update an existing address with canonical envelope", async () => {
      const addrId = new mongoose.Types.ObjectId();
      const addrDoc = {
        _id: addrId,
        guestId: checkoutGuestId,
        firstName: "Ananya",
        lastName: "Roy",
        street: "Old Street",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        isDefault: true,
        save: async function () {
          return this;
        },
      };
      mockAddresses.push(addrDoc);

      const res = await request(app)
        .put(`/api/v1/addresses/${addrId.toString()}`)
        .set(guestHeader)
        .send({
          street: "New Alipore 5th Block",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CUSTOMER_ADDRESS_UPDATED");
      expect(res.body.message).toBe("Address updated successfully.");
      expect(res.body.data.street).toBe("New Alipore 5th Block");
    });

    it("should set an address as default with CUSTOMER_DEFAULT_ADDRESS_UPDATED", async () => {
      const addrId = new mongoose.Types.ObjectId();
      const addrDoc = {
        _id: addrId,
        guestId: checkoutGuestId,
        firstName: "Ananya",
        lastName: "Roy",
        street: "Park Street",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        isDefault: false,
        save: async function () {
          return this;
        },
      };
      mockAddresses.push(addrDoc);

      const res = await request(app)
        .patch(`/api/v1/addresses/${addrId.toString()}/default`)
        .set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CUSTOMER_DEFAULT_ADDRESS_UPDATED");
      expect(res.body.message).toBe("Default address set successfully.");
    });

    it("should reject updating a non-existent address with 404 CUSTOMER_ADDRESS_NOT_FOUND", async () => {
      const nonExistentId = new mongoose.Types.ObjectId().toString();
      const res = await request(app)
        .put(`/api/v1/addresses/${nonExistentId}`)
        .set(guestHeader)
        .send({ street: "Non-existent street" });

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("CUSTOMER_ADDRESS_NOT_FOUND");
    });

    it("should reject unauthorized address modification with 400 CUSTOMER_ADDRESS_UNAUTHORIZED", async () => {
      const addrId = new mongoose.Types.ObjectId();
      const addrDoc = {
        _id: addrId,
        guestId: "different-guest-id",
        firstName: "Other",
        lastName: "Patron",
        street: "Private Lane",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "India",
        isDefault: false,
        save: async function () {
          return this;
        },
      };
      mockAddresses.push(addrDoc);

      const res = await request(app)
        .put(`/api/v1/addresses/${addrId.toString()}`)
        .set(guestHeader) // atelier-patron-guest-888 != different-guest-id
        .send({ street: "Tampered Street" });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
    });

    it("should delete an address with canonical envelope", async () => {
      const addrId = new mongoose.Types.ObjectId();
      const addrDoc = {
        _id: addrId,
        guestId: checkoutGuestId,
        firstName: "Ananya",
        lastName: "Roy",
        street: "Park Street",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        isDefault: true,
        save: async function () {
          return this;
        },
      };
      mockAddresses.push(addrDoc);

      const res = await request(app)
        .delete(`/api/v1/addresses/${addrId.toString()}`)
        .set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CUSTOMER_ADDRESS_DELETED");
      expect(res.body.message).toBe("Address deleted successfully.");
      expect(mockAddresses.length).toBe(0);
    });

    describe("P0 Address Ownership & Guest IDOR Protection", () => {
      const userAId = new mongoose.Types.ObjectId();
      const userBId = new mongoose.Types.ObjectId();
      const makeToken = (userId: mongoose.Types.ObjectId, sessionId: mongoose.Types.ObjectId) =>
        jwt.sign(
          {
            sub: userId.toString(),
            email: `${userId.toString()}@veyora.test`,
            role: "customer",
            permissions: [],
            sessionId: sessionId.toString(),
          },
          env.JWT_ACCESS_SECRET
        );

      const makeAddr = (overrides: Record<string, any>) => ({
        _id: new mongoose.Types.ObjectId(),
        userId: null,
        guestId: null,
        firstName: "Aarav",
        lastName: "Sharma",
        street: "100 Heritage Lane",
        city: "Jaipur",
        state: "Rajasthan",
        postalCode: "302001",
        country: "India",
        isDefault: false,
        save: async function () {
          return this;
        },
        ...overrides,
      });

      it("1. allows User A to update their own address", async () => {
        const addr = makeAddr({ userId: userAId });
        mockAddresses.push(addr);

        const res = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set("Authorization", `Bearer ${makeToken(userAId, mockUserASessionId)}`)
          .send({ street: "200 Updated Lane" });

        expect(res.status).toBe(200);
        expect(res.body.data.street).toBe("200 Updated Lane");
      });

      it("2. prevents User A from updating User B's address", async () => {
        const addr = makeAddr({ userId: userBId });
        mockAddresses.push(addr);

        const res = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set("Authorization", `Bearer ${makeToken(userAId, mockUserASessionId)}`)
          .send({ street: "Tampered Street" });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
      });

      it("3. prevents authenticated user from updating a guest address", async () => {
        const addr = makeAddr({ userId: null, guestId: "guest-victim-1" });
        mockAddresses.push(addr);

        const res = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set("Authorization", `Bearer ${makeToken(userAId, mockUserASessionId)}`)
          .send({ street: "Hijacked Guest Street" });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
        expect(addr.street).toBe("100 Heritage Lane");
      });

      it("4. prevents authenticated user from deleting a guest address", async () => {
        const addr = makeAddr({ userId: null, guestId: "guest-victim-2" });
        mockAddresses.push(addr);

        const res = await request(app)
          .delete(`/api/v1/addresses/${addr._id.toString()}`)
          .set("Authorization", `Bearer ${makeToken(userAId, mockUserASessionId)}`);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
        expect(mockAddresses.length).toBe(1);
      });

      it("5. prevents Guest A from updating or deleting Guest B's address", async () => {
        const addr = makeAddr({ userId: null, guestId: "guest-b" });
        mockAddresses.push(addr);
        const guestAToken = createSignedGuestToken(
          "33333333-3333-4333-8333-333333333333"
        ).signedToken;

        const updateRes = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set("x-guest-id", guestAToken)
          .send({ street: "Tampered" });
        expect(updateRes.status).toBe(400);
        expect(updateRes.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");

        const deleteRes = await request(app)
          .delete(`/api/v1/addresses/${addr._id.toString()}`)
          .set("x-guest-id", guestAToken);
        expect(deleteRes.status).toBe(400);
        expect(deleteRes.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
      });

      it("6. prevents guest from updating or deleting an authenticated user's address", async () => {
        const addr = makeAddr({ userId: userAId, guestId: null });
        mockAddresses.push(addr);
        const attackerToken = createSignedGuestToken(
          "44444444-4444-4444-8444-444444444444"
        ).signedToken;

        const updateRes = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set("x-guest-id", attackerToken)
          .send({ street: "Tampered" });
        expect(updateRes.status).toBe(400);
        expect(updateRes.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");

        const deleteRes = await request(app)
          .delete(`/api/v1/addresses/${addr._id.toString()}`)
          .set("x-guest-id", attackerToken);
        expect(deleteRes.status).toBe(400);
        expect(deleteRes.body.code).toBe("CUSTOMER_ADDRESS_UNAUTHORIZED");
      });

      it("7. allows valid guest to update and delete their own address", async () => {
        const addr = makeAddr({ userId: null, guestId: checkoutGuestId });
        mockAddresses.push(addr);

        const updateRes = await request(app)
          .put(`/api/v1/addresses/${addr._id.toString()}`)
          .set(guestHeader)
          .send({ street: "Guest Updated Street" });
        expect(updateRes.status).toBe(200);
        expect(updateRes.body.data.street).toBe("Guest Updated Street");

        const deleteRes = await request(app)
          .delete(`/api/v1/addresses/${addr._id.toString()}`)
          .set(guestHeader);
        expect(deleteRes.status).toBe(200);
        expect(mockAddresses.length).toBe(0);
      });
    });
  });

  describe("2. Checkout Validation API", () => {
    it("should return valid checkout details with complimentary shipping when subtotal >= $150", async () => {
      const res = await request(app)
        .get("/api/v1/checkout/validate?shippingMethod=standard")
        .set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CHECKOUT_VALIDATED");
      expect(res.body.message).toBe("Checkout validated successfully.");
      expect(res.body.data.isValid).toBe(true);
      expect(res.body.data.totals.subtotal).toBe(200);
      expect(res.body.data.totals.shipping).toBe(0); // Complimentary since $200 >= $150
      expect(res.body.data.shippingOptions.length).toBe(2);
    });

    it("should charge $15 standard shipping if subtotal < $150", async () => {
      testProduct.price = 80;

      const res = await request(app)
        .get("/api/v1/checkout/validate?shippingMethod=standard")
        .set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CHECKOUT_VALIDATED");
      expect(res.body.data.totals.shipping).toBe(15);
      expect(res.body.data.totals.total).toBe(80 + 15 + 6.4); // subtotal + 15 + tax(8%)
    });

    it("should report invalid cart if item is out of stock", async () => {
      testInventory.onHand = 0; // zero inventory
      testProduct.stock = 0;

      const res = await request(app).get("/api/v1/checkout/validate").set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CHECKOUT_VALIDATED");
      expect(res.body.data.isValid).toBe(false);
      expect(res.body.data.warnings.length).toBeGreaterThan(0);
      expect(res.body.data.warnings[0]).toContain("out of stock");
    });
  });

  describe("3. Order Creation & Placement API", () => {
    const validOrderPayload = {
      customerEmail: "patron@haute-couture.com",
      customerName: "Ananya Roy",
      shippingAddress: {
        firstName: "Ananya",
        lastName: "Roy",
        street: "74 Park Street, Suite 4B",
        city: "Kolkata",
        state: "West Bengal",
        postalCode: "700016",
        country: "India",
        phone: "+91 98300 12345",
      },
      shippingMethod: "standard" as const,
      customerNote: "Please handle embroidery with extra care",
      idempotencyKey: "test-idempotency-key-001",
    };

    it("should create an order successfully with verified calculations", async () => {
      const res = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send(validOrderPayload);

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("ORDER_CREATED");
      expect(res.body.message).toBe("Order placed successfully.");
      expect(res.body.data.orderNumber).toMatch(/^VY-ORD-\d{6}$/);
      expect(res.body.data.status).toBe("pending");
      expect(res.body.data.subtotal).toBe(200);
      expect(res.body.data.tax).toBe(16); // 8% of 200
      expect(res.body.data.shippingCost).toBe(0); // Complimentary over $150
      expect(res.body.data.total).toBe(216);

      // Verify inventory was reserved
      expect(testInventory.reserved).toBe(1);
      expect(mockStockMovements.length).toBe(1);
      expect(mockStockMovements[0].type).toBe("reservation");

      // Verify pricing snapshot was persisted on the order
      expect(res.body.data.pricingSnapshot).toBeDefined();
      expect(res.body.data.pricingSnapshot.currency).toBe("INR");
      expect(res.body.data.pricingSnapshot.totalPayable).toBe(216);

      // Verify cart is preserved while order is pending payment (cleared only on payment confirmation)
      const cart = mockCarts[0];
      expect(cart.items.length).toBe(1);
    });

    it("should provide idempotency: repeating identical request returns existing order without duplicate reservation", async () => {
      // First submission
      const res1 = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send(validOrderPayload);

      expect(res1.status).toBe(201);
      expect(res1.body.code).toBe("ORDER_CREATED");
      const initialReserved = testInventory.reserved;

      // Second identical submission (network retry / double-click)
      const res2 = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send(validOrderPayload);

      expect([200, 201]).toContain(res2.status);
      expect(res2.body.code).toBe("ORDER_CREATED");
      expect(res2.body.data.orderNumber).toBe(res1.body.data.orderNumber);
      // Inventory reservation count must NOT increment
      expect(testInventory.reserved).toBe(initialReserved);
      expect(mockStockMovements.length).toBe(1);
    });

    it("should reject order if shopping bag is empty", async () => {
      mockCarts[0].items = [];

      const res = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send({
          ...validOrderPayload,
          idempotencyKey: "test-empty-bag-key",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("CHECKOUT_CART_EMPTY");
      expect(res.body.message).toContain("empty");
    });

    it("should reject order if garment is out of stock", async () => {
      testInventory.onHand = 0;
      testProduct.stock = 0;

      const res = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send({
          ...validOrderPayload,
          idempotencyKey: "test-out-of-stock-key",
        });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("CHECKOUT_PRODUCT_UNAVAILABLE");
      expect(res.body.message).toContain("out of stock");
    });

    it("should reject order if required shipping address is incomplete", async () => {
      const res = await request(app)
        .post("/api/v1/checkout/orders")
        .set(guestHeader)
        .send({
          customerEmail: "patron@haute-couture.com",
          customerName: "Ananya Roy",
          shippingAddress: {
            // missing required street, city, state, postalCode
            firstName: "Ananya",
          },
          shippingMethod: "standard",
        });

      expect(res.status).toBe(422);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("4. Order Retrieval API", () => {
    it("should retrieve order by ID with canonical envelope", async () => {
      const orderId = new mongoose.Types.ObjectId();
      mockOrders.push({
        _id: orderId,
        orderNumber: "VY-ORD-999999",
        guestId: checkoutGuestId,
        customerEmail: "patron@haute-couture.com",
        customerName: "Ananya Roy",
        items: [],
        shippingAddress: {},
        billingAddress: {},
        shippingMethod: "standard",
        shippingCost: 0,
        subtotal: 200,
        discount: 0,
        tax: 16,
        total: 216,
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app).get(`/api/v1/orders/${orderId.toString()}`).set(guestHeader);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("ORDER_FETCHED");
      expect(res.body.message).toBe("Order retrieved successfully.");
      expect(res.body.data.orderNumber).toBe("VY-ORD-999999");
    });

    it("should return 404 for nonexistent order ID", async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const res = await request(app).get(`/api/v1/orders/${fakeId.toString()}`).set(guestHeader);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("ORDER_NOT_FOUND");
    });

    it("should prevent unauthorized guest from accessing another customer order (IDOR protection)", async () => {
      const orderId = new mongoose.Types.ObjectId();
      const registeredUserId = new mongoose.Types.ObjectId();
      mockOrders.push({
        _id: orderId,
        orderNumber: "VY-ORD-SECURE",
        userId: registeredUserId,
        customerEmail: "private@customer.com",
        customerName: "Private Client",
        items: [],
        shippingAddress: {},
        billingAddress: {},
        shippingMethod: "standard",
        shippingCost: 0,
        subtotal: 200,
        discount: 0,
        tax: 16,
        total: 216,
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Different guest attempt to access registered user's order
      const res = await request(app)
        .get(`/api/v1/orders/${orderId.toString()}`)
        .set("x-guest-id", "attacker-guest-999");

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("ORDER_NOT_FOUND");
    });
  });
});
