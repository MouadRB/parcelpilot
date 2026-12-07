"use client"

import Image from "next/image"
import Link from "next/link"
import { ShoppingBagIcon, TruckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { QuantityStepper } from "@/components/store/quantity-stepper"
import { useCart } from "@/components/store/cart-provider"
import { Skeleton } from "@/components/ui/skeleton"
import { useCatalog } from "@/components/store/catalog-provider"
import { formatPrice } from "@/lib/catalog"

/** DESIGN.md §5.5 — slide-out cart drawer (420px, right, focus-trapped by the Radix dialog). */
export function CartDrawer() {
  const { lines, resolved, itemCount, subtotal, syncing, isOpen, setOpen, setQuantity, remove } = useCart()
  const catalog = useCatalog()
  const unresolved = lines.length - resolved.length
  const close = () => setOpen(false)

  return (
    <Sheet open={isOpen} onOpenChange={setOpen}>
      <SheetContent side="right" aria-label="Shopping cart" className="gap-0">
        <SheetHeader className="h-16 flex-row items-center border-b border-border-subtle px-6 py-0">
          <SheetTitle>
            Your Cart{" "}
            <span className="text-body font-normal text-text-muted">
              ({itemCount} {itemCount === 1 ? "item" : "items"})
            </span>
          </SheetTitle>
          <SheetDescription className="sr-only">Review the items in your cart before checking out.</SheetDescription>
        </SheetHeader>

        {lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <ShoppingBagIcon className="size-12 text-text-muted" strokeWidth={1.25} aria-hidden="true" />
            <h2 className="text-h4">Your cart is empty</h2>
            <p className="max-w-[280px] text-body-sm text-text-muted">
              Start with the essentials — a great keyboard changes everything.
            </p>
            <Button asChild size="md">
              <Link href="/shop" onClick={close}>
                Shop best sellers
              </Link>
            </Button>
          </div>
        ) : (
          <>
            <p className="flex items-center gap-2 border-b border-border-subtle px-6 py-4 text-body-sm text-status-success">
              <TruckIcon className="size-4" strokeWidth={1.5} aria-hidden="true" />
              Free shipping on every order
            </p>

            <ul className="flex-1 divide-y divide-border-subtle overflow-y-auto px-6">
              {resolved.map(({ line, product }) => (
                <li key={line.productId} className="flex gap-4 py-4">
                  <Link href={`/products/${product.slug}`} onClick={close} className="relative size-[72px] shrink-0 overflow-hidden rounded-sm bg-bg-secondary">
                    <Image src={product.images.primary} alt={product.images.alt} fill unoptimized sizes="72px" className="object-contain p-2" />
                  </Link>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/products/${product.slug}`} onClick={close} className="line-clamp-2 text-body-sm font-semibold hover:text-accent-cta">
                          {product.name}
                        </Link>
                        <p className="font-mono text-caption text-text-muted">{product.sku}</p>
                      </div>
                      <span className="tabular shrink-0 text-body-sm font-semibold">{formatPrice(product.price * line.quantity)}</span>
                    </div>
                    <div className="flex items-end justify-between gap-3">
                      <QuantityStepper value={line.quantity} max={product.stock} label={product.name} onChange={(quantity) => setQuantity(line.productId, quantity)} />
                      <button type="button" onClick={() => remove(line.productId)} className="text-caption text-text-muted transition-colors duration-200 hover:text-status-error">
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
              {unresolved > 0 && catalog.status === "loading"
                ? Array.from({ length: unresolved }, (_, index) => (
                    <li key={`skeleton-${index}`} className="flex gap-4 py-4" aria-hidden="true">
                      <Skeleton className="size-[72px] rounded-sm" />
                      <div className="flex flex-1 flex-col gap-2">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/3" />
                        <Skeleton className="h-9 w-28 rounded-pill" />
                      </div>
                    </li>
                  ))
                : null}
            </ul>

            <SheetFooter className="border-t border-border-subtle bg-bg-primary">
              <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-body-sm">
                <dt className="text-text-secondary">Subtotal</dt>
                <dd className="tabular text-right">{formatPrice(subtotal)}</dd>
                <dt className="text-text-secondary">Shipping</dt>
                <dd className="text-right text-status-success">Free</dd>
                <dt className="pt-2 text-price">Total</dt>
                <dd className="tabular pt-2 text-right text-price">{formatPrice(subtotal)}</dd>
              </dl>
              {syncing ? <p className="text-caption text-text-muted" aria-live="polite">Saving your cart…</p> : null}
              <Button asChild size="lg" className="w-full">
                <Link href="/checkout" onClick={close}>
                  Check Out
                </Link>
              </Button>
              <p className="text-center text-caption text-text-muted">Free returns within 14 days · Secure checkout</p>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
