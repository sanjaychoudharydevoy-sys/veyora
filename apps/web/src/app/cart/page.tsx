"use client";

import * as React from "react";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { EmptyState } from "@/components/ui/empty-state";
import { Separator } from "@/components/ui/separator";
import { RecentlyViewedSection } from "@/components/home/recently-viewed-section";
import { useCart } from "@/lib/hooks/use-cart";
import { useWishlist } from "@/lib/hooks/use-wishlist";
import { cn } from "@/lib/utils";
import {
  Minus,
  Plus,
  Trash2,
  ShoppingBag,
  ArrowRight,
  ShieldCheck,
  Truck,
  RotateCcw,
  Sparkles,
  Tag,
  AlertCircle,
  X,
  Loader,
  ChevronRight,
  Heart,
  Check,
} from "lucide-react";

const CHECKOUT_STEPS = [
  { id: "cart", label: "Cart", active: true },
  { id: "address", label: "Address", active: false },
  { id: "payment", label: "Payment", active: false },
  { id: "confirmation", label: "Confirmation", active: false },
] as const;

export default function CartPage() {
  const {
    items,
    totals,
    cart,
    isLoading,
    isError,
    refetch,
    updateQuantity,
    removeItem,
    clearCart,
    applyCoupon,
    removeCoupon,
    isUpdatingQuantity,
    isRemovingItem,
    isClearingCart,
    isApplyingCoupon,
    isRemovingCoupon,
  } = useCart();

  const { isInWishlist, addToWishlist, isAddingToWishlist } = useWishlist();

  const [mounted, setMounted] = React.useState(false);
  const [promoCode, setPromoCode] = React.useState("");
  const [showStickyCheckout, setShowStickyCheckout] = React.useState(false);
  const primaryCheckoutRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  React.useEffect(() => {
    const el = primaryCheckoutRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) {
          setShowStickyCheckout(!entry.isIntersecting);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [items.length]);

  const totalCount = mounted ? totals.itemCount : 0;
  const subtotal = mounted ? totals.subtotal : 0;
  const discountAmount = mounted ? totals.discount : 0;
  const amountToFreeShipping = mounted ? totals.amountToFreeShipping : 150;
  const freeShippingThreshold = totals.freeShippingThreshold || 150;
  const shippingFee = mounted ? totals.shipping : 0;
  const estimatedTax = mounted ? totals.estimatedTax : 0;
  const orderTotal = mounted ? totals.total : 0;
  const appliedCoupon = cart?.couponCode;
  const discountPercent = cart?.discountPercent;
  const hasUnavailableItems = items.some((item) => !item.isAvailable);

  const handleApplyPromo = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = promoCode.trim().toUpperCase();
    if (!clean) return;
    applyCoupon(clean);
    setPromoCode("");
  };

  const handleSaveForLater = (itemId: string, productId: string) => {
    if (!isInWishlist(productId)) {
      addToWishlist(productId);
    }
    removeItem(itemId);
  };

  if (!mounted || isLoading) {
    return (
      <div className="py-10 md:py-16">
        <Container size="xl" className="space-y-6">
          <div className="h-8 w-48 rounded-lg bg-muted animate-pulse" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 h-96 rounded-2xl bg-muted/40 animate-pulse" />
            <div className="lg:col-span-4 h-80 rounded-2xl bg-muted/40 animate-pulse" />
          </div>
        </Container>
      </div>
    );
  }

  if (isError && !cart) {
    return (
      <div className="py-16">
        <Container size="xl">
          <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-border bg-card p-10 text-center">
            <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-foreground">Unable to load your bag</h1>
            <p className="max-w-md text-xs text-muted-foreground">
              Please check your connection and try again.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              className="gap-1.5 rounded-full"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        </Container>
      </div>
    );
  }

  const shippingProgress = Math.min(
    100,
    Math.max(
      0,
      Math.round(((freeShippingThreshold - amountToFreeShipping) / freeShippingThreshold) * 100)
    )
  );

  return (
    <div className="py-8 md:py-14 pb-36 lg:pb-16 space-y-8">
      <Container size="xl" className="space-y-6 sm:space-y-8">
        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="font-medium text-foreground">Shopping Cart</span>
        </nav>

        {/* Checkout Progress Indicator */}
        {items.length > 0 && (
          <nav
            aria-label="Checkout progress"
            className="rounded-2xl border border-border bg-card px-4 py-3 sm:px-6"
          >
            <ol className="flex flex-wrap items-center justify-between gap-2 text-xs">
              {CHECKOUT_STEPS.map((step, idx) => (
                <li
                  key={step.id}
                  aria-current={step.active ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-2",
                    step.active ? "font-semibold text-foreground" : "text-muted-foreground"
                  )}
                >
                  <span
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                      step.active
                        ? "bg-foreground text-background"
                        : "border border-border bg-muted/40 text-muted-foreground"
                    )}
                  >
                    {step.active ? <Check className="h-3 w-3" aria-hidden="true" /> : idx + 1}
                  </span>
                  <span>{step.label}</span>
                  {idx < CHECKOUT_STEPS.length - 1 && (
                    <ChevronRight
                      className="hidden sm:inline h-3.5 w-3.5 text-muted-foreground/50 ml-1"
                      aria-hidden="true"
                    />
                  )}
                </li>
              ))}
            </ol>
          </nav>
        )}

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border/60 pb-6">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <ShoppingBag className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span>Review Order</span>
            </div>
            <h1 className="mt-1 font-heading text-[26px] sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-foreground">
              Shopping Bag
            </h1>
            <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
              {totalCount === 1
                ? "1 luxury garment in your bag"
                : `${totalCount} luxury garments in your bag`}
            </p>
          </div>

          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="ghost" size="sm" className="text-xs rounded-full">
                <Link href="/shop">Continue Shopping</Link>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isClearingCart}
                onClick={() => clearCart()}
                className="text-xs text-muted-foreground hover:text-destructive rounded-full shadow-none"
              >
                Clear Bag
              </Button>
            </div>
          )}
        </div>

        {items.length === 0 ? (
          <div className="space-y-10">
            <div className="py-12 sm:py-16 px-4 rounded-3xl border border-dashed border-border/80 bg-muted/20">
              <EmptyState
                icon={<ShoppingBag className="h-8 w-8 text-muted-foreground" />}
                title="Your bag is empty"
                description="You have not added any Indian couture or contemporary apparel to your shopping bag yet."
                action={
                  <Button asChild className="rounded-full px-6 text-xs font-semibold">
                    <Link href="/shop" className="inline-flex items-center gap-2">
                      <span>Discover Ensembles</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                }
              />
            </div>

            <RecentlyViewedSection limit={8} />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
            {/* Left Column: Items List */}
            <div className="lg:col-span-8 min-w-0 space-y-6">
              {/* Unavailable items alert */}
              {hasUnavailableItems && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-xs text-foreground"
                >
                  <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                  <span>
                    One or more garments in your bag are currently unavailable or out of stock.
                    Please remove or save them for later before proceeding to checkout.
                  </span>
                </div>
              )}

              {/* Shipping progress banner */}
              <div className="rounded-2xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0" aria-hidden="true" />
                    {amountToFreeShipping > 0 ? (
                      <span>
                        Add{" "}
                        <strong className="text-foreground">
                          ₹{amountToFreeShipping.toFixed(2)}
                        </strong>{" "}
                        more for free express shipping
                      </span>
                    ) : (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        Complimentary Express Dispatch Unlocked!
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {shippingProgress}%
                  </span>
                </div>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-500"
                    style={{ width: `${shippingProgress}%` }}
                  />
                </div>
              </div>

              {/* Items Card */}
              <div className="rounded-3xl border border-border bg-card overflow-hidden divide-y divide-border/60">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 sm:p-6"
                  >
                    {/* Media & Meta */}
                    <div className="flex items-start gap-3.5 sm:gap-4 min-w-0 flex-1 w-full">
                      <Link
                        href={`/products/${item.slug}`}
                        className="relative h-24 w-20 sm:h-24 sm:w-20 shrink-0 overflow-hidden rounded-xl border border-border/60 bg-muted/40"
                      >
                        {item.image ? (
                          <OptimizedImage
                            src={item.image}
                            alt={item.title}
                            fill
                            className="object-cover object-top"
                            sizes="80px"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center font-mono text-xs text-muted-foreground">
                            VY
                          </div>
                        )}
                      </Link>

                      <div className="min-w-0 flex-1 space-y-1">
                        <Link
                          href={`/products/${item.slug}`}
                          className="text-sm font-semibold text-foreground hover:text-primary transition-colors line-clamp-2 sm:line-clamp-1"
                        >
                          {item.title}
                        </Link>
                        {(item.color || item.size) && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            {item.color && <span>Color: {item.color}</span>}
                            {item.color && item.size && <span>•</span>}
                            {item.size && <span>Size: {item.size}</span>}
                          </div>
                        )}
                        <div className="text-[11px] font-mono text-muted-foreground/80 truncate">
                          SKU: {item.sku}
                        </div>
                        {!item.isAvailable && (
                          <div className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-500">
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span>Currently unavailable or out of stock</span>
                          </div>
                        )}
                        <div className="pt-1">
                          <button
                            type="button"
                            disabled={isAddingToWishlist || isRemovingItem}
                            onClick={() => handleSaveForLater(item.id, item.productId)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                          >
                            <Heart className="h-3 w-3" aria-hidden="true" />
                            <span>Save for later</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Quantity Stepper & Price */}
                    <div className="flex items-center justify-between w-full sm:w-auto sm:gap-6 pt-3 sm:pt-0 border-t sm:border-0 border-border/40 shrink-0">
                      {/* Stepper */}
                      <div className="flex items-center rounded-xl border border-border bg-muted/30 p-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-9 w-9 rounded-lg p-0"
                          disabled={isUpdatingQuantity || item.quantity <= 1}
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          aria-label={`Decrease quantity for ${item.title}`}
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </Button>
                        <span className="w-8 text-center text-xs font-bold tabular-nums">
                          {item.quantity}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-9 w-9 rounded-lg p-0"
                          disabled={
                            isUpdatingQuantity ||
                            (item.maxStock !== undefined && item.quantity >= item.maxStock)
                          }
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          aria-label={`Increase quantity for ${item.title}`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      {/* Line Item Total */}
                      <div className="text-right tabular-nums">
                        <div className="text-sm font-bold text-foreground">
                          ₹{(item.price * item.quantity).toFixed(2)}
                        </div>
                        {item.quantity > 1 && (
                          <div className="text-[11px] text-muted-foreground">
                            ₹{item.price.toFixed(2)} each
                          </div>
                        )}
                      </div>

                      {/* Delete */}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={isRemovingItem}
                        onClick={() => removeItem(item.id)}
                        className="h-9 w-9 text-muted-foreground hover:text-destructive hover:bg-transparent"
                        aria-label={`Remove ${item.title}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Bottom Actions */}
              <div className="flex items-center justify-between pt-1">
                <Button asChild variant="outline" size="sm" className="rounded-full text-xs">
                  <Link href="/shop">← Continue Exploring Collection</Link>
                </Button>
              </div>
            </div>

            {/* Right Column: Order Summary */}
            <div className="lg:col-span-4 lg:sticky lg:top-24 space-y-6">
              <div className="rounded-3xl border border-border bg-card p-5 sm:p-6 space-y-5">
                <h2 className="text-base font-bold tracking-tight text-foreground">
                  Order Summary
                </h2>

                <div className="space-y-3 text-xs">
                  <div className="flex justify-between text-muted-foreground">
                    <span>Subtotal</span>
                    <span className="text-foreground font-semibold tabular-nums">
                      ₹{subtotal.toFixed(2)}
                    </span>
                  </div>

                  {appliedCoupon && (
                    <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400 font-medium">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <Tag className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          Privilege ({appliedCoupon}
                          {typeof discountPercent === "number" ? ` - ${discountPercent}%` : ""})
                        </span>
                        <button
                          type="button"
                          onClick={() => removeCoupon()}
                          disabled={isRemovingCoupon}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:text-destructive transition-colors shrink-0"
                          aria-label="Remove coupon"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                      <span className="tabular-nums shrink-0">-₹{discountAmount.toFixed(2)}</span>
                    </div>
                  )}

                  <div className="flex justify-between text-muted-foreground">
                    <span>Estimated Shipping</span>
                    <span>
                      {shippingFee === 0 ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          Free Express
                        </span>
                      ) : (
                        `₹${shippingFee.toFixed(2)}`
                      )}
                    </span>
                  </div>

                  <div className="flex justify-between text-muted-foreground">
                    <span>Estimated Tax (8%)</span>
                    <span className="tabular-nums">₹{estimatedTax.toFixed(2)}</span>
                  </div>

                  <Separator />

                  <div className="flex items-baseline justify-between text-base font-bold text-foreground">
                    <span>Total</span>
                    <span className="text-xl tabular-nums">₹{orderTotal.toFixed(2)}</span>
                  </div>
                </div>

                {/* Promo Code Form */}
                <form onSubmit={handleApplyPromo} className="flex gap-2 pt-1">
                  <label htmlFor="cart-promo-code" className="sr-only">
                    Promo or privilege coupon code
                  </label>
                  <div className="relative flex-1 min-w-0">
                    <Tag
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="cart-promo-code"
                      placeholder="Privilege Code (ATELIER10)"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value)}
                      className="pl-8 text-xs rounded-xl h-10 uppercase shadow-none"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={isApplyingCoupon || !promoCode.trim()}
                    className="rounded-xl text-xs h-10 px-4 shrink-0 shadow-none"
                  >
                    {isApplyingCoupon ? <Loader className="h-3.5 w-3.5 animate-spin" /> : "Apply"}
                  </Button>
                </form>

                {/* Checkout CTA */}
                <div ref={primaryCheckoutRef}>
                  {hasUnavailableItems ? (
                    <Button
                      type="button"
                      size="lg"
                      disabled
                      className="w-full rounded-2xl font-semibold text-xs h-12"
                    >
                      <span>Remove Unavailable Items to Checkout</span>
                    </Button>
                  ) : (
                    <Button
                      asChild
                      size="lg"
                      className="w-full rounded-2xl font-semibold text-xs h-12"
                    >
                      <Link
                        href="/checkout"
                        className="inline-flex items-center justify-center gap-2"
                      >
                        <span>Proceed to Checkout</span>
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </Button>
                  )}
                </div>

                {/* Trust Highlights */}
                <div className="space-y-2 pt-2 text-[11px] text-muted-foreground border-t border-border/60">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>Secure payment processing</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <RotateCcw className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>Shipping and exchange options are confirmed at checkout</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Truck className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>Available delivery methods are shown before payment</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div className="pt-4">
            <RecentlyViewedSection limit={8} />
          </div>
        )}
      </Container>

      {/* Sticky Mobile / Tablet Checkout Bar */}
      {items.length > 0 && showStickyCheckout && (
        <div className="fixed inset-x-0 bottom-14 md:bottom-0 z-30 border-t border-border/80 bg-background/95 px-4 py-2.5 backdrop-blur-md lg:hidden">
          <div className="mx-auto flex max-w-350 items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] text-muted-foreground">Total ({totalCount} items)</p>
              <p className="text-sm font-bold text-foreground tabular-nums">
                ₹{orderTotal.toFixed(2)}
              </p>
            </div>
            {hasUnavailableItems ? (
              <Button
                type="button"
                disabled
                className="h-11 flex-1 max-w-xs rounded-full text-xs font-semibold"
              >
                Unavailable Items in Bag
              </Button>
            ) : (
              <Button asChild className="h-11 flex-1 max-w-xs rounded-full text-xs font-semibold">
                <Link href="/checkout" className="inline-flex items-center justify-center gap-2">
                  <span>Proceed to Checkout</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
