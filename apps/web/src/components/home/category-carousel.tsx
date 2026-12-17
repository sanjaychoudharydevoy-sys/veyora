"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import type { StorefrontCategory } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { CategorySectionShimmer } from "./home-shimmer";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { cn } from "@/lib/utils";

interface CategoryCarouselProps {
  categories: StorefrontCategory[];
  eyebrow?: string;
  title?: string;
  viewAllHref?: string;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}

const ACCENT_RING_CLASSES = ["bg-accent/70", "bg-muted", "bg-secondary", "bg-primary/10"];

export function CategoryCarousel({
  categories,
  eyebrow = "SHOP BY CATEGORY",
  title = "Explore Our Collections",
  viewAllHref = "/categories",
  isLoading = false,
  isError = false,
  onRetry,
}: CategoryCarouselProps) {
  const [api, setApi] = React.useState<CarouselApi>();
  const [canPrev, setCanPrev] = React.useState(false);
  const [canNext, setCanNext] = React.useState(false);

  const activeCategories = React.useMemo(
    () =>
      categories
        .filter((cat) => cat.status === "active")
        .slice()
        .sort((a, b) => a.order - b.order),
    [categories]
  );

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

  if (isLoading) {
    return <CategorySectionShimmer label={title} />;
  }

  if (isError) {
    return (
      <section aria-label={title} className="bg-background py-10 sm:py-14">
        <Container size="xl">
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-8 text-center">
            <AlertCircle className="h-5 w-5 text-destructive" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">Unable to load categories right now.</p>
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

  if (activeCategories.length === 0) {
    return null;
  }

  const showControls = canPrev || canNext;

  return (
    <section aria-label={title} className="bg-background py-8 sm:py-12 lg:py-14">
      <Container size="xl">
        {/* Section Header */}
        <div className="mb-6 flex items-end justify-between gap-3 sm:mb-7 sm:gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground sm:text-[11px]">
              {eyebrow}
            </p>
            <h2 className="mt-1.5 font-heading text-[18px] font-semibold leading-tight tracking-tight text-foreground sm:text-[26px] lg:text-[28px]">
              {title}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <Link
              href={viewAllHref}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-foreground transition-colors hover:text-primary"
            >
              <span>View All</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>

            {showControls ? (
              <div className="hidden items-center gap-1.5 sm:flex">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => api?.scrollPrev()}
                  disabled={!canPrev}
                  aria-label="Previous categories"
                  className="h-9 w-9 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => api?.scrollNext()}
                  disabled={!canNext}
                  aria-label="Next categories"
                  className="h-9 w-9 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : null}
          </div>
        </div>

        {/* Category Carousel Slider */}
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
          <CarouselContent className="-ml-3 py-2 sm:-ml-4">
            {activeCategories.map((category, idx) => (
              <CarouselItem
                key={category.id}
                className="basis-[42%] pl-3 sm:basis-1/3 sm:pl-4 md:basis-1/4 lg:basis-1/6"
              >
                <Link
                  href={`/category/${category.slug}`}
                  className="group flex w-full min-w-0 flex-col items-center text-center outline-none"
                >
                  <div
                    className={cn(
                      "relative aspect-square w-full max-w-41 overflow-hidden rounded-full border border-border/60 p-1.5 shadow-xs transition-all duration-300 ease-out group-hover:-translate-y-1 group-hover:border-primary/40 group-hover:shadow-md group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2",
                      ACCENT_RING_CLASSES[idx % ACCENT_RING_CLASSES.length]
                    )}
                  >
                    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-muted">
                      {category.image ? (
                        <OptimizedImage
                          src={category.image}
                          alt={category.name}
                          fill
                          sizes="(max-width: 640px) 140px, 164px"
                          className="object-cover object-top transition-transform duration-500 ease-out group-hover:scale-105"
                        />
                      ) : (
                        <span className="font-heading text-2xl font-semibold text-muted-foreground select-none">
                          {category.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                    </div>
                  </div>

                  <span className="mt-2.5 flex w-full max-w-full items-center justify-center gap-1 px-0.5 text-[11px] font-semibold text-foreground transition-colors group-hover:text-primary sm:mt-3.5 sm:text-[13px]">
                    <span className="min-w-0 truncate">{category.name}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
                  </span>

                  {typeof category.productCount === "number" && category.productCount > 0 ? (
                    <span className="mt-0.5 text-[11px] text-muted-foreground">
                      {category.productCount} {category.productCount === 1 ? "item" : "items"}
                    </span>
                  ) : null}
                </Link>
              </CarouselItem>
            ))}
          </CarouselContent>
        </Carousel>
      </Container>
    </section>
  );
}
