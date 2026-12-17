"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { addressApi } from "../api/address-api";
import { addressKeys, getAuthQueryScope } from "../api/query-keys";
import { AddressDto, CreateAddressPayload, UpdateAddressPayload } from "@veyora/types";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { useAuthStore } from "@/stores/auth-store";

export function useAddresses() {
  const queryClient = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);

  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, userId);

  const addressesQuery = useQuery<AddressDto[]>({
    queryKey: addressKeys.list(authScope),
    queryFn: ({ signal }) => addressApi.listAddresses({ signal }),
    enabled: isAuthSettled && status !== "error",
    staleTime: 1000 * 60 * 2, // 2 minutes
  });

  const createAddressMutation = useMutation({
    mutationFn: (payload: CreateAddressPayload) => addressApi.createAddress(payload),
    onSuccess: (address) => {
      queryClient.invalidateQueries({ queryKey: addressKeys.all });
      notifyApiSuccess(address);
    },
    onError: (error: unknown) => {
      notifyApiError(error);
    },
  });

  const updateAddressMutation = useMutation({
    mutationFn: ({ addressId, payload }: { addressId: string; payload: UpdateAddressPayload }) =>
      addressApi.updateAddress(addressId, payload),
    onSuccess: (address) => {
      queryClient.invalidateQueries({ queryKey: addressKeys.all });
      notifyApiSuccess(address);
    },
    onError: (error: unknown) => {
      notifyApiError(error);
    },
  });

  const deleteAddressMutation = useMutation({
    mutationFn: (addressId: string) => addressApi.deleteAddress(addressId),
    onSuccess: (address) => {
      queryClient.invalidateQueries({ queryKey: addressKeys.all });
      notifyApiSuccess(address);
    },
    onError: (error: unknown) => {
      notifyApiError(error);
    },
  });

  const setDefaultAddressMutation = useMutation({
    mutationFn: (addressId: string) => addressApi.setDefaultAddress(addressId),
    onSuccess: (address) => {
      queryClient.invalidateQueries({ queryKey: addressKeys.all });
      notifyApiSuccess(address);
    },
    onError: (error: unknown) => {
      notifyApiError(error);
    },
  });

  const addresses = addressesQuery.data || [];
  const defaultAddress = addresses.find((a) => a.isDefault) || addresses[0] || null;

  return {
    addresses,
    defaultAddress,
    isLoading: !isAuthSettled || addressesQuery.isLoading,
    isError: addressesQuery.isError,
    error: addressesQuery.error,
    refetch: addressesQuery.refetch,
    createAddress: createAddressMutation.mutate,
    createAddressAsync: createAddressMutation.mutateAsync,
    isCreatingAddress: createAddressMutation.isPending,
    updateAddress: (addressId: string, payload: UpdateAddressPayload) =>
      updateAddressMutation.mutate({ addressId, payload }),
    deleteAddress: deleteAddressMutation.mutate,
    isDeletingAddress: deleteAddressMutation.isPending,
    setDefaultAddress: setDefaultAddressMutation.mutate,
    isSettingDefault: setDefaultAddressMutation.isPending,
  };
}
