"use client"

import * as React from "react"
import { apiFetch } from "@/lib/api-client"
import { sortProducts, toProduct, type CatalogItem, type Product } from "@/lib/catalog"

interface CatalogState {
  status: "loading" | "ready" | "error"
  products: Product[]
  byId: Map<string, Product>
  reload: () => void
}

const CatalogContext = React.createContext<CatalogState | null>(null)

/**
 * Live catalog for client components (cart, search, menus): fetched once per page load from the
 * public /api/catalog endpoint. Server-rendered pages fetch their own copy (lib/server/catalog).
 */
export function CatalogProvider({ children }: { children: React.ReactNode }) {
  const [products, setProducts] = React.useState<Product[]>([])
  const [status, setStatus] = React.useState<CatalogState["status"]>("loading")
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    let cancelled = false
    apiFetch<{ data: CatalogItem[] }>("/api/catalog/products?limit=100")
      .then((body) => {
        if (cancelled) return
        setProducts(sortProducts(body.data.map(toProduct)))
        setStatus("ready")
      })
      .catch(() => {
        if (!cancelled) setStatus("error")
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  const value = React.useMemo<CatalogState>(
    () => ({
      status,
      products,
      byId: new Map(products.map((product) => [product.id, product])),
      reload: () => {
        setStatus("loading")
        setAttempt((n) => n + 1)
      },
    }),
    [status, products]
  )
  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
}

export function useCatalog(): CatalogState {
  const context = React.useContext(CatalogContext)
  if (!context) throw new Error("useCatalog must be used inside <CatalogProvider>")
  return context
}
