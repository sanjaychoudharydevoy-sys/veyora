import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "shimmer rounded-md border border-border/40 bg-muted dark:border-border/60",
        className
      )}
      {...props}
    />
  );
}

export { Skeleton };
