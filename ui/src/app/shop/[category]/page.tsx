import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { CatalogGrid, ProductGridSkeleton } from "@/components/store/catalog-sections"
import { CategoryChips } from "@/components/store/category-chips"
import { CATEGORIES, getCategory } from "@/lib/catalog"

export function generateStaticParams() {
  return CATEGORIES.map((category) => ({ category: category.slug }))
}

export async function generateMetadata({ params }: PageProps<"/shop/[category]">): Promise<Metadata> {
  const category = getCategory((await params).category)
  return category ? { title: category.name, description: category.tagline } : {}
}

export default async function CategoryPage({ params }: PageProps<"/shop/[category]">) {
  const category = getCategory((await params).category)
  if (!category) notFound()
  return (
    <div className="mx-auto max-w-wide px-4 py-16 md:px-6 lg:py-20 xl:px-8">
      <h1 className="text-h1">
        {category.name}. <span className="text-text-muted">{category.tagline}</span>
      </h1>
      <CategoryChips current={category.slug} />
      <div className="mt-10">
        <Suspense fallback={<ProductGridSkeleton />}>
          <CatalogGrid category={category.slug} priorityCount={4} />
        </Suspense>
      </div>
    </div>
  )
}
