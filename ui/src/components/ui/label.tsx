"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Label as LabelPrimitive } from "radix-ui"

function Label({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn("flex items-center gap-3 text-body-sm text-text-primary select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-[0.42]", className)}
      {...props}
    />
  )
}

export { Label }
