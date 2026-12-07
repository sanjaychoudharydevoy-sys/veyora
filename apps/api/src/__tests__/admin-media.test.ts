import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { cloudinary } from "../infrastructure/cloudinary/cloudinary.config";
import { cloudinaryService } from "../infrastructure/cloudinary/cloudinary.service";
import { adminMediaRouter } from "../modules/media/admin-media.router";
import { errorHandler } from "../middleware/error-handler";

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { id: "admin-1", role: "admin" };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

describe("Admin Media Upload Signature Security", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("signs allowed_formats in generateAdminMediaUploadSignature so Cloudinary enforces format server-side", () => {
    const signSpy = vi
      .spyOn(cloudinary.utils, "api_sign_request")
      .mockReturnValue("signed_hash_123");

    const result = cloudinaryService.generateAdminMediaUploadSignature("admin-1", "products");

    expect(signSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        allowed_formats: "jpg,jpeg,png,webp",
        folder: expect.stringContaining("/admin/products"),
      }),
      expect.any(String)
    );
    expect(result.signature).toBe("signed_hash_123");
    expect(result.allowedFormats).toEqual(["jpg", "jpeg", "png", "webp"]);
    expect(result.maxFileSize).toBe(5 * 1024 * 1024);
  });

  it("rejects oversized or disallowed MIME types at the signature endpoint before issuing a signature", async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/v1", adminMediaRouter);
    app.use(errorHandler);

    const oversizedRes = await request(app)
      .post("/api/v1/admin/media/upload-signature")
      .send({
        scope: "products",
        fileSize: 6 * 1024 * 1024,
        mimeType: "image/webp",
      });
    expect(oversizedRes.status).toBe(422);

    const badMimeRes = await request(app).post("/api/v1/admin/media/upload-signature").send({
      scope: "products",
      fileSize: 1024,
      mimeType: "image/svg+xml",
    });
    expect(badMimeRes.status).toBe(422);

    const validRes = await request(app).post("/api/v1/admin/media/upload-signature").send({
      scope: "products",
      fileSize: 2048,
      mimeType: "image/webp",
    });
    expect(validRes.status).toBe(200);
    expect(validRes.body.data.allowedFormats).toEqual(["jpg", "jpeg", "png", "webp"]);
  });
});
