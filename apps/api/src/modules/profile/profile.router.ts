import { Router, Request, Response, NextFunction } from "express";
import { profileController } from "./profile.controller";
import { requireAuth } from "../../middleware/auth";
import { validateRequest } from "../../middleware/validate-request";
import { uploadSingleImage } from "../../middleware/upload";
import { updateProfileSchema, updateAvatarSchema } from "@veyora/validators";
import { AppError } from "@veyora/utils";

const router = Router();

// Profile Endpoints (Self-service authenticated user scope)
router.get("/profile", requireAuth, profileController.getProfile.bind(profileController));

router.patch(
  "/profile",
  requireAuth,
  validateRequest({ body: updateProfileSchema }),
  profileController.updateProfile.bind(profileController)
);

router.post(
  "/profile/avatar/upload-signature",
  requireAuth,
  (_req: Request, _res: Response, next: NextFunction) => {
    next(
      new AppError(
        "Direct client-to-Cloudinary uploads are disabled. Use POST /api/v1/profile/avatar.",
        410,
        "DIRECT_UPLOAD_DISABLED"
      )
    );
  }
);

router.post(
  "/profile/avatar",
  requireAuth,
  uploadSingleImage("file"),
  profileController.uploadAvatar.bind(profileController)
);

router.patch(
  "/profile/avatar",
  requireAuth,
  validateRequest({ body: updateAvatarSchema }),
  profileController.updateAvatar.bind(profileController)
);

router.delete(
  "/profile/avatar",
  requireAuth,
  profileController.removeAvatar.bind(profileController)
);

router.get(
  "/profile/completion",
  requireAuth,
  profileController.getProfileCompletion.bind(profileController)
);

export const profileRouter = router;
