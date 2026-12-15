import { describe, it, expect, vi, beforeEach } from "vitest";
import { adminShippingApi } from "@/lib/api/admin-shipping-api";
import { apiClient } from "@/lib/api/api-client";

vi.mock("@/lib/api/api-client", () => ({
  apiClient: {
    get: vi.fn(),
    getWithMeta: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

describe("adminShippingApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses apiClient.getWithMeta to preserve pagination metadata on listShipments", async () => {
    vi.mocked(apiClient.getWithMeta).mockResolvedValue({
      success: true,
      code: "SHIPMENTS_FETCHED",
      message: "ok",
      data: [
        {
          id: "shp_1",
          shipmentNumber: "SHP-2026-AABBCCDD",
          orderId: "ord_1",
          orderNumber: "VY-ORD-1001",
          trackingNumber: "VEY-DELHIVERY-1234",
          carrier: "delhivery",
          carrierName: "Delhivery Express",
          shippingMethod: "standard",
          status: "manifested",
          items: [],
          shippingAddress: {
            id: "addr_1",
            firstName: "Aarav",
            lastName: "S",
            street: "1 St",
            city: "Mumbai",
            state: "MH",
            postalCode: "400001",
            country: "IN",
            isDefault: false,
          },
          trackingEvents: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      meta: {
        requestId: "req_1",
        timestamp: new Date().toISOString(),
        pagination: {
          page: 2,
          limit: 15,
          total: 25,
          totalPages: 2,
          hasNextPage: false,
          hasPrevPage: true,
        },
      },
    } as unknown as Awaited<ReturnType<typeof apiClient.getWithMeta>>);

    const res = await adminShippingApi.listShipments({ page: 2, limit: 15 });

    expect(apiClient.getWithMeta).toHaveBeenCalledWith("/admin/shipments", {
      params: { page: 2, limit: 15 },
    });
    expect(res.data).toHaveLength(1);
    expect(res.pagination).toEqual({
      total: 25,
      page: 2,
      limit: 15,
      pages: 2,
    });
  });
});
