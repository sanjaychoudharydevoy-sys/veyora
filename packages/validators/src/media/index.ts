import { z } from "zod";

/**
 * Centralized 5 MB maximum upload size enforced across frontend and backend.
 */
export const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5,242,880 bytes (5 MB)

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
] as const;

export const ALLOWED_IMAGE_FORMATS = ["jpg", "jpeg", "png", "webp"] as const;

export const ADMIN_MEDIA_SCOPES = ["products", "storefront", "catalog"] as const;

export type AdminMediaScope = (typeof ADMIN_MEDIA_SCOPES)[number];

export const adminMediaScopeSchema = z.enum(ADMIN_MEDIA_SCOPES).default("products");
