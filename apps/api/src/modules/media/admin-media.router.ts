import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth";
import { validate } from "../../middleware/validate-request";
import { cloudinaryService } from "../../infrastructure/cloudinary/cloudinary.service";
import { sendSuccess } from "../../utils/response";
import { ApiProfileCode } from "@veyora/types";

const MAX_ADMIN_MEDIA_BYTES = 5 * 1024 * 1024;
const ALLOWED_ADMIN_MIME_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"] as const;

const adminUploadSignatureBodySchema = z.object({
  scope: z.enum(["products", "storefront", "catalog"]).default("products"),
  fileSize: z
    .number()
    .int()
    .positive()
    .max(MAX_ADMIN_MEDIA_BYTES, "File size exceeds the 5 MB limit.")
    .optional(),
  mimeType: z
    .enum(ALLOWED_ADMIN_MIME_TYPES, {
      message: "Invalid file format. Only JPEG, PNG, and WebP images are allowed.",
    })
    .optional(),
});

const router = Router();

router.post(
  "/admin/media/upload-signature",
  requireAuth,
  requireRole("admin", "superadmin"),
  validate({ body: adminUploadSignatureBodySchema }),
  (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.id || "admin";
      const scope = (req.body?.scope as "products" | "storefront" | "catalog") || "products";
      const signatureData = cloudinaryService.generateAdminMediaUploadSignature(userId, scope);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiProfileCode.AVATAR_SIGNATURE_GENERATED,
        message: "Admin media upload signature generated successfully.",
        data: signatureData,
      });
    } catch (error) {
      next(error);
    }
  }
);

export const adminMediaRouter = router;
