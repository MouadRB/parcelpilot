"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { MenuIcon, SearchIcon, ShoppingBagIcon, UserIcon, XIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { useCart } from "@/components/store/cart-provider"
import { SearchPanel } from "@/components/store/search-panel"
import { useCatalog } from "@/components/store/catalog-provider"
import { useSession } from "@/components/store/session-provider"
import { CATEGORIES, MERCHANDISING, formatPrice, merchandisingIn, type CategorySlug } from "@/lib/catalog"

const QUICK_LINKS = [
  { href: "/shop", label: "Best sellers" },
  { href: "/shop", label: "New arrivals" },
  { href: "/shop/accessories", label: "Under $50" },
]

const iconButton =
  "relative flex size-11 items-center justify-center rounded-full text-text-secondary transition-colors duration-200 ease-standard hover:text-text-primary [&_svg]:size-[17px]"

/**
 * DESIGN.md §5.1 — 48px sticky translucent nav, per-category mega-menu (desktop),
 * full-height menu (mobile), cart badge.
 */
export function SiteHeader() {
  const { itemCount, addPulse, open: openCart } = useCart()
  const catalog = useCatalog()
  const session = useSession()
  const [scrolled, setScrolled] = React.useState(false)
  const [activeMenu, setActiveMenu] = React.useState<CategorySlug | null>(null)
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const [searchOpen, setSearchOpen] = React.useState(false)
  const openTimer = React.useRef<number | undefined>(undefined)
  const closeTimer = React.useRef<number | undefined>(undefined)

  React.useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [])

  // close transient menus whenever the route changes
  const closeMenus = React.useCallback(() => {
    setActiveMenu(null)
    setMobileOpen(false)
    setSearchOpen(false)
  }, [])

  React.useEffect(() => {
    if (!activeMenu) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const trigger = document.getElementById(`nav-trigger-${activeMenu}`)
        setActiveMenu(null)
        trigger?.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [activeMenu])

  const intentOpen = (slug: CategorySlug) => {
    window.clearTimeout(closeTimer.current)
    window.clearTimeout(openTimer.current)
    openTimer.current = window.setTimeout(() => setActiveMenu(slug), activeMenu ? 0 : 150) // 150ms intent delay
  }
  const intentClose = () => {
    window.clearTimeout(openTimer.current)
    closeTimer.current = window.setTimeout(() => setActiveMenu(null), 300) // 300ms grace
  }

  const active = activeMenu ? CATEGORIES.find((category) => category.slug === activeMenu) : undefined
  const activeProducts = activeMenu ? merchandisingIn(activeMenu) : []
  const featured = activeProducts[0] ?? MERCHANDISING[0]!
  const featuredPrice = catalog.products.find((product) => product.sku === featured.sku)?.price


  return (
    <>
      <React.Suspense fallback={null}>
        <RouteChangeListener onChange={closeMenus} />
      </React.Suspense>
      <header
        className={cn(
          "sticky top-0 z-50 h-12 bg-bg-nav backdrop-blur-[20px] backdrop-saturate-[180%] transition-shadow duration-200 ease-standard",
          (scrolled || activeMenu) && "shadow-sticky",
          activeMenu && "bg-bg-nav-open"
        )}
        onMouseLeave={intentClose}
        onMouseEnter={() => window.clearTimeout(closeTimer.current)}
      >
        <nav aria-label="Main" className="mx-auto flex h-full max-w-wide items-center justify-between px-4 md:px-6 xl:px-8">
          <Link href="/" className="text-body font-semibold tracking-tight text-text-primary" onClick={() => setActiveMenu(null)}>
            ParcelPilot
          </Link>

          <React.Suspense fallback={<CategoryLinks path={null} activeMenu={activeMenu} setActiveMenu={setActiveMenu} intentOpen={intentOpen} />}>
            <CurrentPath>
              {(path) => <CategoryLinks path={path} activeMenu={activeMenu} setActiveMenu={setActiveMenu} intentOpen={intentOpen} />}
            </CurrentPath>
          </React.Suspense>

          <div className="flex items-center">
            <button type="button" className={iconButton} aria-label="Search" onClick={() => setSearchOpen(true)}>
              <SearchIcon strokeWidth={1.5} aria-hidden="true" />
            </button>
            <Link href="/account" className={iconButton} aria-label={session.status === "authenticated" ? `Account (${session.user?.email})` : "Sign in"}>
              <UserIcon strokeWidth={1.5} aria-hidden="true" />
            </Link>
            <button type="button" className={iconButton} onClick={openCart} aria-label={`Cart, ${itemCount} ${itemCount === 1 ? "item" : "items"}`}>
              <ShoppingBagIcon strokeWidth={1.5} aria-hidden="true" />
              {itemCount > 0 ? (
                <span
                  key={addPulse}
                  className="tabular absolute top-2 right-1.5 flex h-4 min-w-4 animate-badge-pop items-center justify-center rounded-pill bg-text-primary px-1 text-badge font-semibold text-text-inverse"
                  aria-hidden="true"
                >
                  {itemCount}
                </span>
              ) : null}
            </button>
            <span className="sr-only" aria-live="polite">
              {itemCount > 0 ? `Cart, ${itemCount} ${itemCount === 1 ? "item" : "items"}` : ""}
            </span>
            <button type="button" className={cn(iconButton, "lg:hidden")} aria-label="Open menu" onClick={() => setMobileOpen(true)}>
              <MenuIcon strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </nav>

        {/* Mega-menu panel (desktop) */}
        <div
          id="mega-menu"
          hidden={!activeMenu}
          className="absolute inset-x-0 top-12 hidden border-t border-border-subtle/60 bg-bg-nav-open shadow-popover backdrop-blur-[20px] duration-300 ease-standard data-open:animate-in data-open:slide-in-from-top-2 data-open:fade-in-0 lg:block"
          data-open={activeMenu ? "" : undefined}
        >
          {active ? (
            <div className="mx-auto grid max-w-wide grid-cols-[1fr_1fr_320px] gap-12 px-8 pt-10 pb-12">
              <div>
                <p className="font-mono text-micro text-text-muted uppercase">Shop {active.name}</p>
                <ul className="mt-4 flex flex-col gap-3">
                  {activeProducts.map((product) => (
                    <li key={product.sku}>
                      <Link href={`/products/${product.slug}`} className="text-h3 text-text-primary hover:text-accent-cta">
                        {product.name}
                      </Link>
                    </li>
                  ))}
                  <li>
                    <Link href={`/shop/${active.slug}`} className="text-body text-accent-cta hover:text-accent-link-hover hover:underline">
                      All {active.name} ›
                    </Link>
                  </li>
                </ul>
              </div>
              <div>
                <p className="font-mono text-micro text-text-muted uppercase">Quick links</p>
                <ul className="mt-4 flex flex-col gap-2">
                  {QUICK_LINKS.map((link) => (
                    <li key={link.label}>
                      <Link href={link.href} className="text-body-sm text-text-secondary hover:text-text-primary">
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
              <Link href={`/products/${featured.slug}`} className="group/feat flex flex-col gap-3 rounded-lg">
                <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-bg-secondary">
                  <Image src={featured.images.primary} alt={featured.images.alt} fill unoptimized sizes="320px" className="object-contain p-6 transition-transform duration-300 ease-standard group-hover/feat:scale-[1.02]" />
                </div>
                <div>
                  <p className="text-body-sm font-semibold">{featured.name}</p>
                  {featuredPrice !== undefined ? <p className="tabular text-body-sm text-text-muted">{formatPrice(featuredPrice)}</p> : null}
                </div>
              </Link>
            </div>
          ) : null}
        </div>
      </header>

      {/* scrim behind the mega-menu */}
      <div
        aria-hidden="true"
        onClick={() => setActiveMenu(null)}
        className={cn(
          "fixed inset-0 top-12 z-40 hidden bg-overlay-scrim backdrop-blur-[4px] transition-opacity duration-300 ease-standard lg:block",
          activeMenu ? "opacity-100" : "pointer-events-none opacity-0"
        )}
      />

      {/* Mobile menu */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="top" showCloseButton={false} className="h-dvh backdrop-blur-[20px]">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Browse ParcelPilot categories</SheetDescription>
          <div className="flex h-12 items-center justify-between px-4">
            <span className="text-body font-semibold">ParcelPilot</span>
            <button type="button" className={iconButton} aria-label="Close menu" onClick={() => setMobileOpen(false)}>
              <XIcon strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <ul className="flex flex-col gap-4 px-8 pt-6">
            {CATEGORIES.map((category) => (
              <li key={category.slug}>
                <Link href={`/shop/${category.slug}`} className="text-h3 text-text-primary" onClick={() => setMobileOpen(false)}>
                  {category.name}
                </Link>
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>

      <SearchPanel open={searchOpen} onOpenChange={setSearchOpen} />
    </>
  )
}

/** Reads the current path inside its own Suspense boundary (required on dynamic routes). */
function CurrentPath({ children }: { children: (path: string | null) => React.ReactNode }) {
  return <>{children(usePathname())}</>
}

function RouteChangeListener({ onChange }: { onChange: () => void }) {
  const pathname = usePathname()
  const previous = React.useRef(pathname)
  React.useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    onChange()
  }, [pathname, onChange])
  return null
}

/** Desktop category links; `path` highlights the current category (null while unknown). */
function CategoryLinks({
  path,
  activeMenu,
  setActiveMenu,
  intentOpen,
}: {
  path: string | null
  activeMenu: CategorySlug | null
  setActiveMenu: (slug: CategorySlug | null) => void
  intentOpen: (slug: CategorySlug) => void
}) {
  return (
    <ul className="hidden items-center gap-8 lg:flex">
              {CATEGORIES.map((category) => {
                const current = path === `/shop/${category.slug}`
                return (
                  <li key={category.slug} onMouseEnter={() => intentOpen(category.slug)}>
                    <Link
                      id={`nav-trigger-${category.slug}`}
                      href={`/shop/${category.slug}`}
                      aria-expanded={activeMenu === category.slug}
                      aria-controls="mega-menu"
                      onFocus={() => setActiveMenu(null)}
                      onKeyDown={(event) => {
                        if (event.key === "ArrowDown") {
                          event.preventDefault()
                          setActiveMenu(category.slug)
                          window.setTimeout(() => document.querySelector<HTMLAnchorElement>("#mega-menu a")?.focus(), 0)
                        }
                      }}
                      className={cn(
                        "text-nav transition-colors duration-200 ease-standard hover:text-text-primary",
                        current ? "font-medium text-text-primary" : "text-text-secondary"
                      )}
                    >
                      {category.name}
                    </Link>
                  </li>
                )
              })}
            </ul>
  )
}
