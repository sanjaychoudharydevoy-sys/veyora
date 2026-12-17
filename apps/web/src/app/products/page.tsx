import type { Metadata } from "next";
import ShopPage from "../shop/page";
import { siteConfig, getCanonicalUrl } from "@/config/site";

export const metadata: Metadata = {
  title: "All Products | Veyora",
  description:
    "Explore handcrafted Indian ethnic wear, kurtis, lehengas, anarkalis, and contemporary festive collections on Veyora.",
  alternates: {
    canonical: getCanonicalUrl("/products"),
  },
  openGraph: {
    title: `All Products | ${siteConfig.brandName}`,
    description:
      "Explore handcrafted Indian ethnic wear, kurtis, lehengas, anarkalis, and contemporary festive collections on Veyora.",
    url: getCanonicalUrl("/products"),
    siteName: siteConfig.name,
    type: "website",
  },
};

export default function ProductsPage() {
  return <ShopPage />;
}
