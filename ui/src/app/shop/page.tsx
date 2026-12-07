import type { Metadata } from "next"
import { Suspense } from "react"
import { CatalogGrid, ProductGridSkeleton } from "@/components/store/catalog-sections"
import { CategoryChips } from "@/components/store/category-chips"

export const metadata: Metadata = { title: "Shop all", description: "Every ParcelPilot desk essential in one place." }

export default function ShopPage() {
  return (
    <div className="mx-auto max-w-wide px-4 py-16 md:px-6 lg:py-20 xl:px-8">
      <h1 className="text-h1">Shop all. <span className="text-text-muted">Everything your desk is missing.</span></h1>
      <CategoryChips />
      <div className="mt-10">
        <Suspense fallback={<ProductGridSkeleton count={8} />}>
          <CatalogGrid priorityCount={4} />
        </Suspense>
      </div>
    </div>
  )
}
