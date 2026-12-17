"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, RotateCcw } from "lucide-react";
import type { HeroSlide } from "@veyora/types";
import { Button } from "@/components/ui/button";
import { HeroSectionShimmer } from "./home-shimmer";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { cn } from "@/lib/utils";

interface HeroCarouselProps {
  slides: HeroSlide[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}

export function HeroCarousel({
  slides,
  isLoading = false,
  isError = false,
  onRetry,
}: HeroCarouselProps) {
  const [api, setApi] = React.useState<CarouselApi>();
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const [isPaused, setIsPaused] = React.useState(false);

  const activeSlides = React.useMemo(
    () =>
      slides
        .filter((s) => s.isActive)
        .slice()
        .sort((a, b) => a.position - b.position),
    [slides]
  );

  React.useEffect(() => {
    if (!api) return;
    const onSelect = () => setSelectedIndex(api.selectedScrollSnap());
    onSelect();
    api.on("select", onSelect);
    api.on("reInit", onSelect);
    return () => {
      api.off("select", onSelect);
      api.off("reInit", onSelect);
    };
  }, [api]);

  React.useEffect(() => {
    if (!api || activeSlides.length < 2 || isPaused) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (api.canScrollNext()) {
        api.scrollNext();
      } else {
        api.scrollTo(0);
      }
    }, 6000);

    return () => clearInterval(interval);
  }, [api, activeSlides.length, isPaused]);

  if (isLoading) {
    return <HeroSectionShimmer />;
  }

  if (isError) {
    return (
      <section
        aria-label="Featured campaigns unavailable"
        className="border-b border-border bg-card py-14"
      >
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 text-center">
          <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">
            Unable to load featured campaigns right now.
          </p>
          {onRetry ? (
            <Button type="button" variant="outline" size="sm" onClick={onRetry} className="gap-1.5">
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  if (activeSlides.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Featured Campaigns"
      className="relative overflow-hidden"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocusCapture={() => setIsPaused(true)}
      onBlurCapture={() => setIsPaused(false)}
    >
      <Carousel setApi={setApi} opts={{ loop: true, align: "start" }} className="w-full">
        <CarouselContent className="ml-0">
          {activeSlides.map((slide, index) => (
            <CarouselItem key={slide.id} className="pl-0">
              <div className="relative min-h-[360px] w-full overflow-hidden sm:min-h-[440px] lg:min-h-[500px] xl:min-h-[540px]">
                {/* Responsive Banner Image */}
                <div className="pointer-events-none absolute inset-0">
                  <OptimizedImage
                    src={slide.desktopImage}
                    alt={slide.altText}
                    fill
                    priority={index === 0}
                    sizes="100vw"
                    containerClassName={slide.mobileImage ? "hidden md:block" : "block"}
                    className="object-cover object-top md:object-[72%_20%]"
                  />
                  {slide.mobileImage ? (
                    <OptimizedImage
                      src={slide.mobileImage}
                      alt={slide.altText}
                      fill
                      priority={index === 0}
                      sizes="100vw"
                      containerClassName="block md:hidden"
                      className="object-cover object-top"
                    />
                  ) : null}
                </div>

                {/* Theme-aware gradient overlay for guaranteed WCAG AA text contrast */}
                <div className="pointer-events-none absolute inset-0 bg-linear-to-r from-background/90 via-background/60 to-background/10 sm:from-background/85 sm:via-background/45 sm:to-transparent dark:from-background/85 dark:via-background/50 dark:to-transparent" />

                {/* Slide Content */}
                <div className="relative z-10 mx-auto flex min-h-[360px] max-w-365 items-center justify-between px-4 py-10 sm:min-h-[440px] sm:px-8 sm:py-12 lg:min-h-[500px] lg:px-14 xl:min-h-[540px]">
                  <div className="max-w-xl">
                    {slide.subtitle ? (
                      <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-foreground/90 sm:text-[11px]">
                        {slide.subtitle}
                      </p>
                    ) : null}
                    <h1 className="mt-2.5 font-heading text-[30px] font-semibold leading-[1.08] tracking-tight text-foreground sm:mt-3 sm:text-[42px] lg:text-[52px] xl:text-[58px]">
                      {slide.title}
                    </h1>
                    {slide.description ? (
                      <p className="mt-3 max-w-md text-sm leading-relaxed text-foreground/85 sm:mt-4 sm:text-[15px]">
                        {slide.description}
                      </p>
                    ) : null}

                    {slide.ctaLabel && slide.ctaUrl ? (
                      <div className="mt-5 sm:mt-7">
                        <Button
                          asChild
                          className="h-11 rounded-md px-6 text-xs font-semibold sm:text-sm"
                        >
                          <Link href={slide.ctaUrl} className="inline-flex items-center gap-2">
                            {slide.ctaLabel}
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </CarouselItem>
          ))}
        </CarouselContent>

        {activeSlides.length > 1 ? (
          <>
            <CarouselPrevious className="left-3 hidden h-9 w-9 border-border bg-background/85 text-foreground backdrop-blur-sm hover:bg-background md:inline-flex lg:left-5" />
            <CarouselNext className="right-3 hidden h-9 w-9 border-border bg-background/85 text-foreground backdrop-blur-sm hover:bg-background md:inline-flex lg:right-5" />

            <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 sm:bottom-4">
              {activeSlides.map((slide, idx) => (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => api?.scrollTo(idx)}
                  aria-label={`Go to slide ${idx + 1}: ${slide.title}`}
                  aria-current={selectedIndex === idx ? "true" : undefined}
                  className="flex items-center justify-center p-1.5 cursor-pointer"
                >
                  <span
                    className={cn(
                      "block h-1.5 rounded-full transition-all duration-300",
                      selectedIndex === idx ? "w-6 bg-primary" : "w-1.5 bg-foreground/35"
                    )}
                  />
                </button>
              ))}
            </div>
          </>
        ) : null}
      </Carousel>
    </section>
  );
}
