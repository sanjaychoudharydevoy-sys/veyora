import { apiClient } from "./api-client";
import { AvatarUploadSignatureResponse } from "@veyora/types";

export type AdminMediaScope = "products" | "storefront" | "catalog";

const ALLOWED_IMAGE_MIME_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_ADMIN_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB

export const adminMediaApi = {
  getUploadSignature: (
    scope: AdminMediaScope = "products",
    metadata?: { fileSize?: number; mimeType?: string }
  ) =>
    apiClient.post<AvatarUploadSignatureResponse>("/admin/media/upload-signature", {
      scope,
      ...(metadata?.fileSize !== undefined ? { fileSize: metadata.fileSize } : {}),
      ...(metadata?.mimeType ? { mimeType: metadata.mimeType } : {}),
    }),
};

/**
 * Uploads an admin product/storefront image directly to Cloudinary using a server-signed
 * authorization signature and returns the hosted HTTPS `secure_url`.
 * Never returns an inline Base64 data URL.
 */
export async function uploadAdminImageToCloudinary(
  file: File,
  scope: AdminMediaScope = "products"
): Promise<string> {
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.type)) {
    throw new Error("Invalid file format. Please upload a JPEG, PNG, or WebP image.");
  }
  if (file.size > MAX_ADMIN_MEDIA_BYTES) {
    throw new Error("File size exceeds the 5 MB limit.");
  }

  const signatureData = await adminMediaApi.getUploadSignature(scope, {
    fileSize: file.size,
    mimeType: file.type,
  });

  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", signatureData.apiKey);
  formData.append("timestamp", String(signatureData.timestamp));
  formData.append("signature", signatureData.signature);
  formData.append("allowed_formats", signatureData.allowedFormats.join(","));
  formData.append("folder", signatureData.folder);
  const publicIdShort = signatureData.publicId.split("/").pop() || `media_${Date.now()}`;
  formData.append("public_id", publicIdShort);
  formData.append("tags", signatureData.tags.join(","));

  const uploadUrl = `https://api.cloudinary.com/v1_1/${signatureData.cloudName}/image/upload`;
  const cloudinaryRes = await fetch(uploadUrl, {
    method: "POST",
    body: formData,
  });

  if (!cloudinaryRes.ok) {
    const errorJson = await cloudinaryRes.json().catch(() => ({}));
    throw new Error(errorJson?.error?.message || "Cloudinary upload failed.");
  }

  const uploadResult = await cloudinaryRes.json();
  if (
    typeof uploadResult?.secure_url !== "string" ||
    !uploadResult.secure_url.startsWith("https://")
  ) {
    throw new Error("Cloudinary did not return a valid secure_url.");
  }

  return uploadResult.secure_url;
}
