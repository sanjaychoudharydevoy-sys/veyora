import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PaymentStatusBadge, RefundStatusBadge } from "@/components/orders/payment-status-badge";
import { OrdersListClient } from "@/app/orders/orders-list-client";
import { adminOrdersApi } from "@/lib/api/admin-orders-api";
import { adminPaymentApi } from "@/lib/api/admin-payment-api";

vi.mock("@/lib/api/admin-orders-api", () => ({
  adminOrdersApi: {
    listOrders: vi.fn(),
    getOrder: vi.fn(),
    updateOrderStatus: vi.fn(),
    cancelOrder: vi.fn(),
  },
}));

vi.mock("@/lib/api/admin-payment-api", () => ({
  adminPaymentApi: {
    refundPayment: vi.fn(),
    getRecoverableRefundIntents: vi.fn(),
    getPaymentStatus: vi.fn(),
    reconcilePayment: vi.fn(),
  },
}));

vi.mock("@/lib/notifications", () => ({
  notifyApiError: vi.fn(),
  notifyApiSuccess: vi.fn(),
}));

describe("RZP-012 — Admin Payment Management & Badges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders separate payment and refund status badges accurately", () => {
    render(
      <div>
        <PaymentStatusBadge status="successful" />
        <PaymentStatusBadge status="processing" />
        <PaymentStatusBadge status="partially_refunded" />
        <RefundStatusBadge status="pending" />
        <RefundStatusBadge status="failed" />
      </div>
    );

    expect(screen.getByText("Captured")).toBeInTheDocument();
    expect(screen.getByText("Pending Verification")).toBeInTheDocument();
    expect(screen.getByText("Partially Refunded")).toBeInTheDocument();
    expect(screen.getByText("Refund Pending")).toBeInTheDocument();
    expect(screen.getByText("Refund Failed")).toBeInTheDocument();
  });

  it("displays gateway payment details and triggers reconcilePayment from Order Details", async () => {
    vi.mocked(adminOrdersApi.listOrders).mockResolvedValue({
      items: [
        {
          id: "ord_admin_1",
          orderNumber: "VEY-2026-ADMIN-101",
          customerName: "Kavya",
          customerEmail: "kavya@veyora.test",
          status: "confirmed",
          shippingMethod: "standard",
          subtotal: 1999,
          discount: 0,
          shippingCost: 0,
          tax: 0,
          total: 1999,
          items: [],
          shippingAddress: {
            firstName: "Kavya",
            lastName: "Nair",
            street: "12 MG Road",
            city: "Jaipur",
            state: "RJ",
            postalCode: "302001",
            country: "India",
            phone: "9876543210",
          },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    } as never);

    vi.mocked(adminPaymentApi.getPaymentStatus).mockResolvedValue({
      id: "pay_admin_1",
      orderId: "ord_admin_1",
      orderNumber: "VEY-2026-ADMIN-101",
      provider: "razorpay",
      gatewayOrderId: "order_rzp_adm_1",
      gatewayPaymentId: "pay_rzp_adm_1",
      amount: 1999,
      currency: "INR",
      status: "successful",
      attemptCount: 1,
      refunds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.mocked(adminPaymentApi.reconcilePayment).mockResolvedValue({
      orderId: "ord_admin_1",
      reconciled: false,
      outcome: "unchanged",
      paymentStatus: "successful",
      orderStatus: "confirmed",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <OrdersListClient />
      </QueryClientProvider>
    );

    const detailsBtn = await screen.findByRole("button", { name: /details/i });
    fireEvent.click(detailsBtn);

    await waitFor(() => {
      expect(screen.getByText("order_rzp_adm_1")).toBeInTheDocument();
      expect(screen.getByText("pay_rzp_adm_1")).toBeInTheDocument();
    });

    const reconcileBtn = screen.getByRole("button", { name: /reconcile payment/i });
    fireEvent.click(reconcileBtn);

    await waitFor(() => {
      expect(adminPaymentApi.reconcilePayment).toHaveBeenCalledWith("ord_admin_1");
    });
  });
});
