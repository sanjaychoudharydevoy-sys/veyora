/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";

vi.mock("razorpay", () => ({
  default: vi.fn().mockImplementation(() => ({
    orders: {
      create: vi.fn(async (opts: any) => ({
        id: `order_mock_${Date.now()}`,
        amount: opts.amount,
        currency: opts.currency,
        receipt: opts.receipt,
      })),
      fetchPayments: vi.fn(async () => ({ items: [] })),
    },
    payments: {
      fetch: vi.fn(async (paymentId: string) => {
        const currentPayment = mockPayments[mockPayments.length - 1];
        return {
          id: paymentId,
          order_id: currentPayment?.gatewayOrderId || "order_mock",
          amount: Math.round((currentPayment?.amount ?? 1575) * 100),
          currency: "INR",
          status: "captured",
          captured: true,
          amount_refunded: 0,
        };
      }),
      refund: vi.fn(async (_paymentId: string, opts: any) => ({
        id: `rfnd_mock_${Date.now()}`,
        amount: opts.amount,
        status: "processed",
      })),
      fetchRefund: vi.fn(async (refundId: string) => ({
        id: refundId,
        amount: 157500,
        status: "processed",
      })),
      fetchMultipleRefund: vi.fn(async () => ({ items: [] })),
    },
  })),
}));

vi.mock("../modules/cart/services/cart.service", () => ({
  cartService: {
    clearCart: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../modules/notification/services/notification.service", () => ({
  notificationService: {
    createAndDispatch: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../modules/email/email.service", () => ({
  emailService: {
    enqueueEmail: vi.fn().mockResolvedValue({ accepted: true, eventId: "evt-mock" }),
    sendPaymentConfirmation: vi.fn().mockResolvedValue({ accepted: true }),
    sendPaymentFailed: vi.fn().mockResolvedValue({ accepted: true }),
    sendOrderCancellation: vi.fn().mockResolvedValue({ accepted: true }),
    sendOrderRefund: vi.fn().mockResolvedValue({ accepted: true }),
  },
}));

vi.mock("../infrastructure/events/event-publisher", () => ({
  eventPublisher: {
    publish: vi.fn().mockResolvedValue(undefined),
  },
}));

import { createApp } from "../app";
import { env } from "../config/env";

let mockOrders: any[] = [];
let mockPayments: any[] = [];
let mockPaymentAttempts: any[] = [];
let mockWebhookEvents: any[] = [];

const mockAdminSessionId = new mongoose.Types.ObjectId();
const mockCustomerSessionId = new mongoose.Types.ObjectId();
const mockOtherSessionId = new mongoose.Types.ObjectId();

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

// 1. Mock Session model for Auth middleware
const mockPaymentCustomerIds = new Set<string>();

vi.mock("../modules/auth/models/user.model", () => ({
  User: {
    findById: vi.fn(async (id: any) => {
      const idStr = id?.toString();
      if (idStr && mockPaymentCustomerIds.has(idStr)) {
        return {
          _id: id,
          email: "customer@veyora.test",
          role: "customer",
          permissions: [],
          isActive: true,
        };
      }
      return {
        _id: id,
        email: "finance@veyora.internal",
        role: "admin",
        permissions: ["manage:payments"],
        isActive: true,
      };
    }),
  },
}));

vi.mock("../modules/auth/models/session.model", () => ({
  Session: {
    findById: vi.fn((id: any) => {
      const idStr = id?.toString ? id.toString() : String(id);
      if (
        idStr === mockAdminSessionId.toString() ||
        idStr === mockCustomerSessionId.toString() ||
        idStr === mockOtherSessionId.toString()
      ) {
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

// 2. Mock Order Model
vi.mock("../modules/checkout/models/order.model", () => {
  const MockOrderModel: any = function (data: any) {
    const doc: any = {
      ...data,
      _id: data._id || new mongoose.Types.ObjectId(),
      status: data.status || "pending",
      statusHistory: data.statusHistory || [],
      tracking: data.tracking || {},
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

  MockOrderModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return (
        mockOrders.find((o) => {
          if (filter?._id && o._id.toString() === filter._id.toString()) return true;
          if (filter?.orderNumber && o.orderNumber === filter.orderNumber) return true;
          if (filter?.$or && Array.isArray(filter.$or)) {
            return filter.$or.some((clause: any) => {
              if (clause._id && o._id.toString() === clause._id.toString()) return true;
              if (clause.orderNumber && o.orderNumber === clause.orderNumber) return true;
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

// 3. Mock Payment Model
vi.mock("../modules/payment/models/payment.model", () => {
  const MockPaymentModel: any = function (data: any) {
    const doc: any = {
      ...data,
      _id: data._id || new mongoose.Types.ObjectId(),
      status: data.status || "pending",
      attemptCount: data.attemptCount || 1,
      refunds: data.refunds || [],
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        const idx = mockPayments.findIndex((p) => p._id.toString() === doc._id.toString());
        doc.updatedAt = new Date();
        if (idx > -1) {
          mockPayments[idx] = doc;
        } else {
          mockPayments.push(doc);
        }
        return doc;
      },
    };
    return doc;
  };

  MockPaymentModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return (
        mockPayments.find((p) => {
          if (filter?.orderId) {
            if (filter.orderId.$ne) {
              if (p.orderId.toString() === filter.orderId.$ne.toString()) return false;
            } else if (p.orderId.toString() !== filter.orderId.toString()) {
              return false;
            }
          }
          if (filter?.["refunds.idempotencyKey"]) {
            const key = filter["refunds.idempotencyKey"];
            if (!(p.refunds || []).some((r: any) => r.idempotencyKey === key)) return false;
          }
          if (filter?.gatewayOrderId && p.gatewayOrderId !== filter.gatewayOrderId) return false;
          if (filter?.gatewayPaymentId && p.gatewayPaymentId !== filter.gatewayPaymentId)
            return false;
          if (filter?.status) {
            if (typeof filter.status === "string" && p.status !== filter.status) return false;
            if (filter.status.$in && !filter.status.$in.includes(p.status)) return false;
          }
          return true;
        }) || null
      );
    })
  );

  MockPaymentModel.findById = vi.fn((id: any) =>
    mockQuery(() => {
      const idStr = id?.toString ? id.toString() : String(id);
      return mockPayments.find((p) => p._id.toString() === idStr) || null;
    })
  );

  MockPaymentModel.find = vi.fn((filter: any) =>
    mockQuery(() => {
      return mockPayments.filter((p) => {
        if (filter?.orderId && p.orderId.toString() !== filter.orderId.toString()) return false;
        return true;
      });
    })
  );

  return {
    Payment: MockPaymentModel,
  };
});

// 4. Mock WebhookEvent Model
vi.mock("../modules/payment/models/webhook-event.model", () => {
  const MockWebhookEventModel: any = function (data: any) {
    const doc: any = {
      ...data,
      _id: data._id || new mongoose.Types.ObjectId(),
      status: data.status || "processed",
      processedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      save: async function () {
        const idx = mockWebhookEvents.findIndex((e) => e.eventId === doc.eventId);
        doc.updatedAt = new Date();
        if (idx > -1) {
          mockWebhookEvents[idx] = doc;
        } else {
          mockWebhookEvents.push(doc);
        }
        return doc;
      },
    };
    return doc;
  };

  MockWebhookEventModel.findOne = vi.fn((filter: any) =>
    mockQuery(() => {
      return mockWebhookEvents.find((e) => e.eventId === filter.eventId) || null;
    })
  );

  MockWebhookEventModel.findOneAndUpdate = vi.fn(async (filter: any, update: any) => {
    const now = new Date();
    const match = mockWebhookEvents.find((e) => {
      if (filter._id && e._id.toString() !== filter._id.toString()) return false;
      if (filter.eventId && e.eventId !== filter.eventId) return false;
      if (filter.status && e.status !== filter.status) return false;
      if (filter.$or) {
        const orMatched = filter.$or.some((cond: any) => {
          if (cond.status && e.status !== cond.status) return false;
          if ("leaseExpiresAt" in cond) {
            if (cond.leaseExpiresAt === null) {
              return e.leaseExpiresAt == null;
            }
            if (cond.leaseExpiresAt?.$lte) {
              return (
                e.leaseExpiresAt != null &&
                new Date(e.leaseExpiresAt) <= new Date(cond.leaseExpiresAt.$lte)
              );
            }
          }
          return true;
        });
        if (!orMatched) return false;
      }
      return true;
    });
    if (!match) return null;
    if (update.$set) {
      Object.assign(match, update.$set);
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        match[k] = (match[k] || 0) + (v as number);
      }
    }
    match.updatedAt = now;
    return match;
  });

  return {
    WebhookEvent: MockWebhookEventModel,
  };
});

vi.mock("../modules/payment/models/payment-attempt.model", () => {
  const matchesFilter = (a: any, filter: any) => {
    if (!filter) return true;
    for (const [k, v] of Object.entries(filter)) {
      if (k === "status" && typeof v === "object" && v !== null && "$in" in v) {
        if (!(v as any).$in.includes(a.status)) return false;
      } else if (a[k]?.toString?.() !== (v as any)?.toString?.()) {
        return false;
      }
    }
    return true;
  };
  return {
    PaymentAttempt: {
      findOne: vi.fn((filter: any) =>
        mockQuery(() => mockPaymentAttempts.find((a) => matchesFilter(a, filter)) || null)
      ),
      find: vi.fn((filter: any) =>
        mockQuery(() => mockPaymentAttempts.filter((a) => matchesFilter(a, filter)))
      ),
      create: vi.fn(async (data: any) => {
        const doc = {
          ...data,
          _id: data._id || new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          save: async function () {
            return this;
          },
        };
        mockPaymentAttempts.push(doc);
        return doc;
      }),
      updateOne: vi.fn(async (filter: any, update: any) => {
        const match = mockPaymentAttempts.find((a) => matchesFilter(a, filter));
        if (match && update?.$set) Object.assign(match, update.$set);
        return { modifiedCount: match ? 1 : 0 };
      }),
      findOneAndUpdate: vi.fn(async (filter: any, update: any) => {
        const match = mockPaymentAttempts.find((a) => matchesFilter(a, filter));
        if (match && update?.$set) Object.assign(match, update.$set);
        return match || null;
      }),
    },
  };
});

describe("Phase K — Veyora Payment Integration Tests", () => {
  let app: any;
  const jwtSecret = env.JWT_ACCESS_SECRET || "veyora_jwt_access_secret_super_secure_32chars_min";
  const rzpKeySecret = env.RAZORPAY_KEY_SECRET || "rzp_test_VeyoraSecretKey456";
  const rzpWebhookSecret = env.RAZORPAY_WEBHOOK_SECRET || "rzp_webhook_secret_789";

  const adminToken = jwt.sign(
    {
      sub: new mongoose.Types.ObjectId().toString(),
      email: "finance@veyora.internal",
      role: "admin",
      permissions: ["manage:payments"],
      sessionId: mockAdminSessionId.toString(),
    },
    jwtSecret
  );

  const customerId = new mongoose.Types.ObjectId().toString();
  const customerToken = jwt.sign(
    {
      sub: (() => {
        mockPaymentCustomerIds.add(customerId);
        return customerId;
      })(),
      email: "ananya.patel@example.com",
      role: "customer",
      permissions: [],
      sessionId: mockCustomerSessionId.toString(),
    },
    jwtSecret
  );

  const otherCustomerId = new mongoose.Types.ObjectId().toString();
  const otherCustomerToken = jwt.sign(
    {
      sub: otherCustomerId,
      email: "other@example.com",
      role: "customer",
      permissions: [],
      sessionId: mockOtherSessionId.toString(),
    },
    jwtSecret
  );

  let testOrder: any;

  beforeEach(() => {
    app = createApp();
    mockOrders = [];
    mockPayments = [];
    mockPaymentAttempts = [];
    mockWebhookEvents = [];

    testOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "VYR-20261121-7788",
      userId: new mongoose.Types.ObjectId(customerId),
      guestId: null,
      customerEmail: "ananya.patel@example.com",
      customerName: "Ananya Patel",
      status: "pending",
      subtotal: 1500,
      discount: 0,
      shippingCost: 0,
      tax: 75,
      total: 1575,
      items: [
        {
          id: "item_1",
          productId: new mongoose.Types.ObjectId().toString(),
          sku: "VYR-SLK-RED-M",
          title: "Raw Silk Banarasi Kurti",
          price: 1500,
          quantity: 1,
        },
      ],
      shippingAddress: {
        firstName: "Ananya",
        lastName: "Patel",
        street: "74 Marina Boulevard",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "India",
        phone: "+91 98200 12345",
      },
      shippingMethod: "standard",
      statusHistory: [],
      save: async function () {
        const idx = mockOrders.findIndex((o) => o._id.toString() === testOrder._id.toString());
        if (idx > -1) mockOrders[idx] = testOrder;
        else mockOrders.push(testOrder);
        return testOrder;
      },
    };
    mockOrders.push(testOrder);
  });

  // ==========================================
  // 1. PAYMENT INITIATION
  // ==========================================
  describe("1. Payment Initiation (POST /api/v1/payments/initiate)", () => {
    it("should successfully initiate a payment order for an authenticated customer", async () => {
      const res = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
          provider: "razorpay",
          currency: "INR",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PAYMENT_ORDER_CREATED");
      expect(res.body.message).toBe("Payment order initiated successfully.");
      expect(res.body.data.orderId).toBe(testOrder._id.toString());
      expect(res.body.data.orderNumber).toBe(testOrder.orderNumber);
      expect(res.body.data.amount).toBe(1575);
      expect(res.body.data.amountSubunits).toBe(157500); // INR paise
      expect(res.body.data.currency).toBe("INR");
      expect(res.body.data.gatewayOrderId).toMatch(/^order_/);
      expect(res.body.data.keyId).toBeDefined();

      // Check payment record created in DB
      expect(mockPayments.length).toBe(1);
      expect(mockPayments[0].status).toBe("pending");
      expect(mockPayments[0].attemptCount).toBe(1);
      expect(mockPayments[0].gatewayOrderId).toBe(res.body.data.gatewayOrderId);
    });

    it("should reject payment initiation if requested by an unauthorized customer", async () => {
      const res = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${otherCustomerToken}`)
        .send({
          orderId: testOrder._id.toString(),
          provider: "razorpay",
        });

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("ORDER_NOT_FOUND");
      expect(mockPayments.length).toBe(0);
    });

    it("should reject payment initiation if the order is already cancelled or refunded", async () => {
      testOrder.status = "cancelled";

      const res = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("PAYMENT_ORDER_CREATION_FAILED");
      expect(res.body.message).toContain("terminal status");
    });

    it("should prevent double-settlement if order is already paid successfully (Idempotency)", async () => {
      // Simulate existing successful payment
      mockPayments.push({
        _id: new mongoose.Types.ObjectId(),
        orderId: testOrder._id,
        orderNumber: testOrder.orderNumber,
        status: "successful",
        amount: testOrder.total,
        currency: "INR",
      });

      const res = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
        });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("PAYMENT_ALREADY_SETTLED");
      expect(res.body.message).toContain("already been settled");
    });
  });

  // ==========================================
  // 2. SERVER-SIDE SIGNATURE VERIFICATION
  // ==========================================
  describe("2. Cryptographic Payment Verification (POST /api/v1/payments/verify)", () => {
    let gatewayOrderId: string;
    let gatewayPaymentId: string;

    beforeEach(async () => {
      // Initiate payment first
      const initRes = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
          provider: "razorpay",
        });

      gatewayOrderId = initRes.body.data.gatewayOrderId;
      gatewayPaymentId = `pay_${crypto.randomBytes(8).toString("hex")}`;
    });

    it("should verify genuine payment signature, transition payment to successful, and order to confirmed", async () => {
      // Generate genuine HMAC-SHA256 signature
      const validSignature = crypto
        .createHmac("sha256", rzpKeySecret)
        .update(`${gatewayOrderId}|${gatewayPaymentId}`)
        .digest("hex");

      const res = await request(app)
        .post("/api/v1/payments/verify")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
          gatewayOrderId,
          gatewayPaymentId,
          gatewaySignature: validSignature,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PAYMENT_VERIFIED");
      expect(res.body.message).toBe("Payment verified successfully.");
      expect(res.body.data.status).toBe("successful");

      // Verify payment DB record
      const payment = mockPayments.find((p) => p.gatewayOrderId === gatewayOrderId);
      expect(payment.status).toBe("successful");
      expect(payment.gatewayPaymentId).toBe(gatewayPaymentId);
      expect(payment.gatewaySignature).toBe(validSignature);

      // Verify Order transition: pending -> confirmed
      expect(testOrder.status).toBe("confirmed");
      expect(testOrder.statusHistory.length).toBe(1);
      expect(testOrder.statusHistory[0].toStatus).toBe("confirmed");
      expect(testOrder.statusHistory[0].reason).toMatch(/payment.*verified/i);
    });

    it("should reject tampered or invalid signature with 400 Bad Request and mark payment failed", async () => {
      const tamperedSignature = "tampered_fake_signature_hash_1234567890abcdef";

      const res = await request(app)
        .post("/api/v1/payments/verify")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
          gatewayOrderId,
          gatewayPaymentId,
          gatewaySignature: tamperedSignature,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("PAYMENT_SIGNATURE_INVALID");
      expect(res.body.message).toContain("Invalid gateway signature");

      // Payment record must be marked as failed with security error
      const payment = mockPayments.find((p) => p.gatewayOrderId === gatewayOrderId);
      expect(payment.status).toBe("failed");
      expect(payment.error.code).toBe("INVALID_SIGNATURE");

      // Order status MUST remain pending (never trust failed or tampered payment)
      expect(testOrder.status).toBe("pending");
      expect(testOrder.statusHistory.length).toBe(0);
    });
  });

  // ==========================================
  // 3. PAYMENT RETRY
  // ==========================================
  describe("3. Payment Retry (POST /api/v1/payments/retry)", () => {
    it("should increment attempt count and issue new gateway order on retry", async () => {
      // 1. Initial attempt
      const initRes = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
        });
      const firstGatewayOrderId = initRes.body.data.gatewayOrderId;

      // 2. Retry attempt
      const retryRes = await request(app)
        .post("/api/v1/payments/retry")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
        });

      expect(retryRes.status).toBe(200);
      expect(retryRes.body.success).toBe(true);
      expect(retryRes.body.code).toBe("PAYMENT_RETRY_INITIATED");
      expect(retryRes.body.message).toBe("Payment retry initiated successfully.");
      expect(retryRes.body.data.gatewayOrderId).toBeDefined();
      expect(firstGatewayOrderId).toBeDefined();

      // Attempt count should be 2
      expect(mockPayments[0].attemptCount).toBe(2);
      expect(mockPayments[0].status).toBe("pending");
    });
  });

  // ==========================================
  // 4. WEBHOOKS & IDEMPOTENCY
  // ==========================================
  describe("4. Webhook Processing & Idempotency (POST /api/v1/payments/webhook/razorpay)", () => {
    let gatewayOrderId: string;
    let gatewayPaymentId: string;

    beforeEach(async () => {
      // Initiate payment
      const initRes = await request(app)
        .post("/api/v1/payments/initiate")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          orderId: testOrder._id.toString(),
        });

      gatewayOrderId = initRes.body.data.gatewayOrderId;
      gatewayPaymentId = `pay_${crypto.randomBytes(8).toString("hex")}`;
    });

    it("should successfully process payment.captured webhook with valid HMAC signature", async () => {
      const eventId = `evt_${crypto.randomBytes(8).toString("hex")}`;
      const webhookPayload = {
        id: eventId,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: gatewayPaymentId,
              order_id: gatewayOrderId,
              amount: 157500,
              currency: "INR",
              status: "captured",
            },
          },
        },
      };

      const rawBody = JSON.stringify(webhookPayload);
      const signature = crypto.createHmac("sha256", rzpWebhookSecret).update(rawBody).digest("hex");

      const res = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PAYMENT_WEBHOOK_PROCESSED");
      expect(res.body.status).toBe("ok");
      expect(res.body.duplicate).toBeUndefined();

      // Payment marked successful
      const payment = mockPayments.find((p) => p.gatewayOrderId === gatewayOrderId);
      expect(payment.status).toBe("successful");
      expect(payment.gatewayPaymentId).toBe(gatewayPaymentId);

      // Order transitioned to confirmed
      expect(testOrder.status).toBe("confirmed");

      // Webhook event recorded in DB
      expect(mockWebhookEvents.length).toBe(1);
      expect(mockWebhookEvents[0].eventId).toBe(eventId);
      expect(mockWebhookEvents[0].status).toBe("processed");
    });

    it("should handle duplicate webhook delivery idempotently without repeated side-effects", async () => {
      const eventId = `evt_${crypto.randomBytes(8).toString("hex")}`;
      const webhookPayload = {
        id: eventId,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: gatewayPaymentId,
              order_id: gatewayOrderId,
              amount: 157500,
            },
          },
        },
      };

      const rawBody = JSON.stringify(webhookPayload);
      const signature = crypto.createHmac("sha256", rzpWebhookSecret).update(rawBody).digest("hex");

      // First delivery
      const res1 = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res1.status).toBe(200);
      expect(res1.body.code).toBe("PAYMENT_WEBHOOK_PROCESSED");
      expect(res1.body.duplicate).toBeUndefined();
      const statusHistoryLength = testOrder.statusHistory.length;

      // Duplicate delivery with identical eventId
      const res2 = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res2.status).toBe(200);
      expect(res2.body.code).toBe("PAYMENT_WEBHOOK_IGNORED");
      expect(res2.body.status).toBe("ok");
      expect(res2.body.duplicate).toBe(true);
      expect(res2.body.message).toContain("already processed");

      // Ensure no duplicate status history entries were added
      expect(testOrder.statusHistory.length).toBe(statusHistoryLength);
    });

    it("should reject an active processing webhook lease with HTTP 409", async () => {
      const eventId = `evt_active_${crypto.randomBytes(6).toString("hex")}`;
      mockWebhookEvents.push({
        _id: new mongoose.Types.ObjectId(),
        eventId,
        provider: "razorpay",
        eventType: "payment.captured",
        status: "processing",
        processingAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        attemptCount: 1,
      });

      const rawBody = JSON.stringify({ id: eventId, event: "payment.captured", payload: {} });
      const signature = crypto.createHmac("sha256", rzpWebhookSecret).update(rawBody).digest("hex");

      const res = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error?.code || res.body.code).toBe("WEBHOOK_IN_PROGRESS");
    });

    it("should persist failed status and return non-2xx HTTP 500 when webhook business processing fails", async () => {
      const eventId = `evt_fail_${crypto.randomBytes(6).toString("hex")}`;
      const rawBody = JSON.stringify({
        id: eventId,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: gatewayPaymentId,
              order_id: gatewayOrderId,
              amount: 157500,
            },
          },
        },
      });
      const signature = crypto.createHmac("sha256", rzpWebhookSecret).update(rawBody).digest("hex");

      const failingOrderSave = vi.spyOn(
        mockOrders.find((o) => o._id.toString() === testOrder._id.toString()),
        "save"
      );
      failingOrderSave.mockRejectedValueOnce(new Error("Simulated DB failure during webhook"));

      const res = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error?.code || res.body.code).toBe("WEBHOOK_PROCESSING_FAILED");

      const stored = mockWebhookEvents.find((e) => e.eventId === eventId);
      expect(stored?.status).toBe("failed");
      expect(stored?.error).toContain("Simulated DB failure");

      // Retry after transient failure should succeed with HTTP 200
      const retryRes = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(retryRes.status).toBe(200);
      expect(retryRes.body.success).toBe(true);
      expect(retryRes.body.code).toBe("PAYMENT_WEBHOOK_PROCESSED");
      expect(stored?.status).toBe("processed");
      expect(stored?.attemptCount).toBe(2);
    });

    it("should update payment status to failed on payment.failed webhook event", async () => {
      const eventId = `evt_${crypto.randomBytes(8).toString("hex")}`;
      const webhookPayload = {
        id: eventId,
        event: "payment.failed",
        payload: {
          payment: {
            entity: {
              id: gatewayPaymentId,
              order_id: gatewayOrderId,
              error_code: "BAD_REQUEST_ERROR",
              error_description: "Card has insufficient funds",
            },
          },
        },
      };

      const rawBody = JSON.stringify(webhookPayload);
      const signature = crypto.createHmac("sha256", rzpWebhookSecret).update(rawBody).digest("hex");

      const res = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe("PAYMENT_WEBHOOK_PROCESSED");

      const payment = mockPayments.find((p) => p.gatewayOrderId === gatewayOrderId);
      expect(payment.status).toBe("failed");
      expect(payment.error.code).toBe("BAD_REQUEST_ERROR");
      expect(payment.error.description).toContain("insufficient funds");
    });

    it("should reject webhook with invalid signature with 401 Unauthorized", async () => {
      const rawBody = JSON.stringify({ event: "payment.captured" });
      const badSignature = "invalid_webhook_hmac_signature";

      const res = await request(app)
        .post("/api/v1/payments/webhook/razorpay")
        .set("x-razorpay-signature", badSignature)
        .set("Content-Type", "application/json")
        .send(rawBody);

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("PAYMENT_WEBHOOK_SIGNATURE_INVALID");
      expect(res.body.message).toContain("Invalid webhook signature");
    });
  });

  // ==========================================
  // 5. REFUND PROCESSING
  // ==========================================
  describe("5. Refund Processing (POST /api/v1/admin/payments/:orderId/refund)", () => {
    let paymentRecord: any;

    beforeEach(async () => {
      // Setup order in confirmed state with a successful payment
      testOrder.status = "confirmed";
      paymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: testOrder._id,
        orderNumber: testOrder.orderNumber,
        userId: testOrder.userId,
        provider: "razorpay",
        gatewayOrderId: "order_test_settled_123",
        gatewayPaymentId: "pay_test_settled_456",
        amount: testOrder.total,
        currency: "INR",
        status: "successful",
        attemptCount: 1,
        refunds: [],
        save: async function () {
          const idx = mockPayments.findIndex(
            (p) => p._id.toString() === paymentRecord._id.toString()
          );
          if (idx > -1) mockPayments[idx] = paymentRecord;
          else mockPayments.push(paymentRecord);
          return paymentRecord;
        },
      };
      mockPayments.push(paymentRecord);

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const parsedBody =
          typeof init?.body === "string" ? (JSON.parse(init.body) as { amount?: number }) : {};
        return new Response(
          JSON.stringify({
            id: `rfnd_mock_${Date.now()}`,
            entity: "refund",
            payment_id: paymentRecord.gatewayPaymentId,
            amount: parsedBody.amount ?? 157500,
            currency: "INR",
            status: "processed",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      });
    });

    it("should allow admin to issue a full refund, transitioning order and payment to refunded", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "rfnd_full_test_key_001")
        .send({
          reason: "Garment damaged during atelier fitting inspection",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("REFUND_PROCESSED");
      expect(res.body.message).toBe("Refund processed successfully.");
      expect(res.body.data.amount).toBe(1575);
      expect(res.body.data.status).toBe("processed");

      // Verify payment model
      expect(paymentRecord.status).toBe("refunded");
      expect(paymentRecord.refunds.length).toBe(1);
      expect(paymentRecord.refunds[0].amount).toBe(1575);

      // Verify order transitioned to refunded
      expect(testOrder.status).toBe("refunded");
    });

    it("should allow partial refund, transitioning payment to partially_refunded", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "rfnd_partial_test_key_001")
        .send({
          amount: 500,
          reason: "Courtesy goodwill credit for delayed delivery",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("REFUND_PROCESSED");
      expect(res.body.data.amount).toBe(500);

      expect(paymentRecord.status).toBe("partially_refunded");
      expect(paymentRecord.refunds.length).toBe(1);
      expect(paymentRecord.refunds[0].amount).toBe(500);
    });

    it("should reject refund request exceeding total paid balance", async () => {
      // First refund $1575 fully
      paymentRecord.refunds.push({
        refundId: "ref_1",
        gatewayRefundId: "rfnd_1",
        amount: 1575,
        status: "processed",
      });
      paymentRecord.status = "refunded";

      const res = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "rfnd_excess_test_key_001")
        .send({
          amount: 100,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("REFUND_ALREADY_PROCESSED");
      expect(res.body.message).toContain("already been fully refunded");
    });

    it("should reject missing or malformed refund idempotency key with 400", async () => {
      const missingRes = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ amount: 200, reason: "Missing key" });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.code).toBe("REFUND_IDEMPOTENCY_KEY_INVALID");

      const shortRes = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Idempotency-Key", "short")
        .send({ amount: 200, reason: "Too short" });
      expect(shortRes.status).toBe(400);
      expect(shortRes.body.code).toBe("REFUND_IDEMPOTENCY_KEY_INVALID");
    });

    it("should reject customer attempts to access admin refund endpoint with 403 Forbidden", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/payments/${testOrder._id.toString()}/refund`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          reason: "Customer self-refund attempt",
        });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe("FORBIDDEN");
    });
  });

  // ==========================================
  // 6. PAYMENT STATUS RETRIEVAL
  // ==========================================
  describe("6. Payment Status Retrieval (GET /api/v1/payments/status/:orderId)", () => {
    it("should return detailed payment summary for order owner", async () => {
      mockPayments.push({
        _id: new mongoose.Types.ObjectId(),
        orderId: testOrder._id,
        orderNumber: testOrder.orderNumber,
        userId: testOrder.userId,
        provider: "razorpay",
        gatewayOrderId: "order_summary_123",
        gatewayPaymentId: "pay_summary_456",
        amount: testOrder.total,
        currency: "INR",
        status: "successful",
        attemptCount: 1,
        refunds: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app)
        .get(`/api/v1/payments/status/${testOrder._id.toString()}`)
        .set("Authorization", `Bearer ${customerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.code).toBe("PAYMENT_DETAILS_FETCHED");
      expect(res.body.message).toBe("Payment details retrieved successfully.");
      expect(res.body.data.orderId).toBe(testOrder._id.toString());
      expect(res.body.data.orderNumber).toBe(testOrder.orderNumber);
      expect(res.body.data.status).toBe("successful");
      expect(res.body.data.amount).toBe(1575);
      expect(res.body.data.refunds.length).toBe(0);
    });
  });

  // ==========================================
  // 7. RECOVERABLE REFUND INTENTS (ADMIN)
  // ==========================================
  describe("7. Recoverable Refund Intents (GET /api/v1/admin/payments/:orderId/refund-intents/recoverable)", () => {
    let testOrder: any;
    let paymentRecord: any;

    beforeEach(() => {
      testOrder = {
        _id: new mongoose.Types.ObjectId(),
        orderNumber: "VEY-2026-REC01",
        userId: customerId,
        total: 2000,
        status: "delivered",
        paymentStatus: "paid",
        statusHistory: [],
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockOrders.push(testOrder);

      paymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: testOrder._id,
        orderNumber: testOrder.orderNumber,
        userId: testOrder.userId,
        provider: "razorpay",
        gatewayOrderId: "order_rec_123",
        gatewayPaymentId: "pay_rec_456",
        amount: 2000,
        currency: "INR",
        status: "successful",
        attemptCount: 1,
        refunds: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn(async function (this: any) {
          return this;
        }),
      };
      mockPayments.push(paymentRecord);

      vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const parsedBody =
          typeof init?.body === "string" ? (JSON.parse(init.body) as { amount?: number }) : {};
        return new Response(
          JSON.stringify({
            id: `rfnd_mock_${Date.now()}`,
            entity: "refund",
            payment_id: paymentRecord.gatewayPaymentId,
            amount: parsedBody.amount ?? 157500,
            currency: "INR",
            status: "processed",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      });
    });

    it("returns an empty list when no unresolved refund intents exist without creating any intent", async () => {
      paymentRecord.refunds.push(
        {
          refundId: "ref_done_1",
          idempotencyKey: "rfnd_done_key_0001",
          gatewayRefundId: "rfnd_gw_1",
          amount: 500,
          reason: "Processed partial",
          status: "processed",
          createdAt: new Date("2026-01-01T10:00:00.000Z"),
        },
        {
          refundId: "ref_fail_1",
          idempotencyKey: "rfnd_fail_key_0001",
          gatewayRefundId: null,
          amount: 500,
          reason: "Failed attempt",
          status: "failed",
          createdAt: new Date("2026-01-02T10:00:00.000Z"),
        }
      );

      const res = await request(app)
        .get(`/api/v1/admin/payments/${testOrder._id.toString()}/refund-intents/recoverable`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual({
        orderId: testOrder._id.toString(),
        orderNumber: testOrder.orderNumber,
        paymentId: paymentRecord._id.toString(),
        recoverableIntents: [],
      });
      expect(paymentRecord.refunds.length).toBe(2);
    });

    it("returns existing intent and ambiguous refund intents sorted newest first", async () => {
      paymentRecord.refunds.push(
        {
          refundId: "ref_intent_old",
          idempotencyKey: "rfnd_intent_key_001",
          gatewayRefundId: null,
          amount: 400,
          reason: "First partial attempt",
          status: "intent",
          createdAt: new Date("2026-01-02T10:00:00.000Z"),
        },
        {
          refundId: "ref_ambig_new",
          idempotencyKey: "rfnd_ambig_key_002",
          gatewayRefundId: null,
          amount: 600,
          reason: "Timed out gateway call",
          status: "ambiguous",
          createdAt: new Date("2026-01-03T12:00:00.000Z"),
        },
        {
          refundId: "ref_processed_ignore",
          idempotencyKey: "rfnd_proc_key_003",
          gatewayRefundId: "rfnd_gw_99",
          amount: 200,
          reason: "Already settled",
          status: "processed",
          createdAt: new Date("2026-01-04T12:00:00.000Z"),
        }
      );

      const res = await request(app)
        .get(`/api/v1/admin/payments/${testOrder._id.toString()}/refund-intents/recoverable`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.recoverableIntents).toEqual([
        {
          refundId: "ref_ambig_new",
          idempotencyKey: "rfnd_ambig_key_002",
          amount: 600,
          reason: "Timed out gateway call",
          status: "ambiguous",
          createdAt: "2026-01-03T12:00:00.000Z",
          requiresReconciliation: true,
        },
        {
          refundId: "ref_intent_old",
          idempotencyKey: "rfnd_intent_key_001",
          amount: 400,
          reason: "First partial attempt",
          status: "intent",
          createdAt: "2026-01-02T10:00:00.000Z",
          requiresReconciliation: false,
        },
      ]);
      expect(paymentRecord.refunds.length).toBe(3);
    });

    it("rejects unauthenticated and customer access with 401/403", async () => {
      const unauthRes = await request(app).get(
        `/api/v1/admin/payments/${testOrder._id.toString()}/refund-intents/recoverable`
      );
      expect(unauthRes.status).toBe(401);

      const customerRes = await request(app)
        .get(`/api/v1/admin/payments/${testOrder._id.toString()}/refund-intents/recoverable`)
        .set("Authorization", `Bearer ${customerToken}`);
      expect(customerRes.status).toBe(403);
      expect(customerRes.body.code).toBe("FORBIDDEN");
    });

    it("returns 404 when order or payment record is missing", async () => {
      const missingOrderRes = await request(app)
        .get(
          `/api/v1/admin/payments/${new mongoose.Types.ObjectId().toString()}/refund-intents/recoverable`
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(missingOrderRes.status).toBe(404);

      mockPayments.pop();
      const missingPaymentRes = await request(app)
        .get(`/api/v1/admin/payments/${testOrder._id.toString()}/refund-intents/recoverable`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(missingPaymentRes.status).toBe(404);
    });
  });
});
