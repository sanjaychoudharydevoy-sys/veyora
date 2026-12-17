"use client";

import * as React from "react";
import type { Product } from "@veyora/types";
import { useAuthStore } from "@/stores/auth-store";
import { storefrontApi } from "@/lib/api/storefront-api";
import { ProductCarouselSection } from "./product-carousel-section";
import { ProductCarouselSectionShimmer } from "./home-shimmer";

const LOCAL_RECENT_KEY = "veyora_recently_viewed_products";

export function saveGuestRecentlyViewedProduct(product: Product) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(LOCAL_RECENT_KEY);
    const parsed: Product[] = raw ? JSON.parse(raw) : [];
    const filtered = parsed.filter((p) => p.id !== product.id);
    window.localStorage.setItem(
      LOCAL_RECENT_KEY,
      JSON.stringify([product, ...filtered].slice(0, 8))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function RecentlyViewedSection({
  eyebrow = "PICK UP WHERE YOU LEFT OFF",
  title = "Recently Viewed",
  limit = 8,
  excludeProductId,
  contained = true,
}: {
  eyebrow?: string;
  title?: string;
  limit?: number;
  excludeProductId?: string;
  contained?: boolean;
}) {
  const { isAuthenticated } = useAuthStore();
  const [products, setProducts] = React.useState<Product[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      setIsLoading(true);
      try {
        if (isAuthenticated) {
          try {
            const items = await storefrontApi.getRecentlyViewedProducts(limit);
            if (!cancelled && items.length > 0) {
              setProducts(items);
              return;
            }
          } catch {
            // Fall back to local cache if unavailable
          }
        }

        if (typeof window !== "undefined") {
          try {
            const raw = window.localStorage.getItem(LOCAL_RECENT_KEY);
            const parsed: Product[] = raw ? JSON.parse(raw) : [];
            if (!cancelled && Array.isArray(parsed)) {
              setProducts(parsed.filter((p) => p.status === "active").slice(0, limit));
            }
          } catch {
            // ignore
          }
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, limit]);

  const visibleProducts = React.useMemo(
    () => (excludeProductId ? products.filter((p) => p.id !== excludeProductId) : products),
    [products, excludeProductId]
  );

  if (isLoading) {
    return <ProductCarouselSectionShimmer label={title} />;
  }

  if (visibleProducts.length === 0) return null;

  return (
    <ProductCarouselSection
      eyebrow={eyebrow}
      title={title}
      products={visibleProducts}
      showArrows
      contained={contained}
    />
  );
}
