import { Container } from "@/components/ui/container";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductGridSkeleton } from "@/components/ui/skeletons";

export default function SearchLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading search results"
      className="py-10 sm:py-14"
    >
      <Container size="xl" className="space-y-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <Skeleton className="h-7 w-52" />
            <Skeleton className="h-4 w-36" />
          </div>
          <Skeleton className="h-10 w-full rounded-md sm:w-56" />
        </div>
        <ProductGridSkeleton count={8} columns={4} />
      </Container>
    </div>
  );
}
