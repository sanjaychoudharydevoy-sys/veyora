"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { wishlistApi } from "../api/wishlist-api";
import { wishlistKeys, getAuthQueryScope } from "../api/query-keys";
import { WishlistDto } from "@veyora/types";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { useAuthStore } from "@/stores/auth-store";

export function useWishlist() {
  const queryClient = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);

  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, userId);
  const queryKey = wishlistKeys.current(authScope);

  const wishlistQuery = useQuery<WishlistDto>({
    queryKey,
    queryFn: ({ signal }) => wishlistApi.getWishlist({ signal }),
    enabled: isAuthSettled && status !== "error",
    staleTime: 1000 * 60, // 1 minute
  });

  const addToWishlistMutation = useMutation({
    mutationFn: (productId: string) => wishlistApi.addToWishlist({ productId }),
    onMutate: async (productId: string) => {
      await queryClient.cancelQueries({ queryKey });
      const previousWishlist = queryClient.getQueryData<WishlistDto>(queryKey);

      if (previousWishlist) {
        queryClient.setQueryData<WishlistDto>(queryKey, {
          ...previousWishlist,
          items: [
            ...previousWishlist.items,
            {
              id: productId,
              productId,
              title: "Garment Selection",
              slug: productId,
              price: 0,
              stock: 1,
              isAvailable: true,
              addedAt: new Date().toISOString(),
            },
          ],
          itemCount: previousWishlist.items.length + 1,
        });
      }

      return { previousWishlist };
    },
    onError: (error: Error, _variables, context) => {
      if (context?.previousWishlist) {
        queryClient.setQueryData(queryKey, context.previousWishlist);
      }
      notifyApiError(error);
    },
    onSuccess: (updatedWishlist) => {
      queryClient.setQueryData(queryKey, updatedWishlist);
      notifyApiSuccess(updatedWishlist);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
    },
  });

  const removeFromWishlistMutation = useMutation({
    mutationFn: (productId: string) => wishlistApi.removeFromWishlist(productId),
    onMutate: async (productId: string) => {
      await queryClient.cancelQueries({ queryKey });
      const previousWishlist = queryClient.getQueryData<WishlistDto>(queryKey);

      if (previousWishlist) {
        queryClient.setQueryData<WishlistDto>(queryKey, {
          ...previousWishlist,
          items: previousWishlist.items.filter(
            (i) => i.productId !== productId && i.id !== productId
          ),
          itemCount: Math.max(0, previousWishlist.items.length - 1),
        });
      }

      return { previousWishlist };
    },
    onError: (error: Error, _variables, context) => {
      if (context?.previousWishlist) {
        queryClient.setQueryData(queryKey, context.previousWishlist);
      }
      notifyApiError(error);
    },
    onSuccess: (updatedWishlist) => {
      queryClient.setQueryData(queryKey, updatedWishlist);
      notifyApiSuccess(updatedWishlist);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
    },
  });

  const clearWishlistMutation = useMutation({
    mutationFn: () => wishlistApi.clearWishlist(),
    onSuccess: (updatedWishlist) => {
      queryClient.setQueryData(queryKey, updatedWishlist);
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
      notifyApiSuccess(updatedWishlist);
    },
    onError: (error: Error) => {
      notifyApiError(error);
    },
  });

  const wishlist = wishlistQuery.data;
  const items = wishlist?.items || [];
  const itemCount = items.length;

  const isInWishlist = (productId: string) => {
    return items.some((i) => i.productId === productId || i.id === productId);
  };

  const toggleWishlist = (productId: string) => {
    if (isInWishlist(productId)) {
      removeFromWishlistMutation.mutate(productId);
    } else {
      addToWishlistMutation.mutate(productId);
    }
  };

  return {
    wishlist,
    items,
    itemCount,
    isLoading: !isAuthSettled || wishlistQuery.isLoading,
    isError: wishlistQuery.isError,
    error: wishlistQuery.error,
    refetch: wishlistQuery.refetch,
    isInWishlist,
    toggleWishlist,
    addToWishlist: addToWishlistMutation.mutate,
    isAddingToWishlist: addToWishlistMutation.isPending,
    removeFromWishlist: removeFromWishlistMutation.mutate,
    removeItem: removeFromWishlistMutation.mutate,
    isRemovingFromWishlist: removeFromWishlistMutation.isPending,
    clearWishlist: clearWishlistMutation.mutate,
    isClearingWishlist: clearWishlistMutation.isPending,
  };
}
