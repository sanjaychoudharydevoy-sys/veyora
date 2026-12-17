"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, PackageOpen, RotateCcw } from "lucide-react";
import type { StorefrontHomepageData } from "@veyora/types";
import { useStorefrontHomepage } from "@/lib/hooks/use-storefront";
import { HeroCarousel } from "./hero-carousel";
import { CategoryCarousel } from "./category-carousel";
import { ProductCarouselSection } from "./product-carousel-section";
import { PromoBannerSection } from "./promo-banner-section";
import { FlashSaleSection } from "./flash-sale-section";
import { RecentlyViewedSection } from "./recently-viewed-section";
import { FeaturedCollectionsCarousel } from "./featured-collections-carousel";
import {
  CategorySectionShimmer,
  FeaturedBrandsSectionShimmer,
  FeaturedCollectionsSectionShimmer,
  FlashSaleSectionShimmer,
  HeroSectionShimmer,
  HomePageShimmer,
  ProductCarouselSectionShimmer,
  PromoBannerSectionShimmer,
} from "./home-shimmer";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { storefrontApi } from "@/lib/api/storefront-api";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

interface StorefrontHomepageClientProps {
  initialData?: StorefrontHomepageData;
}

export function StorefrontHomepageClient({ initialData }: StorefrontHomepageClientProps) {
  const { data, isLoading, isError, refetch } = useStorefrontHomepage(initialData);
  const trackedRef = React.useRef(false);

  React.useEffect(() => {
    if (!data || trackedRef.current) return;
    trackedRef.current = true;
    void storefrontApi.recordAnalyticsEvent({ eventType: "homepage_view" });
  }, [data]);

  if (isLoading && !data) {
    return <HomePageShimmer />;
  }

  if (isError && !data) {
    return (
      <Container size="xl" className="py-16">
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-10 text-center">
          <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">
            Unable to load storefront catalog
          </h2>
          <p className="max-w-md text-xs text-muted-foreground">
            Please check your connection and try again.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            className="gap-1.5"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      </Container>
    );
  }

  if (!data) return null;

  const orderedSections = data.sections
    .filter((section) => section.isActive)
    .slice()
    .sort((a, b) => a.position - b.position);

  const hasAnyContent =
    data.heroSlides.length > 0 ||
    data.categories.length > 0 ||
    data.promotionalBanners.length > 0 ||
    (data.featuredCollections?.length ?? 0) > 0 ||
    (data.featuredBrands?.length ?? 0) > 0 ||
    Object.values(data.productSections).some((list) => list.length > 0);

  if (!hasAnyContent) {
    return (
      <Container size="xl" className="py-16">
        <EmptyState
          icon={<PackageOpen className="h-6 w-6 text-muted-foreground" />}
          title="Storefront is being curated"
          description="No active campaigns, categories, or products are published yet. Add content from the admin console to display it here."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/shop">Browse Catalog</Link>
            </Button>
          }
        />
      </Container>
    );
  }

  return (
    <div className="pb-12">
      {data.announcement?.enabled && data.announcement.text ? (
        <div className="border-b border-border bg-primary/10 px-4 py-2 text-center text-xs font-medium text-foreground">
          <span>{data.announcement.text}</span>
          {data.announcement.linkLabel && data.announcement.linkUrl ? (
            <Link
              href={data.announcement.linkUrl}
              className="ml-2 underline underline-offset-4 hover:text-primary"
            >
              {data.announcement.linkLabel}
            </Link>
          ) : null}
        </div>
      ) : null}

      {orderedSections.map((section) => {
        if (section.type === "hero") {
          return (
            <React.Suspense key={section.id} fallback={<HeroSectionShimmer />}>
              <HeroCarousel slides={data.heroSlides} />
            </React.Suspense>
          );
        }

        if (section.type === "categories") {
          return (
            <React.Suspense
              key={section.id}
              fallback={<CategorySectionShimmer label={section.title} />}
            >
              <CategoryCarousel
                categories={data.categories}
                eyebrow={section.eyebrow}
                title={section.title}
                viewAllHref={section.viewAllHref}
              />
            </React.Suspense>
          );
        }

        if (section.type === "featured-collections") {
          const collections = data.featuredCollections || [];
          if (collections.length === 0) return null;
          return (
            <React.Suspense key={section.id} fallback={<FeaturedCollectionsSectionShimmer />}>
              <FeaturedCollectionsCarousel
                collections={collections.slice(0, section.limit || 8)}
                eyebrow={section.eyebrow}
                title={section.title || "Featured Collections"}
                viewAllHref={section.viewAllHref || "/collections"}
              />
            </React.Suspense>
          );
        }

        if (section.type === "featured-brands") {
          const brands = data.featuredBrands || [];
          if (brands.length === 0) return null;
          return (
            <React.Suspense key={section.id} fallback={<FeaturedBrandsSectionShimmer />}>
              <section className="border-y border-border/50 bg-muted/20 py-10 sm:py-12 lg:py-14">
                <Container size="xl">
                  <div className="mb-6 sm:mb-7">
                    {section.eyebrow ? (
                      <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground sm:text-[11px]">
                        {section.eyebrow}
                      </p>
                    ) : null}
                    <h2 className="mt-1.5 font-heading text-[18px] font-semibold tracking-tight text-foreground sm:text-[26px] lg:text-[28px]">
                      {section.title || "Featured Ateliers"}
                    </h2>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-6">
                    {brands.slice(0, section.limit || 6).map((brand) => (
                      <Link
                        key={brand.id}
                        href={`/shop?brand=${encodeURIComponent(brand.slug)}`}
                        className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border border-border/70 bg-card p-3.5 text-center transition-colors hover:border-primary/40 sm:p-4"
                      >
                        {brand.logo ? (
                          <OptimizedImage
                            src={brand.logo}
                            alt={brand.name}
                            width={48}
                            height={48}
                            className="h-10 w-10 rounded-full object-cover"
                          />
                        ) : null}
                        <span className="text-xs font-semibold text-foreground">{brand.name}</span>
                      </Link>
                    ))}
                  </div>
                </Container>
              </section>
            </React.Suspense>
          );
        }

        if (section.type === "flash-sale") {
          return (
            <React.Suspense key={section.id} fallback={<FlashSaleSectionShimmer />}>
              <FlashSaleSection
                flashSale={data.activeFlashSale}
                eyebrow={section.eyebrow}
                title={section.title}
                viewAllHref={section.viewAllHref}
              />
            </React.Suspense>
          );
        }

        if (section.type === "promotional-banner") {
          return (
            <React.Suspense key={section.id} fallback={<PromoBannerSectionShimmer />}>
              <PromoBannerSection banners={data.promotionalBanners} benefits={data.trustBenefits} />
            </React.Suspense>
          );
        }

        if (section.type === "recently-viewed") {
          return (
            <React.Suspense
              key={section.id}
              fallback={
                <ProductCarouselSectionShimmer label={section.title || "Recently Viewed"} />
              }
            >
              <RecentlyViewedSection
                eyebrow={section.eyebrow}
                title={section.title}
                limit={section.limit || 8}
              />
            </React.Suspense>
          );
        }

        if (
          section.type === "products" ||
          section.type === "deals" ||
          section.type === "new-arrivals" ||
          section.type === "top-selling" ||
          section.type === "recommended-products"
        ) {
          const products = data.productSections[section.id] || [];
          if (products.length === 0) return null;
          return (
            <React.Suspense
              key={section.id}
              fallback={
                <ProductCarouselSectionShimmer label={section.title || "Featured Collection"} />
              }
            >
              <ProductCarouselSection
                eyebrow={section.eyebrow}
                title={section.title || "Featured Collection"}
                products={products}
                viewAllHref={section.viewAllHref}
                showArrows
              />
            </React.Suspense>
          );
        }

        return null;
      })}
    </div>
  );
}
