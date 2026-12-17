"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { profileApi } from "@/lib/api/profile-api";
import { profileKeys, getAuthQueryScope } from "@/lib/api/query-keys";
import { UserProfileDto, ProfileCompletionDto } from "@veyora/types";
import { ALLOWED_IMAGE_MIME_TYPES, MAX_FILE_SIZE, UpdateProfileInput } from "@veyora/validators";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { useAuthStore } from "@/stores/auth-store";

export function useProfile() {
  const { isAuthenticated, status, user } = useAuthStore();
  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, user?.id);

  return useQuery<UserProfileDto>({
    queryKey: profileKeys.current(authScope),
    queryFn: ({ signal }) => profileApi.getProfile({ signal }),
    enabled: isAuthSettled && isAuthenticated && Boolean(user?.id),
    staleTime: 60 * 1000,
  });
}

export function useProfileCompletion() {
  const { isAuthenticated, status, user } = useAuthStore();
  const isAuthSettled = status !== "initializing" && status !== "refreshing";
  const authScope = getAuthQueryScope(isAuthenticated, user?.id);

  return useQuery<ProfileCompletionDto>({
    queryKey: profileKeys.completion(authScope),
    queryFn: ({ signal }) => profileApi.getCompletion({ signal }),
    enabled: isAuthSettled && isAuthenticated && Boolean(user?.id),
    staleTime: 60 * 1000,
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  const { setUser, user } = useAuthStore();

  return useMutation({
    mutationFn: (data: UpdateProfileInput) => profileApi.updateProfile(data),
    onSuccess: (updatedProfile) => {
      const authScope = getAuthQueryScope(Boolean(user?.id), user?.id);
      queryClient.setQueryData(profileKeys.current(authScope), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });

      // Keep light auth store names in sync
      if (user) {
        setUser({
          ...user,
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

export function useUploadAvatar() {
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
      return profileApi.uploadAvatar(file);
    },
    onSuccess: (updatedProfile) => {
      const currentUser = useAuthStore.getState().user;
      const authScope = getAuthQueryScope(Boolean(currentUser?.id), currentUser?.id);
      queryClient.setQueryData(profileKeys.current(authScope), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });
      if (currentUser) {
        useAuthStore.getState().setUser({
          ...currentUser,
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

export function useRemoveAvatar() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => profileApi.removeAvatar(),
    onSuccess: (updatedProfile) => {
      const currentUser = useAuthStore.getState().user;
      const authScope = getAuthQueryScope(Boolean(currentUser?.id), currentUser?.id);
      queryClient.setQueryData(profileKeys.current(authScope), updatedProfile);
      queryClient.invalidateQueries({ queryKey: profileKeys.all });
      if (currentUser) {
        useAuthStore.getState().setUser({
          ...currentUser,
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
