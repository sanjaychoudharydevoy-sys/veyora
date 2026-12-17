"use client";

import * as React from "react";
import Link from "next/link";
import { ProtectedRoute } from "@/components/common/protected-route";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountNav } from "@/components/account/account-nav";
import { useProfile } from "@/hooks/use-profile";
import { useOrders } from "@/lib/hooks/use-orders";
import { useWishlist } from "@/lib/hooks/use-wishlist";
import {
  Package,
  Truck,
  CheckCircle2,
  Heart,
  User,
  Bell,
  ArrowRight,
  ShoppingBag,
  ChevronRight,
} from "lucide-react";

function AccountOverviewContent() {
  const { data: profile, isLoading: profileLoading } = useProfile();
  const { orders, isLoading: ordersLoading } = useOrders();
  const { itemCount: wishlistCount, isLoading: wishlistLoading } = useWishlist();

  const totalOrders = orders.length;
  const activeOrders = orders.filter(
    (o) =>
      o.status === "pending" ||
      o.status === "confirmed" ||
      o.status === "processing" ||
      o.status === "shipped"
  ).length;
  const deliveredOrders = orders.filter((o) => o.status === "delivered").length;
  const recentOrders = orders.slice(0, 3);

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="space-y-4 border-b border-border/60 pb-6">
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link href="/" className="hover:text-foreground transition-colors">
            Home
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="font-medium text-foreground">My Account</span>
        </nav>

        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            {profileLoading ? (
              <Skeleton className="h-8 w-56 rounded-lg" />
            ) : (
              <h1 className="font-heading text-[26px] sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-foreground">
                {profile?.firstName ? `Welcome back, ${profile.firstName}` : "My Account"}
              </h1>
            )}
            <p className="text-xs sm:text-sm text-muted-foreground">
              Manage your orders, delivery tracking, saved wishlist, and patron profile.
            </p>
          </div>

          <Button asChild variant="outline" size="sm" className="rounded-full text-xs self-start">
            <Link href="/shop" className="inline-flex items-center gap-1.5">
              <span>Explore Collection</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>

        <AccountNav className="pt-1" />
      </div>

      {/* Real Backend Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {[
          {
            label: "Total Orders",
            value: ordersLoading ? "—" : totalOrders,
            icon: Package,
            href: "/orders",
          },
          {
            label: "Active Orders",
            value: ordersLoading ? "—" : activeOrders,
            icon: Truck,
            href: "/orders",
          },
          {
            label: "Delivered",
            value: ordersLoading ? "—" : deliveredOrders,
            icon: CheckCircle2,
            href: "/orders",
          },
          {
            label: "Saved Wishlist",
            value: wishlistLoading ? "—" : wishlistCount,
            icon: Heart,
            href: "/wishlist",
          },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <Link
              key={stat.label}
              href={stat.href}
              className="group rounded-2xl border border-border bg-card p-4 sm:p-5 transition-colors hover:border-foreground/30"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {stat.label}
                </span>
                <Icon className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
              </div>
              <p className="mt-2 font-heading text-2xl sm:text-3xl font-bold text-foreground tabular-nums">
                {stat.value}
              </p>
            </Link>
          );
        })}
      </div>

      {/* Recent Orders + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        <div className="lg:col-span-8 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-heading text-lg sm:text-xl font-bold tracking-tight text-foreground">
              Recent Orders
            </h2>
            <Link
              href="/orders"
              className="inline-flex items-center gap-1 text-xs font-semibold text-foreground hover:text-primary transition-colors"
            >
              <span>View All</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {ordersLoading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <Skeleton key={i} className="h-24 w-full rounded-2xl" />
              ))}
            </div>
          ) : recentOrders.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border bg-muted/15 p-8 text-center space-y-3">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                <ShoppingBag className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-foreground">No orders placed yet</p>
                <p className="text-xs text-muted-foreground">
                  Your recent garment orders and tracking updates will appear here.
                </p>
              </div>
              <Button asChild size="sm" className="rounded-full px-5 text-xs font-semibold">
                <Link href="/shop">Start Shopping</Link>
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {recentOrders.map((order) => (
                <Link
                  key={order.id}
                  href={`/orders/${order.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs sm:text-sm font-bold text-foreground">
                        {order.orderNumber}
                      </span>
                      <Badge variant="outline" className="capitalize text-[10px]">
                        {order.status.replace("_", " ")}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {new Date(order.createdAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}{" "}
                      · {order.items.length} {order.items.length === 1 ? "item" : "items"}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-sm font-bold text-foreground tabular-nums">
                      ₹{order.total.toFixed(2)}
                    </span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Quick Actions */}
        <div className="lg:col-span-4 space-y-4">
          <h2 className="font-heading text-lg sm:text-xl font-bold tracking-tight text-foreground">
            Quick Actions
          </h2>
          <div className="rounded-2xl border border-border bg-card divide-y divide-border/60 overflow-hidden">
            {[
              {
                label: "Edit Patron Profile",
                desc: "Update name, phone & avatar",
                href: "/profile",
                icon: User,
              },
              {
                label: "Order History & Returns",
                desc: "Inspect orders or cancel reservations",
                href: "/orders",
                icon: Package,
              },
              {
                label: "Track a Shipment",
                desc: "Live courier & status lookup",
                href: "/tracking",
                icon: Truck,
              },
              {
                label: "Saved Wishlist",
                desc: "View saved garments",
                href: "/wishlist",
                icon: Heart,
              },
              {
                label: "Notifications Center",
                desc: "Order & account alerts",
                href: "/account/notifications",
                icon: Bell,
              },
            ].map((action) => {
              const Icon = action.icon;
              return (
                <Link
                  key={action.href}
                  href={action.href}
                  className="flex items-center justify-between gap-3 p-4 transition-colors hover:bg-accent/50"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground truncate">
                        {action.label}
                      </p>
                      <p className="text-[11px] text-muted-foreground truncate">{action.desc}</p>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AccountPage() {
  return (
    <ProtectedRoute>
      <div className="py-8 md:py-14">
        <Container size="xl">
          <AccountOverviewContent />
        </Container>
      </div>
    </ProtectedRoute>
  );
}
