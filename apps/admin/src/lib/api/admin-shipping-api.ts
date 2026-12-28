import { apiClient } from "./api-client";
import {
  ShipmentDto,
  ShipmentListQuery,
  CreateShipmentPayload,
  UpdateShipmentTrackingPayload,
  ShippingZoneDto,
  ShippingMethodDto,
  CreateShippingZonePayload,
  CreateShippingMethodPayload,
} from "@veyora/types";

export interface PaginatedShipmentsResponse {
  data: ShipmentDto[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

export const adminShippingApi = {
  listShipments: async (query?: ShipmentListQuery): Promise<PaginatedShipmentsResponse> => {
    const res = await apiClient.getWithMeta<ShipmentDto[]>("/admin/shipments", {
      params: query as Record<string, string | number | boolean | undefined | null>,
    });
    const metaPag = res.meta?.pagination as
      { total?: number; limit?: number; page?: number; totalPages?: number } | undefined;
    const total = metaPag?.total ?? res.data.length;
    const limit = metaPag?.limit ?? query?.limit ?? 20;
    const page = metaPag?.page ?? query?.page ?? 1;
    const pages = metaPag?.totalPages ?? (Math.ceil(total / limit) || 1);
    return {
      data: res.data || [],
      pagination: { total, page, limit, pages },
    };
  },

  getShipment: (id: string): Promise<ShipmentDto> =>
    apiClient.get<ShipmentDto>(`/admin/shipments/${id}`),

  createShipment: (payload: CreateShipmentPayload): Promise<ShipmentDto> =>
    apiClient.post<ShipmentDto>("/admin/shipments", payload),

  updateTracking: (id: string, payload: UpdateShipmentTrackingPayload): Promise<ShipmentDto> =>
    apiClient.patch<ShipmentDto>(`/admin/shipments/${id}/tracking`, payload),

  syncTracking: (id: string): Promise<ShipmentDto> =>
    apiClient.post<ShipmentDto>(`/admin/shipments/${id}/sync`, {}),

  listZones: (): Promise<ShippingZoneDto[]> =>
    apiClient.get<ShippingZoneDto[]>("/admin/shipping/zones"),

  createZone: (payload: CreateShippingZonePayload): Promise<ShippingZoneDto> =>
    apiClient.post<ShippingZoneDto>("/admin/shipping/zones", payload),

  listMethods: (zoneId?: string): Promise<ShippingMethodDto[]> =>
    apiClient.get<ShippingMethodDto[]>("/admin/shipping/methods", {
      params: zoneId ? { zoneId } : undefined,
    }),

  createMethod: (payload: CreateShippingMethodPayload): Promise<ShippingMethodDto> =>
    apiClient.post<ShippingMethodDto>("/admin/shipping/methods", payload),

  getOrderShipments: (orderId: string): Promise<ShipmentDto[]> =>
    apiClient.get<ShipmentDto[]>(`/shipping/orders/${orderId}`),
};
