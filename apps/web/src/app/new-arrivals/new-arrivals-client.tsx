"use client";

import * as React from "react";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { ProductGrid } from "@/components/storefront/product-grid";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCategories, useProducts } from "@/hooks/use-catalog";
import { Flame } from "lucide-react";
import { cn } from "@/lib/utils";

export default function NewArrivalsPage() {
  const { data: categories = [] } = useCategories();
  const [selectedCategory, setSelectedCategory] = React.useState<string>("all");
  const [inStockOnly, setInStockOnly] = React.useState(false);
  const [sortBy, setSortBy] = React.useState<"newest" | "price_asc" | "price_desc">("newest");

  const sortParams = React.useMemo(() => {
    if (sortBy === "price_asc") return { sortBy: "price" as const, sortOrder: "asc" as const };
    if (sortBy === "price_desc") return { sortBy: "price" as const, sortOrder: "desc" as const };
    return { sortBy: "createdAt" as const, sortOrder: "desc" as const };
  }, [sortBy]);

  const { data, isLoading } = useProducts({
    categoryId: selectedCategory === "all" ? undefined : selectedCategory,
    sortBy: sortParams.sortBy,
    sortOrder: sortParams.sortOrder,
    limit: 20,
  });

  const products = React.useMemo(() => {
    const list = data?.items || [];
    if (!inStockOnly) return list;
    return list.filter((p) => p.stock > 0);
  }, [data?.items, inStockOnly]);

  const heroImage = React.useMemo(() => {
    const activeCat =
      selectedCategory !== "all" ? categories.find((c) => c.id === selectedCategory) : undefined;
    return (
      activeCat?.image ||
      products.find((p) => p.images?.[0]?.url)?.images?.[0]?.url ||
      categories.find((c) => c.image)?.image
    );
  }, [selectedCategory, categories, products]);

  return (
    <div className="py-8 md:py-12 space-y-10">
      <Container size="xl" className="space-y-8">
        {/* Breadcrumb Trail */}
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-2 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <span>/</span>
          <span className="font-semibold text-foreground">New Arrivals</span>
        </nav>

        {/* Hero Banner (Split Editorial Stage matching Collections & Categories) */}
        <div
          className={`overflow-hidden rounded-2xl border border-border bg-card ${
            heroImage ? "grid grid-cols-1 lg:grid-cols-12 items-stretch" : "p-6 sm:p-10 lg:p-12"
          }`}
        >
          <div
            className={`flex flex-col justify-center space-y-3 sm:space-y-4 ${
              heroImage ? "lg:col-span-7 p-5 sm:p-8 lg:p-12" : "max-w-2xl"
            }`}
          >
            <div className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-foreground">
              <Flame className="h-3.5 w-3.5 text-amber-500" />
              <span>Season 2026 Ready-to-Wear</span>
            </div>
            <h1 className="font-heading text-2xl sm:text-4xl lg:text-5xl font-semibold tracking-tight leading-tight text-foreground">
              New Arrivals
            </h1>
            <p className="text-xs sm:text-base text-muted-foreground leading-relaxed max-w-xl">
              Explore freshly tailored Indian couture, handwoven Chanderi sets, pure mulmul daily
              kurtis, and contemporary festive silhouettes.
            </p>
          </div>
          {heroImage ? (
            <div className="relative aspect-[16/10] lg:aspect-auto lg:col-span-5 lg:min-h-[280px] overflow-hidden border-t lg:border-t-0 lg:border-l border-border bg-muted/30">
              <OptimizedImage
                src={heroImage}
                alt="New Arrivals Collection"
                fill
                priority
                sizes="(max-width: 1024px) 100vw, 42vw"
                className="object-cover object-top"
              />
            </div>
          ) : null}
        </div>

        {/* Category Filter Chips (Mobile only; Desktop uses Select in toolbar) */}
        <div className="flex md:hidden items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Button
            type="button"
            variant={selectedCategory === "all" ? "default" : "outline"}
            size="sm"
            onClick={() => setSelectedCategory("all")}
            className="shrink-0 rounded-full text-xs font-semibold"
          >
            All New Garments
          </Button>

          {categories.map((c) => (
            <Button
              key={c.id}
              type="button"
              variant={selectedCategory === c.id ? "default" : "ghost"}
              size="sm"
              onClick={() => setSelectedCategory(c.id)}
              className={cn(
                "shrink-0 rounded-full text-xs font-semibold",
                selectedCategory !== c.id && "border border-border/60"
              )}
            >
              {c.name}
            </Button>
          ))}
        </div>

        {/* Filter and Sort Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <span className="text-xs text-muted-foreground">
            Showing <strong className="text-foreground">{products.length}</strong> new releases
          </span>

          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2">
              <label
                htmlFor="new-instock-toggle"
                className="text-xs text-muted-foreground cursor-pointer"
              >
                In Stock Only
              </label>
              <Switch
                id="new-instock-toggle"
                checked={inStockOnly}
                onCheckedChange={setInStockOnly}
              />
            </div>

            <Select value={selectedCategory} onValueChange={setSelectedCategory}>
              <SelectTrigger
                aria-label="Filter by category"
                className="hidden md:flex w-[190px] rounded-lg text-xs font-medium border-border/60"
              >
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all">All Categories</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={sortBy}
              onValueChange={(val: "newest" | "price_asc" | "price_desc") => setSortBy(val)}
            >
              <SelectTrigger className="w-[170px] rounded-lg text-xs font-medium border-border/60">
                <SelectValue placeholder="Sort order" />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="newest">Recently Published</SelectItem>
                <SelectItem value="price_asc">Price: Low to High</SelectItem>
                <SelectItem value="price_desc">Price: High to Low</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Product Grid */}
        <ProductGrid
          products={products}
          categories={categories}
          loading={isLoading}
          columns={4}
          emptyTitle="No new arrivals found"
          emptyDescription="Check back soon for upcoming capsule releases and seasonal drops."
          onResetFilters={() => {
            setSelectedCategory("all");
            setInStockOnly(false);
          }}
        />
      </Container>
    </div>
  );
}
