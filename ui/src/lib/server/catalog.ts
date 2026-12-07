import "server-only"
import { cacheLife } from "next/cache"
import { sortProducts, toProduct, type CatalogItem, type Product } from "@/lib/catalog"
import { gatewayFetch } from "@/lib/server/gateway"

/**
 * Live catalog from the API (public endpoint), cached for a short time so a busy storefront
 * does not hit the inventory service on every page view. Stock shown on listing pages can be
 * up to ~1 minute old; the order service re-checks stock when an order is placed.
 */
export async function getCatalog(): Promise<Product[]> {
  "use cache"
  cacheLife("minutes")
  const response = await gatewayFetch("/api/catalog/products?limit=100")
  if (!response.ok) throw new Error(`Catalog request failed with HTTP ${response.status}`)
  const body = (await response.json()) as { data: CatalogItem[] }
  return sortProducts(body.data.map(toProduct))
}
