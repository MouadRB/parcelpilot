import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { CheckIcon, RotateCcwIcon, TruckIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Price } from "@/components/store/price"
import { CatalogGrid, CatalogUnavailable, ProductGridSkeleton, loadCatalog } from "@/components/store/catalog-sections"
import { AddToCart, ProductGallery } from "@/components/store/product-purchase"
import { MERCHANDISING, getCategory, isSoldOut } from "@/lib/catalog"

/** Merchandised products are prerendered; new staff-created products render on demand. */
export function generateStaticParams() {
  return MERCHANDISING.map((merch) => ({ slug: merch.slug }))
}

export async function generateMetadata({ params }: PageProps<"/products/[slug]">): Promise<Metadata> {
  const { slug } = await params
  const merch = MERCHANDISING.find((item) => item.slug === slug)
  return merch ? { title: merch.name, description: merch.benefit } : { title: "Product" }
}

export default async function ProductPage({ params }: PageProps<"/products/[slug]">) {
  const { slug } = await params
  return (
    <>
      <div className="mx-auto max-w-content px-4 py-10 md:px-6 lg:py-16">
        <Suspense fallback={<ProductSkeleton />}>
          <ProductDetail slug={slug} />
        </Suspense>
      </div>
      <section className="bg-bg-secondary" aria-labelledby="related-title">
        <div className="mx-auto max-w-wide px-4 py-16 md:px-6 lg:py-24 xl:px-8">
          <h2 id="related-title" className="text-h2">Complete the desk.</h2>
          <div className="mt-8">
            <Suspense fallback={<ProductGridSkeleton />}>
              <CatalogGrid bestSellers excludeSku={MERCHANDISING.find((item) => item.slug === slug)?.sku} limit={4} />
            </Suspense>
          </div>
        </div>
      </section>
    </>
  )
}

async function ProductDetail({ slug }: { slug: string }) {
  const catalog = await loadCatalog()
  if (!catalog) return <CatalogUnavailable />
  const product = catalog.find((item) => item.slug === slug)
  if (!product) notFound()
  const category = getCategory(product.category)!

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-caption text-text-muted">
        <Link href="/shop" className="hover:text-text-primary hover:underline">Shop</Link>
        <span aria-hidden="true"> › </span>
        <Link href={`/shop/${category.slug}`} className="hover:text-text-primary hover:underline">{category.name}</Link>
      </nav>
      <div className="mt-6 grid gap-10 lg:grid-cols-2 lg:gap-16">
        <ProductGallery product={product} />
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            {isSoldOut(product) ? (
              <Badge variant="sold-out" className="w-fit bg-bg-secondary">Sold out</Badge>
            ) : product.isNew ? (
              <Badge variant="new" className="w-fit bg-bg-secondary">New</Badge>
            ) : null}
            <h1 className="text-h1">{product.name}</h1>
            <p className="text-h4 font-normal text-text-secondary">{product.benefit}</p>
            <p className="font-mono text-caption text-text-muted">SKU {product.sku}</p>
          </div>
          <Price product={product} size="pdp" />
          <AddToCart product={product} />
          <ul className="flex flex-col gap-3 rounded-lg bg-bg-secondary p-6 text-body-sm">
            <li className="flex items-center gap-3"><TruckIcon className="size-5 text-text-secondary" strokeWidth={1.5} aria-hidden="true" />Free shipping on every order · Delivered in 3–5 business days</li>
            <li className="flex items-center gap-3"><RotateCcwIcon className="size-5 text-text-secondary" strokeWidth={1.5} aria-hidden="true" />Free returns within 14 days</li>
          </ul>
          {product.highlights.length > 0 ? (
            <div>
              <h2 className="text-h4">Highlights</h2>
              <ul className="mt-4 flex flex-col gap-3">
                {product.highlights.map((highlight) => (
                  <li key={highlight} className="flex items-start gap-3 text-body text-text-secondary">
                    <CheckIcon className="mt-1 size-4 shrink-0 text-status-success" aria-hidden="true" />
                    {highlight}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}

function ProductSkeleton() {
  return (
    <div className="mt-10 grid gap-10 lg:grid-cols-2 lg:gap-16" aria-hidden="true">
      <Skeleton className="aspect-square w-full rounded-xl" />
      <div className="flex flex-col gap-4">
        <Skeleton className="h-12 w-3/4" />
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-8 w-1/4" />
        <Skeleton className="h-14 w-full rounded-pill" />
      </div>
    </div>
  )
}
