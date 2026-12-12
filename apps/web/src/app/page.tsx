import * as React from "react";
import type { Metadata } from "next";
import { getCachedStorefrontHomepage } from "@/lib/cache/catalog-cache";
import { StorefrontHomepageClient } from "@/components/home/storefront-homepage-client";
import { HomePageShimmer } from "@/components/home/home-shimmer";

export const metadata: Metadata = {
  title: "Veyora — Ethnic Wear For Every You",
  description:
    "Discover contemporary Indian fashion, curated kurtis, lehengas, suits, and refined occasionwear from Veyora.",
};

async function StorefrontHomepageContent() {
  const initialData = await getCachedStorefrontHomepage();
  return <StorefrontHomepageClient initialData={initialData ?? undefined} />;
}

export default function StorefrontHomePage() {
  return (
    <React.Suspense fallback={<HomePageShimmer />}>
      <StorefrontHomepageContent />
    </React.Suspense>
  );
}
