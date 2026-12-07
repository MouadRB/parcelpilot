"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import { CheckIcon, Loader2Icon, PlusIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Price } from "@/components/store/price"
import { useCart } from "@/components/store/cart-provider"
import { formatPrice, isSoldOut, type Product } from "@/lib/catalog"

type CardBadge = { variant: "sold-out" | "sale" | "new"; label: string } | null

/** DESIGN.md §5.2 — one badge max, priority Sold out > Sale > New (low stock is shown in the price row). */
function badgeFor(product: Product): CardBadge {
  if (isSoldOut(product)) return { variant: "sold-out", label: "Sold out" }
  if (product.compareAtPrice && product.compareAtPrice > product.price) {
    return { variant: "sale", label: `Save ${formatPrice(product.compareAtPrice - product.price).replace(".00", "")}` }
  }
  if (product.isNew) return { variant: "new", label: "New" }
  return null
}

export function ProductCard({ product, priority = false }: { product: Product; priority?: boolean }) {
  const { add, open } = useCart()
  const [state, setState] = React.useState<"idle" | "pending" | "added">("idle")
  const soldOut = isSoldOut(product)
  const badge = badgeFor(product)
  const href = `/products/${product.slug}`

  const quickAdd = () => {
    if (state !== "idle") return
    setState("pending")
    // optimistic local cart: resolves immediately today, awaits the cart API later
    window.setTimeout(() => {
      add(product)
      setState("added")
      open()
      window.setTimeout(() => setState("idle"), 1200)
    }, 250)
  }

  return (
    <article className="group/card relative flex h-full flex-col rounded-lg bg-bg-primary p-4 shadow-card transition-[box-shadow,transform] duration-300 ease-standard focus-within:scale-[1.01] focus-within:shadow-card-hover hover:scale-[1.01] hover:shadow-card-hover active:scale-[0.995]">
      <div className="relative aspect-square overflow-hidden rounded-lg bg-bg-secondary">
        <Image
          src={product.images.primary}
          alt={product.images.alt}
          fill
          unoptimized
          priority={priority}
          sizes="(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw"
          className={cn("object-contain p-[12.5%]", soldOut && "opacity-60")}
        />
        {product.images.secondary ? (
          <Image
            src={product.images.secondary}
            alt=""
            aria-hidden="true"
            fill
            unoptimized
            sizes="(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw"
            className="hidden object-contain p-[12.5%] opacity-0 transition-opacity duration-300 ease-standard pointer-fine:block group-focus-within/card:opacity-100 group-hover/card:opacity-100"
          />
        ) : null}
        {badge ? (
          <Badge variant={badge.variant} className="absolute top-3 left-3">
            {badge.label}
          </Badge>
        ) : null}
        {!soldOut ? (
          <button
            type="button"
            onClick={quickAdd}
            disabled={state === "pending"}
            aria-label={state === "added" ? `${product.name} added to cart` : `Add ${product.name} to cart`}
            title={`Add ${product.name} to cart`}
            className="absolute right-3 bottom-3 z-10 flex size-9 items-center justify-center rounded-full bg-bg-primary text-text-primary shadow-card transition-[background-color,color,opacity] duration-200 ease-standard hover:bg-accent-cta hover:text-text-on-accent focus-visible:opacity-100 active:bg-accent-active disabled:pointer-events-none pointer-fine:opacity-0 pointer-fine:group-focus-within/card:opacity-100 pointer-fine:group-hover/card:opacity-100 [&_svg]:size-4"
          >
            {state === "pending" ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : state === "added" ? (
              <CheckIcon aria-hidden="true" />
            ) : (
              <PlusIcon aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>

      <h3 className="mt-3 line-clamp-2 text-h4">
        {/* the whole card is the link (stretched); quick-add stays a separate control above it */}
        <Link href={href} className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none">
          {product.name}
        </Link>
      </h3>
      <p className="mt-1 line-clamp-1 text-body-sm text-text-muted">{product.benefit}</p>
      <Price product={product} className="mt-auto pt-3" />
      {soldOut ? (
        <Link href={href} className="relative z-10 mt-2 w-fit text-body-sm text-accent-cta hover:text-accent-link-hover hover:underline">
          Notify me ›
        </Link>
      ) : null}
    </article>
  )
}

export function ProductGrid({ products, priorityCount = 0 }: { products: Product[]; priorityCount?: number }) {
  return (
    <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6 xl:grid-cols-4">
      {products.map((product, index) => (
        <li key={product.sku}>
          <ProductCard product={product} priority={index < priorityCount} />
        </li>
      ))}
    </ul>
  )
}
