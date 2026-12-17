import { apiClient } from "./api-client";
import {
  CheckoutValidationDto,
  OrderDto,
  CreateOrderPayload,
  CancelOrderPayload,
} from "@veyora/types";

export const checkoutApi = {
  validateCheckout(
    shippingMethod: "standard" | "express" = "standard",
    options?: { signal?: AbortSignal }
  ): Promise<CheckoutValidationDto> {
    return apiClient.get<CheckoutValidationDto>("/checkout/validate", {
      ...options,
      params: { shippingMethod },
    });
  },

  createOrder(payload: CreateOrderPayload): Promise<OrderDto> {
    return apiClient.post<OrderDto>("/checkout/orders", payload);
  },

  getOrder(orderId: string, options?: { signal?: AbortSignal }): Promise<OrderDto> {
    return apiClient.get<OrderDto>(`/orders/${orderId}`, options);
  },

  listOrders(options?: { signal?: AbortSignal }): Promise<OrderDto[]> {
    return apiClient.get<OrderDto[]>("/orders", options);
  },

  cancelOrder(orderId: string, payload?: CancelOrderPayload): Promise<OrderDto> {
    return apiClient.post<OrderDto>(`/orders/${orderId}/cancel`, payload || {});
  },
};
