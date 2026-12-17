"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { StorefrontHomepageData } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel";
import { OptimizedImage } from "@/components/ui/optimized-image";

type FeaturedCollectionItem = NonNullable<StorefrontHomepageData["featuredCollections"]>[number];

interface FeaturedCollectionsCarouselProps {
  collections: FeaturedCollectionItem[];
  eyebrow?: string;
  title?: string;
  viewAllHref?: string;
}

export function FeaturedCollectionsCarousel({
  collections,
  eyebrow,
  title = "Featured Collections",
  viewAllHref = "/collections",
}: FeaturedCollectionsCarouselProps) {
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

  if (collections.length === 0) return null;

  return (
    <section aria-label={title} className="py-8 sm:py-12 lg:py-14">
      <Container size="xl">
        <div className="mb-6 flex items-end justify-between gap-3 sm:mb-7 sm:gap-4">
          <div className="min-w-0">
            {eyebrow ? (
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground sm:text-[11px]">
                {eyebrow}
              </p>
            ) : null}
            <h2 className="mt-1.5 font-heading text-[18px] font-semibold leading-tight tracking-tight text-foreground sm:text-[26px] lg:text-3xl">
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

            {(canPrev || canNext) && (
              <div className="hidden items-center gap-1.5 sm:flex">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={!canPrev}
                  onClick={() => api?.scrollPrev()}
                  aria-label={`Previous ${title}`}
                  className="h-9 w-9 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={!canNext}
                  onClick={() => api?.scrollNext()}
                  aria-label={`Next ${title}`}
                  className="h-9 w-9 rounded-full border-border bg-background text-foreground shadow-none hover:bg-accent disabled:opacity-40"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
          </div>
        </div>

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
          <CarouselContent className="-ml-3 py-1 sm:-ml-4">
            {collections.map((col) => (
              <CarouselItem
                key={col.id}
                className="basis-[72%] pl-3 sm:basis-1/2 sm:pl-4 md:basis-1/3 lg:basis-1/4"
              >
                <Link
                  href={`/collections/${col.slug}`}
                  className="group block h-full overflow-hidden rounded-2xl border border-border bg-card transition-all hover:-translate-y-0.5 hover:border-foreground/30"
                >
                  <div className="relative aspect-4/3 w-full overflow-hidden bg-muted">
                    {col.image ? (
                      <OptimizedImage
                        src={col.image}
                        alt={col.name}
                        fill
                        sizes="(max-width: 640px) 72vw, (max-width: 1024px) 33vw, 25vw"
                        className="object-cover object-top transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : null}
                  </div>
                  <div className="p-3.5">
                    <p className="truncate text-sm font-semibold text-foreground">{col.name}</p>
                    {col.tagline ? (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{col.tagline}</p>
                    ) : null}
                  </div>
                </Link>
              </CarouselItem>
            ))}
          </CarouselContent>
        </Carousel>
      </Container>
    </section>
  );
}
