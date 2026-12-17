"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export type StepStatus = "done" | "active" | "upcoming";

export interface StepItemConfig {
  id: string;
  label: string;
  mobileLabel?: string;
  status: StepStatus;
}

interface StepperProps extends React.HTMLAttributes<HTMLElement> {
  label?: string;
}

export function Stepper({ label = "Progress", className, children, ...props }: StepperProps) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "rounded-2xl border border-border bg-card px-3 py-3 sm:px-6 sm:py-3.5",
        className
      )}
      {...props}
    >
      <ol className="flex items-start justify-between gap-1 sm:gap-2">{children}</ol>
    </nav>
  );
}

interface StepperItemProps extends React.LiHTMLAttributes<HTMLLIElement> {
  stepNumber: number;
  status: StepStatus;
  title: string;
  mobileTitle?: string;
  isLast?: boolean;
}

export function StepperItem({
  stepNumber,
  status,
  title,
  mobileTitle,
  isLast = false,
  className,
  ...props
}: StepperItemProps) {
  const isDone = status === "done";
  const isActive = status === "active";

  return (
    <li
      aria-current={isActive ? "step" : undefined}
      className={cn("flex flex-col", !isLast ? "flex-1 min-w-0" : "shrink-0", className)}
      {...props}
    >
      {/* Top row: Indicator + Connector Line */}
      <div className="flex items-center w-full">
        <StepperIndicator stepNumber={stepNumber} status={status} />
        {!isLast && <StepperSeparator completed={isDone} />}
      </div>

      {/* Label */}
      <div className="mt-1.5 sm:mt-1.5 pr-1">
        <span
          className={cn(
            "block truncate text-[10px] sm:hidden",
            isDone || isActive ? "font-semibold text-foreground" : "text-muted-foreground"
          )}
        >
          {mobileTitle || title}
        </span>
        <span
          className={cn(
            "hidden sm:block text-xs whitespace-nowrap",
            isDone || isActive ? "font-semibold text-foreground" : "text-muted-foreground"
          )}
        >
          {title}
        </span>
      </div>
    </li>
  );
}

export function StepperIndicator({
  stepNumber,
  status,
  className,
}: {
  stepNumber: number;
  status: StepStatus;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold transition-colors",
        status === "done" && "bg-emerald-600 text-white",
        status === "active" && "bg-foreground text-background ring-4 ring-foreground/10",
        status === "upcoming" && "border border-border bg-muted/40 text-muted-foreground",
        className
      )}
    >
      {status === "done" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : stepNumber}
    </span>
  );
}

export function StepperSeparator({
  completed = false,
  className,
}: {
  completed?: boolean;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "mx-1.5 sm:mx-3 h-0.5 flex-1 rounded-full transition-colors",
        completed ? "bg-emerald-600" : "bg-border",
        className
      )}
    />
  );
}
