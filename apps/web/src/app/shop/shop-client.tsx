"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Container } from "@/components/ui/container";
import { ProductGrid } from "@/components/storefront/product-grid";
import { RecentlyViewedSection } from "@/components/home/recently-viewed-section";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
  DrawerClose,
} from "@/components/ui/drawer";
import { useCategories, useBrands, useProducts, useProductFacets } from "@/hooks/use-catalog";
import {
  ChevronRight,
  LayoutGrid,
  Grid3x3,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

type SortOption = "newest" | "price_asc" | "price_desc" | "rating" | "title";

const COLOR_SWATCH_MAP: Record<string, string> = {
  plum: "#6B2D5C",
  "royal navy": "#1B2A4A",
  navy: "#1B2A4A",
  mustard: "#D4A017",
  ivory: "#F8F4EC",
  cream: "#F5F0E1",
  maroon: "#6E1D2A",
  burgundy: "#6E1D2A",
  wine: "#722F37",
  emerald: "#0F5E46",
  blush: "#E8A7B3",
  rose: "#D97B8F",
  pink: "#E68AA1",
  lavender: "#B8A2D4",
  sage: "#8FA893",
  black: "#18181B",
  white: "#FFFFFF",
  red: "#B91C1C",
  blue: "#2563EB",
  "azure blue": "#2563EB",
  green: "#15803D",
  gold: "#C9A227",
  beige: "#D6C5A9",
  peach: "#F2B89B",
  teal: "#0F766E",
  yellow: "#EAB308",
  orange: "#EA580C",
  purple: "#7E22CE",
  grey: "#71717A",
  gray: "#71717A",
  brown: "#6B4423",
  coral: "#E06D53",
  turquoise: "#14B8A6",
  magenta: "#A21CAF",
};

function resolveColorSwatch(colorName: string): string {
  const normalized = colorName.trim().toLowerCase();
  if (COLOR_SWATCH_MAP[normalized]) return COLOR_SWATCH_MAP[normalized];
  for (const [key, hex] of Object.entries(COLOR_SWATCH_MAP)) {
    if (normalized.includes(key)) return hex;
  }
  return normalized;
}

export function ShopClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: categories = [] } = useCategories();
  const { data: brands = [] } = useBrands();
  const { data: facets } = useProductFacets();

  // Read URL query parameter state
  const urlSearch = searchParams.get("search") || searchParams.get("q") || "";
  const urlCategory = searchParams.get("category") || "all";
  const urlBrand = searchParams.get("brand") || "all";
  const urlSize = searchParams.get("size") || "";
  const urlColor = searchParams.get("color") || "";
  const urlFabric = searchParams.get("fabric") || "";
  const urlOccasion = searchParams.get("occasion") || "";
  const urlMinPrice = searchParams.get("minPrice") || "";
  const urlMaxPrice = searchParams.get("maxPrice") || "";
  const urlMinDiscount = Number(searchParams.get("minDiscount")) || 0;
  const urlInStock = searchParams.get("inStock") === "true";
  const rawSort = searchParams.get("sort");
  const urlSort: SortOption =
    rawSort === "price_asc" ||
    rawSort === "price_desc" ||
    rawSort === "rating" ||
    rawSort === "title" ||
    rawSort === "newest"
      ? rawSort
      : "newest";
  const urlPage = Number(searchParams.get("page")) || 1;

  const [search, setSearch] = React.useState(urlSearch);
  const [minPriceInput, setMinPriceInput] = React.useState(urlMinPrice);
  const [maxPriceInput, setMaxPriceInput] = React.useState(urlMaxPrice);
  const [gridColumns, setGridColumns] = React.useState<3 | 4>(3);
  const [mobileFiltersOpen, setMobileFiltersOpen] = React.useState(false);

  React.useEffect(() => {
    setSearch(urlSearch);
    setMinPriceInput(urlMinPrice);
    setMaxPriceInput(urlMaxPrice);
  }, [urlSearch, urlMinPrice, urlMaxPrice]);

  const updateUrl = React.useCallback(
    (overrides: {
      search?: string;
      category?: string;
      brand?: string;
      size?: string;
      color?: string;
      fabric?: string;
      occasion?: string;
      minPrice?: string;
      maxPrice?: string;
      minDiscount?: number;
      inStock?: boolean;
      sort?: SortOption;
      page?: number;
    }) => {
      const next = {
        search: overrides.search !== undefined ? overrides.search : urlSearch,
        category: overrides.category !== undefined ? overrides.category : urlCategory,
        brand: overrides.brand !== undefined ? overrides.brand : urlBrand,
        size: overrides.size !== undefined ? overrides.size : urlSize,
        color: overrides.color !== undefined ? overrides.color : urlColor,
        fabric: overrides.fabric !== undefined ? overrides.fabric : urlFabric,
        occasion: overrides.occasion !== undefined ? overrides.occasion : urlOccasion,
        minPrice: overrides.minPrice !== undefined ? overrides.minPrice : urlMinPrice,
        maxPrice: overrides.maxPrice !== undefined ? overrides.maxPrice : urlMaxPrice,
        minDiscount: overrides.minDiscount !== undefined ? overrides.minDiscount : urlMinDiscount,
        inStock: overrides.inStock !== undefined ? overrides.inStock : urlInStock,
        sort: overrides.sort !== undefined ? overrides.sort : urlSort,
        page: overrides.page !== undefined ? overrides.page : 1,
      };

      const params = new URLSearchParams();
      if (next.search.trim()) params.set("search", next.search.trim());
      if (next.category && next.category !== "all") params.set("category", next.category);
      if (next.brand && next.brand !== "all") params.set("brand", next.brand);
      if (next.size) params.set("size", next.size);
      if (next.color) params.set("color", next.color);
      if (next.fabric) params.set("fabric", next.fabric);
      if (next.occasion) params.set("occasion", next.occasion);
      if (next.minPrice) params.set("minPrice", next.minPrice);
      if (next.maxPrice) params.set("maxPrice", next.maxPrice);
      if (next.minDiscount > 0) params.set("minDiscount", String(next.minDiscount));
      if (next.inStock) params.set("inStock", "true");
      if (next.sort && next.sort !== "newest") params.set("sort", next.sort);
      if (next.page > 1) params.set("page", String(next.page));

      const qs = params.toString();
      router.push(qs ? `/shop?${qs}` : "/shop", { scroll: false });
    },
    [
      router,
      urlSearch,
      urlCategory,
      urlBrand,
      urlSize,
      urlColor,
      urlFabric,
      urlOccasion,
      urlMinPrice,
      urlMaxPrice,
      urlMinDiscount,
      urlInStock,
      urlSort,
    ]
  );

  // Debounced search -> URL sync
  React.useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === urlSearch.trim()) return;
    const timer = window.setTimeout(() => {
      updateUrl({ search: trimmed, page: 1 });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [search, urlSearch, updateUrl]);

  // Resolve category / brand IDs from slugs or IDs
  const activeCategories = React.useMemo(
    () => categories.filter((c) => c.status === "active").sort((a, b) => a.order - b.order),
    [categories]
  );
  const activeBrands = React.useMemo(() => brands.filter((b) => b.status === "active"), [brands]);

  const selectedCategoryObj = React.useMemo(
    () =>
      urlCategory === "all"
        ? undefined
        : activeCategories.find((c) => c.slug === urlCategory || c.id === urlCategory),
    [activeCategories, urlCategory]
  );

  const selectedBrandObj = React.useMemo(
    () =>
      urlBrand === "all"
        ? undefined
        : activeBrands.find((b) => b.slug === urlBrand || b.id === urlBrand),
    [activeBrands, urlBrand]
  );

  const sortConfig = React.useMemo(() => {
    switch (urlSort) {
      case "price_asc":
        return { sortBy: "price", sortOrder: "asc" as const };
      case "price_desc":
        return { sortBy: "price", sortOrder: "desc" as const };
      case "rating":
        return { sortBy: "averageRating", sortOrder: "desc" as const };
      case "title":
        return { sortBy: "title", sortOrder: "asc" as const };
      default:
        return { sortBy: "createdAt", sortOrder: "desc" as const };
    }
  }, [urlSort]);

  const queryParams = React.useMemo(
    () => ({
      page: urlPage,
      limit: 12,
      search: urlSearch || undefined,
      categoryId: selectedCategoryObj?.id,
      brandId: selectedBrandObj?.id,
      size: urlSize || undefined,
      color: urlColor || undefined,
      fabric: urlFabric || undefined,
      occasion: urlOccasion || undefined,
      minPrice: urlMinPrice ? Number(urlMinPrice) : undefined,
      maxPrice: urlMaxPrice ? Number(urlMaxPrice) : undefined,
      minDiscount: urlMinDiscount > 0 ? urlMinDiscount : undefined,
      inStock: urlInStock || undefined,
      sortBy: sortConfig.sortBy,
      sortOrder: sortConfig.sortOrder,
    }),
    [
      urlPage,
      urlSearch,
      selectedCategoryObj?.id,
      selectedBrandObj?.id,
      urlSize,
      urlColor,
      urlFabric,
      urlOccasion,
      urlMinPrice,
      urlMaxPrice,
      urlMinDiscount,
      urlInStock,
      sortConfig,
    ]
  );

  const { data, isLoading, isError, refetch } = useProducts(queryParams);
  const products = data?.items || [];
  const meta = data?.meta;

  const activeFilterChips = React.useMemo(() => {
    const chips: { key: string; label: string; onClear: () => void }[] = [];
    if (urlSearch) {
      chips.push({
        key: "search",
        label: `Search: "${urlSearch}"`,
        onClear: () => {
          setSearch("");
          updateUrl({ search: "", page: 1 });
        },
      });
    }
    if (selectedCategoryObj) {
      chips.push({
        key: "category",
        label: `Category: ${selectedCategoryObj.name}`,
        onClear: () => updateUrl({ category: "all", page: 1 }),
      });
    }
    if (selectedBrandObj) {
      chips.push({
        key: "brand",
        label: `Brand: ${selectedBrandObj.name}`,
        onClear: () => updateUrl({ brand: "all", page: 1 }),
      });
    }
    if (urlSize) {
      chips.push({
        key: "size",
        label: `Size: ${urlSize}`,
        onClear: () => updateUrl({ size: "", page: 1 }),
      });
    }
    if (urlColor) {
      chips.push({
        key: "color",
        label: `Color: ${urlColor}`,
        onClear: () => updateUrl({ color: "", page: 1 }),
      });
    }
    if (urlFabric) {
      chips.push({
        key: "fabric",
        label: `Fabric: ${urlFabric}`,
        onClear: () => updateUrl({ fabric: "", page: 1 }),
      });
    }
    if (urlOccasion) {
      chips.push({
        key: "occasion",
        label: `Occasion: ${urlOccasion}`,
        onClear: () => updateUrl({ occasion: "", page: 1 }),
      });
    }
    if (urlMinPrice || urlMaxPrice) {
      chips.push({
        key: "price",
        label: `Price: ₹${urlMinPrice || "0"} – ${urlMaxPrice ? `₹${urlMaxPrice}` : "Any"}`,
        onClear: () => {
          setMinPriceInput("");
          setMaxPriceInput("");
          updateUrl({ minPrice: "", maxPrice: "", page: 1 });
        },
      });
    }
    if (urlMinDiscount > 0) {
      chips.push({
        key: "discount",
        label: `${urlMinDiscount}%+ Off`,
        onClear: () => updateUrl({ minDiscount: 0, page: 1 }),
      });
    }
    if (urlInStock) {
      chips.push({
        key: "inStock",
        label: "In Stock Only",
        onClear: () => updateUrl({ inStock: false, page: 1 }),
      });
    }
    return chips;
  }, [
    urlSearch,
    selectedCategoryObj,
    selectedBrandObj,
    urlSize,
    urlColor,
    urlFabric,
    urlOccasion,
    urlMinPrice,
    urlMaxPrice,
    urlMinDiscount,
    urlInStock,
    updateUrl,
  ]);

  const clearAllFilters = () => {
    setSearch("");
    setMinPriceInput("");
    setMaxPriceInput("");
    router.push("/shop", { scroll: false });
  };

  const applyPriceFilter = (e: React.FormEvent) => {
    e.preventDefault();
    updateUrl({
      minPrice: minPriceInput.trim(),
      maxPrice: maxPriceInput.trim(),
      page: 1,
    });
  };

  const renderFiltersContent = () => (
    <div className="space-y-6">
      {/* Search */}
      <div className="space-y-2">
        <label
          htmlFor="shop-search"
          className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
        >
          Search Catalog
        </label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="shop-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Kurti, lehenga, SKU..."
            className="h-9 rounded-md pl-9 pr-8 text-xs"
          />
          {search ? (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                updateUrl({ search: "", page: 1 });
              }}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Categories */}
      {activeCategories.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Categories
          </h3>
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => updateUrl({ category: "all", page: 1 })}
              className={cn(
                "w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                urlCategory === "all"
                  ? "bg-primary/10 font-semibold text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              All Collections
            </button>
            {activeCategories.map((cat) => {
              const active = urlCategory === cat.slug || urlCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => updateUrl({ category: cat.slug, page: 1 })}
                  className={cn(
                    "w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                    active
                      ? "bg-primary/10 font-semibold text-primary"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Price Range */}
      <form onSubmit={applyPriceFilter} className="space-y-3 border-t border-border/60 pt-5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Price (₹)
        </h3>
        <div className="grid grid-cols-2 gap-2">
          <Input
            type="number"
            min={0}
            placeholder="Min ₹"
            aria-label="Minimum price"
            value={minPriceInput}
            onChange={(e) => setMinPriceInput(e.target.value)}
            className="h-8 text-xs"
          />
          <Input
            type="number"
            min={0}
            placeholder="Max ₹"
            aria-label="Maximum price"
            value={maxPriceInput}
            onChange={(e) => setMaxPriceInput(e.target.value)}
            className="h-8 text-xs"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            { label: "Under ₹1,500", min: "", max: "1500" },
            { label: "₹1,500 – ₹3,000", min: "1500", max: "3000" },
            { label: "₹3,000+", min: "3000", max: "" },
          ].map((preset) => {
            const isPresetActive = urlMinPrice === preset.min && urlMaxPrice === preset.max;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setMinPriceInput(preset.min);
                  setMaxPriceInput(preset.max);
                  updateUrl({ minPrice: preset.min, maxPrice: preset.max, page: 1 });
                }}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-[11px] transition-colors",
                  isPresetActive
                    ? "border-foreground bg-foreground font-semibold text-background"
                    : "border-border text-muted-foreground hover:border-primary hover:text-foreground"
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <Button type="submit" variant="outline" size="sm" className="w-full h-8 text-xs rounded-md">
          Apply Price
        </Button>
      </form>

      {/* Size */}
      {facets?.sizes?.length ? (
        <div className="space-y-2.5 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Size
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {facets.sizes.map((size) => {
              const active = urlSize.toLowerCase() === size.toLowerCase();
              return (
                <button
                  key={size}
                  type="button"
                  onClick={() => updateUrl({ size: active ? "" : size, page: 1 })}
                  className={cn(
                    "min-w-9 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-card text-foreground hover:border-primary"
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Color */}
      {facets?.colors?.length ? (
        <div className="space-y-2.5 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Color
          </h3>
          <div className="flex flex-wrap gap-2.5 pt-0.5">
            {facets.colors.map((color) => {
              const active = urlColor.toLowerCase() === color.toLowerCase();
              const swatch = resolveColorSwatch(color);
              return (
                <button
                  key={color}
                  type="button"
                  title={color}
                  aria-label={`Filter by color ${color}`}
                  aria-pressed={active}
                  onClick={() => updateUrl({ color: active ? "" : color, page: 1 })}
                  style={{ backgroundColor: swatch }}
                  className={cn(
                    "h-7 w-7 rounded-full border border-border/80 transition-all cursor-pointer",
                    active
                      ? "ring-2 ring-foreground ring-offset-2 ring-offset-card scale-105"
                      : "hover:scale-105 hover:border-foreground/50"
                  )}
                />
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Fabric */}
      {facets?.fabrics?.length ? (
        <div className="space-y-2 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Fabric
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {facets.fabrics.map((fabric) => {
              const active = urlFabric.toLowerCase() === fabric.toLowerCase();
              return (
                <button
                  key={fabric}
                  type="button"
                  onClick={() => updateUrl({ fabric: active ? "" : fabric, page: 1 })}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                    active
                      ? "border-primary bg-primary/10 font-semibold text-primary"
                      : "border-border text-muted-foreground hover:text-foreground"
                  )}
                >
                  {fabric}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Occasion */}
      {facets?.occasions?.length ? (
        <div className="space-y-2 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Occasion
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {facets.occasions.map((occ) => {
              const active = urlOccasion.toLowerCase() === occ.toLowerCase();
              return (
                <button
                  key={occ}
                  type="button"
                  onClick={() => updateUrl({ occasion: active ? "" : occ, page: 1 })}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                    active
                      ? "border-primary bg-primary/10 font-semibold text-primary"
                      : "border-border text-muted-foreground hover:text-foreground"
                  )}
                >
                  {occ}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Brands */}
      {activeBrands.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Ateliers &amp; Brands
          </h3>
          <Select value={urlBrand} onValueChange={(val) => updateUrl({ brand: val, page: 1 })}>
            <SelectTrigger className="h-9 text-xs">
              <SelectValue placeholder="All brands" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Brands</SelectItem>
              {activeBrands.map((b) => (
                <SelectItem key={b.id} value={b.slug}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {/* Discount */}
      <div className="space-y-2 border-t border-border/60 pt-5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Discount
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {[0, 10, 20, 30, 50].map((pct) => {
            const active = urlMinDiscount === pct;
            return (
              <button
                key={pct}
                type="button"
                onClick={() => updateUrl({ minDiscount: pct, page: 1 })}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                  active
                    ? "border-foreground bg-foreground text-background font-semibold"
                    : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {pct === 0 ? "All" : `${pct}%+`}
              </button>
            );
          })}
        </div>
      </div>

      {/* Availability */}
      <div className="flex items-center justify-between border-t border-border/60 pt-5">
        <label htmlFor="in-stock-toggle" className="text-xs font-medium text-foreground">
          In Stock Only
        </label>
        <Switch
          id="in-stock-toggle"
          checked={urlInStock}
          onCheckedChange={(checked) => updateUrl({ inStock: checked, page: 1 })}
        />
      </div>
    </div>
  );

  return (
    <div className="bg-background pb-16">
      <Container size="xl" className="py-6 sm:py-8 space-y-6">
        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <ChevronRight className="h-3.5 w-3.5" />
          <Link href="/shop" className="hover:text-foreground transition-colors">
            Shop
          </Link>
          {selectedCategoryObj ? (
            <>
              <ChevronRight className="h-3.5 w-3.5" />
              <span className="font-medium text-foreground">{selectedCategoryObj.name}</span>
            </>
          ) : null}
        </nav>

        {/* Catalog Editorial Heading (Matching Homepage Typography) */}
        <header className="space-y-2 border-b border-border/60 pb-6">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-primary">
            STORE COLLECTION
          </p>
          <h1 className="font-heading text-[26px] font-bold tracking-tight text-foreground sm:text-3xl lg:text-4xl">
            {selectedCategoryObj ? selectedCategoryObj.name : "Discover Your Signature Style"}
          </h1>
          <p className="max-w-2xl text-sm text-muted-foreground leading-relaxed">
            {selectedCategoryObj?.description ||
              "Explore thoughtfully curated Indian ethnic wear, contemporary silhouettes, festive collections, and timeless traditional designs."}
          </p>
        </header>

        {/* Horizontal Category Discovery Strip (Mobile & Tablet only; Desktop uses Filter Sidebar) */}
        {activeCategories.length > 0 ? (
          <div className="flex lg:hidden items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <button
              type="button"
              onClick={() => updateUrl({ category: "all", page: 1 })}
              className={cn(
                "shrink-0 rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors",
                urlCategory === "all"
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-card text-foreground hover:border-primary/50"
              )}
            >
              All Products
            </button>
            {activeCategories.map((cat) => {
              const active = urlCategory === cat.slug || urlCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => updateUrl({ category: cat.slug, page: 1 })}
                  className={cn(
                    "shrink-0 rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-card text-foreground hover:border-primary/50"
                  )}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Two-Column Catalog Layout */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[272px_1fr]">
          {/* Desktop Sticky Filter Sidebar */}
          <aside className="hidden lg:block sticky top-24 rounded-lg border border-border bg-card p-5 max-h-[calc(100vh-7rem)] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="mb-5 flex items-center justify-between border-b border-border/60 pb-3.5">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">Filters</h2>
              {activeFilterChips.length > 0 ? (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-[11px] font-medium text-primary hover:underline"
                >
                  Clear all
                </button>
              ) : null}
            </div>
            {renderFiltersContent()}
          </aside>

          {/* Main Product Area */}
          <div className="min-w-0 space-y-5">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card shadow-none px-3 py-2.5 sm:px-4 sm:py-3">
              <div
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                aria-live="polite"
              >
                {meta && meta.total > 0 ? (
                  <>
                    <span>Showing</span>
                    <span className="font-semibold text-foreground tabular-nums">
                      {(meta.page - 1) * meta.limit + 1}–
                      {Math.min(meta.total, meta.page * meta.limit)}
                    </span>
                    <span>of</span>
                    <span className="font-semibold text-foreground tabular-nums">{meta.total}</span>
                    <span>{meta.total === 1 ? "product" : "products"}</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold text-foreground tabular-nums">
                      {products.length}
                    </span>
                    <span>{products.length === 1 ? "product" : "products"} found</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                {/* Mobile Filter Drawer */}
                <Drawer open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
                  <DrawerTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="lg:hidden h-10 sm:h-9 gap-1.5 rounded-full text-xs"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Filters
                      {activeFilterChips.length > 0 ? (
                        <Badge className="ml-1 h-4 px-1.5 text-[10px]">
                          {activeFilterChips.length}
                        </Badge>
                      ) : null}
                    </Button>
                  </DrawerTrigger>
                  <DrawerContent className="max-h-[85dvh] flex flex-col">
                    <DrawerHeader className="flex flex-row items-center justify-between border-b border-border">
                      <DrawerTitle>Filter Products</DrawerTitle>
                      <div className="flex items-center gap-2">
                        {activeFilterChips.length > 0 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              clearAllFilters();
                              setMobileFiltersOpen(false);
                            }}
                            className="text-xs text-muted-foreground hover:text-foreground"
                          >
                            Clear All
                          </Button>
                        ) : null}
                        <DrawerClose asChild>
                          <Button variant="default" size="sm" className="rounded-full px-4 text-xs">
                            Done
                          </Button>
                        </DrawerClose>
                      </div>
                    </DrawerHeader>
                    <div className="flex-1 overflow-y-auto p-5">{renderFiltersContent()}</div>
                  </DrawerContent>
                </Drawer>

                {/* Sort Select */}
                <Select
                  value={urlSort}
                  onValueChange={(val) => updateUrl({ sort: val as SortOption, page: 1 })}
                >
                  <SelectTrigger className="h-10 sm:h-9 w-[145px] sm:w-44 rounded-full border-border shadow-none text-xs">
                    <SelectValue placeholder="Sort by" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest First</SelectItem>
                    <SelectItem value="price_asc">Price: Low to High</SelectItem>
                    <SelectItem value="price_desc">Price: High to Low</SelectItem>
                    <SelectItem value="rating">Top Rated</SelectItem>
                    <SelectItem value="title">Name: A to Z</SelectItem>
                  </SelectContent>
                </Select>

                {/* Desktop Grid Density */}
                <div className="hidden xl:flex items-center rounded-full border border-border p-0.5">
                  <Button
                    type="button"
                    variant={gridColumns === 3 ? "secondary" : "ghost"}
                    size="icon"
                    className="h-7 w-7 rounded-full"
                    onClick={() => setGridColumns(3)}
                    aria-label="3 columns"
                  >
                    <Grid3x3 className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant={gridColumns === 4 ? "secondary" : "ghost"}
                    size="icon"
                    className="h-7 w-7 rounded-full"
                    onClick={() => setGridColumns(4)}
                    aria-label="4 columns"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>

            {/* Applied Filter Chips */}
            {activeFilterChips.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {activeFilterChips.map((chip) => (
                  <Badge
                    key={chip.key}
                    variant="secondary"
                    className="gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
                  >
                    <span>{chip.label}</span>
                    <button
                      type="button"
                      onClick={chip.onClear}
                      aria-label={`Remove ${chip.label}`}
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:text-destructive"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={clearAllFilters}
                  className="h-7 rounded-full text-xs text-muted-foreground hover:text-foreground"
                >
                  Clear all
                </Button>
              </div>
            ) : null}

            {/* Error State */}
            {isError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-border bg-card py-16 text-center">
                <p className="text-sm font-semibold text-foreground">
                  Unable to load catalog products
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => refetch()}
                  className="gap-1.5 rounded-full"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry
                </Button>
              </div>
            ) : (
              <ProductGrid
                products={products}
                categories={activeCategories}
                loading={isLoading}
                columns={gridColumns}
                onResetFilters={activeFilterChips.length > 0 ? clearAllFilters : undefined}
              />
            )}

            {/* Pagination */}
            {meta && meta.totalPages > 1 ? (
              <nav
                aria-label="Catalog pagination"
                className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-6 text-xs"
              >
                <span className="text-muted-foreground tabular-nums">
                  Page <strong className="text-foreground">{meta.page}</strong> of{" "}
                  <strong className="text-foreground">{meta.totalPages}</strong>
                </span>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-full px-3.5 text-xs shadow-none"
                    disabled={meta.page <= 1}
                    onClick={() => {
                      updateUrl({ page: meta.page - 1 });
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    Previous
                  </Button>

                  <div className="hidden sm:flex items-center gap-1">
                    {Array.from({ length: meta.totalPages }, (_, i) => i + 1)
                      .filter(
                        (p) =>
                          p === 1 ||
                          p === meta.totalPages ||
                          (p >= meta.page - 1 && p <= meta.page + 1)
                      )
                      .map((p, idx, arr) => {
                        const prev = arr[idx - 1];
                        return (
                          <React.Fragment key={p}>
                            {prev && p - prev > 1 ? (
                              <span className="px-1.5 text-muted-foreground">…</span>
                            ) : null}
                            <Button
                              type="button"
                              variant={p === meta.page ? "default" : "ghost"}
                              size="sm"
                              aria-current={p === meta.page ? "page" : undefined}
                              onClick={() => {
                                updateUrl({ page: p });
                                window.scrollTo({ top: 0, behavior: "smooth" });
                              }}
                              className="h-9 w-9 rounded-full p-0 text-xs tabular-nums"
                            >
                              {p}
                            </Button>
                          </React.Fragment>
                        );
                      })}
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-full px-3.5 text-xs shadow-none"
                    disabled={meta.page >= meta.totalPages}
                    onClick={() => {
                      updateUrl({ page: meta.page + 1 });
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    Next
                  </Button>
                </div>
              </nav>
            ) : null}
          </div>
        </div>

        {/* Recently Viewed Products */}
        <div className="pt-6">
          <RecentlyViewedSection limit={8} contained={false} />
        </div>
      </Container>
    </div>
  );
}
