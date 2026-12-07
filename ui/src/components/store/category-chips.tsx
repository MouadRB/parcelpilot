import Link from "next/link"
import { CATEGORIES } from "@/lib/catalog"

export function CategoryChips({ current }: { current?: string }) {
  const chip = "rounded-pill border px-4 py-2 text-body-sm transition-colors duration-200 ease-standard"
  return (
    <nav aria-label="Categories" className="mt-8 flex flex-wrap gap-3">
      <Link href="/shop" aria-current={!current ? "page" : undefined} className={`${chip} ${!current ? "border-text-primary text-text-primary" : "border-border-subtle text-text-secondary hover:border-text-primary"}`}>
        All
      </Link>
      {CATEGORIES.map((category) => (
        <Link
          key={category.slug}
          href={`/shop/${category.slug}`}
          aria-current={current === category.slug ? "page" : undefined}
          className={`${chip} ${current === category.slug ? "border-text-primary text-text-primary" : "border-border-subtle text-text-secondary hover:border-text-primary"}`}
        >
          {category.name}
        </Link>
      ))}
    </nav>
  )
}
