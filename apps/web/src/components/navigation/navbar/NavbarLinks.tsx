"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { navbarLinks } from "./navbar.config";
// import { useStorefrontCategories } from "@/lib/hooks/use-storefront";

interface NavbarLinksProps {
  className?: string;
  onNavigate?: () => void;
}

export function NavbarLinks({ className, onNavigate }: NavbarLinksProps) {
  const pathname = usePathname();
  // const { data: categories = [] } = useStorefrontCategories();

  // const dynamicLinks = React.useMemo(() => {
  //   const categoryLinks = categories
  //     .filter((c) => c.status === "active" && !c.parentId)
  //     .slice(0, 3)
  //     .map((c) => ({
  //       label: c.name,
  //       href: `/category/${c.slug}`,
  //     }));

  //   return [...navbarLinks, ...categoryLinks];
  // }, [categories]);

  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      {navbarLinks?.map((link) => {
        const isActive =
          link.href === "/"
            ? pathname === "/"
            : pathname === link.href || pathname.startsWith(`${link.href}/`);

        return (
          <Link
            key={`${link.href}-${link.label}`}
            href={link.href}
            onClick={onNavigate}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "relative flex h-10 items-center whitespace-nowrap px-2 lg:px-3 text-[11px] font-semibold uppercase tracking-[0.1em] lg:tracking-[0.12em] outline-none",
              "transition-colors duration-200 hover:text-foreground",
              "focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4 focus-visible:ring-offset-background",
              "after:absolute after:inset-x-2 lg:after:inset-x-3 after:-bottom-0.5 after:h-px after:origin-left after:bg-primary after:transition-transform after:duration-250",
              isActive
                ? "text-foreground after:scale-x-100"
                : "text-muted-foreground after:scale-x-0 hover:after:scale-x-100"
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </div>
  );
}
