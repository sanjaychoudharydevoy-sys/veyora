import { Container } from "@/components/ui/container";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductGridSkeleton } from "@/components/ui/skeletons";

export default function NewArrivalsLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading new arrivals"
      className="py-10 sm:py-14"
    >
      <Container size="xl" className="space-y-8">
        <div className="space-y-2">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <ProductGridSkeleton count={8} columns={4} />
      </Container>
    </div>
  );
}
