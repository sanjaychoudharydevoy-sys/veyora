import { Container } from "@/components/ui/container";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductGridSkeleton } from "@/components/ui/skeletons";

export default function ProductDetailLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading product details"
      className="py-10 md:py-16"
    >
      <Container size="xl">
        {/* Breadcrumb Skeleton */}
        <div className="mb-6 flex items-center gap-2">
          <Skeleton className="h-4 w-14 rounded-md" />
          <span className="text-muted-foreground/40">/</span>
          <Skeleton className="h-4 w-16 rounded-md" />
          <span className="text-muted-foreground/40">/</span>
          <Skeleton className="h-4 w-20 rounded-md" />
          <span className="text-muted-foreground/40">/</span>
          <Skeleton className="h-4 w-44 rounded-md" />
        </div>

        {/* Main 2-Column Stage */}
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-2 lg:gap-12">
          {/* Gallery Media Skeleton (Left vertical thumbnails on desktop, bottom row on mobile) */}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-start">
            <div className="grid grid-cols-4 gap-2.5 sm:flex sm:w-20 sm:shrink-0 sm:flex-col">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="aspect-square w-full rounded-xl" />
              ))}
            </div>
            <Skeleton className="aspect-4/5 w-full flex-1 rounded-3xl" />
          </div>

          {/* Product Purchasing Dossier (Right) */}
          <div className="space-y-6 lg:py-2">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="h-4 w-16 rounded-md" />
                <Skeleton className="h-6 w-28 rounded-full" />
              </div>
              <Skeleton className="h-9 w-11/12 rounded-xl" />
              <Skeleton className="h-9 w-2/3 rounded-xl" />
            </div>

            {/* Price Card */}
            <div className="space-y-2 rounded-2xl border border-border/50 bg-card p-4">
              <div className="flex items-center gap-2.5">
                <Skeleton className="h-8 w-20 rounded-md" />
                <Skeleton className="h-5 w-14 rounded-md" />
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
              <Skeleton className="h-3.5 w-64 max-w-full rounded-md" />
            </div>

            {/* Description lines */}
            <div className="space-y-2 border-y border-border/40 py-4">
              <Skeleton className="h-4 w-full rounded-md" />
              <Skeleton className="h-4 w-11/12 rounded-md" />
              <Skeleton className="h-4 w-4/5 rounded-md" />
            </div>

            {/* Color Palette */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <Skeleton className="h-4 w-28 rounded-md" />
                <Skeleton className="h-4 w-12 rounded-md" />
              </div>
              <div className="flex items-center gap-2.5">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-8 w-8 rounded-full" />
                ))}
              </div>
            </div>

            {/* Garment Size */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <Skeleton className="h-4 w-24 rounded-md" />
                <Skeleton className="h-4 w-24 rounded-md" />
              </div>
              <div className="flex items-center gap-2">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-10 w-12 rounded-xl" />
                ))}
              </div>
            </div>

            {/* Buying Action Button + Wishlist */}
            <div className="flex items-center gap-3 pt-2">
              <Skeleton className="h-12 w-28 rounded-2xl" />
              <Skeleton className="h-12 flex-1 rounded-2xl" />
              <Skeleton className="h-12 w-12 rounded-full" />
            </div>
          </div>
        </div>

        {/* Description / Care & Fit / Reviews Tabs Skeleton */}
        <section aria-label="Loading product specifications" className="mt-14 pt-4">
          <div className="flex items-center gap-6 border-b border-border pb-3">
            <Skeleton className="h-5 w-24 rounded-md" />
            <Skeleton className="h-5 w-20 rounded-md" />
            <Skeleton className="h-5 w-24 rounded-md" />
          </div>
          <div className="max-w-3xl space-y-3 pt-6">
            <Skeleton className="h-4 w-full rounded-md" />
            <Skeleton className="h-4 w-11/12 rounded-md" />
            <Skeleton className="h-4 w-3/4 rounded-md" />
            <Skeleton className="mt-2 h-3.5 w-36 rounded-md" />
          </div>
        </section>

        {/* You May Also Like Shimmer Section */}
        <section
          aria-label="Loading related products"
          className="mt-16 border-t border-border/70 pt-12"
        >
          <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2">
              <Skeleton className="h-3 w-28 rounded-md" />
              <Skeleton className="h-8 w-48 rounded-lg" />
            </div>
            <Skeleton className="h-4 w-28 rounded-md" />
          </div>
          <ProductGridSkeleton count={4} columns={4} />
        </section>
      </Container>
    </div>
  );
}
