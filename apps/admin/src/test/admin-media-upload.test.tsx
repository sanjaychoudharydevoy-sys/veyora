import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  ProductImagesCard,
  type ProductImageItem,
} from "@/components/products/product-images-card";
import { apiClient } from "@/lib/api/api-client";
import { MAX_FILE_SIZE } from "@veyora/validators";

vi.mock("@/lib/api/api-client", () => ({
  apiClient: {
    post: vi.fn(),
  },
}));

vi.mock("@/lib/notifications", () => ({
  notifyApiError: vi.fn(),
  notifyApiSuccess: vi.fn(),
}));

describe("Admin Media Upload (Backend-Enforced, No Inline Base64)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads product image via backend /admin/media/upload endpoint and sets HTTPS secureUrl", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      publicId: "veyora/admin/products/media_1700000000_xyz",
      secureUrl:
        "https://res.cloudinary.com/veyora-cloud/image/upload/v1/veyora/admin/products/media_1700000000_xyz.webp",
      width: 800,
      height: 800,
      format: "webp",
      bytes: 1024,
    });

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

    expect(apiClient.post).toHaveBeenCalledWith("/admin/media/upload", expect.any(FormData));
    const formDataArg = vi.mocked(apiClient.post).mock.calls[0]?.[1] as FormData;
    expect(formDataArg.get("scope")).toBe("products");
    expect(formDataArg.get("file")).toBe(file);
    expect(currentImages[0]?.url).toBe(
      "https://res.cloudinary.com/veyora-cloud/image/upload/v1/veyora/admin/products/media_1700000000_xyz.webp"
    );
    expect(currentImages[0]?.url).not.toMatch(/^data:image\//i);
  });

  it("rejects non-image files and files exceeding 5 MB cleanly before calling the API", async () => {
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

    const oversizedFile = new File([new Uint8Array(MAX_FILE_SIZE + 1)], "huge.webp", {
      type: "image/webp",
    });
    fireEvent.change(fileInput, { target: { files: [oversizedFile] } });

    await waitFor(() => {
      expect(apiClient.post).not.toHaveBeenCalled();
    });
    expect(currentImages.length).toBe(0);
  });
});
