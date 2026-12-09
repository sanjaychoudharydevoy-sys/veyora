import { Writable } from "node:stream";
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { MAX_FILE_SIZE } from "@veyora/validators";
import { cloudinary } from "../infrastructure/cloudinary/cloudinary.config";
import { adminMediaRouter } from "../modules/media/admin-media.router";
import { errorHandler } from "../middleware/error-handler";

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { id: "admin-1", role: "admin" };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

function makeValidJpegBuffer(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes, 0x00);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf;
}

function makeValidPngBuffer(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes, 0x00);
  const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  header.forEach((b, i) => {
    buf[i] = b;
  });
  return buf;
}

function makeValidWebpBuffer(totalBytes: number): Buffer {
  const buf = Buffer.alloc(Math.max(totalBytes, 12), 0x00);
  buf.write("RIFF", 0, "ascii");
  buf.write("WEBP", 8, "ascii");
  return buf;
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", adminMediaRouter);
  app.use(errorHandler);
  return app;
}

describe("Admin Media Backend Upload 5 MB Enforcement", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("defines centralized MAX_FILE_SIZE as exactly 5 * 1024 * 1024 bytes", () => {
    expect(MAX_FILE_SIZE).toBe(5 * 1024 * 1024);
  });

  it("allows uploads at the exact 5 MB boundary across products, catalog, and storefront scopes", async () => {
    const uploadStreamSpy = vi.spyOn(cloudinary.uploader, "upload_stream").mockImplementation(((
      options: any,
      callback: any
    ) => {
      const stream = new Writable({
        write(_chunk, _encoding, cb) {
          cb();
        },
      });
      stream.on("finish", () => {
        callback(null, {
          public_id: `${options.folder}/${options.public_id}`,
          secure_url: `https://res.cloudinary.com/veyora-cloud/image/upload/v1/${options.folder}/${options.public_id}.jpg`,
          width: 800,
          height: 800,
          format: "jpg",
          bytes: MAX_FILE_SIZE,
        });
      });
      return stream as any;
    }) as any);

    const app = createTestApp();
    const exactBoundaryBuf = makeValidJpegBuffer(MAX_FILE_SIZE);

    for (const scope of ["products", "catalog", "storefront"] as const) {
      const res = await request(app)
        .post("/api/v1/admin/media/upload")
        .field("scope", scope)
        .attach("file", exactBoundaryBuf, {
          filename: `${scope}-exact-5mb.jpg`,
          contentType: "image/jpeg",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.secureUrl).toContain(`/admin/${scope}/`);
    }

    expect(uploadStreamSpy).toHaveBeenCalledTimes(3);
  });

  it("returns HTTP 413 Payload Too Large for 5 MB + 1 byte and 6 MB direct API requests without calling Cloudinary", async () => {
    const uploadStreamSpy = vi.spyOn(cloudinary.uploader, "upload_stream");
    const app = createTestApp();

    const oneByteOverBuf = makeValidJpegBuffer(MAX_FILE_SIZE + 1);
    const boundaryOverRes = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "products")
      .attach("file", oneByteOverBuf, {
        filename: "too-large-boundary.jpg",
        contentType: "image/jpeg",
      });

    expect(boundaryOverRes.status).toBe(413);
    expect(boundaryOverRes.body.code).toBe("PAYLOAD_TOO_LARGE");

    const sixMbBuf = makeValidPngBuffer(6 * 1024 * 1024);
    const sixMbRes = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "storefront")
      .attach("file", sixMbBuf, {
        filename: "banner-6mb.png",
        contentType: "image/png",
      });

    expect(sixMbRes.status).toBe(413);
    expect(sixMbRes.body.code).toBe("PAYLOAD_TOO_LARGE");
    expect(uploadStreamSpy).not.toHaveBeenCalled();
  });

  it("rejects disallowed MIME types and spoofed magic bytes before calling Cloudinary", async () => {
    const uploadStreamSpy = vi.spyOn(cloudinary.uploader, "upload_stream").mockImplementation(((
      options: any,
      callback: any
    ) => {
      const stream = new Writable({
        write(_chunk, _encoding, cb) {
          cb();
        },
      });
      stream.on("finish", () => {
        callback(null, {
          public_id: `${options.folder}/${options.public_id}`,
          secure_url: `https://res.cloudinary.com/veyora-cloud/image/upload/v1/${options.folder}/${options.public_id}.webp`,
          width: 100,
          height: 100,
          format: "webp",
          bytes: 64,
        });
      });
      return stream as any;
    }) as any);
    const app = createTestApp();

    const svgRes = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "catalog")
      .attach("file", Buffer.from("<svg><script>alert(1)</script></svg>"), {
        filename: "evil.svg",
        contentType: "image/svg+xml",
      });
    expect(svgRes.status).toBe(400);

    const spoofedJpegRes = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "products")
      .attach("file", Buffer.from("<svg>not actually a jpeg</svg>"), {
        filename: "fake.jpg",
        contentType: "image/jpeg",
      });
    expect(spoofedJpegRes.status).toBe(400);
    expect(spoofedJpegRes.body.code).toBe("INVALID_IMAGE_CONTENT");

    const mismatchedPngAsWebp = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "products")
      .attach("file", makeValidPngBuffer(64), {
        filename: "mismatch.webp",
        contentType: "image/webp",
      });
    expect(mismatchedPngAsWebp.status).toBe(400);
    expect(mismatchedPngAsWebp.body.code).toBe("MIME_CONTENT_MISMATCH");

    const validWebpRes = await request(app)
      .post("/api/v1/admin/media/upload")
      .field("scope", "catalog")
      .attach("file", makeValidWebpBuffer(64), {
        filename: "cat.webp",
        contentType: "image/webp",
      });
    expect(validWebpRes.status).toBe(201);

    expect(uploadStreamSpy).toHaveBeenCalledTimes(1);
  });

  it("disables direct-to-Cloudinary upload signature issuance", async () => {
    const app = createTestApp();
    const res = await request(app).post("/api/v1/admin/media/upload-signature").send({
      scope: "products",
    });
    expect(res.status).toBe(410);
    expect(res.body.code).toBe("DIRECT_UPLOAD_DISABLED");
  });
});
