"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Heart } from "lucide-react";
import { useWishlist } from "@/lib/hooks/use-wishlist";
import { cn } from "@/lib/utils";

interface WishlistButtonProps {
  productId: string;
  className?: string;
  size?: "default" | "sm" | "lg" | "icon";
  variant?: "ghost" | "outline" | "secondary";
  surface?: "default" | "overlay";
  showLabel?: boolean;
}

export function WishlistButton({
  productId,
  className,
  size = "icon",
  variant = "ghost",
  surface = "default",
  showLabel = false,
}: WishlistButtonProps) {
  const { isInWishlist, toggleWishlist, isAddingToWishlist, isRemovingFromWishlist } =
    useWishlist();
  const active = isInWishlist(productId);
  const isPending = isAddingToWishlist || isRemovingFromWishlist;

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    toggleWishlist(productId);
  };

  const isOverlay = surface === "overlay";

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={isPending}
      onClick={handleClick}
      aria-label={active ? "Remove from personal collection" : "Save to personal collection"}
      aria-pressed={active}
      className={cn(
        "group/wishlist rounded-full transition-all duration-200 ease-out active:scale-95",
        isOverlay
          ? cn(
              "relative h-8 w-8 border border-border bg-background/90 backdrop-blur-md hover:scale-105 hover:border-foreground/30 hover:bg-accent after:absolute after:-inset-1.5",
              active ? "text-red-600 hover:text-red-600" : "text-foreground hover:text-red-600"
            )
          : cn(
              active
                ? "border-border bg-background text-red-600 hover:border-foreground/30 hover:bg-accent hover:text-red-600"
                : "text-foreground hover:bg-accent hover:text-red-600"
            ),
        className
      )}
    >
      <Heart
        className={cn(
          "h-4 w-4 transition-all duration-200",
          active
            ? "scale-110 fill-red-600 text-red-600"
            : "text-current group-hover/wishlist:scale-110",
          isPending && "animate-pulse"
        )}
      />
      {showLabel && (
        <span className="ml-2 text-xs font-medium">
          {active ? "In Personal Collection" : "Save to Wishlist"}
        </span>
      )}
    </Button>
  );
}
