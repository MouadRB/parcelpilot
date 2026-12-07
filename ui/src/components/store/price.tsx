import { cn } from "@/lib/utils"
import { formatPrice, isLowStock, isSoldOut, type Product } from "@/lib/catalog"

/** DESIGN.md §3 price roles + §5.2 price row (price, optional was-price, optional stock note). */
export function Price({ product, size = "card", className }: { product: Product; size?: "card" | "pdp"; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-baseline gap-2", className)}>
      <span className={cn("tabular text-text-primary", size === "pdp" ? "text-price-lg" : "text-price")}>
        {formatPrice(product.price)}
      </span>
      {product.compareAtPrice && product.compareAtPrice > product.price ? (
        <span className="tabular text-price-was text-text-muted line-through">
          <span className="sr-only">Was </span>
          {formatPrice(product.compareAtPrice)}
        </span>
      ) : null}
      <StockNote product={product} />
    </div>
  )
}

export function StockNote({ product }: { product: Product }) {
  if (isSoldOut(product)) return <span className="text-caption text-text-muted">Sold out</span>
  if (isLowStock(product)) return <span className="text-caption text-status-warning">Only {product.stock} left</span>
  return null
}
