"use client";

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, X, Loader } from "lucide-react";
import { cn } from "@/lib/utils";

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  onClose?: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  isLoading?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
}

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  (
    {
      value,
      onChange,
      onClear,
      onClose,
      onKeyDown,
      isLoading = false,
      autoFocus = true,
      placeholder = "Search kurtis, lehengas, bandhgalas, or fabrics...",
      className,
    },
    ref
  ) => {
    const hasValue = value.length > 0;

    return (
      <div className={cn("border-b border-border/60 bg-background/95 p-3 sm:p-4", className)}>
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />

          <Input
            ref={ref}
            type="search"
            role="searchbox"
            aria-label="Search fashion and apparel catalog"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            autoFocus={autoFocus}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="h-10 sm:h-11 rounded-lg border shadow-none bg-background pl-9 sm:pl-10 pr-12 text-sm transition-colors placeholder:text-muted-foreground/70 focus-visible:border-primary/60 focus-visible:ring-1 focus-visible:ring-primary/30 [&::-webkit-search-cancel-button]:hidden"
          />

          <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
            {isLoading && (
              <Loader
                className="mr-1 h-4 w-4 animate-spin text-muted-foreground"
                aria-label="Loading search results"
              />
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={hasValue ? onClear : onClose}
              aria-label={hasValue ? "Clear search input" : "Close search dialog"}
              className="h-8 w-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    );
  }
);

SearchInput.displayName = "SearchInput";
