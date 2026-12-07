import Image from "next/image"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Suspense } from "react"
import { CatalogGrid, ProductGridSkeleton } from "@/components/store/catalog-sections"
import { CATEGORIES, MERCHANDISING, merchandisingIn } from "@/lib/catalog"

export default function HomePage() {
  const monitor = MERCHANDISING.find((merch) => merch.sku === "MONITOR-27-4K")!
  const headphones = MERCHANDISING.find((merch) => merch.sku === "HEADPHONES-NC")!

  return (
    <>
      {/* Hero — editorial (DESIGN.md §1.6, §6) */}
      <section className="bg-bg-secondary">
        <div className="mx-auto flex max-w-wide flex-col items-center px-4 pt-20 text-center md:px-6 lg:pt-30">
          <p className="font-mono text-micro text-badge-sale uppercase">New season setups</p>
          <h1 className="mt-3 max-w-[14ch] text-hero">Build the desk you&apos;ll love working at.</h1>
          <p className="mt-6 max-w-[48ch] text-h4 font-normal text-text-secondary">
            Displays, keyboards and audio chosen for long days and deep focus.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <Button asChild size="lg">
              <Link href="/shop">Shop the desk</Link>
            </Button>
            <Button asChild variant="link" className="text-body">
              <Link href="#best-sellers">Explore best sellers ›</Link>
            </Button>
          </div>
          <div className="relative mt-12 aspect-[4/5] w-full max-w-content md:aspect-video">
            <Image src={monitor.images.primary} alt={monitor.images.alt} fill priority unoptimized sizes="(min-width: 1024px) 980px, 100vw" className="object-contain object-bottom" />
          </div>
        </div>
      </section>

      {/* Categories */}
      <section className="mx-auto max-w-wide px-4 py-16 md:px-6 lg:py-24 xl:px-8" aria-labelledby="categories-title">
        <h2 id="categories-title" className="text-h2">Shop by category.</h2>
        <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6 xl:grid-cols-6">
          {CATEGORIES.map((category) => {
            const product = merchandisingIn(category.slug)[0]!
            return (
              <li key={category.slug}>
                <Link href={`/shop/${category.slug}`} className="group flex flex-col items-center gap-3 rounded-lg p-4 text-center">
                  <span className="relative aspect-square w-full overflow-hidden rounded-lg bg-bg-secondary">
                    <Image src={product.images.primary} alt="" fill unoptimized sizes="200px" className="object-contain p-[18%] transition-transform duration-300 ease-standard group-hover:scale-[1.04]" />
                  </span>
                  <span className="text-body-sm font-semibold">{category.name}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      </section>

      {/* Best sellers — utilitarian grid */}
      <section id="best-sellers" className="bg-bg-secondary" aria-labelledby="best-sellers-title">
        <div className="mx-auto max-w-wide px-4 py-16 md:px-6 lg:py-24 xl:px-8">
          <div className="flex items-end justify-between gap-4">
            <h2 id="best-sellers-title" className="text-h2">Best sellers. <span className="text-text-muted">The desk staples.</span></h2>
            <Button asChild variant="link" className="hidden text-body md:inline-flex">
              <Link href="/shop">Shop all ›</Link>
            </Button>
          </div>
          <div className="mt-8">
            <Suspense fallback={<ProductGridSkeleton />}>
              <CatalogGrid bestSellers priorityCount={4} />
            </Suspense>
          </div>
        </div>
      </section>

      {/* Campaign tiles */}
      <section className="mx-auto grid max-w-max gap-4 px-4 py-16 md:grid-cols-2 md:px-6 lg:py-24" aria-label="Featured">
        <Link href={`/products/${headphones.slug}`} className="group relative flex aspect-[4/3] flex-col items-center overflow-hidden rounded-xl bg-bg-inverse px-6 pt-12 text-center text-text-inverse">
          <p className="font-mono text-micro uppercase text-text-inverse/70">Focus mode</p>
          <h3 className="mt-2 text-h2">Silence the open office.</h3>
          <p className="mt-2 text-body text-text-inverse/80">Active noise cancellation. Up to 30 hours of quiet.</p>
          <span className="relative mt-6 w-3/5 flex-1">
            <Image src={headphones.images.primary} alt={headphones.images.alt} fill unoptimized sizes="400px" className="object-contain object-bottom transition-transform duration-300 ease-standard group-hover:scale-[1.02]" />
          </span>
        </Link>
        <Link href="/shop/keyboards-mice" className="group relative flex aspect-[4/3] flex-col items-center overflow-hidden rounded-xl bg-bg-secondary px-6 pt-12 text-center">
          <p className="font-mono text-micro text-badge-sale uppercase">The daily drivers</p>
          <h3 className="mt-2 text-h2">The tools you touch all day.</h3>
          <p className="mt-2 text-body text-text-secondary">Keyboards and mice built for long days.</p>
          <span className="relative mt-6 w-4/5 flex-1">
            <Image src="/products/mechanical-keyboard.svg" alt="Mechanical Keyboard" fill unoptimized sizes="480px" className="object-contain object-bottom transition-transform duration-300 ease-standard group-hover:scale-[1.02]" />
          </span>
        </Link>
      </section>

      {/* Service promise */}
      <section className="border-t border-border-subtle" aria-label="Why ParcelPilot">
        <ul className="mx-auto grid max-w-wide gap-8 px-4 py-16 md:grid-cols-3 md:px-6 xl:px-8">
          {[
            ["Free shipping, every order", "Delivered in 3–5 business days, tracked from our dock to your desk."],
            ["14-day free returns", "Changed your mind? Send it back, no questions asked."],
            ["Secure checkout", "Card details never touch our servers. Pay by card or PayPal."],
          ].map(([title, text]) => (
            <li key={title}>
              <h3 className="text-h4">{title}</h3>
              <p className="mt-2 text-body-sm text-text-muted">{text}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
