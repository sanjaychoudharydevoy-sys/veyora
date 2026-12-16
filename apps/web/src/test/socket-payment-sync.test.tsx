import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SOCKET_EVENTS } from "@veyora/config";
import { SocketProvider } from "../providers/socket-provider";
import { cartKeys, orderKeys, paymentKeys } from "../lib/api/query-keys";

const handlers = new Map<string, Array<(...args: unknown[]) => void>>();

const mockSocket = {
  on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
    const list = handlers.get(event) ?? [];
    list.push(cb);
    handlers.set(event, list);
  }),
  off: vi.fn(),
  emit: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock("socket.io-client", () => ({
  io: vi.fn(() => mockSocket),
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: (selector: (s: { isAuthenticated: boolean; user: { id: string } }) => unknown) =>
    selector({ isAuthenticated: true, user: { id: "user-123" } }),
}));

const notifyInfoMock = vi.fn();
vi.mock("@/lib/notifications", () => ({
  notifyInfo: (...args: unknown[]) => notifyInfoMock(...args),
}));

function triggerSocketEvent(event: string, ...args: unknown[]) {
  const list = handlers.get(event) ?? [];
  for (const cb of list) {
    cb(...args);
  }
}

describe("RZP-013 — Storefront SocketProvider Payment Sync", () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it("invalidates payment, order, and cart queries on PAYMENT_UPDATED without duplicate toasts, and refetches active queries on connect", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const refetchSpy = vi.spyOn(queryClient, "refetchQueries");

    render(
      <QueryClientProvider client={queryClient}>
        <SocketProvider>
          <div>child</div>
        </SocketProvider>
      </QueryClientProvider>
    );

    act(() => {
      triggerSocketEvent("connect");
    });

    expect(refetchSpy).toHaveBeenCalledWith({ queryKey: paymentKeys.all, type: "active" });
    expect(refetchSpy).toHaveBeenCalledWith({ queryKey: orderKeys.all, type: "active" });

    act(() => {
      triggerSocketEvent(SOCKET_EVENTS.SERVER_TO_CLIENT.PAYMENT_UPDATED, {
        orderId: "ord-999",
        status: "successful",
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: paymentKeys.status("ord-999") });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: orderKeys.all });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: cartKeys.current() });
    expect(notifyInfoMock).not.toHaveBeenCalled();
  });
});
