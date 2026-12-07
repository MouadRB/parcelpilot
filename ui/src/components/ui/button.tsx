import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"
import { Loader2Icon } from "lucide-react"

/**
 * DESIGN.md §5.3 — pill CTAs.
 * Sizes (measured): lg 18px 31px / 56px, md 12px 22px / 44px, sm 8px 16px / 32px.
 * Global focus ring comes from globals.css (:focus-visible).
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-pill border whitespace-nowrap font-normal select-none transition-[color,background-color,box-shadow,transform] duration-200 ease-standard disabled:pointer-events-none disabled:opacity-[0.42] aria-disabled:pointer-events-none aria-disabled:opacity-[0.42] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent-cta text-text-on-accent hover:bg-accent-hover active:scale-[0.98] active:bg-accent-active",
        secondary:
          "border-accent-cta bg-transparent text-accent-cta hover:bg-accent-tint active:bg-accent-tint-strong",
        "secondary-inverse":
          "border-text-inverse bg-transparent text-text-inverse hover:bg-text-inverse/10 active:bg-text-inverse/20",
        ghost:
          "border-transparent bg-transparent text-text-primary hover:bg-bg-secondary active:bg-bg-tertiary",
        link: "min-w-0 border-transparent bg-transparent px-0 text-accent-cta hover:text-accent-link-hover hover:underline underline-offset-4",
      },
      size: {
        lg: "min-w-[90px] px-[31px] py-[18px] text-button [&_svg]:size-5",
        md: "min-w-[90px] px-[22px] py-3 text-button [&_svg]:size-4",
        sm: "min-w-[70px] px-4 py-2 text-button-sm [&_svg]:size-4",
        icon: "size-11 min-w-0 rounded-full p-0 [&_svg]:size-[17px]",
        "icon-sm": "size-9 min-w-0 rounded-full p-0 [&_svg]:size-4",
      },
    },
    compoundVariants: [{ variant: "link", class: "min-w-0 px-0 py-0" }],
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Replaces the label with a spinner and sets aria-busy (DESIGN.md §5.3 loading). */
    loading?: boolean
  }

function Button({
  className,
  variant = "primary",
  size = "md",
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      aria-busy={loading || undefined}
      disabled={asChild ? undefined : disabled || loading}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {loading && !asChild ? (
        <>
          <Loader2Icon className="animate-spin" aria-hidden="true" />
          <span className="sr-only">Loading</span>
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
