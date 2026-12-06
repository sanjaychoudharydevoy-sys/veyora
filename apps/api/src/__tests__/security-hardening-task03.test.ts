/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { errorHandler } from "../middleware/error-handler";
import {
  createSignedGuestToken,
  verifySignedGuestToken,
  GUEST_COOKIE_NAME,
} from "../modules/auth/services/guest-session.service";

vi.mock("../database/redis", () => {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const mockClient = {
    status: "ready",
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      const pxIdx = args.indexOf("PX");
      const ttl = pxIdx >= 0 ? Number(args[pxIdx + 1]) : 60000;
      const nx = args.includes("NX");
      const existing = store.get(key);
      if (nx && existing && existing.expiresAt > Date.now()) {
        return null;
      }
      store.set(key, { value, expiresAt: Date.now() + ttl });
      return "OK";
    }),
    get: vi.fn(async (key: string) => {
      const entry = store.get(key);
      if (!entry || entry.expiresAt <= Date.now()) {
        store.delete(key);
        return null;
      }
      return entry.value;
    }),
    del: vi.fn(async (key: string) => {
      return store.delete(key) ? 1 : 0;
    }),
    eval: vi.fn(async (_script: string, _numKeys: number, key: string, ownerId: string) => {
      const entry = store.get(key);
      if (entry && entry.value === ownerId) {
        store.delete(key);
        return 1;
      }
      return 0;
    }),
  };
  return {
    RedisService: {
      getClient: () => mockClient,
      connect: vi.fn(),
      disconnect: vi.fn(),
      checkHealth: vi.fn(async () => ({ connected: true, status: "ready" })),
    },
  };
});

const { mockUsers, mockSessions, mockRoles } = vi.hoisted(() => ({
  mockUsers: [] as any[],
  mockSessions: [] as any[],
  mockRoles: [] as any[],
}));

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn((id: unknown) => {
      const idStr = id?.toString();
      const found = mockUsers.find((u) => u._id.toString() === idStr) || null;
      return Promise.resolve(found);
    }),
    find: vi.fn((query: any) => ({
      populate: vi.fn().mockResolvedValue(
        mockUsers.filter((u) => {
          if (query?.assignedRoles) {
            return (u.assignedRoles || []).some(
              (r: any) => (r._id || r).toString() === query.assignedRoles.toString()
            );
          }
          return true;
        })
      ),
    })),
    findOne: vi.fn((query: any) => {
      const idStr = query?._id?.toString();
      const found = idStr ? mockUsers.find((u) => u._id.toString() === idStr) || null : null;
      return {
        populate: vi.fn().mockResolvedValue(found),
      };
    }),
    countDocuments: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock("../modules/auth/models/session.model", () => ({
  Session: {
    findById: vi.fn((id: unknown) => {
      const idStr = id?.toString();
      return Promise.resolve(mockSessions.find((s) => s._id.toString() === idStr) || null);
    }),
    findOne: vi.fn((query: { refreshTokenHash?: string }) => {
      return Promise.resolve(
        mockSessions.find((s) => s.refreshTokenHash === query.refreshTokenHash) || null
      );
    }),
    findOneAndUpdate: vi.fn((filter: any, update: any) => {
      const found = mockSessions.find(
        (s) =>
          s._id.toString() === filter._id?.toString() &&
          s.refreshTokenHash === filter.refreshTokenHash &&
          s.isRevoked === filter.isRevoked &&
          s.expiresAt.getTime() > Date.now()
      );
      if (!found) return Promise.resolve(null);
      if (update?.$set?.isRevoked !== undefined) {
        found.isRevoked = update.$set.isRevoked;
      }
      return Promise.resolve(found);
    }),
    create: vi.fn((data: any) => {
      const doc = {
        ...data,
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockSessions.push(doc);
      return Promise.resolve(doc);
    }),
    updateMany: vi.fn((filter: any, update: any) => {
      for (const s of mockSessions) {
        if (filter.familyId && s.familyId !== filter.familyId) continue;
        if (filter.userId?.$in) {
          const ids = filter.userId.$in.map((i: any) => i.toString());
          if (!ids.includes(s.userId.toString())) continue;
        } else if (filter.userId && s.userId.toString() !== filter.userId.toString()) {
          continue;
        }
        if (update.isRevoked !== undefined) s.isRevoked = update.isRevoked;
      }
      return Promise.resolve({ modifiedCount: 1 });
    }),
    updateOne: vi.fn(() => Promise.resolve({ modifiedCount: 1 })),
  },
}));

vi.mock("../modules/rbac/models/role.model", () => ({
  Role: {
    findById: vi.fn((id: unknown) => {
      const idStr = id?.toString();
      return Promise.resolve(mockRoles.find((r) => r._id.toString() === idStr) || null);
    }),
    find: vi.fn(() => Promise.resolve(mockRoles)),
  },
}));

vi.mock("../modules/rbac/services/audit-log.service", () => ({
  auditLogService: {
    log: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../modules/system/system.controller", () => ({
  SystemController: {
    getInfo: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    getMetrics: vi.fn((_req: any, res: any) => res.status(200).send("")),
    getSettings: vi.fn((_req: any, res: any) => res.status(200).json({ success: true, data: {} })),
    updateSettings: vi.fn((_req: any, res: any) =>
      res.status(200).json({ success: true, data: {} })
    ),
  },
}));

vi.mock("../modules/customer/controllers/customer.controller", () => ({
  customerController: {
    listCustomers: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    getCustomerById: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    getCustomerOrders: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    getCustomerAddresses: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    updateCustomerStatus: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    updateCustomerNotes: vi.fn((_req: any, res: any) => res.status(200).json({ success: true })),
    getCustomerActivity: vi.fn((_req: any, res: any) =>
      res.status(200).json({ success: true, data: [] })
    ),
  },
}));

import { optionalAuth, requireAuth } from "../middleware/auth";
import { systemRouter } from "../modules/system/system.router";
import { customerRouter } from "../modules/customer/customer.router";
import { staffService } from "../modules/rbac/services/staff.service";
import { roleService } from "../modules/rbac/services/role.service";
import { authService } from "../modules/auth/services/auth.service";
import { tokenService } from "../modules/auth/services/token.service";

describe("Task 03 — Enterprise Auth, Guest Identity, RBAC & Session Security", () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUsers.length = 0;
    mockSessions.length = 0;
    mockRoles.length = 0;

    app = express();
    app.use(cookieParser(env.COOKIE_SECRET));
    app.use(express.json());
    app.get("/test/guest", optionalAuth, (req, res) => {
      res.status(200).json({ guestId: req.guestId || null, userId: req.user?.id || null });
    });
    app.get("/test/protected", requireAuth, (req, res) => {
      res.status(200).json({ user: req.user });
    });
    app.use("/api/v1", systemRouter);
    app.use("/api/v1", customerRouter);
    app.use(errorHandler);
  });

  describe("R-06 — Cryptographically Signed HttpOnly Guest Identity", () => {
    it("issues a signed HttpOnly guest_id cookie and rejects arbitrary x-guest-id spoofing", async () => {
      const victimGuestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const res = await request(app).get("/test/guest").set("x-guest-id", victimGuestId);

      expect(res.status).toBe(200);
      expect(res.body.guestId).toBeTruthy();
      expect(res.body.guestId).not.toBe(victimGuestId);

      const setCookie = res.headers["set-cookie"]?.[0] || "";
      expect(setCookie).toContain(`${GUEST_COOKIE_NAME}=`);
      expect(setCookie).toContain("HttpOnly");
    });

    it("accepts a valid server-signed guest token and rejects tampered/expired tokens", () => {
      const { guestId, signedToken } = createSignedGuestToken();
      expect(verifySignedGuestToken(signedToken)).toBe(guestId);

      const tampered = `${signedToken.slice(0, -4)}0000`;
      expect(verifySignedGuestToken(tampered)).toBeNull();
      expect(verifySignedGuestToken("not-a-valid-token")).toBeNull();
      expect(verifySignedGuestToken(`${guestId}.1000.abcdef`)).toBeNull();
    });
  });

  describe("R-08 — Granular Admin RBAC Enforcement", () => {
    const createStaffAndToken = (role: "admin" | "superadmin", permissions: string[]) => {
      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      mockUsers.push({
        _id: userId,
        email: `${role}@veyora.test`,
        role,
        permissions,
        isActive: true,
      });
      mockSessions.push({
        _id: sessionId,
        userId,
        familyId: "fam-rbac",
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      const token = jwt.sign(
        {
          sub: userId.toString(),
          email: `${role}@veyora.test`,
          role,
          permissions,
          sessionId: sessionId.toString(),
        },
        env.JWT_ACCESS_SECRET
      );
      return token;
    };

    it("rejects unauthenticated access to /admin/settings and /admin/customers/:id/activity", async () => {
      expect((await request(app).get("/api/v1/admin/settings")).status).toBe(401);
      expect((await request(app).put("/api/v1/admin/settings").send({})).status).toBe(401);
      expect(
        (
          await request(app).get(
            `/api/v1/admin/customers/${new mongoose.Types.ObjectId()}/activity`
          )
        ).status
      ).toBe(401);
    });

    it("enforces read vs write permissions on /admin/settings and /admin/customers/:id/activity", async () => {
      const readOnlyToken = createStaffAndToken("admin", ["settings:read"]);
      const noPermToken = createStaffAndToken("admin", ["products:read"]);
      const writeToken = createStaffAndToken("admin", ["settings:read", "settings:write"]);
      const superadminToken = createStaffAndToken("superadmin", []);

      expect(
        (
          await request(app)
            .get("/api/v1/admin/settings")
            .set("Authorization", `Bearer ${noPermToken}`)
        ).status
      ).toBe(403);

      expect(
        (
          await request(app)
            .get("/api/v1/admin/settings")
            .set("Authorization", `Bearer ${readOnlyToken}`)
        ).status
      ).toBe(200);

      expect(
        (
          await request(app)
            .put("/api/v1/admin/settings")
            .set("Authorization", `Bearer ${readOnlyToken}`)
            .send({
              storeName: "Veyora",
              currency: "INR",
              freeShippingThreshold: 1999,
              enableExpress: true,
            })
        ).status
      ).toBe(403);

      expect(
        (
          await request(app)
            .put("/api/v1/admin/settings")
            .set("Authorization", `Bearer ${writeToken}`)
            .send({
              storeName: "Veyora",
              currency: "INR",
              freeShippingThreshold: 1999,
              enableExpress: true,
            })
        ).status
      ).toBe(200);

      expect(
        (
          await request(app)
            .get(`/api/v1/admin/customers/${new mongoose.Types.ObjectId()}/activity`)
            .set("Authorization", `Bearer ${noPermToken}`)
        ).status
      ).toBe(403);

      expect(
        (
          await request(app)
            .put("/api/v1/admin/settings")
            .set("Authorization", `Bearer ${superadminToken}`)
            .send({
              storeName: "Veyora Superadmin",
              currency: "INR",
              freeShippingThreshold: 1999,
              enableExpress: true,
            })
        ).status
      ).toBe(200);
    });
  });

  describe("R-09 — Staff Deactivation & Role Change Session Revocation", () => {
    it("immediately rejects existing access tokens when staff user is deactivated", async () => {
      const actor = {
        id: new mongoose.Types.ObjectId().toString(),
        email: "super@veyora.test",
        role: "superadmin",
      };
      const staffId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();

      const staffUser: any = {
        _id: staffId,
        email: "staff@veyora.test",
        firstName: "Staff",
        lastName: "One",
        role: "admin",
        permissions: ["orders:read"],
        assignedRoles: [],
        customPermissions: [],
        isActive: true,
        isEmailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockUsers.push(staffUser);
      const staffSession: any = {
        _id: sessionId,
        userId: staffId,
        familyId: "fam-staff",
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
      };
      mockSessions.push(staffSession);

      const token = jwt.sign(
        {
          sub: staffId.toString(),
          email: staffUser.email,
          role: "admin",
          permissions: ["orders:read"],
          sessionId: sessionId.toString(),
        },
        env.JWT_ACCESS_SECRET
      );

      // Active staff can access
      expect(
        (await request(app).get("/test/protected").set("Authorization", `Bearer ${token}`)).status
      ).toBe(200);

      // Deactivate staff -> revokes sessions & blocks token immediately
      await staffService.updateStaffStatus(actor, staffId.toString(), false, "Offboarded");
      expect(staffSession.isRevoked).toBe(true);

      const afterRes = await request(app)
        .get("/test/protected")
        .set("Authorization", `Bearer ${token}`);
      expect(afterRes.status).toBe(401);
    });

    it("revokes affected staff sessions and recomputes permissions when role permissions change", async () => {
      const actor = {
        id: new mongoose.Types.ObjectId().toString(),
        email: "super@veyora.test",
        role: "superadmin",
      };
      const roleId = new mongoose.Types.ObjectId();
      const staffId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();

      const roleDoc: any = {
        _id: roleId,
        name: "ops_manager",
        displayName: "Ops Manager",
        description: "Operations",
        permissions: ["orders:read", "orders:write"],
        isSystem: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockRoles.push(roleDoc);

      const staffUser: any = {
        _id: staffId,
        email: "ops@veyora.test",
        role: "admin",
        permissions: ["orders:read", "orders:write"],
        assignedRoles: [roleDoc],
        customPermissions: [],
        isActive: true,
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockUsers.push(staffUser);

      const staffSession: any = {
        _id: sessionId,
        userId: staffId,
        familyId: "fam-ops",
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
      };
      mockSessions.push(staffSession);

      await roleService.updateRole(actor, roleId.toString(), {
        permissions: ["orders:read"],
      });

      expect(staffUser.permissions).toEqual(["orders:read"]);
      expect(staffSession.isRevoked).toBe(true);
    });
  });

  describe("R-07 — Concurrent Refresh & Replay Detection", () => {
    it("handles concurrent legitimate refresh requests safely and revokes family on replay", async () => {
      const userId = new mongoose.Types.ObjectId();
      const sessionId = new mongoose.Types.ObjectId();
      const userDoc: any = {
        _id: userId,
        email: "multi@veyora.test",
        firstName: "Multi",
        lastName: "Tab",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
      };
      mockUsers.push(userDoc);

      const initialSession: any = {
        _id: sessionId,
        userId,
        familyId: "fam-concurrent",
        refreshTokenHash: "pending",
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      const initialTokens = tokenService.generateTokens(
        userDoc,
        sessionId.toString(),
        "fam-concurrent"
      );
      initialSession.refreshTokenHash = tokenService.hashToken(initialTokens.refreshToken);
      mockSessions.push(initialSession);

      // Simultaneous refresh from two tabs with the same refresh token
      const [resA, resB] = await Promise.all([
        authService.refreshTokens(initialTokens.refreshToken),
        authService.refreshTokens(initialTokens.refreshToken),
      ]);

      expect(resA.tokens.refreshToken).toBe(resB.tokens.refreshToken);
      expect(initialSession.isRevoked).toBe(true);

      // Rotate forward with the new token
      const rotated = await authService.refreshTokens(resA.tokens.refreshToken);
      expect(rotated.tokens.refreshToken).not.toBe(resA.tokens.refreshToken);

      // Replaying the initial token after the rotated session was used must fail and revoke family
      await expect(authService.refreshTokens(initialTokens.refreshToken)).rejects.toMatchObject({
        statusCode: 401,
        code: "SESSION_REVOKED",
      });
      expect(mockSessions.every((s) => s.isRevoked)).toBe(true);
    });
  });
});
