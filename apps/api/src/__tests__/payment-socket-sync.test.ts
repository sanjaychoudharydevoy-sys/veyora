import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { SOCKET_EVENTS, SOCKET_ROOMS } from "@veyora/config";
import { authorizeAndJoinOrderRoom, socketServer } from "../infrastructure/socket/socket-server";
import { eventPublisher } from "../infrastructure/events/event-publisher";
import { Order } from "../modules/checkout/models/order.model";

describe("RZP-013 — Socket.IO Payment Status Synchronization", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects unauthorized users trying to join another user's order room", async () => {
    const orderId = new Types.ObjectId().toString();
    const ownerId = new Types.ObjectId().toString();
    const attackerId = new Types.ObjectId().toString();

    vi.spyOn(Order, "findById").mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: orderId, userId: new Types.ObjectId(ownerId) }),
      }),
    } as never);

    const mockSocket = { id: "sock-1", join: vi.fn() };
    const ack = vi.fn();

    const allowed = await authorizeAndJoinOrderRoom(
      mockSocket,
      { id: attackerId, email: "attacker@example.com", role: "customer", permissions: [] },
      orderId,
      ack
    );

    expect(allowed).toBe(false);
    expect(mockSocket.join).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith({ ok: false, error: "Forbidden" });
  });

  it("rejects invalid order IDs before querying database", async () => {
    const findSpy = vi.spyOn(Order, "findById");
    const mockSocket = { id: "sock-2", join: vi.fn() };
    const ack = vi.fn();

    const allowed = await authorizeAndJoinOrderRoom(
      mockSocket,
      {
        id: new Types.ObjectId().toString(),
        email: "user@example.com",
        role: "customer",
        permissions: [],
      },
      "not-an-object-id",
      ack
    );

    expect(allowed).toBe(false);
    expect(findSpy).not.toHaveBeenCalled();
    expect(mockSocket.join).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith({ ok: false, error: "Invalid order ID" });
  });

  it("allows the order owner and admins to join the order room", async () => {
    const orderId = new Types.ObjectId().toString();
    const ownerId = new Types.ObjectId().toString();

    vi.spyOn(Order, "findById").mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: orderId, userId: new Types.ObjectId(ownerId) }),
      }),
    } as never);

    const ownerSocket = { id: "sock-owner", join: vi.fn() };
    const ownerAck = vi.fn();
    const ownerAllowed = await authorizeAndJoinOrderRoom(
      ownerSocket,
      { id: ownerId, email: "owner@example.com", role: "customer", permissions: [] },
      orderId,
      ownerAck
    );

    expect(ownerAllowed).toBe(true);
    expect(ownerSocket.join).toHaveBeenCalledWith(SOCKET_ROOMS.order(orderId));
    expect(ownerAck).toHaveBeenCalledWith({ ok: true });

    const adminSocket = { id: "sock-admin", join: vi.fn() };
    const adminAck = vi.fn();
    const adminAllowed = await authorizeAndJoinOrderRoom(
      adminSocket,
      {
        id: new Types.ObjectId().toString(),
        email: "admin@example.com",
        role: "admin",
        permissions: [],
      },
      orderId,
      adminAck
    );

    expect(adminAllowed).toBe(true);
    expect(adminSocket.join).toHaveBeenCalledWith(SOCKET_ROOMS.order(orderId));
    expect(adminAck).toHaveBeenCalledWith({ ok: true });
  });

  it("emits PAYMENT_UPDATED to user, order, and adminPayments rooms", () => {
    const emitMock = vi.fn();
    const toMock = vi.fn().mockReturnValue({ emit: emitMock });
    vi.spyOn(socketServer, "getIO").mockReturnValue({ to: toMock } as never);

    eventPublisher.publishPaymentUpdate(
      {
        id: "pay-1",
        orderId: "ord-1",
        status: "successful",
        amount: 2499,
        userId: "user-1",
      },
      "payment.captured"
    );

    expect(toMock).toHaveBeenCalledWith(SOCKET_ROOMS.user("user-1"));
    expect(toMock).toHaveBeenCalledWith(SOCKET_ROOMS.order("ord-1"));
    expect(toMock).toHaveBeenCalledWith(SOCKET_ROOMS.adminPayments);
    expect(emitMock).toHaveBeenCalledWith(
      SOCKET_EVENTS.SERVER_TO_CLIENT.PAYMENT_UPDATED,
      expect.objectContaining({
        paymentId: "pay-1",
        orderId: "ord-1",
        status: "successful",
        amount: 2499,
        eventType: "payment.captured",
      })
    );
  });
});
