"use client";

import * as React from "react";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { ProductGrid } from "@/components/storefront/product-grid";
import { Button } from "@/components/ui/button";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { useCategories, useProducts, useCollection } from "@/hooks/use-catalog";
import { ArrowLeft, Sparkles, Loader } from "lucide-react";
import { Collection } from "@veyora/types";

interface CollectionClientProps {
  initialCollection: Collection;
}

export function CollectionClient({ initialCollection }: CollectionClientProps) {
  const { data: collection = initialCollection, isLoading: isCollectionLoading } = useCollection(
    initialCollection.slug
  );
  const { data: categories = [] } = useCategories();

  const { data: productsData, isLoading: isProductsLoading } = useProducts({
    limit: 16,
  });

  const activeCollection = collection || initialCollection;
  const allProducts = productsData?.items || [];

  // Filter products by collection's explicit productIds if assigned, or show available products
  const products = React.useMemo(() => {
    if (!activeCollection) return [];
    if (activeCollection.productIds && activeCollection.productIds.length > 0) {
      return allProducts.filter((p) => activeCollection.productIds?.includes(p.id));
    }
    return allProducts;
  }, [activeCollection, allProducts]);

  if (isCollectionLoading && !activeCollection) {
    return (
      <div className="py-24 text-center">
        <Container size="xl" className="space-y-4 flex flex-col items-center">
          <Loader className="h-8 w-8 animate-spin text-primary" />
          <p className="text-xs text-muted-foreground">Loading collection...</p>
        </Container>
      </div>
    );
  }

  return (
    <div className="py-6 sm:py-10 space-y-8 sm:space-y-10">
      <Container size="xl" className="space-y-6 sm:space-y-8">
        {/* Breadcrumb Trail */}
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <span>/</span>
          <Link href="/collections" className="hover:text-foreground transition-colors">
            Collections
          </Link>
          <span>/</span>
          <span className="font-semibold text-foreground">{activeCollection.name}</span>
        </nav>

        {/* Collection Hero Stage (Light & Dark theme adaptive) */}
        <div
          className={`overflow-hidden rounded-2xl border border-border bg-card ${
            activeCollection.image
              ? "grid grid-cols-1 lg:grid-cols-12 items-stretch"
              : "p-6 sm:p-10 lg:p-12"
          }`}
        >
          <div
            className={`flex flex-col justify-center space-y-3 sm:space-y-4 ${
              activeCollection.image ? "lg:col-span-7 p-5 sm:p-8 lg:p-12" : "max-w-2xl"
            }`}
          >
            <div className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-foreground">
              <Sparkles className="h-3 w-3 text-primary" />
              <span>{activeCollection.season || "Seasonal Lookbook"}</span>
            </div>
            <h1 className="font-heading text-2xl sm:text-4xl lg:text-5xl font-semibold tracking-tight leading-tight text-foreground">
              {activeCollection.name}
            </h1>
            <p className="text-xs sm:text-base text-muted-foreground leading-relaxed max-w-xl">
              {activeCollection.description ||
                activeCollection.tagline ||
                "Handcrafted luxury Indian attire and seasonal edits."}
            </p>
          </div>

          {activeCollection.image && (
            <div className="relative aspect-[16/10] lg:aspect-auto lg:col-span-5 lg:min-h-[280px] overflow-hidden border-t lg:border-t-0 lg:border-l border-border bg-muted/30">
              <OptimizedImage
                src={activeCollection.image}
                alt={activeCollection.name}
                fill
                priority
                className="object-cover object-top"
                sizes="(max-width: 1024px) 100vw, 42vw"
              />
            </div>
          )}
        </div>

        {/* Back and count toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <Button asChild variant="outline" size="sm" className="rounded-lg text-xs">
            <Link href="/collections" className="inline-flex items-center gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>All Collections</span>
            </Link>
          </Button>

          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {products.length === 1 ? "1 Garment" : `${products.length} Garments`}
          </span>
        </div>

        {/* Product Grid */}
        <ProductGrid
          products={products}
          categories={categories}
          loading={isProductsLoading}
          columns={4}
          emptyTitle="No garments in this collection yet"
          emptyDescription="Garments will appear here once assigned to this collection in the catalog."
        />
      </Container>
    </div>
  );
}
