"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Container } from "@/components/ui/container";
import { ProductGrid } from "@/components/storefront/product-grid";
import { Category } from "@veyora/types";
import { useProducts, useCategories } from "@/hooks/use-catalog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ChevronRight, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OptimizedImage } from "@/components/ui/optimized-image";

interface CategoryClientProps {
  initialCategory: Category;
}

export function CategoryClient({ initialCategory }: CategoryClientProps) {
  const router = useRouter();
  const { data: allCategories = [] } = useCategories();
  const [sortBy, setSortBy] = React.useState<"newest" | "price_asc" | "price_desc">("newest");
  const [inStockOnly, setInStockOnly] = React.useState(false);

  const sortParams = React.useMemo(() => {
    if (sortBy === "price_asc") return { sortBy: "price" as const, sortOrder: "asc" as const };
    if (sortBy === "price_desc") return { sortBy: "price" as const, sortOrder: "desc" as const };
    return { sortBy: "createdAt" as const, sortOrder: "desc" as const };
  }, [sortBy]);

  const { data, isLoading } = useProducts({
    categoryId: initialCategory.id,
    limit: 20,
    sortBy: sortParams.sortBy,
    sortOrder: sortParams.sortOrder,
  });

  const products = React.useMemo(() => {
    const list = data?.items || [];
    if (!inStockOnly) return list;
    return list.filter((p) => p.stock > 0);
  }, [data?.items, inStockOnly]);

  return (
    <div className="py-8 md:py-12 space-y-10">
      <Container size="xl" className="space-y-8">
        {/* Breadcrumb Trail */}
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <ChevronRight className="h-3 w-3" />
          <Link href="/shop" className="hover:text-foreground transition-colors">
            Shop
          </Link>
          <ChevronRight className="h-3 w-3" />
          <span className="font-semibold text-foreground">{initialCategory.name}</span>
        </nav>

        {/* Category Hero Banner (Split Editorial Stage matching Collections) */}
        <div
          className={`overflow-hidden rounded-2xl border border-border bg-card ${
            initialCategory.image
              ? "grid grid-cols-1 lg:grid-cols-12 items-stretch"
              : "p-6 sm:p-10 lg:p-12"
          }`}
        >
          <div
            className={`flex flex-col justify-center space-y-3 sm:space-y-4 ${
              initialCategory.image ? "lg:col-span-7 p-5 sm:p-8 lg:p-12" : "max-w-2xl"
            }`}
          >
            <span className="inline-flex w-fit items-center rounded-md border border-border bg-muted/50 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-foreground">
              Category Collection
            </span>
            <h1 className="font-heading text-2xl sm:text-4xl lg:text-5xl font-semibold tracking-tight leading-tight text-foreground">
              {initialCategory.name}
            </h1>
            <p className="text-xs sm:text-base text-muted-foreground leading-relaxed max-w-xl">
              {initialCategory.description ||
                "Discover curated ethnic styles and heritage craftsmanship."}
            </p>
          </div>
          {initialCategory.image ? (
            <div className="relative aspect-[16/10] lg:aspect-auto lg:col-span-5 lg:min-h-[280px] overflow-hidden border-t lg:border-t-0 lg:border-l border-border bg-muted/30">
              <OptimizedImage
                src={initialCategory.image}
                alt={initialCategory.name}
                fill
                priority
                sizes="(max-width: 1024px) 100vw, 42vw"
                className="object-cover object-top"
              />
            </div>
          ) : null}
        </div>

        {/* Department Quick Navigation Pills (Mobile only; Desktop uses Select in toolbar) */}
        <div className="flex md:hidden items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Button asChild variant="outline" size="sm" className="shrink-0 rounded-full text-xs">
            <Link href="/shop" className="inline-flex items-center gap-1.5">
              <ArrowLeft className="h-3 w-3" />
              All Categories
            </Link>
          </Button>

          {allCategories.map((c) => (
            <Button
              key={c.id}
              asChild
              variant={c.slug === initialCategory.slug ? "default" : "ghost"}
              size="sm"
              className="shrink-0 rounded-full text-xs font-semibold"
            >
              <Link href={`/category/${c.slug}`}>{c.name}</Link>
            </Button>
          ))}
        </div>

        {/* Filter and Sort Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <span className="text-xs text-muted-foreground">
            Showing <strong className="text-foreground">{products.length}</strong> items
          </span>

          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2">
              <label
                htmlFor="cat-instock-toggle"
                className="text-xs text-muted-foreground cursor-pointer"
              >
                In Stock Only
              </label>
              <Switch
                id="cat-instock-toggle"
                checked={inStockOnly}
                onCheckedChange={setInStockOnly}
              />
            </div>

            <Select
              value={initialCategory.slug}
              onValueChange={(slug) => router.push(slug === "all" ? "/shop" : `/category/${slug}`)}
            >
              <SelectTrigger
                aria-label="Select category"
                className="hidden md:flex w-[190px] rounded-lg text-xs font-medium border-border/60"
              >
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all">All Categories</SelectItem>
                {allCategories.map((c) => (
                  <SelectItem key={c.id} value={c.slug}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={sortBy}
              onValueChange={(val: "newest" | "price_asc" | "price_desc") => setSortBy(val)}
            >
              <SelectTrigger className="w-[155px] sm:w-44 rounded-lg text-xs font-medium border-border/60">
                <SelectValue placeholder="Sort order" />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="newest">Newest Arrivals</SelectItem>
                <SelectItem value="price_asc">Price: Low to High</SelectItem>
                <SelectItem value="price_desc">Price: High to Low</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Product Grid */}
        <ProductGrid
          products={products}
          categories={allCategories}
          loading={isLoading}
          columns={4}
          emptyTitle={`No products currently found in ${initialCategory.name}`}
          emptyDescription="Check back soon for new hardware releases in this department."
        />
      </Container>
    </div>
  );
}
