import Link from "next/link"
import { CATEGORIES } from "@/lib/catalog"

export function SiteFooter() {
  return (
    <footer className="mt-auto bg-bg-secondary">
      <div className="mx-auto max-w-wide px-4 py-12 md:px-6 xl:px-8">
        <p className="border-b border-border-subtle pb-4 text-caption text-text-muted">
          Free shipping on every order · Delivered in 3–5 business days · Free returns within 14 days
        </p>
        <div className="grid grid-cols-2 gap-8 py-8 md:grid-cols-4">
          <div>
            <p className="text-caption font-semibold text-text-primary">Shop</p>
            <ul className="mt-3 flex flex-col gap-2">
              {CATEGORIES.map((category) => (
                <li key={category.slug}>
                  <Link href={`/shop/${category.slug}`} className="text-caption text-text-muted hover:text-text-primary hover:underline">
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="text-caption font-semibold text-text-primary">Your account</p>
            <ul className="mt-3 flex flex-col gap-2">
              <li><Link href="/account" className="text-caption text-text-muted hover:text-text-primary hover:underline">Sign in</Link></li>
              <li><Link href="/account" className="text-caption text-text-muted hover:text-text-primary hover:underline">Order status</Link></li>
            </ul>
          </div>
          <div>
            <p className="text-caption font-semibold text-text-primary">Help</p>
            <ul className="mt-3 flex flex-col gap-2 text-caption text-text-muted">
              <li>Shipping in 3–5 business days</li>
              <li>14-day free returns</li>
              <li>Secure card payments</li>
            </ul>
          </div>
          <div>
            <p className="text-caption font-semibold text-text-primary">ParcelPilot</p>
            <p className="mt-3 text-caption text-text-muted">Everything your desk is missing.</p>
          </div>
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-border-subtle pt-4 text-caption text-text-muted">
          <p>© 2026 ParcelPilot. All rights reserved.</p>
          {/* the release that is running: the CI image tag (build number + commit), set when the image is built */}
          <p className="font-mono">version {process.env.APP_VERSION ?? "dev"}</p>
        </div>
      </div>
    </footer>
  )
}
