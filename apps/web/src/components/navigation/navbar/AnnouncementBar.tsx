"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { useUIStore } from "@/stores/ui-store";
import { useStorefrontHomepage } from "@/lib/hooks/use-storefront";
import { cn } from "@/lib/utils";

export function AnnouncementBar({ className }: { className?: string }) {
  const { announcementDismissed, dismissAnnouncement } = useUIStore();
  const { data: homepageData } = useStorefrontHomepage();
  const storeSettings = homepageData?.storeSettings;

  if (announcementDismissed) return null;

  const threshold = storeSettings?.freeShippingThreshold;
  const currencyLabel = storeSettings?.currency || "INR ₹";

  return (
    <div
      className={cn(
        "relative isolate bg-foreground text-background transition-all duration-300",
        className
      )}
    >
      <Container
        size="xl"
        className="flex items-center justify-between gap-4 py-1.5 text-[11px] text-background/90"
      >
        <div className="flex flex-wrap items-center gap-x-2">
          {typeof threshold === "number" && threshold > 0 ? (
            <span>Complimentary Shipping on Orders Above ₹{threshold.toLocaleString("en-IN")}</span>
          ) : (
            <span>{storeSettings?.storeName || "Veyora Storefront"}</span>
          )}
        </div>

        <div className="flex items-center gap-4">
          <div className="hidden items-center gap-3.5 text-[11px] text-background/80 sm:flex">
            <Link href="/tracking" className="transition-colors hover:text-background">
              Track Order
            </Link>
            <Link href="/account" className="transition-colors hover:text-background">
              Help
            </Link>
            <span className="font-medium text-background">{currencyLabel}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={dismissAnnouncement}
            className="h-7 w-7 shrink-0 text-background/70 hover:bg-background/10 hover:text-background"
            aria-label="Dismiss announcement banner"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </Container>
    </div>
  );
}
