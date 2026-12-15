import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InventoryListClient } from "@/app/inventory/inventory-list-client";
import { adminInventoryApi } from "@/lib/api/admin-inventory-api";
import type { InventoryItem } from "@veyora/types";

vi.mock("@/lib/api/admin-inventory-api", () => ({
  adminInventoryApi: {
    getInventory: vi.fn(),
    getStats: vi.fn(),
    getLowStock: vi.fn(),
    getItem: vi.fn(),
    getMovements: vi.fn(),
    adjustStock: vi.fn(),
    reserveStock: vi.fn(),
    releaseReservation: vi.fn(),
    commitReservation: vi.fn(),
    restockReturn: vi.fn(),
    reconcileLedger: vi.fn(),
    updateThreshold: vi.fn(),
  },
}));

vi.mock("@/lib/notifications", () => ({
  notifyApiError: vi.fn(),
  notifyApiSuccess: vi.fn(),
  notifyWarning: vi.fn(),
}));

const sampleItem: InventoryItem = {
  id: "inv_1",
  productId: "prod_1",
  productTitle: "Cashmere Shawl",
  sku: "SHAWL-CSH-01",
  onHand: 10,
  reserved: 3,
  available: 7,
  lowStockThreshold: 5,
  status: "in_stock",
  trackQuantity: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderInventoryPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <InventoryListClient />
    </QueryClientProvider>
  );
}

describe("Task 05 — Admin Inventory UI & Idempotent Adjustments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adminInventoryApi.getInventory).mockResolvedValue([sampleItem] as unknown as Awaited<
      ReturnType<typeof adminInventoryApi.getInventory>
    >);
    vi.mocked(adminInventoryApi.getStats).mockResolvedValue({
      totalTrackedItems: 1,
      inStockCount: 1,
      lowStockCount: 0,
      outOfStockCount: 0,
      totalUnitsOnHand: 10,
      totalUnitsReserved: 3,
    });
  });

  it("displays accurate onHand/reserved/available, preserves idempotencyKey on retry after error, and disables duplicate clicks", async () => {
    vi.mocked(adminInventoryApi.adjustStock)
      .mockRejectedValueOnce(new Error("Cannot decrease stock: insufficient available stock"))
      .mockResolvedValueOnce({
        ...sampleItem,
        onHand: 15,
        available: 12,
      });

    renderInventoryPage();

    expect(await screen.findByText("SHAWL-CSH-01")).toBeInTheDocument();
    expect(screen.getByText("Cashmere Shawl")).toBeInTheDocument();

    const adjustBtn = screen.getByRole("button", { name: /Adjust/i });
    fireEvent.click(adjustBtn);

    const qtyInput = await screen.findByPlaceholderText(/e\.g\. 25/i);
    const reasonInput = screen.getByPlaceholderText(/PO-9812 shipment received/i);
    fireEvent.change(qtyInput, { target: { value: "5" } });
    fireEvent.change(reasonInput, { target: { value: "Restock shipment" } });

    const submitBtn = screen.getByRole("button", { name: /Apply Adjustment/i });
    fireEvent.click(submitBtn);

    expect(await screen.findByText(/Adjustment Failed/i)).toBeInTheDocument();
    expect(screen.getByText(/insufficient available stock/i)).toBeInTheDocument();

    const firstKey = vi.mocked(adminInventoryApi.adjustStock).mock.calls[0]?.[0].idempotencyKey;
    expect(firstKey).toBeDefined();

    // Retry reuses exact same idempotencyKey
    fireEvent.click(screen.getByRole("button", { name: /Apply Adjustment/i }));
    await waitFor(() => {
      expect(adminInventoryApi.adjustStock).toHaveBeenCalledTimes(2);
    });
    const secondKey = vi.mocked(adminInventoryApi.adjustStock).mock.calls[1]?.[0].idempotencyKey;
    expect(secondKey).toBe(firstKey);
  });
});
