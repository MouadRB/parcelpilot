"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import { SearchIcon } from "lucide-react"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { useCatalog } from "@/components/store/catalog-provider"
import { MERCHANDISING, formatPrice } from "@/lib/catalog"

/** Top search panel: same blur surface as the nav; filters the catalog by name, SKU or benefit. */
export function SearchPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [query, setQuery] = React.useState("")
  const catalog = useCatalog()
  const term = query.trim().toLowerCase()
  // live products once loaded (prices, new SKUs); merchandising meanwhile (no prices yet)
  const source: Array<{ sku: string; slug: string; name: string; benefit: string; bestSeller?: boolean; images: { primary: string }; price?: number }> =
    catalog.products.length > 0 ? catalog.products : MERCHANDISING
  const results = term
    ? source.filter((product) => `${product.name} ${product.sku} ${product.benefit}`.toLowerCase().includes(term))
    : source.filter((product) => product.bestSeller)

  return (
    <Sheet open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) setQuery("") }}>
      <SheetContent side="top" className="pb-10">
        <SheetTitle className="sr-only">Search ParcelPilot</SheetTitle>
        <SheetDescription className="sr-only">Search products by name or SKU</SheetDescription>
        <div className="mx-auto w-full max-w-content px-6 pt-10">
          <label className="flex items-center gap-3 border-b border-border-subtle pb-3">
            <SearchIcon className="size-6 text-text-muted" strokeWidth={1.5} aria-hidden="true" />
            <span className="sr-only">Search</span>
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search keyboards, displays, headphones…"
              className="w-full bg-transparent text-h3 text-text-primary placeholder:text-text-muted focus-visible:outline-none"
            />
          </label>
          <p className="mt-6 font-mono text-micro text-text-muted uppercase">{term ? `${results.length} results` : "Popular right now"}</p>
          <ul className="mt-3 flex flex-col gap-1">
            {results.map((product) => (
              <li key={product.sku}>
                <Link
                  href={`/products/${product.slug}`}
                  onClick={() => onOpenChange(false)}
                  className="flex items-center gap-4 rounded-md p-2 transition-colors duration-200 hover:bg-bg-secondary"
                >
                  <span className="relative size-12 shrink-0 overflow-hidden rounded-sm bg-bg-secondary">
                    <Image src={product.images.primary} alt="" fill unoptimized sizes="48px" className="object-contain p-1" />
                  </span>
                  <span className="flex-1 text-body">{product.name}</span>
                  {product.price !== undefined ? <span className="tabular text-body-sm text-text-muted">{formatPrice(product.price)}</span> : null}
                </Link>
              </li>
            ))}
            {term && results.length === 0 ? (
              <li className="py-4 text-body-sm text-text-muted">No products match “{query}”. Try “keyboard” or “4K”.</li>
            ) : null}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  )
}
