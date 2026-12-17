"use client";

import * as React from "react";
import { ProductVariant } from "@veyora/types";
import { cn } from "@/lib/utils";
import { Check, Ruler } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

interface VariantSelectorProps {
  variants: ProductVariant[];
  selectedVariant: ProductVariant | null;
  onSelectVariant: (variant: ProductVariant) => void;
  className?: string;
}

export function VariantSelector({
  variants,
  selectedVariant,
  onSelectVariant,
  className,
}: VariantSelectorProps) {
  const [sizeGuideOpen, setSizeGuideOpen] = React.useState(false);
  const [sizeUnit, setSizeUnit] = React.useState<"in" | "cm">("in");

  const SIZE_CHART_IN = [
    { size: "XS", bust: "32", waist: "26", hip: "35", shoulder: "13.5" },
    { size: "S", bust: "34", waist: "28", hip: "37", shoulder: "14.0" },
    { size: "M", bust: "36", waist: "30", hip: "39", shoulder: "14.5" },
    { size: "L", bust: "38", waist: "32", hip: "41", shoulder: "15.0" },
    { size: "XL", bust: "40", waist: "34", hip: "43", shoulder: "15.5" },
    { size: "XXL", bust: "42", waist: "36", hip: "45", shoulder: "16.0" },
  ];

  const formatMeasurement = (valIn: string) =>
    sizeUnit === "in" ? `${valIn}"` : `${Math.round(Number(valIn) * 2.54)}`;

  // Extract distinct colors
  const colors = React.useMemo(() => {
    const list: string[] = [];
    variants.forEach((v) => {
      if (v.color && !list.includes(v.color)) {
        list.push(v.color);
      }
    });
    return list;
  }, [variants]);

  // Extract distinct sizes
  const sizes = React.useMemo(() => {
    const list: string[] = [];
    variants.forEach((v) => {
      if (v.size && !list.includes(v.size)) {
        list.push(v.size);
      }
    });
    return list;
  }, [variants]);

  if (variants.length === 0) return null;

  const handleColorChange = (color: string) => {
    const currentSize = selectedVariant?.size;
    const match =
      variants.find((v) => v.color === color && (!currentSize || v.size === currentSize)) ||
      variants.find((v) => v.color === color);
    if (match) onSelectVariant(match);
  };

  const handleSizeChange = (size: string) => {
    const currentColor = selectedVariant?.color;
    const match =
      variants.find((v) => v.size === size && (!currentColor || v.color === currentColor)) ||
      variants.find((v) => v.size === size);
    if (match) onSelectVariant(match);
  };

  const getColorClass = (name: string) => {
    const n = name.toLowerCase();
    if (
      n.includes("red") ||
      n.includes("crimson") ||
      n.includes("ruby") ||
      n.includes("maroon") ||
      n.includes("vermilion")
    )
      return "bg-red-700";
    if (n.includes("green") || n.includes("emerald") || n.includes("sage") || n.includes("olive"))
      return "bg-emerald-800";
    if (
      n.includes("gold") ||
      n.includes("mustard") ||
      n.includes("amber") ||
      n.includes("yellow") ||
      n.includes("turmeric")
    )
      return "bg-amber-500";
    if (n.includes("blue") || n.includes("indigo") || n.includes("royal") || n.includes("navy"))
      return "bg-indigo-900";
    if (n.includes("pink") || n.includes("rose") || n.includes("blush") || n.includes("magenta"))
      return "bg-pink-600";
    if (
      n.includes("ivory") ||
      n.includes("pearl") ||
      n.includes("champagne") ||
      n.includes("cream") ||
      n.includes("ecru")
    )
      return "bg-amber-100 border border-border";
    if (
      n.includes("rust") ||
      n.includes("terracotta") ||
      n.includes("copper") ||
      n.includes("orange")
    )
      return "bg-orange-700";
    if (n.includes("black") || n.includes("midnight") || n.includes("noir")) return "bg-zinc-950";
    if (n.includes("beige") || n.includes("sand") || n.includes("oatmeal"))
      return "bg-amber-200/80 border border-border";
    return "bg-primary";
  };

  return (
    <div className={cn("space-y-6", className)}>
      {/* Color Selection */}
      {colors.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-foreground">Color / Palette</span>
            <span className="text-muted-foreground text-xs font-medium">
              {selectedVariant?.color || "Select Color"}
            </span>
          </div>

          <div
            className="flex flex-wrap items-center gap-3"
            role="radiogroup"
            aria-label="Color options"
          >
            {colors.map((color) => {
              const isSelected = selectedVariant?.color === color;
              const matchingVar = variants.find((v) => v.color === color);
              const isOutOfStock = matchingVar ? matchingVar.stock <= 0 : false;

              return (
                <Button
                  key={color}
                  type="button"
                  variant="ghost"
                  size="icon"
                  role="radio"
                  onClick={() => handleColorChange(color)}
                  aria-label={`Color: ${color}${isSelected ? ", selected" : ""}${isOutOfStock ? " (out of stock)" : ""}`}
                  aria-checked={isSelected}
                  title={`${color}${isOutOfStock ? " (Out of Stock)" : ""}`}
                  className={cn(
                    "relative flex h-9 w-9 items-center justify-center rounded-full transition-all ring-offset-background p-0 after:absolute after:-inset-1",
                    getColorClass(color),
                    isSelected
                      ? "ring-2 ring-primary ring-offset-2 scale-110 shadow-sm hover:opacity-100"
                      : "hover:scale-105 opacity-85 hover:opacity-100",
                    isOutOfStock && "opacity-40"
                  )}
                >
                  {isSelected && (
                    <Check
                      className={cn(
                        "h-4 w-4 drop-shadow-sm",
                        color.toLowerCase().includes("white") ||
                          color.toLowerCase().includes("ivory") ||
                          color.toLowerCase().includes("cream")
                          ? "text-zinc-900"
                          : "text-white"
                      )}
                    />
                  )}
                  {isOutOfStock && (
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div className="h-0.5 w-full bg-destructive rotate-45" />
                    </div>
                  )}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {/* Size Selection with Fashion Size Guide */}
      {sizes.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-foreground">Garment Size</span>

            {/* Size Guide Modal Dialog */}
            <Dialog open={sizeGuideOpen} onOpenChange={setSizeGuideOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-auto p-0 text-xs font-semibold text-primary inline-flex items-center gap-1 hover:underline"
                >
                  <Ruler className="h-3 w-3" />
                  <span>Size &amp; Fit Guide</span>
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-lg rounded-2xl border border-border p-5 sm:p-6">
                <DialogHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                    <div>
                      <DialogTitle className="font-heading text-lg font-semibold">
                        Size &amp; Fit Guide
                      </DialogTitle>
                      <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                        Standard Indian garment body measurements. Select your regular size.
                      </DialogDescription>
                    </div>
                    <div
                      role="group"
                      aria-label="Measurement unit"
                      className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px] font-semibold"
                    >
                      <button
                        type="button"
                        onClick={() => setSizeUnit("in")}
                        className={cn(
                          "rounded-md px-2.5 py-1 transition-colors",
                          sizeUnit === "in"
                            ? "bg-background text-foreground border border-border"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Inches
                      </button>
                      <button
                        type="button"
                        onClick={() => setSizeUnit("cm")}
                        className={cn(
                          "rounded-md px-2.5 py-1 transition-colors",
                          sizeUnit === "cm"
                            ? "bg-background text-foreground border border-border"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        cm
                      </button>
                    </div>
                  </div>
                </DialogHeader>

                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5">Size</th>
                        <th className="px-3 py-2.5">Bust</th>
                        <th className="px-3 py-2.5">Waist</th>
                        <th className="px-3 py-2.5">Hip</th>
                        <th className="px-3 py-2.5">Shoulder</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 tabular-nums">
                      {SIZE_CHART_IN.map((row) => {
                        const isCurrent = selectedVariant?.size?.toUpperCase() === row.size;
                        return (
                          <tr
                            key={row.size}
                            className={cn(
                              "transition-colors",
                              isCurrent
                                ? "bg-primary/10 font-semibold text-foreground"
                                : "hover:bg-muted/30"
                            )}
                          >
                            <td className="px-3 py-2 font-semibold">{row.size}</td>
                            <td className="px-3 py-2">{formatMeasurement(row.bust)}</td>
                            <td className="px-3 py-2">{formatMeasurement(row.waist)}</td>
                            <td className="px-3 py-2">{formatMeasurement(row.hip)}</td>
                            <td className="px-3 py-2">{formatMeasurement(row.shoulder)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-lg border border-border bg-muted/30 p-3 text-[11px] text-muted-foreground leading-relaxed">
                  <strong className="text-foreground">Fit Tip:</strong> If you are between sizes or
                  prefer a more relaxed ethnic silhouette, we recommend sizing up.
                </div>
              </DialogContent>
            </Dialog>
          </div>

          <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Size options">
            {sizes.map((size) => {
              const isSelected = selectedVariant?.size === size;
              const matchingVar = variants.find(
                (v) =>
                  v.size === size && (!selectedVariant?.color || v.color === selectedVariant.color)
              );
              const isOutOfStock = matchingVar ? matchingVar.stock <= 0 : false;

              return (
                <Button
                  key={size}
                  type="button"
                  role="radio"
                  variant={isSelected ? "default" : "outline"}
                  size="sm"
                  onClick={() => handleSizeChange(size)}
                  disabled={isOutOfStock}
                  aria-label={`Size: ${size}${isSelected ? ", selected" : ""}${isOutOfStock ? " (out of stock)" : ""}`}
                  aria-checked={isSelected}
                  className={cn(
                    "rounded-xl px-4 py-2 text-xs font-semibold tracking-tight transition-colors",
                    isSelected
                      ? "border-primary"
                      : "border-border hover:border-foreground/40 hover:bg-accent/40",
                    isOutOfStock &&
                      "cursor-not-allowed border-dashed bg-muted/20 text-muted-foreground line-through opacity-50"
                  )}
                >
                  {size}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
