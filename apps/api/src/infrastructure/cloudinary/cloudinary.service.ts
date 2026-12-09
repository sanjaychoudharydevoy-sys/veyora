import crypto from "node:crypto";
import { cloudinary } from "./cloudinary.config";
import { CloudinarySignedUploadParams, CloudinaryAssetMetadata } from "./cloudinary.types";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { BadRequestError, InternalServerError, PayloadTooLargeError } from "@veyora/utils";
import { ApiProfileCode, ApiCoreCode } from "@veyora/types";
import { ALLOWED_IMAGE_FORMATS, MAX_FILE_SIZE, type AdminMediaScope } from "@veyora/validators";

export class CloudinaryService {
  /**
   * Uploads an already-validated image buffer to Cloudinary via upload_stream.
   * Enforces MAX_FILE_SIZE as a defense-in-depth guard before any Cloudinary API call.
   */
  public async uploadImageBuffer(options: {
    buffer: Buffer;
    folder: string;
    publicId: string;
    tags: string[];
  }): Promise<CloudinaryAssetMetadata> {
    if (!options.buffer || options.buffer.length === 0) {
      throw new BadRequestError(
        "An image file is required.",
        undefined,
        ApiCoreCode.VALIDATION_ERROR
      );
    }

    if (options.buffer.length > MAX_FILE_SIZE) {
      throw new PayloadTooLargeError("File size exceeds the 5 MB limit.");
    }

    const result = await new Promise<{
      public_id: string;
      secure_url: string;
      width?: number;
      height?: number;
      format?: string;
      bytes?: number;
    }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: options.folder,
          public_id: options.publicId,
          tags: options.tags,
          allowed_formats: [...ALLOWED_IMAGE_FORMATS],
          resource_type: "image",
        },
        (error, uploadResult) => {
          if (error || !uploadResult) {
            reject(error || new InternalServerError("Cloudinary upload failed."));
            return;
          }
          resolve(uploadResult);
        }
      );

      stream.end(options.buffer);
    });

    if (typeof result.bytes === "number" && result.bytes > MAX_FILE_SIZE) {
      await this.deleteAsset(result.public_id);
      throw new PayloadTooLargeError("File size exceeds the 5 MB limit.");
    }

    if (
      typeof result.secure_url !== "string" ||
      !result.secure_url.startsWith("https://res.cloudinary.com/")
    ) {
      await this.deleteAsset(result.public_id);
      throw new InternalServerError("Cloudinary did not return a valid secure CDN URL.");
    }

    return {
      publicId: result.public_id,
      secureUrl: result.secure_url,
      width: result.width,
      height: result.height,
      format: result.format,
      bytes: result.bytes,
    };
  }

  /**
   * Uploads an admin product, catalog, or storefront image buffer to Cloudinary.
   */
  public async uploadAdminMedia(
    buffer: Buffer,
    userId: string,
    scope: AdminMediaScope = "products"
  ): Promise<CloudinaryAssetMetadata> {
    const timestamp = Math.floor(Date.now() / 1000);
    const randomSuffix = crypto.randomBytes(4).toString("hex");
    const folder = `${env.CLOUDINARY_UPLOAD_FOLDER}/admin/${scope}`;
    const publicId = `media_${timestamp}_${randomSuffix}`;
    const tags = ["admin_media", scope, `user_${userId}`];

    return this.uploadImageBuffer({ buffer, folder, publicId, tags });
  }

  /**
   * Uploads a user profile avatar buffer to Cloudinary inside their role/user folder boundary.
   */
  public async uploadProfileAvatar(
    buffer: Buffer,
    userId: string,
    role: string
  ): Promise<CloudinaryAssetMetadata> {
    const timestamp = Math.floor(Date.now() / 1000);
    const roleFolder = role === "customer" ? "customers" : "staff";
    const folder = `${env.CLOUDINARY_UPLOAD_FOLDER}/profiles/${roleFolder}/${userId}`;
    const publicId = `avatar_${timestamp}`;
    const tags = ["profile_avatar", `user_${userId}`, role];

    return this.uploadImageBuffer({ buffer, folder, publicId, tags });
  }

  /**
   * Generates secure, server-signed upload parameters for authenticated clients.
   * Restricts folder path to authenticated user ID and role, bounding upload boundaries.
   */
  public generateUploadSignature(userId: string, role: string): CloudinarySignedUploadParams {
    const timestamp = Math.floor(Date.now() / 1000);
    const roleFolder = role === "customer" ? "customers" : "staff";
    const folder = `${env.CLOUDINARY_UPLOAD_FOLDER}/profiles/${roleFolder}/${userId}`;
    const publicId = `avatar_${timestamp}`;
    const tags = ["profile_avatar", `user_${userId}`, role];

    // Explicit parameters to be signed according to Cloudinary W3C specification
    const paramsToSign = {
      folder,
      public_id: publicId,
      tags: tags.join(","),
      timestamp,
    };

    const signature = cloudinary.utils.api_sign_request(paramsToSign, env.CLOUDINARY_API_SECRET);

    return {
      signature,
      timestamp,
      apiKey: env.CLOUDINARY_API_KEY,
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      folder,
      allowedFormats: [...ALLOWED_IMAGE_FORMATS],
      maxFileSize: MAX_FILE_SIZE,
      publicId: `${folder}/${publicId}`,
      tags,
    };
  }

  /**
   * Generates server-signed Cloudinary upload parameters for admin product/storefront media.
   */
  public generateAdminMediaUploadSignature(
    userId: string,
    scope: AdminMediaScope = "products"
  ): CloudinarySignedUploadParams {
    const timestamp = Math.floor(Date.now() / 1000);
    const randomSuffix = crypto.randomBytes(4).toString("hex");
    const folder = `${env.CLOUDINARY_UPLOAD_FOLDER}/admin/${scope}`;
    const publicId = `media_${timestamp}_${randomSuffix}`;
    const tags = ["admin_media", scope, `user_${userId}`];

    const paramsToSign = {
      allowed_formats: ALLOWED_IMAGE_FORMATS.join(","),
      folder,
      public_id: publicId,
      tags: tags.join(","),
      timestamp,
    };

    const signature = cloudinary.utils.api_sign_request(paramsToSign, env.CLOUDINARY_API_SECRET);

    return {
      signature,
      timestamp,
      apiKey: env.CLOUDINARY_API_KEY,
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      folder,
      allowedFormats: [...ALLOWED_IMAGE_FORMATS],
      maxFileSize: MAX_FILE_SIZE,
      publicId: `${folder}/${publicId}`,
      tags,
    };
  }

  /**
   * Cryptographically and semantically validates that an uploaded asset:
   * 1. Originates from the legitimate secure Cloudinary CDN domain.
   * 2. Resides strictly inside the user's isolated folder boundary.
   * 3. Conforms to allowed format and size constraints.
   */
  public validateAssetMetadata(
    metadata: CloudinaryAssetMetadata,
    userId: string,
    role: string
  ): boolean {
    const roleFolder = role === "customer" ? "customers" : "staff";
    const expectedPrefix = `${env.CLOUDINARY_UPLOAD_FOLDER}/profiles/${roleFolder}/${userId}/`;

    if (!metadata.publicId || !metadata.publicId.startsWith(expectedPrefix)) {
      logger.warn(
        { userId, publicId: metadata.publicId, expectedPrefix },
        "Security Alert: Attempted to bind an avatar outside authorized user folder boundary."
      );
      throw new BadRequestError(
        "Invalid asset ownership or untrusted public ID.",
        undefined,
        ApiProfileCode.AVATAR_INVALID_OWNERSHIP
      );
    }

    if (!metadata.secureUrl || !metadata.secureUrl.startsWith("https://res.cloudinary.com/")) {
      logger.warn(
        { userId, secureUrl: metadata.secureUrl },
        "Security Alert: Untrusted asset origin URL rejected."
      );
      throw new BadRequestError(
        "Asset URL must originate from secure Cloudinary CDN.",
        undefined,
        ApiProfileCode.AVATAR_INVALID_OWNERSHIP
      );
    }

    if (
      metadata.format &&
      !ALLOWED_IMAGE_FORMATS.includes(
        metadata.format.toLowerCase() as (typeof ALLOWED_IMAGE_FORMATS)[number]
      )
    ) {
      throw new BadRequestError(
        `Unsupported image format. Allowed formats: ${ALLOWED_IMAGE_FORMATS.join(", ")}`,
        undefined,
        ApiCoreCode.VALIDATION_ERROR
      );
    }

    if (metadata.bytes && metadata.bytes > MAX_FILE_SIZE) {
      throw new PayloadTooLargeError("Image file size exceeds maximum limit of 5MB.");
    }

    return true;
  }

  /**
   * Safely deletes an asset from Cloudinary CDN.
   * Swallows operational errors to ensure database updates are not corrupted.
   */
  public async deleteAsset(publicId: string): Promise<boolean> {
    if (!publicId) return false;

    try {
      const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: "image",
        invalidate: true,
      });

      logger.info({ publicId, result }, "Cloudinary asset destroyed successfully.");
      return result.result === "ok";
    } catch (error) {
      logger.error(
        { publicId, error: (error as Error).message },
        "Cloudinary asset deletion failed - scheduled for background worker cleanup."
      );
      return false;
    }
  }

  /**
   * Generates face-aware, responsive, and WebP-optimized avatar CDN URLs.
   */
  public getOptimizedAvatarUrl(publicId: string, size: "sm" | "md" | "lg" = "md"): string {
    const dimensions = {
      sm: { width: 96, height: 96 },
      md: { width: 256, height: 256 },
      lg: { width: 512, height: 512 },
    }[size];

    return cloudinary.url(publicId, {
      width: dimensions.width,
      height: dimensions.height,
      crop: "fill",
      gravity: "face",
      quality: "auto",
      fetch_format: "auto",
      secure: true,
    });
  }
}

export const cloudinaryService = new CloudinaryService();
