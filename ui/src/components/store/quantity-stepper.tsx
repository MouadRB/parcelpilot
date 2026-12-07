"use client"

import { MinusIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * DESIGN.md §5.4 quantity stepper — pill group [−] value [+], 36px high, border-subtle.
 * At 1 the minus becomes a trash icon; at the stock maximum "+" is disabled with "Max available".
 */
export function QuantityStepper({
  value,
  max,
  onChange,
  label,
  className,
}: {
  value: number
  max: number
  onChange: (value: number) => void
  label: string
  className?: string
}) {
  const atMax = value >= max
  const buttonClass =
    "flex size-9 items-center justify-center rounded-full text-text-primary transition-colors duration-200 ease-standard hover:bg-bg-secondary active:bg-bg-tertiary disabled:pointer-events-none disabled:opacity-[0.42] [&_svg]:size-4"
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div role="group" aria-label={`Quantity for ${label}`} className="inline-flex h-9 w-fit items-center rounded-pill border border-border-subtle">
        <button type="button" className={buttonClass} onClick={() => onChange(value - 1)} aria-label={value <= 1 ? `Remove ${label}` : `Decrease quantity of ${label}`}>
          {value <= 1 ? <Trash2Icon aria-hidden="true" /> : <MinusIcon aria-hidden="true" />}
        </button>
        <span className="tabular min-w-8 text-center text-body-sm" aria-live="polite">
          {value}
        </span>
        <button type="button" className={buttonClass} onClick={() => onChange(value + 1)} disabled={atMax} aria-label={`Increase quantity of ${label}`}>
          <PlusIcon aria-hidden="true" />
        </button>
      </div>
      {atMax ? <span className="text-caption text-text-muted">Max available</span> : null}
    </div>
  )
}
