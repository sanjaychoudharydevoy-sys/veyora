/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { errorHandler } from "../middleware/error-handler";

const { mockUsers, mockSessions, mockCarts, state } = vi.hoisted(() => ({
  mockUsers: [] as any[],
  mockSessions: [] as any[],
  mockCarts: [] as any[],
  state: {
    failNextSessionSave: false,
    failUserLookup: false,
    failSessionLookup: false,
    failNextCartSave: false,
  },
}));

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn((id: unknown) => {
      if (state.failUserLookup) {
        return Promise.reject(new Error("MongoNetworkError: connection closed"));
      }
      const idStr = id?.toString();
      return Promise.resolve(mockUsers.find((u) => u._id.toString() === idStr) || null);
    }),
    findOne: vi.fn((query: { email?: string }) => {
      const found = mockUsers.find((u) => u.email === query.email) || null;
      return Promise.resolve(found);
    }),
  },
}));

vi.mock("../modules/auth/models/session.model", () => ({
  Session: {
    findById: vi.fn((id: unknown) => {
      if (state.failSessionLookup) {
        return Promise.reject(new Error("MongoNetworkError: session lookup failed"));
      }
      const idStr = id?.toString();
      return Promise.resolve(mockSessions.find((s) => s._id.toString() === idStr) || null);
    }),
    findOne: vi.fn((query: { refreshTokenHash?: string }) => {
      if (state.failSessionLookup) {
        return Promise.reject(new Error("MongoNetworkError: session lookup failed"));
      }
      return Promise.resolve(
        mockSessions.find((s) => s.refreshTokenHash === query.refreshTokenHash) || null
      );
    }),
    findOneAndUpdate: vi.fn(async (filter: any, update: any) => {
      // Simulate async DB round-trip so concurrent instances contend on coordinator
      await new Promise((r) => setTimeout(r, 15));
      const found = mockSessions.find(
        (s) =>
          s._id.toString() === filter._id?.toString() &&
          s.refreshTokenHash === filter.refreshTokenHash &&
          s.isRevoked === filter.isRevoked &&
          s.expiresAt.getTime() > Date.now()
      );
      if (!found) return null;
      if (update?.$set) {
        Object.assign(found, update.$set);
      }
      return found;
    }),
    create: vi.fn(async (data: any) => {
      const doc: any = {
        ...data,
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn(async function (this: any) {
          if (state.failNextSessionSave) {
            state.failNextSessionSave = false;
            throw new Error("Simulated MongoDB write failure");
          }
          return this;
        }),
      };
      mockSessions.push(doc);
      return doc;
    }),
    deleteOne: vi.fn(async (filter: { _id?: unknown }) => {
      const idx = mockSessions.findIndex((s) => s._id.toString() === filter._id?.toString());
      if (idx >= 0) mockSessions.splice(idx, 1);
      return { deletedCount: idx >= 0 ? 1 : 0 };
    }),
    updateMany: vi.fn(async (filter: any, update: any) => {
      for (const s of mockSessions) {
        if (filter.familyId && s.familyId !== filter.familyId) continue;
        if (filter.userId && s.userId.toString() !== filter.userId.toString()) continue;
        if (update.isRevoked !== undefined) s.isRevoked = update.isRevoked;
      }
      return { modifiedCount: 1 };
    }),
    updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
  },
}));

vi.mock("../modules/cart/models/cart.model", () => ({
  Cart: {
    findOne: vi.fn(async (filter: any) => {
      return (
        mockCarts.find((c) => {
          if (filter.userId && c.userId?.toString() !== filter.userId.toString()) return false;
          if (filter.guestId !== undefined && c.guestId !== filter.guestId) return false;
          return true;
        }) || null
      );
    }),
    findOneAndUpdate: vi.fn(async (filter: any, update: any) => {
      const found = mockCarts.find((c) => {
        if (filter.guestId !== undefined && c.guestId !== filter.guestId) return false;
        if (filter.userId === null && c.userId !== null) return false;
        return true;
      });
      if (!found) return null;
      if (update?.$set) Object.assign(found, update.$set);
      return found;
    }),
    updateOne: vi.fn(async (filter: any, update: any) => {
      const found = mockCarts.find(
        (c) =>
          c._id.toString() === filter._id?.toString() &&
          (filter.guestId === undefined || c.guestId === filter.guestId)
      );
      if (found && update?.$set) Object.assign(found, update.$set);
      return { modifiedCount: found ? 1 : 0 };
    }),
    deleteOne: vi.fn(async (filter: any) => {
      const idx = mockCarts.findIndex((c) => c._id.toString() === filter._id?.toString());
      if (idx >= 0) mockCarts.splice(idx, 1);
      return { deletedCount: idx >= 0 ? 1 : 0 };
    }),
  },
}));

vi.mock("../modules/wishlist/models/wishlist.model", () => ({
  Wishlist: {
    findOne: vi.fn().mockResolvedValue(null),
    findOneAndUpdate: vi.fn().mockResolvedValue(null),
    updateOne: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    deleteOne: vi.fn().mockResolvedValue({ deletedCount: 0 }),
  },
}));

import { AuthService } from "../modules/auth/services/auth.service";
import {
  CachedRotationResult,
  IRefreshCoordinator,
  RedisRefreshCoordinator,
} from "../modules/auth/services/refresh-coordinator.service";

class InMemoryTestRefreshCoordinator implements IRefreshCoordinator {
  private readonly locks = new Map<string, { ownerId: string; expiresAt: number }>();
  private readonly results = new Map<string, { value: CachedRotationResult; expiresAt: number }>();

  async acquireLock(hashedToken: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const existing = this.locks.get(hashedToken);
    if (existing && existing.expiresAt > Date.now()) return false;
    this.locks.set(hashedToken, { ownerId, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async releaseLock(hashedToken: string, ownerId: string): Promise<void> {
    const existing = this.locks.get(hashedToken);
    if (existing && existing.ownerId === ownerId) this.locks.delete(hashedToken);
  }

  async setIdempotentResult(
    hashedToken: string,
    result: CachedRotationResult,
    ttlMs: number
  ): Promise<void> {
    this.results.set(hashedToken, { value: result, expiresAt: Date.now() + ttlMs });
  }

  async getIdempotentResult(hashedToken: string): Promise<CachedRotationResult | null> {
    const entry = this.results.get(hashedToken);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.results.delete(hashedToken);
      return null;
    }
    return entry.value;
  }

  async deleteIdempotentResult(hashedToken: string): Promise<void> {
    this.results.delete(hashedToken);
  }
}
import { tokenService } from "../modules/auth/services/token.service";
import { passwordService } from "../modules/auth/services/password.service";
import { cartService } from "../modules/cart/services/cart.service";
import { requireAuth, optionalAuth } from "../middleware/auth";
import { authRouter } from "../modules/auth/auth.router";
import {
  createSignedGuestToken,
  GUEST_COOKIE_NAME,
} from "../modules/auth/services/guest-session.service";

describe("Task 03 Revision — Distributed Refresh, Atomic Replacement, Cart Merge & Fail-Closed Auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUsers.length = 0;
    mockSessions.length = 0;
    mockCarts.length = 0;
    state.failNextSessionSave = false;
    state.failUserLookup = false;
    state.failSessionLookup = false;
    state.failNextCartSave = false;
  });

  describe("1. Multi-Instance Distributed Refresh & Atomic Replacement", () => {
    it("coordinates concurrent refresh across two independent AuthService instances without revoking active session", async () => {
      const sharedCoordinator = new InMemoryTestRefreshCoordinator();
      const setSpy = vi.spyOn(sharedCoordinator, "setIdempotentResult");

      const instanceA = new AuthService(sharedCoordinator);
      const instanceB = new AuthService(sharedCoordinator);

      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      const userDoc: any = {
        _id: userId,
        email: "scaled@veyora.test",
        firstName: "Scaled",
        lastName: "User",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
      };
      mockUsers.push(userDoc);

      const initialSession: any = {
        _id: sessionId,
        userId,
        familyId: "fam-multi-instance",
        refreshTokenHash: "pending",
        isRevoked: false,
        replacedBySessionId: null,
        expiresAt: new Date(Date.now() + 3600_000),
      };
      const initialTokens = tokenService.generateTokens(
        userDoc,
        sessionId.toString(),
        "fam-multi-instance"
      );
      initialSession.refreshTokenHash = tokenService.hashToken(initialTokens.refreshToken);
      mockSessions.push(initialSession);

      // Concurrent requests hit Instance A and Instance B simultaneously
      const [resA, resB] = await Promise.all([
        instanceA.refreshTokens(initialTokens.refreshToken),
        instanceB.refreshTokens(initialTokens.refreshToken),
      ]);

      expect(resA.tokens.refreshToken).toBe(resB.tokens.refreshToken);
      expect(initialSession.isRevoked).toBe(true);
      expect(initialSession.replacedBySessionId).toBeTruthy();

      const replacementSession = mockSessions.find(
        (s) => s._id.toString() === initialSession.replacedBySessionId.toString()
      );
      expect(replacementSession).toBeDefined();
      expect(replacementSession.isRevoked).toBe(false);
      expect(setSpy).toHaveBeenCalledTimes(1);

      // Genuine replay after replacement session is rotated revokes entire family
      await instanceA.refreshTokens(resA.tokens.refreshToken);
      await expect(instanceB.refreshTokens(initialTokens.refreshToken)).rejects.toMatchObject({
        statusCode: 401,
        code: "SESSION_REVOKED",
      });
      expect(mockSessions.every((s) => s.isRevoked)).toBe(true);
    });

    it("preserves old session when replacement session persistence fails so user can retry safely", async () => {
      const coordinator = new InMemoryTestRefreshCoordinator();
      const auth = new AuthService(coordinator);

      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      const userDoc: any = {
        _id: userId,
        email: "tx-fail@veyora.test",
        firstName: "Tx",
        lastName: "Fail",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
      };
      mockUsers.push(userDoc);

      const initialSession: any = {
        _id: sessionId,
        userId,
        familyId: "fam-tx-fail",
        refreshTokenHash: "pending",
        isRevoked: false,
        replacedBySessionId: null,
        expiresAt: new Date(Date.now() + 3600_000),
      };
      const initialTokens = tokenService.generateTokens(
        userDoc,
        sessionId.toString(),
        "fam-tx-fail"
      );
      initialSession.refreshTokenHash = tokenService.hashToken(initialTokens.refreshToken);
      mockSessions.push(initialSession);

      state.failNextSessionSave = true;
      await expect(auth.refreshTokens(initialTokens.refreshToken)).rejects.toMatchObject({
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
      });

      // Old session must remain active so user is not logged out
      expect(initialSession.isRevoked).toBe(false);
      expect(mockSessions.length).toBe(1);

      // Retry succeeds cleanly
      const retryRes = await auth.refreshTokens(initialTokens.refreshToken);
      expect(retryRes.tokens.refreshToken).toBeTruthy();
      expect(initialSession.isRevoked).toBe(true);
    });
  });

  describe("2. Reliable, Idempotent Guest Cart Association", () => {
    it("merges guest cart on login, preserves guest cookie on failure, and prevents duplicates on retry/concurrency", async () => {
      const userId = new mongoose.Types.ObjectId();
      const passwordHash = await passwordService.hashPassword("ValidPass123!");
      mockUsers.push({
        _id: userId,
        email: "cart-merge@veyora.test",
        passwordHash,
        firstName: "Cart",
        lastName: "Merger",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
        save: vi.fn().mockResolvedValue(true),
      });

      const { guestId, signedToken } = createSignedGuestToken();
      const productId = new mongoose.Types.ObjectId();

      const guestCart: any = {
        _id: new mongoose.Types.ObjectId(),
        userId: null,
        guestId,
        items: [{ productId, variantId: null, quantity: 2, price: 100 }],
        couponCode: null,
        discountPercent: 0,
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      const userCart: any = {
        _id: new mongoose.Types.ObjectId(),
        userId,
        guestId: null,
        items: [{ productId, variantId: null, quantity: 1, price: 100 }],
        couponCode: null,
        discountPercent: 0,
        save: vi.fn(async function (this: any) {
          if (state.failNextCartSave) {
            state.failNextCartSave = false;
            throw new Error("MongoDB unavailable during cart merge");
          }
          return this;
        }),
      };
      mockCarts.push(guestCart, userCart);

      const app = express();
      app.use(cookieParser(env.COOKIE_SECRET));
      app.use(express.json());
      app.use("/api/v1/auth", authRouter);
      app.use(errorHandler);

      // 1. Failure preserves guest cookie and guest cart for safe retry
      state.failNextCartSave = true;
      const failRes = await request(app)
        .post("/api/v1/auth/login")
        .set("Cookie", `${GUEST_COOKIE_NAME}=${signedToken}`)
        .send({ email: "cart-merge@veyora.test", password: "ValidPass123!" });

      expect(failRes.status).toBe(500);
      const setCookiesOnFail = (failRes.headers["set-cookie"] as string[] | undefined) || [];
      expect(setCookiesOnFail.some((c) => c.includes(`${GUEST_COOKIE_NAME}=;`))).toBe(false);
      expect(guestCart.guestId).toBe(guestId);

      // 2. Concurrent login retries merge idempotently without duplicating quantities
      const [okA, okB] = await Promise.all([
        request(app)
          .post("/api/v1/auth/login")
          .set("Cookie", `${GUEST_COOKIE_NAME}=${signedToken}`)
          .send({ email: "cart-merge@veyora.test", password: "ValidPass123!" }),
        request(app)
          .post("/api/v1/auth/login")
          .set("Cookie", `${GUEST_COOKIE_NAME}=${signedToken}`)
          .send({ email: "cart-merge@veyora.test", password: "ValidPass123!" }),
      ]);

      expect(okA.status).toBe(200);
      expect(okB.status).toBe(200);
      expect(userCart.items).toHaveLength(1);
      expect(userCart.items[0].quantity).toBe(2);
      expect(mockCarts).toHaveLength(1);

      // 3. Subsequent retry is a clean no-op
      await cartService.mergeGuestCartToUser(userId.toString(), guestId);
      expect(userCart.items[0].quantity).toBe(2);
    });
  });

  describe("3. Fail Closed Auth Middleware on Database Infrastructure Failure", () => {
    it("returns 503 on requireAuth and optionalAuth when User lookup fails instead of falling back to JWT claims", async () => {
      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      mockSessions.push({
        _id: sessionId,
        userId,
        familyId: "fam-db-fail",
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
      });

      const token = jwt.sign(
        {
          sub: userId.toString(),
          email: "admin@veyora.test",
          role: "superadmin",
          permissions: ["*"],
          sessionId: sessionId.toString(),
        },
        env.JWT_ACCESS_SECRET
      );

      const app = express();
      app.use(cookieParser(env.COOKIE_SECRET));
      app.get("/req-auth", requireAuth, (_req, res) => res.status(200).json({ ok: true }));
      app.get("/opt-auth", optionalAuth, (_req, res) => res.status(200).json({ ok: true }));
      app.use(errorHandler);

      state.failUserLookup = true;

      const reqRes = await request(app).get("/req-auth").set("Authorization", `Bearer ${token}`);
      expect(reqRes.status).toBe(503);
      expect(reqRes.body.code).toBe("AUTH_INFRASTRUCTURE_UNAVAILABLE");

      const optRes = await request(app).get("/opt-auth").set("Authorization", `Bearer ${token}`);
      expect(optRes.status).toBe(503);
      expect(optRes.body.code).toBe("AUTH_INFRASTRUCTURE_UNAVAILABLE");
    });

    it("returns 503 on requireAuth, optionalAuth, and refreshTokens when Session lookup fails", async () => {
      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      const userDoc: any = {
        _id: userId,
        email: "session-db-fail@veyora.test",
        firstName: "Db",
        lastName: "Fail",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
      };
      mockUsers.push(userDoc);

      const tokens = tokenService.generateTokens(userDoc, sessionId.toString(), "fam-session-fail");

      const app = express();
      app.use(cookieParser(env.COOKIE_SECRET));
      app.get("/req-auth", requireAuth, (_req, res) => res.status(200).json({ ok: true }));
      app.get("/opt-auth", optionalAuth, (_req, res) => res.status(200).json({ ok: true }));
      app.use(errorHandler);

      state.failSessionLookup = true;

      const reqRes = await request(app)
        .get("/req-auth")
        .set("Authorization", `Bearer ${tokens.accessToken}`);
      expect(reqRes.status).toBe(503);
      expect(reqRes.body.code).toBe("AUTH_INFRASTRUCTURE_UNAVAILABLE");

      const optRes = await request(app)
        .get("/opt-auth")
        .set("Authorization", `Bearer ${tokens.accessToken}`);
      expect(optRes.status).toBe(503);
      expect(optRes.body.code).toBe("AUTH_INFRASTRUCTURE_UNAVAILABLE");

      const auth = new AuthService(new InMemoryTestRefreshCoordinator());
      await expect(auth.refreshTokens(tokens.refreshToken)).rejects.toMatchObject({
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
      });
    });

    it("fails closed with 503 when RedisRefreshCoordinator cannot reach Redis", async () => {
      const redisCoordinator = new RedisRefreshCoordinator();
      const auth = new AuthService(redisCoordinator);
      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      const tokens = tokenService.generateTokens(
        {
          _id: userId,
          email: "redis-down@veyora.test",
          role: "customer",
          permissions: [],
        } as any,
        sessionId.toString(),
        "fam-redis-down"
      );

      await expect(auth.refreshTokens(tokens.refreshToken)).rejects.toMatchObject({
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
      });
    });
  });
});
