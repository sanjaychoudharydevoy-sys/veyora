"use client";

import * as React from "react";
import Link from "next/link";
import { Product } from "@veyora/types";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { StockBadge } from "./stock-badge";
import { WishlistButton } from "./wishlist-button";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ArrowUpRight, Check, Loader, ShoppingBag, Sparkles, Star } from "lucide-react";
import { useCart } from "@/lib/hooks/use-cart";
import { notifyWarning } from "@/lib/notifications";
import { useUIStore } from "@/stores/ui-store";

interface ProductCardProps {
  product: Product;
  categoryName?: string;
  className?: string;
  priority?: boolean;
}

export function ProductCard({
  product,
  categoryName,
  className,
  priority = false,
}: ProductCardProps) {
  const defaultImage = product.images?.[0]?.url || "";
  const [activeImage, setActiveImage] = React.useState<string>(defaultImage);
  const [activeColor, setActiveColor] = React.useState<string | null>(null);
  const [isAdding, setIsAdding] = React.useState(false);
  const [addedSuccess, setAddedSuccess] = React.useState(false);
  const { addToCartAsync } = useCart();
  const setCartDrawerOpen = useUIStore((s) => s.setCartDrawerOpen);

  React.useEffect(() => {
    setActiveImage(product.images?.[0]?.url || "");
  }, [product.images]);

  const isDiscounted = Boolean(
    product.hasActiveDiscount && product.discount?.isActive && product.discount.value > 0
  );
  const sellingPrice = isDiscounted ? (product.effectivePrice ?? product.price) : product.price;
  const discountLabel = isDiscounted
    ? product.discount!.type === "percentage"
      ? `-${product.discount!.value}%`
      : `-₹${product.discount!.value}`
    : null;

  const matchedVariant = React.useMemo(() => {
    if (activeColor) {
      return product.variants?.find((v) => v.color?.toLowerCase() === activeColor.toLowerCase());
    }
    return (
      product.variants?.find(
        (v) => !product.trackQuantity || typeof v.stock !== "number" || v.stock > 0
      ) || product.variants?.[0]
    );
  }, [activeColor, product.trackQuantity, product.variants]);

  const effectiveStock =
    activeColor && typeof matchedVariant?.stock === "number" ? matchedVariant.stock : product.stock;
  const isOutOfStock = Boolean(product.trackQuantity && effectiveStock <= 0);

  const handleAddToCart = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (isOutOfStock) {
      notifyWarning(`${product.title} is currently out of stock`);
      return;
    }

    if (isAdding) return;

    setIsAdding(true);
    try {
      await addToCartAsync({
        productId: product.id,
        variantId: matchedVariant?.id,
        quantity: 1,
      });
      setAddedSuccess(true);
      setCartDrawerOpen?.(true);
      window.setTimeout(() => setAddedSuccess(false), 2000);
    } catch {
      // useCart mutation handles API error notifications
    } finally {
      setIsAdding(false);
    }
  };

  // Extract distinct colors
  const colorVariants = React.useMemo(() => {
    if (!product.variants) return [];
    const colors: { name: string; image?: string }[] = [];
    product.variants.forEach((v) => {
      if (v.color && !colors.some((c) => c.name === v.color)) {
        colors.push({
          name: v.color,
          image: v.image,
        });
      }
    });
    return colors;
  }, [product.variants]);

  // Extract distinct sizes
  const sizes = React.useMemo(() => {
    if (!product.variants) return [];
    const s: string[] = [];
    product.variants.forEach((v) => {
      if (v.size && !s.includes(v.size)) {
        s.push(v.size);
      }
    });
    return s;
  }, [product.variants]);

  const getSwatchClass = (name: string) => {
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
    return "bg-primary";
  };

  return (
    <article
      className={cn(
        "group relative flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-[border-color,transform] duration-300 ease-out hover:-translate-y-0.5 hover:border-foreground/30",
        className
      )}
    >
      {/* Fashion Gallery Media Stage */}
      <div className="relative p-2 pb-0">
        <Link
          href={`/products/${product.slug}`}
          className="relative block aspect-[4/5.2] w-full overflow-hidden rounded-md bg-muted/50 ring-1 ring-inset ring-black/4 dark:ring-white/6"
        >
          {activeImage ? (
            <OptimizedImage
              src={activeImage}
              alt={product.title}
              fill
              priority={priority}
              className="object-cover object-top transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.05]"
              sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-linear-to-br from-muted to-muted/30 p-6 text-center">
              <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                {product.title}
              </span>
            </div>
          )}

          {/* Subtle Top Vignette for Badges */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-linear-to-b from-black/25 to-transparent opacity-60" />

          {/* Badges */}
          <div className="absolute left-2.5 top-2.5 right-12 z-10 flex flex-wrap items-center gap-1 sm:left-3 sm:top-3 sm:gap-1.5">
            {product.tags?.includes("festive") || product.tags?.includes("featured") ? (
              <Badge
                variant="default"
                className="gap-1 border-white/15 bg-zinc-950/80 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-white backdrop-blur-md hover:bg-zinc-950/90 sm:px-2 sm:text-[10px] dark:border-white/20"
              >
                <Sparkles className="h-2.5 w-2.5 text-amber-400" aria-hidden="true" />
                Festive Edit
              </Badge>
            ) : null}
            {discountLabel && (
              <Badge
                variant="outline"
                className="border-border bg-background/90 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-foreground backdrop-blur-md tabular-nums sm:px-2 sm:text-[10px]"
              >
                {discountLabel}
              </Badge>
            )}
          </div>

          {/* Wishlist Heart Button */}
          <WishlistButton
            productId={product.id}
            surface="overlay"
            className="absolute right-2.5 top-2.5 z-10 sm:right-3 sm:top-3"
          />

          {/* Quick View Floating Pill (Hover on Desktop) */}
          <div className="absolute inset-x-3 bottom-3 z-10 hidden translate-y-2 opacity-0 transition-all duration-300 ease-out group-hover:translate-y-0 group-hover:opacity-100 sm:block">
            <div className="flex items-center justify-between rounded-xl border border-white/20 bg-zinc-950/80 px-3.5 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-xl">
              <span>View Garment Details</span>
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/15 transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5">
                <ArrowUpRight className="h-3 w-3" />
              </span>
            </div>
          </div>
        </Link>
      </div>

      {/* Product Details */}
      <div className="flex flex-1 flex-col p-2.5 sm:p-3.5 lg:p-4">
        {/* Category & Rating */}
        <div className="flex items-center justify-between gap-1.5">
          <span className="font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-muted-foreground truncate sm:text-[10px] sm:tracking-[0.12em]">
            {categoryName || "Handcrafted Couture"}
          </span>
          {typeof product.averageRating === "number" && product.averageRating > 0 ? (
            <div
              className="inline-flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium text-foreground/80 tabular-nums shrink-0"
              aria-label={`Rating: ${product.averageRating.toFixed(1)} out of 5 stars`}
            >
              <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" aria-hidden="true" />
              <span>{product.averageRating.toFixed(1)}</span>
            </div>
          ) : null}
        </div>

        {/* Title */}
        <h3 className="mt-1.5 min-h-[2.5em] text-[13px] font-semibold leading-snug tracking-tight text-foreground transition-colors group-hover:text-primary line-clamp-2 sm:mt-2 sm:text-[15px]">
          <Link href={`/products/${product.slug}`}>{product.title}</Link>
        </h3>

        {/* Sizes Preview or Color Swatches */}
        <div className="mt-2.5 flex min-h-5.5 items-center justify-between">
          {colorVariants.length > 0 ? (
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5">
                {colorVariants.slice(0, 4).map((c) => {
                  const isSelected = activeColor === c.name;
                  return (
                    <Button
                      key={c.name}
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Color: ${c.name}${isSelected ? ", selected" : ""}`}
                      aria-pressed={isSelected}
                      title={c.name}
                      onMouseEnter={() => {
                        setActiveColor(c.name);
                        if (c.image) setActiveImage(c.image);
                      }}
                      onClick={(e) => {
                        e.preventDefault();
                        setActiveColor(c.name);
                        if (c.image) setActiveImage(c.image);
                      }}
                      className={cn(
                        "relative h-3.5 w-3.5 rounded-full p-0 transition-all duration-200 focus:outline-none after:absolute after:-inset-1.5",
                        getSwatchClass(c.name),
                        isSelected
                          ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-card"
                          : "ring-1 ring-black/15 hover:scale-110 dark:ring-white/20"
                      )}
                    />
                  );
                })}
              </div>
              {activeColor && (
                <span className="text-[11px] text-muted-foreground truncate max-w-22.5">
                  {activeColor}
                </span>
              )}
            </div>
          ) : sizes.length > 0 ? (
            <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground font-mono">
              <span className="shrink-0">Sizes:</span>
              <span className="truncate font-semibold text-foreground/90">{sizes.join(" • ")}</span>
            </div>
          ) : (
            <span className="text-[11px] text-muted-foreground/70">Handcrafted Pure Silk</span>
          )}
        </div>

        {/* Bottom Pricing, Stock Telemetry & Add to Cart CTA */}
        <div className="mt-auto pt-3 sm:pt-4">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-border/50 pt-3">
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
              <span className="text-sm sm:text-base font-bold tracking-tight text-foreground">
                ₹{sellingPrice.toFixed(2)}
              </span>
              {isDiscounted && (
                <>
                  <span className="text-[11px] sm:text-xs font-normal text-muted-foreground line-through">
                    ₹{product.price.toFixed(2)}
                  </span>
                  {discountLabel ? (
                    <span className="text-[11px] sm:text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      ({discountLabel.replace("-", "")} OFF)
                    </span>
                  ) : null}
                </>
              )}
            </div>

            <StockBadge
              stock={effectiveStock}
              trackQuantity={product.trackQuantity}
              showTextDetail={false}
              className="shrink-0"
            />
          </div>

          <Button
            type="button"
            size="sm"
            variant={isOutOfStock ? "secondary" : "default"}
            disabled={isOutOfStock || isAdding}
            onClick={handleAddToCart}
            className="mt-2.5 h-9 w-full gap-1.5 rounded-lg text-xs font-semibold transition-transform duration-150 active:scale-[0.99] sm:mt-3 sm:h-10 sm:gap-2"
          >
            {isAdding ? (
              <Loader className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : addedSuccess ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isOutOfStock
                ? "Out of Stock"
                : isAdding
                  ? "Adding..."
                  : addedSuccess
                    ? "Added"
                    : "Add to Cart"}
            </span>
          </Button>
        </div>
      </div>
    </article>
  );
}
