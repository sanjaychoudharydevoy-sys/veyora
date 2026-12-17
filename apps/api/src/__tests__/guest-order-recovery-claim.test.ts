import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import { Types } from "mongoose";
import { env } from "../config/env";
import { checkoutRouter } from "../modules/checkout/checkout.router";
import { shippingRouter } from "../modules/shipping/shipping.router";
import { errorHandler } from "../middleware/error-handler";
import { Order } from "../modules/checkout/models/order.model";
import { GuestOrderRecovery } from "../modules/checkout/models/guest-order-recovery.model";
import { guestOrderRecoveryService } from "../modules/checkout/services/guest-order-recovery.service";
import { checkoutService } from "../modules/checkout/services/checkout.service";
import { ShipmentModel } from "../modules/shipping/models/shipment.model";
import {
  GUEST_COOKIE_NAME,
  createSignedGuestToken,
} from "../modules/auth/services/guest-session.service";

vi.mock("../modules/email/email.service", () => ({
  emailService: {
    enqueueEmail: vi.fn().mockResolvedValue({ accepted: true, eventId: "evt-1" }),
  },
}));

describe("Phase 20.G — Guest Order Recovery, Claiming & Guest Shipment Access", () => {
  const app = express();
  app.use(cookieParser(env.COOKIE_SECRET));
  app.use(express.json());
  app.use("/api/v1", checkoutRouter);
  app.use("/api/v1", shippingRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("1. returns generic 200 on recovery request even when order does not exist (prevents enumeration)", async () => {
    vi.spyOn(Order, "findOne").mockResolvedValueOnce(null);
    const upsertSpy = vi.spyOn(GuestOrderRecovery, "findOneAndUpdate");

    const res = await request(app).post("/api/v1/orders/recovery/request-otp").send({
      orderNumber: "VY-NONEXISTENT-999",
      email: "stranger@example.com",
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.otp).toBeUndefined();
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it("2. verifies OTP, issues scoped recovery token, and allows guest order lookup without cookie", async () => {
    const orderId = new Types.ObjectId();
    const otherOrderId = new Types.ObjectId();
    const guestOrder = {
      _id: orderId,
      orderNumber: "VY-GUEST-101",
      userId: null,
      guestId: "guest-old-cookie",
      customerEmail: "guest@veyora.test",
      customerName: "Guest Patron",
      items: [],
      shippingAddress: {
        firstName: "Guest",
        lastName: "Patron",
        street: "10 Palace Rd",
        city: "Jaipur",
        state: "RJ",
        postalCode: "302001",
        country: "India",
      },
      billingAddress: {
        firstName: "Guest",
        lastName: "Patron",
        street: "10 Palace Rd",
        city: "Jaipur",
        state: "RJ",
        postalCode: "302001",
        country: "India",
      },
      shippingMethod: "standard",
      shippingCost: 0,
      subtotal: 1999,
      discount: 0,
      tax: 0,
      total: 1999,
      status: "confirmed",
      statusHistory: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const recoveryStore = new Map<
      string,
      { otpHash: string; attempts: number; maxAttempts: number; expiresAt: Date }
    >();

    vi.spyOn(Order, "findOne").mockImplementation(((query: Record<string, unknown>) => {
      const qStr = JSON.stringify(query);
      if (qStr.includes(otherOrderId.toString())) {
        return Promise.resolve({
          ...guestOrder,
          _id: otherOrderId,
          orderNumber: "VY-OTHER-202",
          customerEmail: "other@veyora.test",
        }) as never;
      }
      if (qStr.includes("VY-GUEST-101") || qStr.includes(orderId.toString())) {
        return Promise.resolve(guestOrder) as never;
      }
      return Promise.resolve(null) as never;
    }) as never);

    vi.spyOn(GuestOrderRecovery, "findOneAndUpdate").mockImplementation(((
      _filter: unknown,
      update: { $set: { otpHash: string; attempts: number; maxAttempts: number; expiresAt: Date } }
    ) => {
      recoveryStore.set("VY-GUEST-101:guest@veyora.test", {
        _id: new Types.ObjectId(),
        ...update.$set,
      } as never);
      return Promise.resolve(recoveryStore.get("VY-GUEST-101:guest@veyora.test")) as never;
    }) as never);

    vi.spyOn(GuestOrderRecovery, "findOne").mockImplementation((() => {
      return Promise.resolve(recoveryStore.get("VY-GUEST-101:guest@veyora.test") ?? null) as never;
    }) as never);

    vi.spyOn(GuestOrderRecovery, "updateOne").mockImplementation((() => {
      const rec = recoveryStore.get("VY-GUEST-101:guest@veyora.test");
      if (rec) rec.attempts += 1;
      return Promise.resolve({ modifiedCount: 1 }) as never;
    }) as never);

    vi.spyOn(GuestOrderRecovery, "deleteOne").mockImplementation((() => {
      recoveryStore.delete("VY-GUEST-101:guest@veyora.test");
      return Promise.resolve({ deletedCount: 1 }) as never;
    }) as never);

    // Request OTP
    const reqRes = await request(app).post("/api/v1/orders/recovery/request-otp").send({
      orderNumber: "VY-GUEST-101",
      email: "guest@veyora.test",
    });
    expect(reqRes.status).toBe(200);
    const issuedOtp = reqRes.body.data.otp as string;
    expect(issuedOtp).toMatch(/^\d{6}$/);

    // Wrong OTP fails with 401
    const badVerify = await request(app).post("/api/v1/orders/recovery/verify-otp").send({
      orderNumber: "VY-GUEST-101",
      email: "guest@veyora.test",
      otp: "000000",
    });
    expect(badVerify.status).toBe(401);

    // Correct OTP issues scoped token
    const verifyRes = await request(app).post("/api/v1/orders/recovery/verify-otp").send({
      orderNumber: "VY-GUEST-101",
      email: "guest@veyora.test",
      otp: issuedOtp,
    });
    expect(verifyRes.status).toBe(200);
    const recoveryToken = verifyRes.body.data.recoveryToken as string;
    expect(recoveryToken).toBeTruthy();

    // Access own order with token succeeds
    const orderRes = await request(app)
      .get(`/api/v1/orders/${orderId.toString()}`)
      .set("x-order-recovery-token", recoveryToken);
    expect(orderRes.status).toBe(200);
    expect(orderRes.body.data.orderNumber).toBe("VY-GUEST-101");

    // Same token CANNOT access another guest's order
    const otherRes = await request(app)
      .get(`/api/v1/orders/${otherOrderId.toString()}`)
      .set("x-order-recovery-token", recoveryToken);
    expect(otherRes.status).toBe(404);

    // Tampered token is rejected
    expect(guestOrderRecoveryService.verifyRecoveryToken(`${recoveryToken}tampered`)).toBeNull();
  });

  it("3. claimGuestOrders links eligible guest orders idempotently and rejects unverified emails", async () => {
    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();

    await expect(
      checkoutService.claimGuestOrders({
        id: userId.toString(),
        email: "guest@veyora.test",
        isEmailVerified: false,
      })
    ).rejects.toThrow(/verify your email/i);

    let claimedUserId: Types.ObjectId | null = null;
    const guestOrderDoc = {
      _id: orderId,
      orderNumber: "VY-CLAIM-1",
      userId: null as Types.ObjectId | null,
      guestId: "guest-abc",
      customerEmail: "guest@veyora.test",
      customerName: "Guest",
      items: [],
      shippingAddress: {
        firstName: "Guest",
        lastName: "User",
        street: "10 St",
        city: "Jaipur",
        state: "RJ",
        postalCode: "302001",
        country: "India",
      },
      billingAddress: {
        firstName: "Guest",
        lastName: "User",
        street: "10 St",
        city: "Jaipur",
        state: "RJ",
        postalCode: "302001",
        country: "India",
      },
      shippingMethod: "standard",
      shippingCost: 0,
      subtotal: 999,
      discount: 0,
      tax: 0,
      total: 999,
      status: "confirmed",
      statusHistory: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    vi.spyOn(Order, "find").mockImplementation(((filter: { userId?: unknown }) => {
      if (filter.userId === null) {
        return Promise.resolve(claimedUserId === null ? [guestOrderDoc] : []) as never;
      }
      return {
        sort: () =>
          Promise.resolve(claimedUserId ? [{ ...guestOrderDoc, userId: claimedUserId }] : []),
      } as never;
    }) as never);

    vi.spyOn(Order, "updateMany").mockImplementation((() => {
      if (claimedUserId === null) {
        claimedUserId = userId;
        return Promise.resolve({ modifiedCount: 1 }) as never;
      }
      return Promise.resolve({ modifiedCount: 0 }) as never;
    }) as never);

    const firstClaim = await checkoutService.claimGuestOrders({
      id: userId.toString(),
      email: "guest@veyora.test",
      isEmailVerified: true,
    });
    expect(firstClaim.claimedCount).toBe(1);
    expect(firstClaim.orders[0]?.orderNumber).toBe("VY-CLAIM-1");

    // Repeated claim is a clean idempotent no-op
    const secondClaim = await checkoutService.claimGuestOrders({
      id: userId.toString(),
      email: "guest@veyora.test",
      isEmailVerified: true,
    });
    expect(secondClaim.claimedCount).toBe(0);
    expect(secondClaim.orders).toHaveLength(0);
  });

  it("4. GET /shipping/orders/:orderId enforces guest_id ownership and rejects unauthenticated or mismatched guests", async () => {
    const orderId = new Types.ObjectId();
    const { guestId: ownerGuestId, signedToken: ownerCookie } = createSignedGuestToken();
    const { signedToken: otherCookie } = createSignedGuestToken();

    vi.spyOn(Order, "findById").mockResolvedValue({
      _id: orderId,
      userId: null,
      guestId: ownerGuestId,
    } as never);

    vi.spyOn(ShipmentModel, "find").mockReturnValue({
      sort: () => Promise.resolve([]),
    } as never);

    // Unauthenticated without cookie -> 401
    const unauthRes = await request(app).get(`/api/v1/shipping/orders/${orderId.toString()}`);
    expect(unauthRes.status).toBe(401);

    // Mismatched guest cookie -> 403
    const mismatchRes = await request(app)
      .get(`/api/v1/shipping/orders/${orderId.toString()}`)
      .set("Cookie", `${GUEST_COOKIE_NAME}=${otherCookie}`);
    expect(mismatchRes.status).toBe(403);

    // Owner guest cookie -> 200
    const ownerRes = await request(app)
      .get(`/api/v1/shipping/orders/${orderId.toString()}`)
      .set("Cookie", `${GUEST_COOKIE_NAME}=${ownerCookie}`);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.success).toBe(true);
  });
});
