"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Product } from "@veyora/types";
import { CloneProductInput } from "@veyora/validators";
import { adminCatalogApi } from "@/lib/api/admin-catalog-api";
import { adminCatalogKeys } from "@/lib/api/query-keys";
import { notifyApiError, notifyApiSuccess, notifyWarning } from "@/lib/notifications";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Copy, Loader } from "lucide-react";

interface CloneProductDialogProps {
  product: Pick<Product, "id" | "title" | "sku"> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CloneProductDialog({ product, open, onOpenChange }: CloneProductDialogProps) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const [title, setTitle] = React.useState("");
  const [sku, setSku] = React.useState("");
  const [status, setStatus] = React.useState<"draft" | "active">("draft");
  const [includeVariants, setIncludeVariants] = React.useState(true);
  const [includeImages, setIncludeImages] = React.useState(true);
  const [copyStock, setCopyStock] = React.useState(false);
  const [includeDiscount, setIncludeDiscount] = React.useState(false);
  const [openInEditor, setOpenInEditor] = React.useState(true);

  React.useEffect(() => {
    if (product && open) {
      setTitle(`${product.title} (Copy)`);
      setSku("");
      setStatus("draft");
      setIncludeVariants(true);
      setIncludeImages(true);
      setCopyStock(false);
      setIncludeDiscount(false);
      setOpenInEditor(true);
    }
  }, [product, open]);

  const cloneMutation = useMutation({
    mutationFn: (payload: { id: string; data: CloneProductInput }) =>
      adminCatalogApi.cloneProduct(payload.id, payload.data),
    onSuccess: (cloned) => {
      queryClient.invalidateQueries({ queryKey: adminCatalogKeys.all });
      notifyApiSuccess(cloned);
      onOpenChange(false);
      if (openInEditor && cloned?.id) {
        router.push(`/products/${cloned.id}`);
      }
    },
    onError: (err: unknown) => {
      notifyApiError(err);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!product) return;

    const trimmedTitle = title.trim();
    const trimmedSku = sku.trim().toUpperCase();

    if (trimmedTitle.length < 2) {
      notifyWarning("Product title must be at least 2 characters.");
      return;
    }
    if (trimmedSku.length > 0 && trimmedSku.length < 2) {
      notifyWarning("Product SKU must be at least 2 characters.");
      return;
    }

    cloneMutation.mutate({
      id: product.id,
      data: {
        title: trimmedTitle,
        ...(trimmedSku ? { sku: trimmedSku } : {}),
        status,
        includeVariants,
        includeImages,
        copyStock,
        includeDiscount,
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-125">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Copy className="h-4 w-4" />
            Duplicate Product
          </DialogTitle>
          <DialogDescription>
            Create a safe copy with unique identifiers and reset review metrics.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="clone-title">New Product Title</Label>
            <Input
              id="clone-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Chanderi Silk Kurti (Crimson)"
              disabled={cloneMutation.isPending}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="clone-sku">New Base SKU (Optional)</Label>
              <Input
                id="clone-sku"
                value={sku}
                onChange={(e) => setSku(e.target.value.toUpperCase())}
                placeholder={product ? `Auto (${product.sku}-COPY)` : "Auto-generated"}
                className="font-mono uppercase"
                disabled={cloneMutation.isPending}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="clone-status">Initial Status</Label>
              <Select
                value={status}
                onValueChange={(value) => setStatus(value as "draft" | "active")}
                disabled={cloneMutation.isPending}
              >
                <SelectTrigger id="clone-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft (Recommended)</SelectItem>
                  <SelectItem value="active">Active (Live immediately)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border p-3.5 bg-muted/30">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="clone-variants" className="text-sm font-medium">
                  Copy variants & pricing
                </Label>
                <p className="text-xs text-muted-foreground">
                  Generates fresh variant SKUs automatically.
                </p>
              </div>
              <Switch
                id="clone-variants"
                checked={includeVariants}
                onCheckedChange={setIncludeVariants}
                disabled={cloneMutation.isPending}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="clone-images" className="text-sm font-medium">
                  Copy product images
                </Label>
                <p className="text-xs text-muted-foreground">
                  Keeps gallery order and primary image flag.
                </p>
              </div>
              <Switch
                id="clone-images"
                checked={includeImages}
                onCheckedChange={setIncludeImages}
                disabled={cloneMutation.isPending}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="clone-stock" className="text-sm font-medium">
                  Copy stock quantities
                </Label>
                <p className="text-xs text-muted-foreground">
                  Off resets stock to 0 to avoid phantom inventory.
                </p>
              </div>
              <Switch
                id="clone-stock"
                checked={copyStock}
                onCheckedChange={setCopyStock}
                disabled={cloneMutation.isPending}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="clone-discount" className="text-sm font-medium">
                  Copy active discount
                </Label>
                <p className="text-xs text-muted-foreground">
                  Off prevents accidental promo carryover.
                </p>
              </div>
              <Switch
                id="clone-discount"
                checked={includeDiscount}
                onCheckedChange={setIncludeDiscount}
                disabled={cloneMutation.isPending}
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-1 border-t">
              <div>
                <Label htmlFor="clone-redirect" className="text-sm font-medium">
                  Open in editor after cloning
                </Label>
              </div>
              <Switch
                id="clone-redirect"
                checked={openInEditor}
                onCheckedChange={setOpenInEditor}
                disabled={cloneMutation.isPending}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={cloneMutation.isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={cloneMutation.isPending}>
              {cloneMutation.isPending ? (
                <>
                  <Loader className="h-4 w-4 animate-spin" />
                  Duplicating...
                </>
              ) : (
                <>
                  <Copy className=" h-4 w-4" />
                  Duplicate Product
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
