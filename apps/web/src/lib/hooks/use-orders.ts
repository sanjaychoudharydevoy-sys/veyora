"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { checkoutApi } from "../api/checkout-api";
import { orderKeys, getAuthQueryScope } from "../api/query-keys";
import { OrderDto, CancelOrderPayload } from "@veyora/types";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { useAuthStore } from "@/stores/auth-store";

export function useOrders() {
  const queryClient = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);

  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, userId);

  const ordersQuery = useQuery<OrderDto[]>({
    queryKey: orderKeys.list(authScope),
    queryFn: ({ signal }) => checkoutApi.listOrders({ signal }),
    enabled: isAuthSettled && isAuthenticated && Boolean(userId),
    staleTime: 1000 * 30, // 30 seconds
  });

  const cancelOrderMutation = useMutation({
    mutationFn: ({ orderId, payload }: { orderId: string; payload?: CancelOrderPayload }) =>
      checkoutApi.cancelOrder(orderId, payload),
    onSuccess: (updatedOrder) => {
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
      notifyApiSuccess(updatedOrder);
    },
    onError: (err: Error) => {
      notifyApiError(err);
    },
  });

  const claimGuestOrdersMutation = useMutation({
    mutationFn: (payload?: { orderNumber?: string; recoveryToken?: string }) =>
      checkoutApi.claimGuestOrders(payload),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
      notifyApiSuccess(res);
    },
    onError: (err: Error) => {
      notifyApiError(err);
    },
  });

  return {
    orders: ordersQuery.data || [],
    isLoading: !isAuthSettled || (isAuthenticated && ordersQuery.isLoading),
    isError: ordersQuery.isError,
    error: ordersQuery.error,
    refetch: ordersQuery.refetch,
    cancelOrder: (orderId: string, payload?: CancelOrderPayload) =>
      cancelOrderMutation.mutate({ orderId, payload }),
    cancelOrderAsync: (orderId: string, payload?: CancelOrderPayload) =>
      cancelOrderMutation.mutateAsync({ orderId, payload }),
    isCancelling: cancelOrderMutation.isPending,
    claimGuestOrders: (payload?: { orderNumber?: string; recoveryToken?: string }) =>
      claimGuestOrdersMutation.mutate(payload),
    claimGuestOrdersAsync: (payload?: { orderNumber?: string; recoveryToken?: string }) =>
      claimGuestOrdersMutation.mutateAsync(payload),
    isClaimingGuestOrders: claimGuestOrdersMutation.isPending,
  };
}

export function useOrderDetail(orderId: string, recoveryToken?: string) {
  const queryClient = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);

  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, userId);
  const detailKey = [...orderKeys.detail(orderId, authScope), recoveryToken ?? ""] as const;

  const orderQuery = useQuery<OrderDto>({
    queryKey: detailKey,
    queryFn: ({ signal }) => checkoutApi.getOrder(orderId, { signal, recoveryToken }),
    enabled: Boolean(orderId) && isAuthSettled && status !== "error",
    staleTime: 1000 * 30,
  });

  const cancelOrderMutation = useMutation({
    mutationFn: (payload?: CancelOrderPayload) => checkoutApi.cancelOrder(orderId, payload),
    onSuccess: (updatedOrder) => {
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
      queryClient.setQueryData(detailKey, updatedOrder);
      notifyApiSuccess(updatedOrder);
    },
    onError: (err: Error) => {
      notifyApiError(err);
    },
  });

  return {
    order: orderQuery.data,
    isLoading: !isAuthSettled || orderQuery.isLoading,
    isError: orderQuery.isError,
    error: orderQuery.error,
    refetch: orderQuery.refetch,
    cancelOrder: (payload?: CancelOrderPayload) => cancelOrderMutation.mutate(payload),
    cancelOrderAsync: (payload?: CancelOrderPayload) => cancelOrderMutation.mutateAsync(payload),
    isCancelling: cancelOrderMutation.isPending,
  };
}
