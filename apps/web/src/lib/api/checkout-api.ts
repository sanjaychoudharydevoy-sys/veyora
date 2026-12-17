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

  getOrder(
    orderId: string,
    options?: { signal?: AbortSignal; recoveryToken?: string }
  ): Promise<OrderDto> {
    const { recoveryToken, ...rest } = options || {};
    return apiClient.get<OrderDto>(`/orders/${orderId}`, {
      ...rest,
      ...(recoveryToken ? { headers: { "x-order-recovery-token": recoveryToken } } : {}),
    });
  },

  requestOrderRecoveryOtp(payload: {
    orderNumber: string;
    email: string;
  }): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>("/orders/recovery/request-otp", payload);
  },

  verifyOrderRecoveryOtp(payload: { orderNumber: string; email: string; otp: string }): Promise<{
    recoveryToken: string;
    expiresIn: number;
    orderId: string;
    orderNumber: string;
  }> {
    return apiClient.post<{
      recoveryToken: string;
      expiresIn: number;
      orderId: string;
      orderNumber: string;
    }>("/orders/recovery/verify-otp", payload);
  },

  claimGuestOrders(payload?: {
    orderNumber?: string;
    recoveryToken?: string;
  }): Promise<{ claimedCount: number; orders: OrderDto[] }> {
    return apiClient.post<{ claimedCount: number; orders: OrderDto[] }>(
      "/orders/claim",
      payload?.orderNumber ? { orderNumber: payload.orderNumber } : {},
      payload?.recoveryToken
        ? { headers: { "x-order-recovery-token": payload.recoveryToken } }
        : undefined
    );
  },

  listOrders(options?: { signal?: AbortSignal }): Promise<OrderDto[]> {
    return apiClient.get<OrderDto[]>("/orders", options);
  },

  cancelOrder(orderId: string, payload?: CancelOrderPayload): Promise<OrderDto> {
    return apiClient.post<OrderDto>(`/orders/${orderId}/cancel`, payload || {});
  },
};
