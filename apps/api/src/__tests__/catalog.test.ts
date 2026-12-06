/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { createApp } from "../app";
import { env } from "../config/env";

// In-memory data storage for integration tests
interface MockCategoryDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  parentId: mongoose.Types.ObjectId | null;
  image: string;
  status: "active" | "inactive";
  order: number;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<MockCategoryDoc>;
}

interface MockBrandDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  logo: string;
  website: string;
  status: "active" | "inactive";
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<MockBrandDoc>;
}

interface MockCollectionDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  tagline: string;
  description: string;
  season: string;
  image: string;
  status: "active" | "inactive";
  productIds: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<MockCollectionDoc>;
}

interface MockProductDoc {
  _id: mongoose.Types.ObjectId;
  title: string;
  slug: string;
  description: string;
  price: number;
  compareAtPrice?: number;
  costPrice?: number;
  sku: string;
  barcode: string;
  stock: number;
  trackQuantity: boolean;
  status: "draft" | "active" | "archived";
  categoryId: mongoose.Types.ObjectId;
  brandId?: mongoose.Types.ObjectId | null;
  images: any[];
  variants: any[];
  attributes: any[];
  seo: any;
  tags: string[];
  averageRating?: number;
  reviewCount?: number;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<MockProductDoc>;
}

let mockCategories: MockCategoryDoc[] = [];
let mockBrands: MockBrandDoc[] = [];
let mockCollections: MockCollectionDoc[] = [];
let mockProducts: MockProductDoc[] = [];

function makeCategory(data: Partial<MockCategoryDoc>): MockCategoryDoc {
  return {
    _id: data._id || new mongoose.Types.ObjectId(),
    name: data.name || "Default Category",
    slug: data.slug || "default-category",
    description: data.description || "",
    parentId: data.parentId || null,
    image: data.image || "",
    status: data.status || "active",
    order: data.order ?? 0,
    createdAt: data.createdAt || new Date(),
    updatedAt: data.updatedAt || new Date(),
    save: async function () {
      this.updatedAt = new Date();
      return this;
    },
  };
}

function makeBrand(data: Partial<MockBrandDoc>): MockBrandDoc {
  return {
    _id: data._id || new mongoose.Types.ObjectId(),
    name: data.name || "Default Brand",
    slug: data.slug || "default-brand",
    description: data.description || "",
    logo: data.logo || "",
    website: data.website || "",
    status: data.status || "active",
    createdAt: data.createdAt || new Date(),
    updatedAt: data.updatedAt || new Date(),
    save: async function () {
      this.updatedAt = new Date();
      return this;
    },
  };
}

function makeCollection(data: Partial<MockCollectionDoc>): MockCollectionDoc {
  return {
    _id: data._id || new mongoose.Types.ObjectId(),
    name: data.name || "Default Collection",
    slug: data.slug || "default-collection",
    tagline: data.tagline || "",
    description: data.description || "",
    season: data.season || "SS26",
    image: data.image || "",
    status: data.status || "active",
    productIds: data.productIds || [],
    createdAt: data.createdAt || new Date(),
    updatedAt: data.updatedAt || new Date(),
    save: async function () {
      this.updatedAt = new Date();
      return this;
    },
  };
}

function makeProduct(data: Partial<MockProductDoc>): MockProductDoc {
  return {
    _id: data._id || new mongoose.Types.ObjectId(),
    title: data.title || "Sample Product",
    slug: data.slug || "sample-product",
    description: data.description || "Sample description",
    price: data.price ?? 99.99,
    compareAtPrice: data.compareAtPrice,
    costPrice: data.costPrice,
    sku: data.sku || "PROD-001",
    barcode: data.barcode || "",
    stock: data.stock ?? 50,
    trackQuantity: data.trackQuantity ?? true,
    status: data.status || "active",
    categoryId: data.categoryId || new mongoose.Types.ObjectId(),
    brandId: data.brandId || null,
    images: data.images || [],
    variants: data.variants || [],
    attributes: data.attributes || [],
    seo: data.seo || {},
    tags: data.tags || [],
    createdAt: data.createdAt || new Date(),
    updatedAt: data.updatedAt || new Date(),
    save: async function () {
      this.updatedAt = new Date();
      return this;
    },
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

// Mock Category Model
vi.mock("../modules/catalog/models/category.model", () => ({
  Category: {
    find: vi.fn((query: any) =>
      mockQuery(() => {
        let items = [...mockCategories];
        if (query?.status) {
          items = items.filter((c) => c.status === query.status);
        }
        return items;
      })
    ),
    findOne: vi.fn((query: any) =>
      mockQuery(() => {
        return (
          mockCategories.find((c) => {
            if (query?.slug && c.slug !== query.slug) return false;
            if (query?._id?.$ne && c._id.toString() === query._id.$ne.toString()) return false;
            return true;
          }) || null
        );
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        return mockCategories.find((c) => c._id.toString() === idStr) || null;
      })
    ),
    create: vi.fn(async (data: any) => {
      const cat = makeCategory(data);
      mockCategories.push(cat);
      return cat;
    }),
    deleteOne: vi.fn(async (query: any) => {
      const idStr = query._id?.toString ? query._id.toString() : String(query._id);
      mockCategories = mockCategories.filter((c) => c._id.toString() !== idStr);
      return { deletedCount: 1 };
    }),
    exists: vi.fn(async (query: any) => {
      if (query?.parentId) {
        const idStr = query.parentId?.toString ? query.parentId.toString() : String(query.parentId);
        return mockCategories.some((c) => c.parentId?.toString() === idStr);
      }
      return false;
    }),
    countDocuments: vi.fn(async (query: any) => {
      if (query?.status) {
        return mockCategories.filter((c) => c.status === query.status).length;
      }
      return mockCategories.length;
    }),
  },
}));

// Mock Brand Model
vi.mock("../modules/catalog/models/brand.model", () => ({
  Brand: {
    find: vi.fn((query: any) =>
      mockQuery(() => {
        let items = [...mockBrands];
        if (query?.status) {
          items = items.filter((b) => b.status === query.status);
        }
        return items;
      })
    ),
    findOne: vi.fn((query: any) =>
      mockQuery(() => {
        return (
          mockBrands.find((b) => {
            if (query?.slug && b.slug !== query.slug) return false;
            if (query?._id?.$ne && b._id.toString() === query._id.$ne.toString()) return false;
            return true;
          }) || null
        );
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        return mockBrands.find((b) => b._id.toString() === idStr) || null;
      })
    ),
    create: vi.fn(async (data: any) => {
      const brand = makeBrand(data);
      mockBrands.push(brand);
      return brand;
    }),
    deleteOne: vi.fn(async (query: any) => {
      const idStr = query._id?.toString ? query._id.toString() : String(query._id);
      mockBrands = mockBrands.filter((b) => b._id.toString() !== idStr);
      return { deletedCount: 1 };
    }),
    countDocuments: vi.fn(async () => mockBrands.length),
  },
}));

// Mock Collection Model
vi.mock("../modules/catalog/models/collection.model", () => ({
  Collection: {
    find: vi.fn((query: any) =>
      mockQuery(() => {
        let items = [...mockCollections];
        if (query?.status) {
          items = items.filter((c) => c.status === query.status);
        }
        return items;
      })
    ),
    findOne: vi.fn((query: any) =>
      mockQuery(() => {
        return (
          mockCollections.find((c) => {
            if (query?.slug && c.slug !== query.slug) return false;
            if (query?._id?.$ne && c._id.toString() === query._id.$ne.toString()) return false;
            return true;
          }) || null
        );
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        return mockCollections.find((c) => c._id.toString() === idStr) || null;
      })
    ),
    create: vi.fn(async (data: any) => {
      const col = makeCollection(data);
      mockCollections.push(col);
      return col;
    }),
    deleteOne: vi.fn(async (query: any) => {
      const idStr = query._id?.toString ? query._id.toString() : String(query._id);
      mockCollections = mockCollections.filter((c) => c._id.toString() !== idStr);
      return { deletedCount: 1 };
    }),
    countDocuments: vi.fn(async () => mockCollections.length),
  },
}));

// Mock Product Model
vi.mock("../modules/catalog/models/product.model", () => ({
  Product: {
    find: vi.fn((filter: any) =>
      mockQuery(() => {
        let items = [...mockProducts];
        if (filter?.status) {
          items = items.filter((p) => p.status === filter.status);
        }
        if (filter?.categoryId) {
          const catIdStr = filter.categoryId.toString();
          items = items.filter((p) => p.categoryId.toString() === catIdStr);
        }
        if (filter?.stock?.$gt !== undefined) {
          items = items.filter((p) => p.stock > filter.stock.$gt);
        }
        if (filter?.price?.$gte !== undefined) {
          items = items.filter((p) => p.price >= filter.price.$gte);
        }
        if (filter?.price?.$lte !== undefined) {
          items = items.filter((p) => p.price <= filter.price.$lte);
        }
        if (filter?.$or) {
          const searchStr = (filter.$or[0]?.title?.$regex || "").toLowerCase();
          items = items.filter(
            (p) =>
              p.title.toLowerCase().includes(searchStr) ||
              p.description.toLowerCase().includes(searchStr)
          );
        }
        return items.map((p) => {
          const cat = mockCategories.find((c) => c._id.toString() === p.categoryId.toString());
          const brand = p.brandId
            ? mockBrands.find((b) => b._id.toString() === p.brandId?.toString())
            : null;
          return {
            ...p,
            categoryId: cat || p.categoryId,
            brandId: brand || p.brandId,
          };
        });
      })
    ),
    countDocuments: vi.fn(async (filter: any) => {
      let items = [...mockProducts];
      if (filter?.status) {
        items = items.filter((p) => p.status === filter.status);
      }
      return items.length;
    }),
    findOne: vi.fn((query: any) =>
      mockQuery(() => {
        const found = mockProducts.find((p) => {
          if (query?.slug && p.slug !== query.slug) return false;
          if (query?.sku && p.sku !== query.sku) return false;
          if (query?._id?.$ne && p._id.toString() === query._id.$ne.toString()) return false;
          if (query?.$or) {
            const matchesOr = query.$or.some((clause: any) => {
              if (clause._id && p._id.toString() === clause._id.toString()) return true;
              if (clause.slug && p.slug === clause.slug) return true;
              return false;
            });
            if (!matchesOr) return false;
          }
          return true;
        });
        if (!found) return null;
        const cat = mockCategories.find((c) => c._id.toString() === found.categoryId.toString());
        const brand = found.brandId
          ? mockBrands.find((b) => b._id.toString() === found.brandId?.toString())
          : null;
        return {
          ...found,
          categoryId: cat || found.categoryId,
          brandId: brand || found.brandId,
        };
      })
    ),
    findById: vi.fn((id: any) =>
      mockQuery(() => {
        const idStr = id?.toString ? id.toString() : String(id);
        const found = mockProducts.find((p) => p._id.toString() === idStr);
        if (!found) return null;
        const cat = mockCategories.find((c) => c._id.toString() === found.categoryId.toString());
        const brand = found.brandId
          ? mockBrands.find((b) => b._id.toString() === found.brandId?.toString())
          : null;
        return {
          ...found,
          categoryId: cat || found.categoryId,
          brandId: brand || found.brandId,
        };
      })
    ),
    create: vi.fn(async (data: any) => {
      const prod = makeProduct(data);
      mockProducts.push(prod);
      return prod;
    }),
    deleteOne: vi.fn(async (query: any) => {
      const idStr = query._id?.toString ? query._id.toString() : String(query._id);
      mockProducts = mockProducts.filter((p) => p._id.toString() !== idStr);
      return { deletedCount: 1 };
    }),
    exists: vi.fn(async (query: any) => {
      if (query?.categoryId) {
        const idStr = query.categoryId.toString();
        return mockProducts.some((p) => p.categoryId.toString() === idStr);
      }
      if (query?.brandId) {
        const idStr = query.brandId.toString();
        return mockProducts.some((p) => p.brandId?.toString() === idStr);
      }
      return false;
    }),
  },
}));

// Mock Session model for Auth
const mockSessionId = new mongoose.Types.ObjectId();
const mockTokenUsers = new Map<string, { role: string; permissions: string[] }>();

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn(async (id: any) => {
      const entry = mockTokenUsers.get(id?.toString());
      return {
        _id: id,
        email: "catalog-test@veyora.test",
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
  mockTokenUsers.set(sub, {
    role,
    permissions:
      role === "customer"
        ? []
        : [
            "products:read",
            "products:write",
            "products:delete",
            "categories:read",
            "categories:write",
            "categories:delete",
            "collections:read",
            "collections:write",
            "brands:read",
            "brands:write",
          ],
  });
  return jwt.sign(
    {
      sub,
      email: `${role}@veyora.test`,
      role,
      permissions: role === "superadmin" ? ["*"] : role === "admin" ? ["catalog:manage"] : [],
      sessionId: mockSessionId.toString(),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: "1h" }
  );
}

describe("Catalog Module Integration Tests", () => {
  const app = createApp();
  let adminToken: string;
  let customerToken: string;
  let testCategoryId: string;
  let testBrandId: string;

  beforeEach(() => {
    mockCategories = [];
    mockBrands = [];
    mockCollections = [];
    mockProducts = [];

    adminToken = createTestToken("admin");
    customerToken = createTestToken("customer");

    const parentCat = makeCategory({
      name: "Electronics",
      slug: "electronics",
      status: "active",
      order: 1,
    });
    const subCat = makeCategory({
      name: "Smartphones",
      slug: "smartphones",
      parentId: parentCat._id,
      status: "active",
      order: 2,
    });
    mockCategories.push(parentCat, subCat);
    testCategoryId = parentCat._id.toString();

    const brand = makeBrand({
      name: "Apple",
      slug: "apple",
      website: "https://apple.com",
      status: "active",
    });
    mockBrands.push(brand);
    testBrandId = brand._id.toString();

    const prod1 = makeProduct({
      title: "iPhone 15 Pro",
      slug: "iphone-15-pro",
      description: "Titanium design, A17 Pro chip",
      price: 999,
      sku: "IPHONE-15-PRO",
      stock: 25,
      status: "active",
      categoryId: parentCat._id,
      brandId: brand._id,
      tags: ["apple", "smartphone", "flagship"],
    });

    const prod2 = makeProduct({
      title: "Unpublished Concept",
      slug: "unpublished-concept",
      description: "Internal prototype",
      price: 1999,
      sku: "PROTO-001",
      stock: 0,
      status: "draft",
      categoryId: parentCat._id,
    });

    mockProducts.push(prod1, prod2);

    const collection = makeCollection({
      name: "Summer 2026",
      slug: "summer-2026",
      tagline: "Latest tech this summer",
      season: "SS26",
      status: "active",
      productIds: [prod1._id],
    });
    mockCollections.push(collection);
  });

  // 1. Categories
  describe("Category Management", () => {
    it("should list active categories publicly with canonical envelope", async () => {
      const res = await request(app).get("/api/v1/categories");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORIES_FETCHED");
      expect(res.body.message).toBe("Categories retrieved successfully.");
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(2);
    });

    it("should return category tree with parent-child structure", async () => {
      const res = await request(app).get("/api/v1/categories/tree");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORY_TREE_FETCHED");
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].name).toBe("Electronics");
      expect(res.body.data[0].children.length).toBe(1);
      expect(res.body.data[0].children[0].name).toBe("Smartphones");
    });

    it("should fetch single category by slug or id", async () => {
      const res = await request(app).get("/api/v1/categories/electronics");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORY_FETCHED");
      expect(res.body.data.name).toBe("Electronics");
    });

    it("should return 404 when category is not found", async () => {
      const res = await request(app).get("/api/v1/categories/nonexistent-cat");
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("CATEGORY_NOT_FOUND");
    });

    it("should block non-admin users from creating categories", async () => {
      const unauth = await request(app).post("/api/v1/admin/categories").send({ name: "Audio" });
      expect(unauth.status).toBe(401);

      const forbidden = await request(app)
        .post("/api/v1/admin/categories")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ name: "Audio" });
      expect(forbidden.status).toBe(403);
    });

    it("should allow admin to create a new category", async () => {
      const res = await request(app)
        .post("/api/v1/admin/categories")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Laptops & Computers",
          description: "High-performance notebooks and workstations",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORY_CREATED");
      expect(res.body.data.name).toBe("Laptops & Computers");
      expect(res.body.data.slug).toBe("laptops-computers");
    });

    it("should allow admin to update a category", async () => {
      const res = await request(app)
        .put(`/api/v1/admin/categories/${testCategoryId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Consumer Electronics" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORY_UPDATED");
      expect(res.body.data.name).toBe("Consumer Electronics");
    });

    it("should allow admin to delete a leaf category", async () => {
      // Create a leaf category with no children
      const leafCat = makeCategory({
        name: "Accessories",
        slug: "accessories",
        status: "active",
      });
      mockCategories.push(leafCat);

      const res = await request(app)
        .delete(`/api/v1/admin/categories/${leafCat._id}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATEGORY_DELETED");
    });
  });

  // 2. Brands
  describe("Brand Management", () => {
    it("should list active brands publicly with canonical envelope", async () => {
      const res = await request(app).get("/api/v1/brands");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("BRANDS_FETCHED");
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].name).toBe("Apple");
    });

    it("should fetch single brand by slug or id", async () => {
      const res = await request(app).get("/api/v1/brands/apple");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("BRAND_FETCHED");
      expect(res.body.data.name).toBe("Apple");
    });

    it("should return 404 when brand is not found", async () => {
      const res = await request(app).get("/api/v1/brands/nonexistent-brand");
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("BRAND_NOT_FOUND");
    });

    it("should allow admin to create a brand", async () => {
      const res = await request(app)
        .post("/api/v1/admin/brands")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Samsung",
          description: "Electronics and appliances",
          website: "https://samsung.com",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("BRAND_CREATED");
      expect(res.body.data.name).toBe("Samsung");
      expect(res.body.data.slug).toBe("samsung");
    });

    it("should allow admin to update a brand", async () => {
      const res = await request(app)
        .put(`/api/v1/admin/brands/${testBrandId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ description: "Apple Inc. Cupertino" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("BRAND_UPDATED");
      expect(res.body.data.description).toBe("Apple Inc. Cupertino");
    });

    it("should allow admin to delete a brand with no associated products", async () => {
      const unusedBrand = makeBrand({
        name: "Sony",
        slug: "sony",
        status: "active",
      });
      mockBrands.push(unusedBrand);

      const res = await request(app)
        .delete(`/api/v1/admin/brands/${unusedBrand._id}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("BRAND_DELETED");
    });
  });

  // 3. Collections
  describe("Collection Management", () => {
    it("should list active collections publicly with canonical envelope", async () => {
      const res = await request(app).get("/api/v1/collections");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("COLLECTIONS_FETCHED");
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].name).toBe("Summer 2026");
    });

    it("should fetch single collection by slug or id", async () => {
      const res = await request(app).get("/api/v1/collections/summer-2026");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("COLLECTION_FETCHED");
      expect(res.body.data.name).toBe("Summer 2026");
    });

    it("should return 404 when collection is not found", async () => {
      const res = await request(app).get("/api/v1/collections/nonexistent-collection");
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("COLLECTION_NOT_FOUND");
    });

    it("should allow admin to create a collection", async () => {
      const res = await request(app)
        .post("/api/v1/admin/collections")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Winter Capsule",
          tagline: "Cold weather essentials",
          season: "FW26",
          status: "active",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("COLLECTION_CREATED");
      expect(res.body.data.name).toBe("Winter Capsule");
    });

    it("should allow admin to update a collection", async () => {
      const colId = mockCollections[0]!._id.toString();
      const res = await request(app)
        .put(`/api/v1/admin/collections/${colId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ tagline: "Updated Summer Tagline" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("COLLECTION_UPDATED");
      expect(res.body.data.tagline).toBe("Updated Summer Tagline");
    });

    it("should allow admin to delete a collection", async () => {
      const colId = mockCollections[0]!._id.toString();
      const res = await request(app)
        .delete(`/api/v1/admin/collections/${colId}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("COLLECTION_DELETED");
    });
  });

  // 4. Products
  describe("Product Management & Public Storefront", () => {
    it("should return only active published products to public users with canonical envelope", async () => {
      const res = await request(app).get("/api/v1/products");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCTS_FETCHED");
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].title).toBe("iPhone 15 Pro");
    });

    it("should fetch single product by slug or id", async () => {
      const res = await request(app).get("/api/v1/products/iphone-15-pro");
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCT_FETCHED");
      expect(res.body.data.title).toBe("iPhone 15 Pro");
    });

    it("should return 404 when public requests a draft product", async () => {
      const res = await request(app).get("/api/v1/products/unpublished-concept");
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("PRODUCT_NOT_FOUND");
    });

    it("should allow admin to create product with variants and SKU", async () => {
      const res = await request(app)
        .post("/api/v1/admin/products")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          title: "MacBook Pro 16",
          description: "M3 Max processor, Liquid Retina XDR",
          price: 2499,
          sku: "MBP-16-M3",
          stock: 10,
          status: "active",
          categoryId: testCategoryId,
          brandId: testBrandId,
          variants: [
            {
              name: "Space Black 512GB",
              sku: "MBP-16-M3-SB-512",
              price: 2499,
              stock: 6,
              attributes: { Color: "Space Black", Storage: "512GB" },
            },
            {
              name: "Silver 1TB",
              sku: "MBP-16-M3-SL-1TB",
              price: 2899,
              stock: 4,
              attributes: { Color: "Silver", Storage: "1TB" },
            },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCT_CREATED");
      expect(res.body.data.title).toBe("MacBook Pro 16");
      expect(res.body.data.variants.length).toBe(2);
    });

    it("should allow admin to update a product", async () => {
      const prodId = mockProducts[0]!._id.toString();
      const res = await request(app)
        .put(`/api/v1/admin/products/${prodId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ price: 1049 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCT_UPDATED");
      expect(res.body.data.price).toBe(1049);
    });

    it("should allow admin to delete a product", async () => {
      const prodId = mockProducts[0]!._id.toString();
      const res = await request(app)
        .delete(`/api/v1/admin/products/${prodId}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCT_DELETED");
    });

    it("should reject product creation when variant SKU duplicates parent SKU", async () => {
      const res = await request(app)
        .post("/api/v1/admin/products")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          title: "Conflicting Product",
          description: "Invalid variant SKU configuration",
          price: 199,
          sku: "UNIQUE-PARENT-SKU",
          categoryId: testCategoryId,
          variants: [
            {
              name: "Default Variant",
              sku: "UNIQUE-PARENT-SKU", // duplicate with parent
              price: 199,
            },
          ],
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("SKU_CONFLICT");
      expect(res.body.error.message).toContain("cannot match parent product SKU");
    });

    it("should reject product creation with duplicate parent SKU", async () => {
      const res = await request(app)
        .post("/api/v1/admin/products")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          title: "Duplicate SKU Phone",
          description: "Uses existing SKU",
          price: 899,
          sku: "IPHONE-15-PRO", // already exists
          categoryId: testCategoryId,
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("SKU_CONFLICT");
      expect(res.body.error.message).toContain("already exists");
    });

    it("should return catalog stats for authorized administrators", async () => {
      const res = await request(app)
        .get("/api/v1/admin/catalog/stats")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("CATALOG_STATS_FETCHED");
      expect(res.body.data.totalProducts).toBe(2);
      expect(res.body.data.activeProducts).toBe(1);
      expect(res.body.data.draftProducts).toBe(1);
    });

    it("should clone a product into a draft with unique slug/sku and reset operational fields", async () => {
      const source = mockProducts[0]!;
      source.barcode = "8901234567890";
      source.averageRating = 4.8;
      source.reviewCount = 42;
      source.variants = [
        {
          size: "M",
          color: "Crimson",
          sku: "IPHONE-15-PRO-M",
          price: 999,
          stock: 15,
        } as any,
      ];

      const res = await request(app)
        .post(`/api/v1/admin/products/${source._id.toString()}/clone`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PRODUCT_CLONED");
      expect(res.body.data.title).toBe(`${source.title} (Copy)`);
      expect(res.body.data.slug).toBe(`${source.slug}-copy`);
      expect(res.body.data.sku).toBe(`${source.sku}-COPY`);
      expect(res.body.data.status).toBe("draft");
      expect(res.body.data.stock).toBe(0);
      expect(res.body.data.barcode).toBe("");
      expect(res.body.data.averageRating).toBe(0);
      expect(res.body.data.reviewCount).toBe(0);
      expect(res.body.data.variants).toHaveLength(1);
      expect(res.body.data.variants[0].sku).toBe("IPHONE-15-PRO-M-COPY");
      expect(res.body.data.variants[0].stock).toBe(0);

      // Second sequential clone should auto-deduplicate slug and sku
      const res2 = await request(app)
        .post(`/api/v1/admin/products/${source._id.toString()}/clone`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});

      expect(res2.status).toBe(201);
      expect(res2.body.data.slug).toBe(`${source.slug}-copy-1`);
      expect(res2.body.data.sku).toBe(`${source.sku}-COPY-2`);
    });

    it("should respect clone options (copyStock, includeVariants=false, explicit SKU conflict, RBAC, 404)", async () => {
      const source = mockProducts[0]!;
      source.stock = 25;

      const customRes = await request(app)
        .post(`/api/v1/admin/products/${source._id.toString()}/clone`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          title: "Custom Cloned Product",
          sku: "CUSTOM-CLONE-01",
          includeVariants: false,
          includeImages: false,
          copyStock: true,
        });

      expect(customRes.status).toBe(201);
      expect(customRes.body.data.title).toBe("Custom Cloned Product");
      expect(customRes.body.data.sku).toBe("CUSTOM-CLONE-01");
      expect(customRes.body.data.variants).toHaveLength(0);
      expect(customRes.body.data.images).toHaveLength(0);
      expect(customRes.body.data.stock).toBe(25);

      const conflictRes = await request(app)
        .post(`/api/v1/admin/products/${source._id.toString()}/clone`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ sku: "IPHONE-15-PRO" });

      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.code).toBe("SKU_CONFLICT");

      const forbiddenRes = await request(app)
        .post(`/api/v1/admin/products/${source._id.toString()}/clone`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({});

      expect(forbiddenRes.status).toBe(403);

      const missingRes = await request(app)
        .post(`/api/v1/admin/products/${new mongoose.Types.ObjectId().toString()}/clone`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});

      expect(missingRes.status).toBe(404);
    });

    it("should allow authenticated admins to list and fetch draft products while hiding them from public", async () => {
      const draftProduct = mockProducts.find((p) => p.status === "draft")!;

      const adminListRes = await request(app)
        .get("/api/v1/products")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(adminListRes.status).toBe(200);
      expect(adminListRes.body.data.some((p: any) => p.status === "draft")).toBe(true);

      const adminGetRes = await request(app)
        .get(`/api/v1/products/${draftProduct._id.toString()}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(adminGetRes.status).toBe(200);
      expect(adminGetRes.body.data.status).toBe("draft");

      const publicGetRes = await request(app).get(
        `/api/v1/products/${draftProduct._id.toString()}`
      );
      expect(publicGetRes.status).toBe(404);
    });
  });
});
