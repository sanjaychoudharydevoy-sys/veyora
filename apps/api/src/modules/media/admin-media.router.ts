import { Router, Request, Response, NextFunction } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { uploadSingleImage } from "../../middleware/upload";
import { cloudinaryService } from "../../infrastructure/cloudinary/cloudinary.service";
import { sendSuccess } from "../../utils/response";
import { ApiProfileCode } from "@veyora/types";
import { adminMediaScopeSchema } from "@veyora/validators";
import { AppError } from "@veyora/utils";

const router = Router();

/**
 * Server-enforced admin media upload endpoint.
 * Enforces MAX_FILE_SIZE (5 MB -> 413), MIME type, and magic-byte image validation
 * on the backend before streaming to Cloudinary.
 */
router.post(
  "/admin/media/upload",
  requireAuth,
  requireRole("admin", "superadmin"),
  uploadSingleImage("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.id || "admin";
      const scope = adminMediaScopeSchema.parse(req.body?.scope);
      const asset = await cloudinaryService.uploadAdminMedia(req.file!.buffer, userId, scope);

      sendSuccess(res, {
        statusCode: 201,
        code: "MEDIA_UPLOADED",
        message: "Admin media uploaded successfully.",
        data: asset,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * Direct client-to-Cloudinary upload signatures are disabled to guarantee that
 * no upload exceeding MAX_FILE_SIZE (5 MB) can bypass backend enforcement.
 */
router.post(
  "/admin/media/upload-signature",
  requireAuth,
  requireRole("admin", "superadmin"),
  (_req: Request, _res: Response, next: NextFunction) => {
    next(
      new AppError(
        "Direct client-to-Cloudinary uploads are disabled. Use POST /api/v1/admin/media/upload.",
        410,
        "DIRECT_UPLOAD_DISABLED"
      )
    );
  }
);

// Keep ApiProfileCode imported for backward compatibility if needed
void ApiProfileCode;

export const adminMediaRouter = router;
