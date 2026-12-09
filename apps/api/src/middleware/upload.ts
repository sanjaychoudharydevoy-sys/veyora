import { Request, Response, NextFunction } from "express";
import multer from "multer";
import { ALLOWED_IMAGE_MIME_TYPES, MAX_FILE_SIZE } from "@veyora/validators";
import { BadRequestError, PayloadTooLargeError } from "@veyora/utils";

export type DetectedImageFormat = "jpeg" | "png" | "webp";

/**
 * Inspects actual binary magic bytes to verify the uploaded buffer is a real
 * JPEG, PNG, or WebP image and matches the declared MIME type.
 */
export function detectImageFormatFromBuffer(buffer: Buffer): DetectedImageFormat | null {
  if (!buffer || buffer.length < 3) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }

  return null;
}

const MIME_TO_EXPECTED_FORMAT: Record<string, DetectedImageFormat> = {
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (
      !ALLOWED_IMAGE_MIME_TYPES.includes(file.mimetype as (typeof ALLOWED_IMAGE_MIME_TYPES)[number])
    ) {
      cb(
        new BadRequestError(
          "Invalid file format. Only JPEG, PNG, and WebP images are allowed.",
          undefined,
          "INVALID_IMAGE_FORMAT"
        )
      );
      return;
    }
    cb(null, true);
  },
});

/**
 * Middleware that parses a single multipart image upload into memory (never writing
 * temporary files to disk), enforces MAX_FILE_SIZE (returning HTTP 413 on overflow),
 * and validates both MIME type and binary magic-byte file content before any
 * Cloudinary upload is attempted.
 */
export function uploadSingleImage(fieldName = "file") {
  const singleMiddleware = memoryUpload.single(fieldName);

  return (req: Request, res: Response, next: NextFunction): void => {
    singleMiddleware(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            next(new PayloadTooLargeError("File size exceeds the 5 MB limit."));
            return;
          }
          next(new BadRequestError(err.message, undefined, "INVALID_UPLOAD_REQUEST"));
          return;
        }
        next(err);
        return;
      }

      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        next(new BadRequestError("An image file is required.", undefined, "IMAGE_FILE_REQUIRED"));
        return;
      }

      if (req.file.size > MAX_FILE_SIZE || req.file.buffer.length > MAX_FILE_SIZE) {
        next(new PayloadTooLargeError("File size exceeds the 5 MB limit."));
        return;
      }

      const detectedFormat = detectImageFormatFromBuffer(req.file.buffer);
      if (!detectedFormat) {
        next(
          new BadRequestError(
            "Invalid or corrupted image content. Only valid JPEG, PNG, and WebP images are allowed.",
            undefined,
            "INVALID_IMAGE_CONTENT"
          )
        );
        return;
      }

      const expectedFormat = MIME_TO_EXPECTED_FORMAT[req.file.mimetype.toLowerCase()];
      if (!expectedFormat || expectedFormat !== detectedFormat) {
        next(
          new BadRequestError(
            "File content does not match declared image MIME type.",
            undefined,
            "MIME_CONTENT_MISMATCH"
          )
        );
        return;
      }

      next();
    });
  };
}
