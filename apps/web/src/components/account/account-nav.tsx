"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Package, User, Heart, Bell, Truck } from "lucide-react";
import { cn } from "@/lib/utils";

const ACCOUNT_NAV_ITEMS = [
  { label: "Overview", href: "/account", icon: LayoutDashboard },
  { label: "My Orders", href: "/orders", icon: Package },
  { label: "My Profile", href: "/profile", icon: User },
  { label: "Wishlist", href: "/wishlist", icon: Heart },
  { label: "Notifications", href: "/account/notifications", icon: Bell },
  { label: "Track Order", href: "/tracking", icon: Truck },
] as const;

export function AccountNav({ className }: { className?: string }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Customer Account Navigation"
      className={cn("flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none", className)}
    >
      {ACCOUNT_NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive =
          item.href === "/account"
            ? pathname === "/account"
            : pathname === item.href || pathname.startsWith(`${item.href}/`);

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-2 text-xs font-semibold transition-colors min-h-10",
              isActive
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            )}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
