import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OrdersListClient } from "@/app/orders/orders-list-client";
import { adminOrdersApi } from "@/lib/api/admin-orders-api";
import { adminPaymentApi } from "@/lib/api/admin-payment-api";
import type { OrderDto } from "@veyora/types";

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

const sampleOrder: OrderDto = {
  id: "65f000000000000000000001",
  orderNumber: "VEY-2026-ADMIN-001",
  customerName: "Ananya Rao",
  customerEmail: "ananya@veyora.test",
  status: "delivered",
  shippingMethod: "standard",
  subtotal: 1500,
  discount: 0,
  shippingCost: 75,
  tax: 0,
  total: 1575,
  items: [
    {
      id: "item_1",
      productId: "prod_1",
      variantId: "var_1",
      title: "Silk Kurta",
      sku: "SK-01",
      quantity: 1,
      price: 1500,
      subtotal: 1500,
      size: "M",
      color: "Ivory",
    },
  ],
  shippingAddress: {
    id: "addr_1",
    firstName: "Ananya",
    lastName: "Rao",
    phone: "9876543210",
    street: "12 MG Road",
    city: "Bengaluru",
    state: "KA",
    postalCode: "560001",
    country: "IN",
    isDefault: true,
  },
  billingAddress: {
    id: "addr_1",
    firstName: "Ananya",
    lastName: "Rao",
    phone: "9876543210",
    street: "12 MG Road",
    city: "Bengaluru",
    state: "KA",
    postalCode: "560001",
    country: "IN",
    isDefault: true,
  },
  statusHistory: [],
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-01-10T10:00:00.000Z",
};

function renderOrdersPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <OrdersListClient />
    </QueryClientProvider>
  );
}

async function openRefundModalForSampleOrder() {
  const detailsBtn = await screen.findByRole("button", { name: /details/i });
  fireEvent.click(detailsBtn);
  const openRefundBtn = await screen.findByRole("button", { name: /issue gateway refund/i });
  fireEvent.click(openRefundBtn);
}

describe("Task 04.3.3 — Admin Refund Intent Recovery UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminOrdersApi.listOrders).mockResolvedValue({
      items: [sampleOrder],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    } as unknown as Awaited<ReturnType<typeof adminOrdersApi.listOrders>>);
  });

  it("recovers an existing ambiguous refund intent after modal reopen/refresh, locks amount & reason, and reconciles with original idempotencyKey", async () => {
    vi.mocked(adminPaymentApi.getRecoverableRefundIntents).mockResolvedValue({
      orderId: sampleOrder.id,
      orderNumber: sampleOrder.orderNumber,
      paymentId: "pay_001",
      recoverableIntents: [
        {
          refundId: "ref_ambig_123",
          idempotencyKey: "rfnd_original_stable_key_001",
          amount: 500,
          reason: "Partial fabric defect",
          status: "ambiguous",
          createdAt: "2026-01-11T10:00:00.000Z",
          requiresReconciliation: true,
        },
      ],
    });

    vi.mocked(adminPaymentApi.refundPayment).mockResolvedValue({
      refundId: "ref_ambig_123",
      gatewayRefundId: "rfnd_gw_999",
      orderId: sampleOrder.id,
      amount: 500,
      reason: "Partial fabric defect",
      status: "processed",
      createdAt: "2026-01-11T10:00:00.000Z",
    });

    renderOrdersPage();
    await openRefundModalForSampleOrder();

    expect(
      await screen.findByText(/Ambiguous Gateway State — Reconciliation Required/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/rfnd_original_stable_key_001/)).toBeInTheDocument();

    const amountInput = screen.getByLabelText(/Refund Amount/i) as HTMLInputElement;
    const reasonInput = screen.getByLabelText(/Reason for Refund/i) as HTMLInputElement;
    expect(amountInput.value).toBe("500.00");
    expect(reasonInput.value).toBe("Partial fabric defect");
    expect(amountInput).toBeDisabled();
    expect(reasonInput).toBeDisabled();

    const reconcileBtn = screen.getByRole("button", { name: /Reconcile & Retry Refund/i });
    fireEvent.click(reconcileBtn);

    await waitFor(() => {
      expect(adminPaymentApi.refundPayment).toHaveBeenCalledTimes(1);
    });
    expect(adminPaymentApi.refundPayment).toHaveBeenCalledWith(sampleOrder.id, {
      amount: 500,
      reason: "Partial fabric defect",
      idempotencyKey: "rfnd_original_stable_key_001",
    });
  });

  it("generates one key when no recoverable intent exists and reuses the exact same key on retry after failure", async () => {
    vi.mocked(adminPaymentApi.getRecoverableRefundIntents).mockResolvedValue({
      orderId: sampleOrder.id,
      orderNumber: sampleOrder.orderNumber,
      paymentId: "pay_001",
      recoverableIntents: [],
    });

    vi.mocked(adminPaymentApi.refundPayment)
      .mockRejectedValueOnce(new Error("Gateway timeout"))
      .mockResolvedValueOnce({
        refundId: "ref_new_1",
        gatewayRefundId: "rfnd_gw_100",
        orderId: sampleOrder.id,
        amount: 1575,
        reason: "Customer return",
        status: "processed",
        createdAt: "2026-01-11T10:00:00.000Z",
      });

    renderOrdersPage();
    await openRefundModalForSampleOrder();

    expect(await screen.findByText(/No unresolved refund intents found/i)).toBeInTheDocument();
    const amountInput = screen.getByLabelText(/Refund Amount/i) as HTMLInputElement;
    const reasonInput = screen.getByLabelText(/Reason for Refund/i) as HTMLInputElement;
    expect(amountInput).not.toBeDisabled();
    expect(reasonInput).not.toBeDisabled();

    fireEvent.change(reasonInput, { target: { value: "Customer return" } });

    const submitBtn = screen.getByRole("button", { name: /Authorize Refund/i });
    fireEvent.click(submitBtn);

    expect(await screen.findByText(/Refund Attempt Failed/i)).toBeInTheDocument();
    expect(adminPaymentApi.refundPayment).toHaveBeenCalledTimes(1);
    const firstKey = vi.mocked(adminPaymentApi.refundPayment).mock.calls[0]?.[1].idempotencyKey;
    expect(firstKey).toBeDefined();
    expect(firstKey!.length).toBeGreaterThanOrEqual(10);

    // Retry should send the exact same idempotencyKey
    fireEvent.click(screen.getByRole("button", { name: /Authorize Refund/i }));
    await waitFor(() => {
      expect(adminPaymentApi.refundPayment).toHaveBeenCalledTimes(2);
    });
    const secondKey = vi.mocked(adminPaymentApi.refundPayment).mock.calls[1]?.[1].idempotencyKey;
    expect(secondKey).toBe(firstKey);
  });

  it("supports selecting among multiple unresolved intents and disables duplicate clicks while pending", async () => {
    vi.mocked(adminPaymentApi.getRecoverableRefundIntents).mockResolvedValue({
      orderId: sampleOrder.id,
      orderNumber: sampleOrder.orderNumber,
      paymentId: "pay_001",
      recoverableIntents: [
        {
          refundId: "ref_first",
          idempotencyKey: "rfnd_key_first_0001",
          amount: 400,
          reason: "First partial",
          status: "intent",
          createdAt: "2026-01-11T10:00:00.000Z",
          requiresReconciliation: false,
        },
        {
          refundId: "ref_second",
          idempotencyKey: "rfnd_key_second_0002",
          amount: 300,
          reason: "Second partial",
          status: "ambiguous",
          createdAt: "2026-01-11T09:00:00.000Z",
          requiresReconciliation: true,
        },
      ],
    });

    let resolveRefund!: (val: Awaited<ReturnType<typeof adminPaymentApi.refundPayment>>) => void;
    vi.mocked(adminPaymentApi.refundPayment).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefund = resolve;
        })
    );

    renderOrdersPage();
    await openRefundModalForSampleOrder();

    expect(await screen.findByText(/Multiple unresolved intents \(2\)/i)).toBeInTheDocument();
    const secondIntentBtn = screen.getByRole("button", { name: /ref_second/i });
    fireEvent.click(secondIntentBtn);

    expect(screen.getByText(/rfnd_key_second_0002/)).toBeInTheDocument();
    const submitBtn = screen.getByRole("button", { name: /Reconcile & Retry Refund/i });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(adminPaymentApi.refundPayment).toHaveBeenCalledTimes(1);
    });
    expect(adminPaymentApi.refundPayment).toHaveBeenCalledWith(sampleOrder.id, {
      amount: 300,
      reason: "Second partial",
      idempotencyKey: "rfnd_key_second_0002",
    });

    resolveRefund({
      refundId: "ref_second",
      gatewayRefundId: "rfnd_gw_2",
      orderId: sampleOrder.id,
      amount: 300,
      reason: "Second partial",
      status: "processed",
      createdAt: "2026-01-11T09:00:00.000Z",
    });
  });

  it("shows Recovery Unavailable and blocks submission when recoverable intents check fails", async () => {
    vi.mocked(adminPaymentApi.getRecoverableRefundIntents).mockRejectedValueOnce(
      new Error("Backend unreachable")
    );

    renderOrdersPage();
    await openRefundModalForSampleOrder();

    expect(await screen.findByText(/Recovery Unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/Backend unreachable/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Authorize Refund/i })).toBeDisabled();
    expect(adminPaymentApi.refundPayment).not.toHaveBeenCalled();
  });
});
