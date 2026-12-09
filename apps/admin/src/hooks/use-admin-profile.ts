"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { adminProfileApi } from "@/lib/api/admin-profile-api";
import { profileKeys } from "@/lib/api/query-keys";
import { UserProfileDto, ProfileCompletionDto } from "@veyora/types";
import { ALLOWED_IMAGE_MIME_TYPES, MAX_FILE_SIZE, UpdateProfileInput } from "@veyora/validators";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { useAdminAuthStore } from "@/stores/admin-auth-store";

export function useAdminProfile() {
  const { isAuthenticated } = useAdminAuthStore();

  return useQuery<UserProfileDto>({
    queryKey: profileKeys.current(),
    queryFn: () => adminProfileApi.getProfile(),
    enabled: isAuthenticated,
    staleTime: 60 * 1000,
  });
}

export function useAdminProfileCompletion() {
  const { isAuthenticated } = useAdminAuthStore();

  return useQuery<ProfileCompletionDto>({
    queryKey: profileKeys.completion(),
    queryFn: () => adminProfileApi.getCompletion(),
    enabled: isAuthenticated,
    staleTime: 60 * 1000,
  });
}

export function useUpdateAdminProfile() {
  const queryClient = useQueryClient();
  const { setAdmin, admin } = useAdminAuthStore();

  return useMutation({
    mutationFn: (data: UpdateProfileInput) => adminProfileApi.updateProfile(data),
    onSuccess: (updatedProfile) => {
      queryClient.setQueryData(profileKeys.current(), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });

      // Keep light admin auth store names in sync
      if (admin) {
        setAdmin({
          ...admin,
          firstName: updatedProfile.firstName,
          lastName: updatedProfile.lastName,
        });
      }

      notifyApiSuccess(updatedProfile);
    },
    onError: (error: Error) => {
      notifyApiError(error);
    },
  });
}

export function useUploadAdminAvatar() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (file: File) => {
      // 1. Client file pre-validation (authoritative enforcement is on the backend)
      if (
        !ALLOWED_IMAGE_MIME_TYPES.includes(file.type as (typeof ALLOWED_IMAGE_MIME_TYPES)[number])
      ) {
        throw new Error("Invalid file format. Please upload a JPEG, PNG, or WebP image.");
      }

      if (file.size > MAX_FILE_SIZE) {
        throw new Error("File size exceeds 5MB. Please choose a smaller image.");
      }

      // 2. Upload through backend API (enforces 5 MB limit, MIME & magic bytes before Cloudinary)
      return adminProfileApi.uploadAvatar(file);
    },
    onSuccess: (updatedProfile) => {
      queryClient.setQueryData(profileKeys.current(), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });
      const currentAdmin = useAdminAuthStore.getState().admin;
      if (currentAdmin) {
        useAdminAuthStore.getState().setAdmin({
          ...currentAdmin,
          avatar: updatedProfile.avatar ?? null,
        });
      }
      notifyApiSuccess(updatedProfile);
    },
    onError: (error: Error) => {
      notifyApiError(error);
    },
  });
}

export function useRemoveAdminAvatar() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => adminProfileApi.removeAvatar(),
    onSuccess: (updatedProfile) => {
      queryClient.setQueryData(profileKeys.current(), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });
      const currentAdmin = useAdminAuthStore.getState().admin;
      if (currentAdmin) {
        useAdminAuthStore.getState().setAdmin({
          ...currentAdmin,
          avatar: updatedProfile.avatar ?? null,
        });
      }
      notifyApiSuccess(updatedProfile);
    },
    onError: (error: Error) => {
      notifyApiError(error);
    },
  });
}
