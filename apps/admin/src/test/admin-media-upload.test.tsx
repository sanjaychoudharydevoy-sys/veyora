import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  ProductImagesCard,
  type ProductImageItem,
} from "@/components/products/product-images-card";
import { apiClient } from "@/lib/api/api-client";

vi.mock("@/lib/api/api-client", () => ({
  apiClient: {
    post: vi.fn(),
  },
}));

vi.mock("@/lib/notifications", () => ({
  notifyApiError: vi.fn(),
  notifyApiSuccess: vi.fn(),
}));

describe("Admin Media Upload (No Inline Base64)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads product image to Cloudinary using signed params and sets HTTPS secure_url instead of Base64", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      signature: "sig_abc",
      timestamp: 1700000000,
      apiKey: "key_123",
      cloudName: "veyora-cloud",
      folder: "veyora/admin/products",
      allowedFormats: ["jpg", "jpeg", "png", "webp"],
      maxFileSize: 5242880,
      publicId: "veyora/admin/products/media_1700000000_xyz",
      tags: ["admin_media", "products"],
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        secure_url:
          "https://res.cloudinary.com/veyora-cloud/image/upload/v1/veyora/admin/products/media_1700000000_xyz.webp",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    let currentImages: ProductImageItem[] = [];
    const onChange: React.Dispatch<React.SetStateAction<ProductImageItem[]>> = (updater) => {
      currentImages = typeof updater === "function" ? updater(currentImages) : updater;
    };

    const { container } = render(<ProductImagesCard images={currentImages} onChange={onChange} />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["binary-image-content"], "kurti-front.webp", { type: "image/webp" });

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(currentImages.length).toBe(1);
    });

    expect(apiClient.post).toHaveBeenCalledWith("/admin/media/upload-signature", {
      scope: "products",
      fileSize: file.size,
      mimeType: "image/webp",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.cloudinary.com/v1_1/veyora-cloud/image/upload",
      expect.objectContaining({ method: "POST" })
    );
    const uploadedFormData = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(uploadedFormData.get("allowed_formats")).toBe("jpg,jpeg,png,webp");
    expect(currentImages[0]?.url).toBe(
      "https://res.cloudinary.com/veyora-cloud/image/upload/v1/veyora/admin/products/media_1700000000_xyz.webp"
    );
    expect(currentImages[0]?.url).not.toMatch(/^data:image\//i);

    vi.unstubAllGlobals();
  });

  it("rejects non-image files cleanly without generating a Base64 URL", async () => {
    let currentImages: ProductImageItem[] = [];
    const onChange: React.Dispatch<React.SetStateAction<ProductImageItem[]>> = (updater) => {
      currentImages = typeof updater === "function" ? updater(currentImages) : updater;
    };

    const { container } = render(<ProductImagesCard images={currentImages} onChange={onChange} />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(["hello"], "notes.txt", { type: "text/plain" });

    fireEvent.change(fileInput, { target: { files: [badFile] } });

    await waitFor(() => {
      expect(screen.queryByText(/notes\.txt/)).not.toBeInTheDocument();
    });
    expect(currentImages.length).toBe(0);
    expect(apiClient.post).not.toHaveBeenCalled();
  });
});
