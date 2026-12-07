import { cn } from "@/lib/utils"

/** DESIGN.md §5.2 loading skeleton — bg-tertiary with a 1.5s pulse. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="skeleton" className={cn("animate-pulse rounded-sm bg-bg-tertiary [animation-duration:1.5s]", className)} {...props} />
}

export { Skeleton }
