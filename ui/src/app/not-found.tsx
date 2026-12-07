import Link from "next/link"
import { Button } from "@/components/ui/button"

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-text flex-col items-center gap-4 px-4 py-30 text-center">
      <p className="font-mono text-micro text-text-muted uppercase">Error 404</p>
      <h1 className="text-h1">This page took a wrong turn.</h1>
      <p className="text-body text-text-muted">The page you&apos;re looking for doesn&apos;t exist or has moved.</p>
      <Button asChild size="md">
        <Link href="/shop">Back to the shop</Link>
      </Button>
    </div>
  )
}
