import { apiClient } from "./api-client";
import { ALLOWED_IMAGE_MIME_TYPES, MAX_FILE_SIZE, type AdminMediaScope } from "@veyora/validators";

export type { AdminMediaScope };

export interface UploadedAdminMediaAsset {
  publicId: string;
  secureUrl: string;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
}

export const adminMediaApi = {
  uploadMedia: (file: File, scope: AdminMediaScope = "products") => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("scope", scope);
    return apiClient.post<UploadedAdminMediaAsset>("/admin/media/upload", formData);
  },
};

/**
 * Uploads an admin product/storefront/catalog image through the backend API
 * (which enforces the 5 MB limit, MIME type, and magic-byte validation before
 * streaming to Cloudinary) and returns the hosted HTTPS `secureUrl`.
 * Never returns an inline Base64 data URL.
 */
export async function uploadAdminImageToCloudinary(
  file: File,
  scope: AdminMediaScope = "products"
): Promise<string> {
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type as (typeof ALLOWED_IMAGE_MIME_TYPES)[number])) {
    throw new Error("Invalid file format. Please upload a JPEG, PNG, or WebP image.");
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("File size exceeds the 5 MB limit.");
  }

  const uploadResult = await adminMediaApi.uploadMedia(file, scope);
  if (
    typeof uploadResult?.secureUrl !== "string" ||
    !uploadResult.secureUrl.startsWith("https://")
  ) {
    throw new Error("Upload service did not return a valid secureUrl.");
  }

  return uploadResult.secureUrl;
}
