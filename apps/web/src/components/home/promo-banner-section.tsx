import Link from "next/link";
import { ArrowRight, Gem, RotateCcw, Ruler, ShieldCheck, Sparkles, Truck } from "lucide-react";
import type { PromotionalBanner, TrustBenefit } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PromoBannerSectionShimmer } from "./home-shimmer";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { cn } from "@/lib/utils";

interface PromoBannerSectionProps {
  banners: PromotionalBanner[];
  benefits?: TrustBenefit[];
  isLoading?: boolean;
}

const BENEFIT_ICONS = {
  truck: Truck,
  "rotate-ccw": RotateCcw,
  "shield-check": ShieldCheck,
  gem: Gem,
  sparkles: Sparkles,
  ruler: Ruler,
} as const;

export function PromoBannerSection({
  banners,
  benefits = [],
  isLoading = false,
}: PromoBannerSectionProps) {
  if (isLoading) {
    return <PromoBannerSectionShimmer />;
  }

  const primaryBanner = banners
    .filter((b) => b.isActive)
    .slice()
    .sort((a, b) => a.position - b.position)[0];

  const activeBenefits = benefits
    .filter((b) => b.isActive)
    .slice()
    .sort((a, b) => a.position - b.position);

  if (!primaryBanner && activeBenefits.length === 0) {
    return null;
  }

  return (
    <section aria-label="Promotional Campaign" className="py-6 sm:py-8">
      <Container size="xl">
        <div
          className={cn(
            "grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card",
            primaryBanner && activeBenefits.length > 0 && "lg:grid-cols-[54%_46%]"
          )}
        >
          {primaryBanner ? (
            <div className="relative flex min-h-64 items-center overflow-hidden bg-card px-5 py-8 sm:min-h-80 sm:px-8 sm:py-10 lg:px-10">
              {/* Full-bleed Campaign Image */}
              <div className="pointer-events-none absolute inset-0">
                <OptimizedImage
                  src={primaryBanner.desktopImage}
                  alt={primaryBanner.altText}
                  fill
                  sizes="(max-width: 1024px) 100vw, 54vw"
                  containerClassName={primaryBanner.mobileImage ? "hidden md:block" : "block"}
                  className="object-cover object-right sm:object-[80%_20%]"
                />
                {primaryBanner.mobileImage ? (
                  <OptimizedImage
                    src={primaryBanner.mobileImage}
                    alt={primaryBanner.altText}
                    fill
                    sizes="100vw"
                    containerClassName="block md:hidden"
                    className="object-cover object-top"
                  />
                ) : null}
                <div className="absolute inset-0 bg-linear-to-r from-card/90 via-card/55 to-transparent dark:from-card/85 dark:via-card/45 dark:to-transparent" />
              </div>

              <div className="relative z-10 max-w-72">
                {primaryBanner.badgeText || primaryBanner.subtitle ? (
                  <Badge variant="secondary" className="mb-2 font-medium">
                    {primaryBanner.badgeText || primaryBanner.subtitle}
                  </Badge>
                ) : null}
                <h2 className="font-heading text-2xl font-bold tracking-tight text-foreground sm:text-3xl lg:text-4xl">
                  {primaryBanner.discount?.isActive && primaryBanner.discount.value > 0
                    ? primaryBanner.discount.label ||
                      (primaryBanner.discount.type === "percentage"
                        ? `Flat ${primaryBanner.discount.value}% Off`
                        : `Flat ₹${primaryBanner.discount.value} Off`)
                    : primaryBanner.offerText || primaryBanner.title}
                </h2>
                {primaryBanner.description ? (
                  <p className="mt-1.5 text-xs font-medium text-foreground/80 sm:text-sm">
                    {primaryBanner.description}
                  </p>
                ) : null}
                {primaryBanner.ctaLabel && primaryBanner.ctaUrl ? (
                  <Button
                    asChild
                    className="mt-5 h-10 rounded-md px-5 text-xs font-semibold sm:h-11"
                  >
                    <Link href={primaryBanner.ctaUrl} className="inline-flex items-center gap-1.5">
                      {primaryBanner.ctaLabel}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {activeBenefits.length > 0 ? (
            <div className="flex items-center bg-card px-5 py-7 sm:px-8 sm:py-8 lg:px-10">
              <div className="grid w-full grid-cols-2 gap-x-4 gap-y-6 sm:gap-x-6 sm:gap-y-7">
                {activeBenefits.map((benefit) => {
                  const Icon = BENEFIT_ICONS[benefit.icon] || Sparkles;
                  return (
                    <div key={benefit.id} className="flex flex-col items-start gap-2">
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-background text-primary shadow-xs">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-foreground sm:text-[13px]">
                          {benefit.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {benefit.subtitle}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </Container>
    </section>
  );
}
