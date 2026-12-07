import { connection } from "next/server"
import { ProductGrid } from "@/components/store/product-card"
import { Skeleton } from "@/components/ui/skeleton"
import { getCatalog } from "@/lib/server/catalog"
import type { CategorySlug, Product } from "@/lib/catalog"

/** Loads the live catalog at request time (never at build time: the API is not reachable then). */
export async function loadCatalog(): Promise<Product[] | null> {
  await connection()
  try {
    return await getCatalog()
  } catch {
    return null
  }
}

/** Streams a product grid from the live catalog. Wrap in <Suspense fallback={<ProductGridSkeleton />}>. */
export async function CatalogGrid({
  category,
  bestSellers = false,
  excludeSku,
  limit,
  priorityCount = 0,
}: {
  category?: CategorySlug
  bestSellers?: boolean
  excludeSku?: string
  limit?: number
  priorityCount?: number
}) {
  const catalog = await loadCatalog()
  if (!catalog) return <CatalogUnavailable />
  let products = catalog
  if (category) products = products.filter((product) => product.category === category)
  if (bestSellers) products = products.filter((product) => product.bestSeller)
  if (excludeSku) products = products.filter((product) => product.sku !== excludeSku)
  if (limit) products = products.slice(0, limit)
  if (products.length === 0) {
    return <p className="rounded-lg bg-bg-secondary px-6 py-12 text-center text-body text-text-muted">Nothing here yet — new arrivals are on their way.</p>
  }
  return <ProductGrid products={products} priorityCount={priorityCount} />
}

export function CatalogUnavailable() {
  return (
    <div role="status" className="rounded-lg bg-bg-secondary px-6 py-12 text-center">
      <p className="text-h4">We can&apos;t load products right now.</p>
      <p className="mt-2 text-body-sm text-text-muted">Our catalog is taking a short break. Please refresh in a moment.</p>
    </div>
  )
}

/** DESIGN.md §5.2 loading skeleton for a product grid. */
export function ProductGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6 xl:grid-cols-4" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="flex flex-col rounded-lg bg-bg-primary p-4 shadow-card">
          <Skeleton className="aspect-square w-full rounded-lg" />
          <Skeleton className="mt-3 h-5 w-3/4" />
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="mt-3 h-5 w-1/3" />
        </li>
      ))}
    </ul>
  )
}
