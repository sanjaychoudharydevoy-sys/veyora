import { Container } from "@/components/ui/container";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function HeroSectionShimmer() {
  return (
    <section
      aria-label="Loading featured campaigns"
      className="border-b border-border/50 bg-background"
    >
      <div className="mx-auto grid min-h-90 max-w-350 grid-cols-1 items-center gap-6 px-4 py-8 sm:min-h-120 sm:gap-8 sm:px-8 sm:py-12 lg:min-h-120 lg:grid-cols-2 lg:px-8">
        <div className="order-2 space-y-3.5 sm:space-y-4 lg:order-1">
          <Skeleton className="h-3 w-32 sm:w-36" />
          <Skeleton className="h-9 w-5/6 sm:h-12 sm:w-3/4" />
          <Skeleton className="h-9 w-2/3 sm:hidden" />
          <Skeleton className="h-4 w-full max-w-md" />
          <div className="flex items-center gap-3 pt-1">
            <Skeleton className="h-10 w-36 rounded-md sm:h-11" />
            <Skeleton className="h-10 w-28 rounded-md sm:h-11" />
          </div>
        </div>
        <Skeleton className="order-1 h-56 w-full rounded-xl sm:h-72 lg:order-2 lg:h-95" />
      </div>
    </section>
  );
}

export function CategorySectionShimmer({ label = "Explore Our Collections" }: { label?: string }) {
  return (
    <section aria-label={`Loading ${label}`} className="bg-background py-8 sm:py-12 lg:py-14">
      <Container size="xl">
        <div className="mb-6 flex items-end justify-between gap-4 sm:mb-7">
          <div className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-6 w-48 sm:h-7 sm:w-56" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className={cn(
                "flex flex-col items-center gap-2.5 sm:gap-3",
                idx >= 4 && "hidden sm:flex"
              )}
            >
              <Skeleton className="aspect-square w-full max-w-32 rounded-full sm:max-w-41" />
              <Skeleton className="h-3.5 w-20 sm:h-4 sm:w-24" />
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

export function ProductCarouselSectionShimmer({
  label = "Featured Collection",
}: {
  label?: string;
}) {
  return (
    <section aria-label={`Loading ${label}`} className="py-8 sm:py-10 lg:py-12">
      <Container size="xl">
        <div className="mb-6 flex items-end justify-between gap-4 sm:mb-7">
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-6 w-44 sm:h-7 sm:w-52" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="hidden h-8 w-8 rounded-full sm:block" />
            <Skeleton className="hidden h-8 w-8 rounded-full sm:block" />
            <Skeleton className="h-4 w-16" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className={cn(
                "space-y-3 rounded-2xl border border-border/70 bg-card p-3",
                idx >= 2 && "hidden sm:block",
                idx >= 3 && "sm:hidden lg:block"
              )}
            >
              <Skeleton className="aspect-3/4 w-full rounded-xl" />
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-4 w-4/5" />
              <div className="flex items-center justify-between pt-1">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-8 w-20 rounded-xl" />
              </div>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

export function FeaturedCollectionsSectionShimmer() {
  return (
    <section aria-label="Loading Featured Collections" className="py-8 sm:py-12 lg:py-14">
      <Container size="xl">
        <div className="mb-6 flex items-end justify-between gap-4">
          <div className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-7 w-52" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="overflow-hidden rounded-2xl border border-border/70 bg-card">
              <Skeleton className="aspect-4/3 w-full rounded-none border-0" />
              <div className="space-y-2 p-3.5">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

export function FeaturedBrandsSectionShimmer() {
  return (
    <section
      aria-label="Loading Featured Ateliers"
      className="border-y border-border/50 bg-muted/20 py-8 sm:py-12"
    >
      <Container size="xl">
        <div className="mb-6 space-y-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-48" />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className={cn(
                "flex flex-col items-center justify-center gap-2 rounded-xl border border-border/70 bg-card p-4",
                idx >= 4 && "hidden sm:flex"
              )}
            >
              <Skeleton className="h-10 w-10 rounded-full" />
              <Skeleton className="h-3 w-16" />
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

export function PromoBannerSectionShimmer() {
  return (
    <section aria-label="Loading Promotional Campaign" className="py-6 sm:py-8">
      <Container size="xl">
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="grid grid-cols-1 lg:grid-cols-12">
            <div className="space-y-3 p-6 sm:p-8 lg:col-span-6">
              <Skeleton className="h-5 w-28 rounded-full" />
              <Skeleton className="h-8 w-4/5" />
              <Skeleton className="h-4 w-full max-w-md" />
              <Skeleton className="h-10 w-36 rounded-md" />
            </div>
            <Skeleton className="h-52 w-full rounded-none border-0 sm:h-64 lg:col-span-6" />
          </div>
          <div className="grid grid-cols-1 gap-4 border-t border-border p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="flex items-center gap-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-3 w-32" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </Container>
    </section>
  );
}

export function FlashSaleSectionShimmer() {
  return (
    <section
      aria-label="Loading Flash Sale"
      className="border-y border-border/50 bg-muted/30 py-8 sm:py-14"
    >
      <Container size="xl">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4 sm:mb-7">
          <div className="space-y-2">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-7 w-52" />
          </div>
          <div className="flex items-center gap-2">
            {Array.from({ length: 4 }).map((_, idx) => (
              <Skeleton key={idx} className="h-9 w-11 rounded-lg" />
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className={cn(
                "space-y-2.5 rounded-lg border border-border/70 bg-card p-2",
                idx >= 4 && "hidden sm:block"
              )}
            >
              <Skeleton className="aspect-3/4 w-full rounded-md" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

export function HomePageShimmer() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading storefront homepage" className="pb-12">
      <HeroSectionShimmer />
      <CategorySectionShimmer />
      <ProductCarouselSectionShimmer label="Popular Picks" />
      <PromoBannerSectionShimmer />
      <FeaturedCollectionsSectionShimmer />
      <FeaturedBrandsSectionShimmer />
    </div>
  );
}
