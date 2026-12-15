import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { HomePageShimmer } from "@/components/home/home-shimmer";
import { HeroCarousel } from "@/components/home/hero-carousel";
import { CategoryCarousel } from "@/components/home/category-carousel";
import { ProductCarouselSection } from "@/components/home/product-carousel-section";
import { PromoBannerSection } from "@/components/home/promo-banner-section";
import { StorefrontHomepageClient } from "@/components/home/storefront-homepage-client";
import type { StorefrontHomepageData } from "@veyora/types";

const mockUseStorefrontHomepage = vi.fn();

vi.mock("@/lib/hooks/use-storefront", () => ({
  useStorefrontHomepage: (...args: unknown[]) => mockUseStorefrontHomepage(...args),
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: () => ({ isAuthenticated: true }),
}));

vi.mock("@/lib/hooks/use-cart", () => ({
  useCart: () => ({
    addToCartAsync: vi.fn(),
    isAddingToCart: false,
  }),
}));

vi.mock("@/stores/ui-store", () => ({
  useUIStore: () => vi.fn(),
}));

vi.mock("@/lib/api/storefront-api", () => ({
  storefrontApi: {
    recordAnalyticsEvent: vi.fn(),
    getRecentlyViewedProducts: () => new Promise(() => {}),
  },
}));

describe("Home Page Shimmer Loading UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders accessible mobile-first HomePageShimmer with GPU .shimmer Skeleton blocks", () => {
    const { container } = render(<HomePageShimmer />);

    const status = screen.getByRole("status", { name: /loading storefront homepage/i });
    expect(status).toHaveAttribute("aria-busy", "true");

    const shimmerBlocks = container.querySelectorAll(".shimmer");
    expect(shimmerBlocks.length).toBeGreaterThan(20);
  });

  it("renders section-specific shimmers when individual home components are loading", () => {
    const { container: heroContainer } = render(<HeroCarousel slides={[]} isLoading />);
    expect(heroContainer.querySelectorAll(".shimmer").length).toBeGreaterThan(0);

    const { container: catContainer } = render(<CategoryCarousel categories={[]} isLoading />);
    expect(catContainer.querySelectorAll(".shimmer").length).toBeGreaterThan(0);

    const { container: prodContainer } = render(
      <ProductCarouselSection title="Popular Picks" products={[]} isLoading />
    );
    expect(prodContainer.querySelectorAll(".shimmer").length).toBeGreaterThan(0);

    const { container: promoContainer } = render(<PromoBannerSection banners={[]} isLoading />);
    expect(promoContainer.querySelectorAll(".shimmer").length).toBeGreaterThan(0);
  });

  it("renders HomePageShimmer when homepage query is loading with no initial data", () => {
    mockUseStorefrontHomepage.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    });

    render(<StorefrontHomepageClient />);
    expect(
      screen.getByRole("status", { name: /loading storefront homepage/i })
    ).toBeInTheDocument();
  });

  it("renders ready sections immediately without being blocked by an async loading section", () => {
    const homepageData: StorefrontHomepageData = {
      heroSlides: [],
      categories: [],
      promotionalBanners: [],
      trustBenefits: [],
      productSections: {},
      featuredCollections: [],
      featuredBrands: [
        {
          id: "brand-1",
          name: "Veyora Atelier",
          slug: "veyora-atelier",
          logo: "https://res.cloudinary.com/demo/image/upload/sample.jpg",
          status: "active",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      activeFlashSale: null,
      sections: [
        {
          id: "brands-sec",
          type: "featured-brands",
          title: "Featured Ateliers",
          position: 1,
          isActive: true,
        },
        {
          id: "recent-sec",
          type: "recently-viewed",
          title: "Recently Viewed",
          position: 2,
          isActive: true,
        },
      ],
    };

    mockUseStorefrontHomepage.mockReturnValue({
      data: homepageData,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });

    const { container } = render(<StorefrontHomepageClient initialData={homepageData} />);

    // Featured Ateliers section renders immediately while RecentlyViewedSection shows its own shimmer
    expect(screen.getByText("Veyora Atelier")).toBeInTheDocument();
    expect(container.querySelectorAll(".shimmer").length).toBeGreaterThan(0);
  });
});
