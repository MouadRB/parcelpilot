"use client"

import * as React from "react"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { cn } from "@/lib/utils"

type FieldProps = Omit<React.ComponentProps<"input">, "placeholder"> & {
  label: string
  error?: string
  valid?: boolean
}

/**
 * DESIGN.md §5.6 — 56px floating-label input, radius-md, border-subtle.
 * States: hover border-strong · focus accent border + global ring · error red border/bg/label + message ·
 * valid optional check · disabled bg-secondary.
 */
export function FloatingField({ label, error, valid, id, className, disabled, ...props }: FieldProps) {
  const generatedId = React.useId()
  const inputId = id ?? generatedId
  const errorId = `${inputId}-error`

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div className="relative">
        <input
          id={inputId}
          placeholder=" "
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn(
            "peer h-14 w-full rounded-md border bg-bg-primary px-4 pt-[18px] pb-2 text-body text-text-primary transition-colors duration-200 ease-standard",
            "border-border-subtle hover:border-border-strong focus-visible:border-accent-cta",
            "disabled:cursor-not-allowed disabled:border-border-subtle disabled:bg-bg-secondary disabled:text-text-disabled",
            error && "border-status-error bg-status-error-bg hover:border-status-error focus-visible:border-status-error",
            valid && !error && "pr-11"
          )}
          {...props}
        />
        <label
          htmlFor={inputId}
          className={cn(
            "pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-body text-text-muted transition-all duration-200 ease-standard",
            "peer-focus-visible:top-2 peer-focus-visible:translate-y-0 peer-focus-visible:text-caption peer-focus-visible:text-accent-cta",
            "peer-[:not(:placeholder-shown)]:top-2 peer-[:not(:placeholder-shown)]:translate-y-0 peer-[:not(:placeholder-shown)]:text-caption",
            error && "text-status-error peer-focus-visible:text-status-error"
          )}
        >
          {label}
        </label>
        {valid && !error ? (
          <CircleCheckIcon className="absolute top-1/2 right-4 size-5 -translate-y-1/2 text-status-success" aria-hidden="true" />
        ) : null}
      </div>
      {error ? (
        <p id={errorId} className="flex items-center gap-1 text-caption text-status-error">
          <CircleAlertIcon className="size-3.5" aria-hidden="true" />
          {error}
        </p>
      ) : null}
    </div>
  )
}
