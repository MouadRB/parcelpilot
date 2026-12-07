import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/** DESIGN.md §5.2 badges — 12px mono micro-label, 4px 8px, radius-sm, white chip on the image stage. */
const badgeVariants = cva(
  "inline-flex items-center rounded-sm bg-bg-primary px-2 py-1 font-mono text-micro uppercase whitespace-nowrap",
  {
    variants: {
      variant: {
        sale: "text-badge-sale",
        new: "text-badge-sale",
        "sold-out": "text-text-muted",
      },
    },
    defaultVariants: { variant: "new" },
  }
)

function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge, badgeVariants }
