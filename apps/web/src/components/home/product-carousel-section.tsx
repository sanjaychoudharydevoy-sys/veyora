"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import type { Product } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { ProductCarouselSectionShimmer } from "./home-shimmer";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel";
import { ProductCard } from "@/components/storefront/product-card";

interface ProductCarouselSectionProps {
  eyebrow?: string;
  title: string;
  products: Product[];
  viewAllHref?: string;
  showArrows?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  contained?: boolean;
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
  contained = true,
}: ProductCarouselSectionProps) {
  const [api, setApi] = React.useState<CarouselApi>();
  const [canPrev, setCanPrev] = React.useState(false);
  const [canNext, setCanNext] = React.useState(false);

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

  const wrapContainer = (node: React.ReactNode) =>
    contained ? <Container size="xl">{node}</Container> : <>{node}</>;

  return (
    <section aria-label={title} className={contained ? "py-8 sm:py-12" : "py-4 sm:py-6"}>
      {wrapContainer(
        <>
          {/* Section Header */}
          <div className="mb-6 flex items-end justify-between gap-3 sm:mb-7 sm:gap-4">
            <div className="min-w-0">
              {eyebrow ? (
                <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground sm:text-[11px]">
                  {eyebrow}
                </p>
              ) : null}
              <h2 className="mt-1.5 font-heading text-[18px] font-semibold leading-tight tracking-tight text-foreground sm:text-[26px] lg:text-[28px]">
                {title}
              </h2>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              {viewAllHref ? (
                <Link
                  href={viewAllHref}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-foreground transition-colors hover:text-primary"
                >
                  <span>View All</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </Link>
              ) : null}

              {hasScrollableControls ? (
                <div className="hidden items-center gap-1.5 sm:flex">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => api?.scrollPrev()}
                    disabled={!canPrev}
                    aria-label={`Previous ${title}`}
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
                    aria-label={`Next ${title}`}
                    className="h-9 w-9 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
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
            <CarouselContent className="-ml-3 py-2 sm:-ml-4">
              {products.map((product) => (
                <CarouselItem
                  key={product.id}
                  className="basis-[68%] pl-3 sm:basis-1/2 sm:pl-4 md:basis-1/3 lg:basis-1/4 2xl:basis-1/5"
                >
                  <ProductCard product={product} className="h-full" />
                </CarouselItem>
              ))}
            </CarouselContent>
          </Carousel>
        </>
      )}
    </section>
  );
}
