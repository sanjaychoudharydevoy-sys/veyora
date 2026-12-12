"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, RotateCcw, ShoppingBag, Star } from "lucide-react";
import { toast } from "sonner";
import type { Product } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProductCarouselSectionShimmer } from "./home-shimmer";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { WishlistButton } from "@/components/storefront/wishlist-button";
import { useCartStore } from "@/stores/cart-store";
import { useUIStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

interface ProductCarouselSectionProps {
  eyebrow?: string;
  title: string;
  products: Product[];
  viewAllHref?: string;
  showArrows?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}

export function ProductCarouselSection({
  eyebrow,
  title,
  products,
  viewAllHref,
  showArrows = true,
  isLoading = false,
  isError = false,
  onRetry,
}: ProductCarouselSectionProps) {
  const [api, setApi] = React.useState<CarouselApi>();
  const [canPrev, setCanPrev] = React.useState(false);
  const [canNext, setCanNext] = React.useState(false);
  const addItem = useCartStore((s) => s.addItem);
  const setCartDrawerOpen = useUIStore((s) => s.setCartDrawerOpen);

  React.useEffect(() => {
    if (!api) return;
    const syncControls = () => {
      setCanPrev(api.canScrollPrev());
      setCanNext(api.canScrollNext());
    };
    syncControls();
    api.on("select", syncControls);
    api.on("reInit", syncControls);
    return () => {
      api.off("select", syncControls);
      api.off("reInit", syncControls);
    };
  }, [api]);

  const handleAddToBag = (product: Product) => {
    if (product.trackQuantity && product.stock <= 0) {
      toast.error(`${product.title} is currently out of stock`);
      return;
    }

    const defaultVariant = product.variants?.[0];
    const variantId = defaultVariant?.id || defaultVariant?.sku || "default";

    const sellingPrice = product.hasActiveDiscount
      ? (product.effectivePrice ?? defaultVariant?.price ?? product.price)
      : (defaultVariant?.price ?? product.price);

    addItem({
      id: `${product.id}-${variantId}`,
      productId: product.id,
      slug: product.slug,
      title: product.title,
      price: sellingPrice,
      compareAtPrice: product.hasActiveDiscount ? product.price : undefined,
      image: defaultVariant?.image || product.images?.[0]?.url || "",
      color: defaultVariant?.color,
      size: defaultVariant?.size,
      sku: defaultVariant?.sku || product.sku,
      maxStock: defaultVariant?.stock ?? (product.trackQuantity ? product.stock : 99),
    });
    toast.success(`${product.title} added to bag`);
    setCartDrawerOpen?.(true);
  };

  if (isLoading) {
    return <ProductCarouselSectionShimmer label={title} />;
  }

  if (isError) {
    return (
      <section aria-label={title} className="py-10 sm:py-12">
        <Container size="xl">
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-8 text-center">
            <AlertCircle className="h-5 w-5 text-destructive" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">Unable to load {title.toLowerCase()}.</p>
            {onRetry ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRetry}
                className="gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry
              </Button>
            ) : null}
          </div>
        </Container>
      </section>
    );
  }

  if (!products.length) return null;

  const hasScrollableControls = showArrows && (canPrev || canNext);

  return (
    <section aria-label={title} className="py-10 sm:py-12">
      <Container size="xl">
        {/* Section Header */}
        <div className="mb-7 flex items-end justify-between gap-4">
          <div>
            {eyebrow ? (
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
                {eyebrow}
              </p>
            ) : null}
            <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-foreground sm:text-[28px]">
              {title}
            </h2>
          </div>

          <div className="flex items-center gap-3">
            {viewAllHref ? (
              <Link
                href={viewAllHref}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground transition-colors hover:text-primary"
              >
                <span>View All</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : null}

            {hasScrollableControls ? (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => api?.scrollPrev()}
                  disabled={!canPrev}
                  aria-label={`Previous ${title}`}
                  className="h-8 w-8 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => api?.scrollNext()}
                  disabled={!canNext}
                  aria-label={`Next ${title}`}
                  className="h-8 w-8 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : null}
          </div>
        </div>

        {/* Product Carousel */}
        <Carousel
          setApi={setApi}
          opts={{
            align: "start",
            containScroll: "trimSnaps",
            slidesToScroll: 1,
            duration: 28,
          }}
          className="w-full"
        >
          <CarouselContent className="-ml-3 py-2 sm:-ml-3.5">
            {products.map((product) => {
              const primaryImage =
                product.images?.find((img) => img.isPrimary)?.url || product.images?.[0]?.url || "";
              const imageAlt = product.images?.[0]?.alt || product.title;

              const hasDiscount = Boolean(
                product.hasActiveDiscount &&
                product.discount?.isActive &&
                product.discount.value > 0
              );
              const sellingPrice = hasDiscount
                ? (product.effectivePrice ?? product.price)
                : product.price;
              const discountLabel = hasDiscount
                ? product.discount!.type === "percentage"
                  ? `-${product.discount!.value}%`
                  : `-₹${product.discount!.value}`
                : null;

              const isOutOfStock = product.trackQuantity && product.stock <= 0;

              const badgeText = isOutOfStock
                ? "Sold Out"
                : discountLabel
                  ? discountLabel
                  : product.tags?.includes("bestseller")
                    ? "Bestseller"
                    : product.tags?.includes("new")
                      ? "New"
                      : null;

              const distinctColors = Array.from(
                new Set(
                  (product.variants || [])
                    .map((v) => v.color?.trim())
                    .filter((c): c is string => Boolean(c))
                )
              );

              const hasRating =
                typeof product.averageRating === "number" && product.averageRating > 0;

              return (
                <CarouselItem
                  key={product.id}
                  className="basis-[62%] pl-3 sm:basis-1/3 sm:pl-3.5 md:basis-1/4 lg:basis-1/6"
                >
                  <Card className="group flex h-full flex-col overflow-hidden rounded-lg border-border/70 bg-card text-card-foreground shadow-none transition-all duration-200 hover:-translate-y-0.5 hover:border-border hover:shadow-md">
                    {/* Media */}
                    <div className="relative aspect-3/4 w-full overflow-hidden bg-muted">
                      <Link href={`/products/${product.slug}`} className="block h-full w-full">
                        <OptimizedImage
                          src={primaryImage}
                          alt={imageAlt}
                          fill
                          sizes="(max-width: 640px) 62vw, (max-width: 1024px) 25vw, 17vw"
                          className="object-cover object-top transition-transform duration-500 ease-out group-hover:scale-105"
                        />
                      </Link>

                      {badgeText ? (
                        <Badge
                          variant={
                            isOutOfStock ? "secondary" : discountLabel ? "destructive" : "default"
                          }
                          className="absolute left-2.5 top-2.5 px-2 py-0.5 text-[10px] font-semibold"
                        >
                          {badgeText}
                        </Badge>
                      ) : null}

                      <WishlistButton
                        productId={product.id}
                        className="absolute right-2.5 top-2.5 h-7 w-7 rounded-full bg-background/90 text-foreground shadow-xs backdrop-blur-xs hover:bg-background"
                      />
                    </div>

                    {/* Details */}
                    <div className="flex flex-1 flex-col p-3">
                      <h3 className="line-clamp-1 text-xs font-medium text-foreground transition-colors group-hover:text-primary">
                        <Link href={`/products/${product.slug}`}>{product.title}</Link>
                      </h3>

                      {hasRating ? (
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                          <Star className="h-3 w-3 fill-rating text-rating" aria-hidden="true" />
                          <span className="font-medium text-foreground">
                            {product.averageRating!.toFixed(1)}
                          </span>
                          {typeof product.reviewCount === "number" && product.reviewCount > 0 ? (
                            <span>({product.reviewCount})</span>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
                        <span className="text-xs font-bold text-price sm:text-sm">
                          ₹{sellingPrice.toLocaleString("en-IN")}
                        </span>
                        {hasDiscount ? (
                          <span className="text-[11px] text-muted-foreground line-through">
                            ₹{product.price.toLocaleString("en-IN")}
                          </span>
                        ) : null}
                      </div>

                      {distinctColors.length > 0 ? (
                        <p className="mt-1.5 truncate text-[10px] text-muted-foreground">
                          {distinctColors.slice(0, 3).join(" · ")}
                        </p>
                      ) : null}

                      {/* Add to Bag Footer */}
                      <button
                        type="button"
                        disabled={isOutOfStock}
                        onClick={() => handleAddToBag(product)}
                        className={cn(
                          "mt-auto flex w-full items-center justify-between border-t border-border/60 pt-2.5 text-[11px] font-medium transition-colors",
                          isOutOfStock
                            ? "cursor-not-allowed text-muted-foreground opacity-60"
                            : "cursor-pointer text-foreground hover:text-primary"
                        )}
                      >
                        <span>{isOutOfStock ? "Out of Stock" : "+ Add to Bag"}</span>
                        <ShoppingBag className="h-3.5 w-3.5 text-muted-foreground" />
                      </button>
                    </div>
                  </Card>
                </CarouselItem>
              );
            })}
          </CarouselContent>
        </Carousel>
      </Container>
    </section>
  );
}
