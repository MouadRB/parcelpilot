"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

/** Toasts: inverse surface (DESIGN.md §2 --bg-inverse "toasts"), popover shadow, radius-md. Light-only store. */
const Toaster = (props: ToasterProps) => (
  <Sonner
    theme="light"
    position="bottom-center"
    icons={{
      success: <CircleCheckIcon className="size-4" aria-hidden="true" />,
      error: <OctagonXIcon className="size-4" aria-hidden="true" />,
      loading: <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />,
    }}
    toastOptions={{
      classNames: {
        toast: "!rounded-md !border-0 !bg-bg-inverse !text-text-inverse !shadow-popover !font-sans !text-body-sm",
        description: "!text-text-inverse/80",
      },
    }}
    {...props}
  />
)

export { Toaster }
