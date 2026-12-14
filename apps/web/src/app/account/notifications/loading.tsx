import { Container } from "@/components/ui/container";
import { Skeleton } from "@/components/ui/skeleton";

export default function NotificationsLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading notifications"
      className="py-8 sm:py-10"
    >
      <Container size="lg" className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-9 w-28 rounded-md" />
        </div>
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="space-y-2 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-20" />
              </div>
              <Skeleton className="h-3.5 w-full max-w-lg" />
            </div>
          ))}
        </div>
      </Container>
    </div>
  );
}
