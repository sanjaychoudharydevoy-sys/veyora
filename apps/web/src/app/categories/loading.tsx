import { CategorySectionShimmer } from "@/components/home/home-shimmer";

export default function CategoriesLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading categories">
      <CategorySectionShimmer label="Categories" />
    </div>
  );
}
