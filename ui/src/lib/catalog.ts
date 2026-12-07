/**
 * Storefront catalog model.
 *
 * Two sources, merged by SKU:
 *  - **Live commerce data** from the ParcelPilot API (`GET /api/catalog/products`, served by the
 *    inventory-service): id, sku, name, description, price, stock, low-stock threshold.
 *  - **Merchandising** owned by the storefront (the backend has no such fields): slug, category,
 *    benefit line, images, highlights, "new"/"best seller" flags.
 * A product created by staff without merchandising still shows up (Accessories, generic image).
 */

export type CategorySlug = "laptops" | "phones" | "displays" | "audio" | "keyboards-mice" | "accessories"

export interface Category {
  slug: CategorySlug
  name: string
  tagline: string
}

export interface Merchandising {
  sku: string
  /** Display name used before live data loads (menus, search); the API name wins afterwards. */
  name: string
  slug: string
  category: CategorySlug
  benefit: string
  images: { primary: string; secondary?: string; alt: string }
  highlights: string[]
  isNew?: boolean
  bestSeller?: boolean
}

/** Shape returned by GET /api/catalog/products */
export interface CatalogItem {
  id: string
  sku: string
  name: string
  description: string | null
  price: number
  stock: number
  lowStockThreshold: number
}

export interface Product extends Merchandising {
  id: string
  name: string
  description: string
  price: number
  /** Only set when the backend exposes a real reduced price. Never invent discounts. */
  compareAtPrice?: number
  stock: number
  lowStockThreshold: number
}

export const CATEGORIES: Category[] = [
  { slug: "laptops", name: "Laptops", tagline: "Power that travels light." },
  { slug: "phones", name: "Phones", tagline: "Your desk, in your pocket." },
  { slug: "displays", name: "Displays", tagline: "More room for your best work." },
  { slug: "audio", name: "Audio", tagline: "Focus, on demand." },
  { slug: "keyboards-mice", name: "Keyboards & Mice", tagline: "The tools you touch all day." },
  { slug: "accessories", name: "Accessories", tagline: "Small things, big difference." },
]

export const CURRENCY = "USD"

/** Merchandising for the catalog SKUs (services/inventory-service/src/seed.ts). Display names come from the API. */
export const MERCHANDISING: Merchandising[] = [
  {
    sku: "LAPTOP-PRO-14",
    name: 'Laptop Pro 14"',
    slug: "laptop-pro-14",
    category: "laptops",
    benefit: "16GB RAM, 512GB SSD. Built to go all day.",
    bestSeller: true,
    images: { primary: "/products/laptop-pro-14.svg", secondary: "/products/laptop-pro-14-alt.svg", alt: 'Laptop Pro 14" in space gray, lid open' },
    highlights: ["14-inch display with slim bezels", "16GB unified memory", "512GB SSD storage", "All-day battery"],
  },
  {
    sku: "PHONE-X",
    name: "Smartphone X",
    slug: "smartphone-x",
    category: "phones",
    benefit: "6.1-inch display, 128GB. Your desk, in your pocket.",
    images: { primary: "/products/smartphone-x.svg", secondary: "/products/smartphone-x-alt.svg", alt: "Smartphone X, front and back" },
    highlights: ["6.1-inch edge-to-edge display", "128GB storage", "Dual camera system", "Fast wireless charging"],
  },
  {
    sku: "MONITOR-27-4K",
    name: '27" 4K Monitor',
    slug: "monitor-27-4k",
    category: "displays",
    benefit: "Sharp 4K IPS for code, color and calls.",
    bestSeller: true,
    isNew: true,
    images: { primary: "/products/monitor-27-4k.svg", secondary: "/products/monitor-27-4k-alt.svg", alt: '27" 4K Monitor on a height-adjustable stand' },
    highlights: ["27-inch 4K IPS panel", "99% sRGB color", "Height and tilt adjustable", "USB-C with power delivery"],
  },
  {
    sku: "HEADPHONES-NC",
    name: "Noise Cancelling Headphones",
    slug: "noise-cancelling-headphones",
    category: "audio",
    benefit: "Silence the open office. 30-hour battery.",
    bestSeller: true,
    images: {
      primary: "/products/noise-cancelling-headphones.svg",
      secondary: "/products/noise-cancelling-headphones-alt.svg",
      alt: "Noise Cancelling Headphones in midnight",
    },
    highlights: ["Active noise cancellation", "30-hour battery life", "Soft memory-foam cushions", "Multipoint Bluetooth"],
  },
  {
    sku: "KEYBOARD-MECH",
    name: "Mechanical Keyboard",
    slug: "mechanical-keyboard",
    category: "keyboards-mice",
    benefit: "Tactile switches, per-key RGB, built to last.",
    bestSeller: true,
    images: { primary: "/products/mechanical-keyboard.svg", secondary: "/products/mechanical-keyboard-alt.svg", alt: "Mechanical Keyboard with per-key lighting" },
    highlights: ["Tactile mechanical switches", "Per-key RGB lighting", "Aluminum top plate", "Detachable USB-C cable"],
  },
  {
    sku: "WEBCAM-HD",
    name: "HD Webcam",
    slug: "hd-webcam",
    category: "accessories",
    benefit: "1080p with a built-in mic. Look sharp on every call.",
    images: { primary: "/products/hd-webcam.svg", alt: "HD Webcam clipped to a display" },
    highlights: ["1080p at 30fps", "Built-in noise-reducing mic", "Privacy shutter", "Universal monitor clip"],
  },
  {
    sku: "USB-C-HUB",
    name: "USB-C Hub",
    slug: "usb-c-hub",
    category: "accessories",
    benefit: "Seven ports, one cable. Clear the clutter.",
    isNew: true,
    images: { primary: "/products/usb-c-hub.svg", alt: "7-in-1 USB-C Hub" },
    highlights: ["HDMI 4K output", "100W pass-through charging", "SD and microSD readers", "Two USB-A 3.0 ports"],
  },
  {
    sku: "MOUSE-WL",
    name: "Wireless Mouse",
    slug: "wireless-mouse",
    category: "keyboards-mice",
    benefit: "Ergonomic shape, silent clicks, months per charge.",
    images: { primary: "/products/wireless-mouse.svg", secondary: "/products/wireless-mouse-alt.svg", alt: "Ergonomic Wireless Mouse" },
    highlights: ["Ergonomic sculpted shape", "Silent clicks", "Up to 3 months per charge", "Works on glass"],
  },
]

const MERCH_BY_SKU = new Map(MERCHANDISING.map((merch) => [merch.sku, merch]))

export const slugForSku = (sku: string) => MERCH_BY_SKU.get(sku)?.slug ?? sku.toLowerCase().replace(/[^a-z0-9]+/g, "-")

/** Merges live API data with storefront merchandising. */
export function toProduct(item: CatalogItem): Product {
  const merch = MERCH_BY_SKU.get(item.sku)
  return {
    sku: item.sku,
    slug: slugForSku(item.sku),
    category: merch?.category ?? "accessories",
    benefit: merch?.benefit ?? item.description ?? "",
    images: merch?.images ?? { primary: "/products/placeholder.svg", alt: item.name },
    highlights: merch?.highlights ?? [],
    isNew: merch?.isNew,
    bestSeller: merch?.bestSeller,
    id: item.id,
    name: item.name,
    description: item.description ?? "",
    price: item.price,
    stock: item.stock,
    lowStockThreshold: item.lowStockThreshold,
  }
}

/** Stable storefront order: merchandised SKUs first (curated order), then anything new. */
export function sortProducts(products: Product[]): Product[] {
  const rank = (sku: string) => {
    const index = MERCHANDISING.findIndex((merch) => merch.sku === sku)
    return index === -1 ? Number.MAX_SAFE_INTEGER : index
  }
  return [...products].sort((a, b) => rank(a.sku) - rank(b.sku) || a.name.localeCompare(b.name))
}

export const getCategory = (slug: string) => CATEGORIES.find((category) => category.slug === slug)
export const merchandisingIn = (category: CategorySlug) => MERCHANDISING.filter((merch) => merch.category === category)

export const isSoldOut = (product: Pick<Product, "stock">) => product.stock === 0
export const isLowStock = (product: Pick<Product, "stock" | "lowStockThreshold">) =>
  product.stock > 0 && product.stock <= product.lowStockThreshold

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: CURRENCY })
export const formatPrice = (value: number) => usd.format(value)
