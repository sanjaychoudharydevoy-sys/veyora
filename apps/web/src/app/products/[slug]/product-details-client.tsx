"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Product, ProductVariant } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ProductGallery } from "@/components/storefront/product-gallery";
import { ProductCard } from "@/components/storefront/product-card";
import { VariantSelector } from "@/components/storefront/variant-selector";
import { StockBadge } from "@/components/storefront/stock-badge";
import { WishlistButton } from "@/components/storefront/wishlist-button";
import { ProductReviews } from "@/components/storefront/product-reviews";
import { ProductDeliveryChecker } from "@/components/storefront/product-delivery-checker";
import { RecentlyViewedSection } from "@/components/home/recently-viewed-section";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductGridSkeleton } from "@/components/ui/skeletons";
import { useRelatedProducts, useCategories } from "@/hooks/use-catalog";
import { useUIStore } from "@/stores/ui-store";
import { useAuthStore } from "@/stores/auth-store";
import { useCart } from "@/lib/hooks/use-cart";
import { storefrontApi } from "@/lib/api/storefront-api";
import { saveGuestRecentlyViewedProduct } from "@/components/home/recently-viewed-section";
import { notifyWarning } from "@/lib/notifications";
import {
  ChevronRight,
  Minus,
  Plus,
  ShoppingBag,
  ShieldCheck,
  Truck,
  RotateCcw,
  Star,
  Check,
  Zap,
  Loader,
  ArrowRight,
  Sparkles,
} from "lucide-react";

interface ProductDetailsClientProps {
  initialProduct: Product;
}

function formatInr(value: number): string {
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

export function ProductDetailsClient({ initialProduct }: ProductDetailsClientProps) {
  const router = useRouter();
  const { setCartDrawerOpen } = useUIStore();
  const { isAuthenticated } = useAuthStore();
  const { addToCartAsync, isAddingToCart } = useCart();
  const { data: categories = [] } = useCategories();
  const [product] = React.useState<Product>(initialProduct);

  React.useEffect(() => {
    saveGuestRecentlyViewedProduct(product);
    if (isAuthenticated) {
      void storefrontApi.recordRecentlyViewed(product.id);
    }
  }, [product, isAuthenticated]);
  const [selectedVariant, setSelectedVariant] = React.useState<ProductVariant | null>(
    product.variants?.find((variant) => variant.stock > 0) || product.variants?.[0] || null
  );
  const [quantity, setQuantity] = React.useState(1);
  const [addedSuccess, setAddedSuccess] = React.useState(false);
  const [descExpanded, setDescExpanded] = React.useState(false);
  const [showStickyBar, setShowStickyBar] = React.useState(false);
  const primaryCtaRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const el = primaryCtaRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) {
          setShowStickyBar(!entry.isIntersecting);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const basePrice = selectedVariant?.price ?? product.price;
  const currentSku = selectedVariant?.sku ?? product.sku;
  const currentStock = selectedVariant?.stock ?? product.stock;

  const hasProductDiscount = Boolean(
    product.hasActiveDiscount && product.discount?.isActive && product.discount.value > 0
  );

  let sellingPrice = basePrice;
  let strikePrice: number | null = null;
  let discountBadgeText: string | null = null;

  if (hasProductDiscount && product.discount) {
    if (selectedVariant && selectedVariant.price !== product.price) {
      sellingPrice =
        product.discount.type === "percentage"
          ? Math.max(0, Math.round(basePrice * (1 - Math.min(product.discount.value, 95) / 100)))
          : Math.max(0, Math.round(basePrice - product.discount.value));
    } else {
      sellingPrice = product.effectivePrice ?? product.price;
    }
    if (sellingPrice < basePrice) {
      strikePrice = basePrice;
      discountBadgeText =
        product.discount.type === "percentage"
          ? `-${product.discount.value}%`
          : `-₹${product.discount.value}`;
    }
  } else if (typeof product.compareAtPrice === "number" && product.compareAtPrice > basePrice) {
    strikePrice = product.compareAtPrice;
    const pct = Math.round(((product.compareAtPrice - basePrice) / product.compareAtPrice) * 100);
    if (pct > 0) {
      discountBadgeText = `-${pct}%`;
    }
  }

  const { data: relatedProducts = [], isLoading: relatedLoading } = useRelatedProducts(
    product.id,
    product.categoryId,
    4
  );

  const categoryName =
    categories.find((category) => category.id === product.categoryId)?.name ||
    product.category?.name ||
    "Collection";

  const categorySlug =
    categories.find((category) => category.id === product.categoryId)?.slug ||
    product.category?.slug;

  const variantId = selectedVariant
    ? (selectedVariant as unknown as { _id?: string })._id?.toString() ||
      selectedVariant.sku ||
      undefined
    : undefined;

  const prepareCartItem = async () => {
    if (currentStock <= 0) {
      notifyWarning("This item is currently out of stock.");
      return false;
    }
    await addToCartAsync({
      productId: product.id,
      quantity,
      variantId,
    });
    return true;
  };

  const handleAddToCart = async () => {
    try {
      const prepared = await prepareCartItem();
      if (!prepared) return;
      setAddedSuccess(true);
      setCartDrawerOpen(true);
      window.setTimeout(() => setAddedSuccess(false), 2500);
    } catch {
      // Mutation handles API error toast
    }
  };

  const handleBuyNow = async () => {
    try {
      const prepared = await prepareCartItem();
      if (prepared) router.push("/checkout");
    } catch {
      // Mutation handles API error toast
    }
  };

  return (
    <div className="bg-background">
      <Container size="xl" className="py-6 sm:py-8">
        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="mb-6 flex items-center gap-1.5 overflow-hidden text-xs text-muted-foreground"
        >
          <Link href="/" className="shrink-0 transition-colors hover:text-foreground">
            Home
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          <Link href="/shop" className="shrink-0 transition-colors hover:text-foreground">
            Shop
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          {categorySlug ? (
            <>
              <Link
                href={`/category/${categorySlug}`}
                className="max-w-36 shrink-0 truncate transition-colors hover:text-foreground"
              >
                {categoryName}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            </>
          ) : null}
          <span className="truncate font-medium text-foreground">{product.title}</span>
        </nav>

        {/* Main 2-Column Luxury Product Showcase */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12 lg:gap-12">
          {/* Left: Gallery */}
          <div className="lg:col-span-7 lg:sticky lg:top-24">
            <ProductGallery
              images={product.images || []}
              title={product.title}
              selectedVariantImage={selectedVariant?.image}
            />
          </div>

          {/* Right: Purchase & Details Panel */}
          <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
            <div className="space-y-3">
              {/* Eyebrow + Tags */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-primary">
                  {categoryName}
                </span>
                {product.brand?.name ? (
                  <span className="text-[11px] text-muted-foreground">· {product.brand.name}</span>
                ) : null}
                {product.discount?.label && discountBadgeText ? (
                  <Badge className="rounded-full px-2.5 py-0.5 text-[10px] font-semibold">
                    <Sparkles className="h-3 w-3" />
                    {product.discount.label}
                  </Badge>
                ) : null}
                {product.tags?.some((tag) => tag.toLowerCase().includes("bestseller")) ? (
                  <Badge variant="secondary" className="rounded-full px-2.5 py-0.5 text-[10px]">
                    Bestseller
                  </Badge>
                ) : null}
              </div>

              {/* Title */}
              <h1 className="font-heading text-[26px] font-bold tracking-tight text-foreground sm:text-3xl lg:text-[34px] lg:leading-[1.15]">
                {product.title}
              </h1>

              {/* Rating */}
              {typeof product.averageRating === "number" && product.averageRating > 0 ? (
                <a
                  href="#reviews-section"
                  className="inline-flex items-center gap-2 text-xs text-foreground hover:opacity-80 transition-opacity"
                >
                  <span className="flex items-center text-amber-500">
                    {Array.from({ length: 5 }).map((_, index) => (
                      <Star
                        key={index}
                        className={
                          index < Math.round(product.averageRating ?? 0)
                            ? "h-3.5 w-3.5 fill-current"
                            : "h-3.5 w-3.5 text-muted"
                        }
                      />
                    ))}
                  </span>
                  <span className="font-semibold">{product.averageRating.toFixed(1)}</span>
                  <span className="text-muted-foreground">
                    ({product.reviewCount ?? 0} {product.reviewCount === 1 ? "review" : "reviews"})
                  </span>
                </a>
              ) : null}
            </div>

            {/* Pricing & Discount */}
            <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <span className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground tabular-nums">
                  {formatInr(sellingPrice)}
                </span>
                {strikePrice !== null ? (
                  <span className="text-sm sm:text-base text-muted-foreground line-through tabular-nums">
                    {formatInr(strikePrice)}
                  </span>
                ) : null}
                {discountBadgeText ? (
                  <span className="inline-flex items-center rounded-full bg-foreground px-2.5 py-0.5 text-[11px] font-bold text-background">
                    {discountBadgeText}
                  </span>
                ) : null}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Inclusive of all taxes · Free shipping on orders above ₹2,000
              </p>
            </div>

            {/* Description Preview */}
            {product.description ? (
              <div className="space-y-1">
                <p
                  className={
                    descExpanded
                      ? "text-sm leading-relaxed text-muted-foreground whitespace-pre-line"
                      : "text-sm leading-relaxed text-muted-foreground line-clamp-3"
                  }
                >
                  {product.description}
                </p>
                {product.description.length > 180 && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((prev) => !prev)}
                    className="text-xs font-semibold text-primary hover:underline"
                  >
                    {descExpanded ? "Show less" : "Read more"}
                  </button>
                )}
              </div>
            ) : null}

            {/* Product Highlights (from real attributes) */}
            {product.attributes?.length ? (
              <div className="flex flex-wrap gap-2">
                {product.attributes.slice(0, 6).map((attr) => (
                  <div
                    key={`${attr.name}-${attr.value}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1 text-[11px]"
                  >
                    <span className="text-muted-foreground">{attr.name}:</span>
                    <span className="font-semibold text-foreground">{attr.value}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Variants */}
            {product.variants?.length ? (
              <div className="pt-1">
                <VariantSelector
                  variants={product.variants}
                  selectedVariant={selectedVariant}
                  onSelectVariant={(variant) => {
                    setSelectedVariant(variant);
                    if (quantity > variant.stock && variant.stock > 0) setQuantity(variant.stock);
                  }}
                />
              </div>
            ) : null}

            {/* Stock & SKU */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 py-3">
              <StockBadge
                stock={currentStock}
                trackQuantity={product.trackQuantity}
                showTextDetail
              />
              <span className="font-mono text-[11px] text-muted-foreground">SKU: {currentSku}</span>
            </div>

            {/* Quantity + Wishlist + Primary CTAs */}
            <div ref={primaryCtaRef} className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 items-center rounded-full border border-border bg-card px-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-full"
                    onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                    disabled={quantity <= 1 || currentStock <= 0}
                    aria-label="Decrease quantity"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </Button>
                  <span className="w-9 text-center text-sm font-semibold tabular-nums">
                    {quantity}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-full"
                    onClick={() => setQuantity((value) => Math.min(currentStock || 99, value + 1))}
                    disabled={
                      currentStock <= 0 || (product.trackQuantity && quantity >= currentStock)
                    }
                    aria-label="Increase quantity"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <WishlistButton
                  productId={product.id}
                  variant="outline"
                  size="icon"
                  className="h-11 w-11 rounded-full"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Button
                  className="h-12 rounded-full text-xs font-semibold tracking-wide"
                  disabled={currentStock <= 0 || isAddingToCart}
                  onClick={handleAddToCart}
                >
                  {isAddingToCart ? (
                    <Loader className=" h-4 w-4 animate-spin" />
                  ) : addedSuccess ? (
                    <Check className=" h-4 w-4" />
                  ) : (
                    <ShoppingBag className=" h-4 w-4" />
                  )}
                  {currentStock <= 0
                    ? "Out of Stock"
                    : addedSuccess
                      ? "Added to Bag"
                      : "Add to Bag"}
                </Button>
                <Button
                  variant="outline"
                  className="h-12 rounded-full text-xs font-semibold tracking-wide"
                  disabled={currentStock <= 0 || isAddingToCart}
                  onClick={handleBuyNow}
                >
                  <Zap className=" h-4 w-4" />
                  Buy Now
                </Button>
              </div>
            </div>

            {/* Delivery & Pincode Checker */}
            <ProductDeliveryChecker
              productId={product.id}
              price={sellingPrice}
              quantity={quantity}
            />

            {/* Trust Highlights */}
            <div className="grid grid-cols-3 gap-2 rounded-2xl border border-border/60 bg-card/60 p-3 sm:gap-3 sm:p-4">
              {[
                { icon: Truck, title: "Fast Delivery", text: "Pan-India shipping" },
                { icon: RotateCcw, title: "Easy Returns", text: "7-day exchange" },
                { icon: ShieldCheck, title: "100% Original", text: "Secure checkout" },
              ].map((item) => (
                <div key={item.title} className="flex flex-col items-start gap-1.5">
                  <item.icon className="h-4 w-4 text-primary" />
                  <div>
                    <p className="text-[11px] font-semibold text-foreground">{item.title}</p>
                    <p className="text-[10px] text-muted-foreground">{item.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Product Details, Attributes & Reviews */}
        <section className="mt-14 pt-4" id="reviews-section">
          <Tabs defaultValue="description" className="w-full">
            <TabsList variant="underline">
              <TabsTrigger variant="underline" value="description">
                Description
              </TabsTrigger>
              {product.attributes?.length ? (
                <TabsTrigger variant="underline" value="specifications">
                  Specifications
                </TabsTrigger>
              ) : null}
              <TabsTrigger variant="underline" value="care">
                Care &amp; Fit
              </TabsTrigger>
              <TabsTrigger variant="underline" value="reviews">
                Reviews ({product.reviewCount ?? 0})
              </TabsTrigger>
            </TabsList>

            <TabsContent
              value="description"
              className="pt-6 text-sm leading-7 text-muted-foreground max-w-3xl"
            >
              <p className="whitespace-pre-line">
                {product.description || "Product description is not available."}
              </p>
              <p className="mt-4 font-mono text-xs text-foreground">SKU: {currentSku}</p>
            </TabsContent>

            {product.attributes?.length ? (
              <TabsContent value="specifications" className="pt-6">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 max-w-4xl">
                  {product.attributes.map((attribute) => (
                    <div
                      key={`${attribute.name}-${attribute.value}`}
                      className="rounded-xl border border-border/70 bg-card p-4 text-xs"
                    >
                      <span className="text-muted-foreground uppercase tracking-wider text-[10px]">
                        {attribute.name}
                      </span>
                      <p className="mt-1 text-sm font-semibold text-foreground">
                        {attribute.value}
                      </p>
                    </div>
                  ))}
                </div>
              </TabsContent>
            ) : null}

            <TabsContent
              value="care"
              className="pt-6 text-sm leading-7 text-muted-foreground max-w-3xl"
            >
              Follow the care label supplied with the garment. Delicate and embroidered ethnic
              fabrics are best preserved with gentle cold wash or professional dry cleaning.
            </TabsContent>

            <TabsContent value="reviews" className="pt-6">
              <React.Suspense fallback={<Skeleton className="h-40 w-full rounded-xl" />}>
                <ProductReviews productId={product.id} productTitle={product.title} />
              </React.Suspense>
            </TabsContent>
          </Tabs>
        </section>

        {/* Related Products Section (Matching Homepage ProductCard Carousel) */}
        <section className="mt-16 border-t border-border/70 pt-12">
          <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
                CURATED FOR YOU
              </p>
              <h2 className="mt-1.5 font-heading text-[18px] font-semibold tracking-tight text-foreground sm:text-[26px] lg:text-3xl">
                You May Also Like
              </h2>
            </div>
            {categorySlug ? (
              <Link
                href={`/category/${categorySlug}`}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-foreground hover:text-primary transition-colors"
              >
                Explore {categoryName}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : null}
          </div>

          {relatedLoading ? (
            <ProductGridSkeleton count={4} columns={4} />
          ) : relatedProducts.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 md:grid-cols-3 lg:grid-cols-4 lg:gap-6">
              {relatedProducts.slice(0, 4).map((related) => (
                <ProductCard key={related.id} product={related} categoryName={categoryName} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No related products are currently available in this collection.
            </p>
          )}
        </section>
        {/* Recently Viewed Products */}
        <div className="mt-12 border-t border-border/70 pt-8">
          <RecentlyViewedSection limit={8} excludeProductId={product.id} contained={false} />
        </div>
      </Container>

      {/* Sticky Mobile Purchase Bar (visible when main CTA scrolls out of view) */}
      {showStickyBar && (
        <div className="fixed inset-x-0 bottom-14 z-30 border-t border-border/70 bg-background/95 px-4 py-2 shadow-[0_-4px_16px_-6px_rgba(0,0,0,0.08)] backdrop-blur-md md:hidden">
          <div className="mx-auto flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground leading-tight">
                Total
              </p>
              <div className="flex items-baseline gap-1.5">
                <p className="text-sm font-bold text-foreground tabular-nums">
                  {formatInr(sellingPrice * quantity)}
                </p>
                {strikePrice !== null ? (
                  <p className="text-[11px] text-muted-foreground line-through tabular-nums">
                    {formatInr(strikePrice * quantity)}
                  </p>
                ) : null}
              </div>
            </div>
            <Button
              size="sm"
              className="relative h-9 shrink-0 rounded-full px-5 mb-1 text-xs font-semibold after:absolute after:-inset-y-1.5 after:inset-x-0"
              disabled={currentStock <= 0 || isAddingToCart}
              onClick={handleAddToCart}
            >
              <ShoppingBag className="h-3.5 w-3.5" />
              {currentStock <= 0 ? "Out of Stock" : "Add to Bag"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
