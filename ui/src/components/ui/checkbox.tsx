"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Checkbox as CheckboxPrimitive } from "radix-ui"
import { CheckIcon } from "lucide-react"

/** DESIGN.md §5.6 — 20px, radius 5px, 1.5px border-strong; checked = accent fill + white check. */
function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer flex size-5 shrink-0 items-center justify-center rounded-xs border-[1.5px] border-border-strong bg-bg-primary transition-colors duration-200 ease-standard hover:border-text-primary disabled:cursor-not-allowed disabled:opacity-[0.42] data-checked:border-accent-cta data-checked:bg-accent-cta data-checked:text-text-on-accent aria-invalid:border-status-error",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className="grid place-content-center [&>svg]:size-3.5">
        <CheckIcon strokeWidth={3} aria-hidden="true" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
