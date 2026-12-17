"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Clock, Zap } from "lucide-react";
import type { FlashSaleDto } from "@veyora/types";
import { Container } from "@/components/ui/container";
import { ProductCard } from "@/components/storefront/product-card";

interface FlashSaleSectionProps {
  flashSale?: FlashSaleDto | null;
  eyebrow?: string;
  title?: string;
  viewAllHref?: string;
}

function formatRemaining(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return { days, hours: pad(hours), mins: pad(mins), secs: pad(secs) };
}

export function FlashSaleSection({
  flashSale,
  eyebrow = "LIMITED TIME EVENT",
  title,
  viewAllHref = "/shop",
}: FlashSaleSectionProps) {
  const [remainingMs, setRemainingMs] = React.useState<number>(() =>
    flashSale ? Math.max(0, new Date(flashSale.endsAt).getTime() - Date.now()) : 0
  );

  React.useEffect(() => {
    if (!flashSale) return;
    const endMs = new Date(flashSale.endsAt).getTime();
    const update = () => setRemainingMs(Math.max(0, endMs - Date.now()));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [flashSale]);

  const products = flashSale?.resolvedProducts || [];
  if (!flashSale || remainingMs <= 0 || products.length === 0) {
    return null;
  }

  const time = formatRemaining(remainingMs);

  return (
    <section className="border-y border-border/50 bg-muted/30 py-10 sm:py-12 lg:py-14">
      <Container size="xl">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4 sm:mb-7">
          <div className="space-y-1.5">
            <p className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-primary sm:text-[11px]">
              <Zap className="h-3.5 w-3.5" />
              {eyebrow}
            </p>
            <h2 className="font-heading text-[18px] font-semibold tracking-tight text-foreground sm:text-[26px] lg:text-3xl">
              {title || flashSale.name}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold tabular-nums sm:px-4">
              <Clock className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span>Ends in</span>
              {time.days > 0 ? <span>{time.days}d :</span> : null}
              <span>
                {time.hours}h : {time.mins}m : {time.secs}s
              </span>
            </div>
            <Link
              href={viewAllHref}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-foreground transition-colors hover:text-primary"
            >
              View All
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
          {products.slice(0, 8).map((product) => (
            <ProductCard key={product.id} product={product} className="h-full" />
          ))}
        </div>
      </Container>
    </section>
  );
}
