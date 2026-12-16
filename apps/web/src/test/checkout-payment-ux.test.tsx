import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CheckoutPage from "@/app/checkout/page";

const { mockGetOrder, mockGetPaymentStatus } = vi.hoisted(() => ({
  mockGetOrder: vi.fn(),
  mockGetPaymentStatus: vi.fn(),
}));

vi.mock("@/lib/api/checkout-api", () => ({
  checkoutApi: {
    getOrder: mockGetOrder,
    validateCheckout: vi.fn(),
    createOrder: vi.fn(),
  },
}));

vi.mock("@/lib/api/payment-api", () => ({
  paymentApi: {
    getPaymentStatus: mockGetPaymentStatus,
    initiatePayment: vi.fn(),
    verifyPayment: vi.fn(),
    retryPayment: vi.fn(),
  },
}));

vi.mock("@/lib/hooks/use-cart", () => ({
  useCart: () => ({
    items: [],
    totals: {
      subtotal: 0,
      discount: 0,
      shipping: 0,
      estimatedTax: 0,
      total: 0,
      itemCount: 0,
      freeShippingThreshold: 150,
      amountToFreeShipping: 150,
    },
    clearCart: vi.fn(),
  }),
}));

vi.mock("@/lib/hooks/use-checkout", () => ({
  useCheckout: () => ({
    validation: null,
    isValid: true,
    warnings: [],
    shippingOptions: [],
    totals: null,
    placeOrderAsync: vi.fn(),
    isPlacingOrder: false,
  }),
}));

vi.mock("@/lib/hooks/use-addresses", () => ({
  useAddresses: () => ({
    addresses: [],
    createAddressAsync: vi.fn(),
  }),
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: () => ({
    user: { id: "user_1", email: "buyer@veyora.test", firstName: "Riya", lastName: "Sen" },
    isAuthenticated: true,
  }),
}));

function renderCheckout() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CheckoutPage />
    </QueryClientProvider>
  );
}

describe("RZP-010 — Storefront Payment Status UX & Refresh Recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/checkout");
  });

  it("recovers processing/authorized payment on refresh via ?orderId= without showing failure", async () => {
    window.history.replaceState(null, "", "/checkout?orderId=ord_recover_1");
    mockGetOrder.mockResolvedValueOnce({
      id: "ord_recover_1",
      orderNumber: "VY-2026-9001",
      status: "pending",
      total: 1499,
      items: [],
      shippingAddress: {},
    });
    mockGetPaymentStatus.mockResolvedValueOnce({
      id: "pay_1",
      orderId: "ord_recover_1",
      orderNumber: "VY-2026-9001",
      provider: "razorpay",
      gatewayOrderId: "order_rzp_1",
      amount: 1499,
      currency: "INR",
      status: "processing",
      attemptCount: 1,
      refunds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    renderCheckout();

    await waitFor(() => {
      expect(screen.getByText(/Checking Payment Status/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        /still checking your payment status\. Please don't make another payment yet/i
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Check Payment Status/i })).toBeInTheDocument();
  });

  it("recovers confirmed order on refresh when payment status is successful", async () => {
    window.history.replaceState(null, "", "/checkout?orderId=ord_recover_2");
    mockGetOrder.mockResolvedValueOnce({
      id: "ord_recover_2",
      orderNumber: "VY-2026-9002",
      status: "confirmed",
      total: 1999,
      customerEmail: "buyer@veyora.test",
      items: [],
      shippingAddress: {},
    });
    mockGetPaymentStatus.mockResolvedValueOnce({
      id: "pay_2",
      orderId: "ord_recover_2",
      orderNumber: "VY-2026-9002",
      provider: "razorpay",
      gatewayOrderId: "order_rzp_2",
      gatewayPaymentId: "pay_rzp_2",
      amount: 1999,
      currency: "INR",
      status: "successful",
      attemptCount: 1,
      refunds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    renderCheckout();

    await waitFor(() => {
      expect(screen.getByText(/VY-2026-9002/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Payment could not be completed/i)).not.toBeInTheDocument();
  });

  it("does not emit a premature success toast when useCheckout creates a pending order", async () => {
    const notifications = await import("@/lib/notifications");
    const successSpy = vi.spyOn(notifications, "notifyApiSuccess");
    const { useCheckout: realUseCheckout } = await vi.importActual<
      typeof import("@/lib/hooks/use-checkout")
    >("@/lib/hooks/use-checkout");
    const { checkoutApi } = await import("@/lib/api/checkout-api");
    vi.mocked(checkoutApi.createOrder).mockResolvedValueOnce({
      id: "ord_pending_toast",
      orderNumber: "VY-2026-9003",
      status: "pending",
      total: 1000,
    } as never);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Probe() {
      const { placeOrderAsync } = realUseCheckout("standard");
      return (
        <button type="button" onClick={() => placeOrderAsync({} as never)}>
          Place
        </button>
      );
    }

    const { getByRole } = render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>
    );
    getByRole("button", { name: "Place" }).click();

    await waitFor(() => {
      expect(checkoutApi.createOrder).toHaveBeenCalledTimes(1);
    });
    expect(successSpy).not.toHaveBeenCalled();
    successSpy.mockRestore();
  });
});
