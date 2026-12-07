"use client"

import * as React from "react"
import Image from "next/image"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { QuantityStepper } from "@/components/store/quantity-stepper"
import { useCart } from "@/components/store/cart-provider"
import { isSoldOut, type Product } from "@/lib/catalog"

/** PDP gallery: 1:1 stages, thumbnail switcher when a second image exists. */
export function ProductGallery({ product }: { product: Product }) {
  const images = [product.images.primary, product.images.secondary].filter(Boolean) as string[]
  const [index, setIndex] = React.useState(0)
  return (
    <div className="flex flex-col gap-4">
      <div className="relative aspect-square overflow-hidden rounded-xl bg-bg-secondary">
        <Image src={images[index]!} alt={product.images.alt} fill unoptimized priority sizes="(min-width: 1024px) 50vw, 100vw" className="object-contain p-[12.5%]" />
      </div>
      {images.length > 1 ? (
        <div className="flex gap-3" role="radiogroup" aria-label="Product images">
          {images.map((src, imageIndex) => (
            <button
              key={src}
              type="button"
              role="radio"
              aria-checked={index === imageIndex}
              aria-label={`Image ${imageIndex + 1} of ${images.length}`}
              onClick={() => setIndex(imageIndex)}
              className={cn(
                "relative size-20 overflow-hidden rounded-md bg-bg-secondary transition-shadow duration-200 ease-standard",
                index === imageIndex ? "shadow-[0_0_0_2px_var(--bg-primary),0_0_0_4px_var(--accent-cta)]" : "hover:shadow-[0_0_0_2px_var(--bg-primary),0_0_0_4px_var(--border-strong)]"
              )}
            >
              <Image src={src} alt="" fill unoptimized sizes="80px" className="object-contain p-2" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** PDP buy box: quantity stepper + primary Large "Add to Cart" (DESIGN.md §5.3, §5.4). */
export function AddToCart({ product }: { product: Product }) {
  const { add, open } = useCart()
  const [quantity, setQuantity] = React.useState(1)
  const [pending, setPending] = React.useState(false)

  if (isSoldOut(product)) {
    return (
      <div className="flex flex-col gap-3">
        <Button size="lg" disabled className="w-full">
          Sold out
        </Button>
        <Button variant="link" className="self-start">Notify me when it&apos;s back ›</Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="font-mono text-micro text-text-muted uppercase">Quantity</span>
        <QuantityStepper value={quantity} max={product.stock} label={product.name} onChange={(value) => setQuantity(Math.max(1, value))} />
      </div>
      <Button
        size="lg"
        className="w-full"
        loading={pending}
        onClick={() => {
          setPending(true)
          window.setTimeout(() => {
            add(product, quantity)
            setPending(false)
            open()
          }, 250)
        }}
      >
        Add to Cart
      </Button>
    </div>
  )
}
