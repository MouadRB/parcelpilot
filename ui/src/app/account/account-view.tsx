"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, PackageIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { AuthPanel } from "@/components/store/auth-forms"
import { useSession } from "@/components/store/session-provider"
import { apiFetch } from "@/lib/api-client"
import { formatPrice } from "@/lib/catalog"
import { STATUS_PRESENTATION, TONE_CLASS, formatDate, shortOrderId, type Order } from "@/lib/orders"
import { cn } from "@/lib/utils"

export function AccountView() {
  const session = useSession()

  if (session.status === "loading") {
    return (
      <div className="mx-auto flex max-w-content flex-col gap-4 px-4 py-24" aria-busy="true">
        <Skeleton className="h-12 w-1/2" />
        <Skeleton className="h-24 w-full rounded-lg" />
      </div>
    )
  }

  if (session.status === "guest") {
    return (
      <div className="mx-auto flex max-w-[480px] flex-col gap-8 px-4 py-24">
        <div className="text-center">
          <h1 className="text-h2">Your ParcelPilot account.</h1>
          <p className="mt-2 text-body text-text-muted">Track orders, save addresses and check out faster.</p>
        </div>
        <AuthPanel />
      </div>
    )
  }

  return <SignedIn />
}

function SignedIn() {
  const { user, customer, signOut } = useSession()
  const [orders, setOrders] = React.useState<Order[] | null>(null)
  const [error, setError] = React.useState(false)

  React.useEffect(() => {
    let cancelled = false
    apiFetch<{ data: Order[] }>("/api/orders?limit=50")
      .then((body) => !cancelled && setOrders(body.data))
      .catch(() => !cancelled && setError(true))
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="mx-auto max-w-content px-4 py-16 md:px-6 lg:py-20">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-micro text-text-muted uppercase">Account</p>
          <h1 className="mt-2 text-h1">{customer ? `Hi, ${customer.firstName}.` : "Your account."}</h1>
          <p className="mt-2 text-body text-text-muted">{user?.email}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void signOut()}>
          Sign Out
        </Button>
      </div>

      {customer?.address ? (
        <section className="mt-10 rounded-lg bg-bg-secondary p-6" aria-labelledby="address-title">
          <h2 id="address-title" className="text-h4">Default shipping address</h2>
          <p className="mt-2 text-body-sm text-text-secondary">
            {customer.address.street}, {customer.address.postalCode} {customer.address.city}, {customer.address.country}
          </p>
        </section>
      ) : null}

      <section className="mt-12" aria-labelledby="orders-title">
        <h2 id="orders-title" className="text-h2">Your orders.</h2>
        <div className="mt-6">
          {error ? (
            <p role="status" className="rounded-lg bg-bg-secondary px-6 py-10 text-center text-body text-text-muted">We couldn&apos;t load your orders. Please refresh in a moment.</p>
          ) : orders === null ? (
            <div className="flex flex-col gap-3" aria-hidden="true">
              {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-20 w-full rounded-lg" />)}
            </div>
          ) : orders.length === 0 ? (
            <div className="flex flex-col items-center gap-4 rounded-lg bg-bg-secondary px-6 py-16 text-center">
              <PackageIcon className="size-12 text-text-muted" strokeWidth={1.25} aria-hidden="true" />
              <p className="text-h4">No orders yet</p>
              <p className="text-body-sm text-text-muted">When you place an order, you&apos;ll track it here.</p>
              <Button asChild size="md">
                <Link href="/shop">Start shopping</Link>
              </Button>
            </div>
          ) : (
            <ul className="divide-y divide-border-subtle rounded-lg bg-bg-primary shadow-card">
              {orders.map((order) => {
                const status = STATUS_PRESENTATION[order.status]
                const count = order.items.reduce((sum, item) => sum + item.quantity, 0)
                return (
                  <li key={order.id}>
                    <Link href={`/account/orders/${order.id}`} className="flex items-center gap-4 px-6 py-5 transition-colors duration-200 hover:bg-bg-secondary">
                      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-6">
                        <span className="font-mono text-body-sm">#{shortOrderId(order.id)}</span>
                        <span className="text-body-sm text-text-muted">{formatDate(order.createdAt)}</span>
                        <span className="text-body-sm text-text-muted">{count} {count === 1 ? "item" : "items"}</span>
                        <span className={cn("text-body-sm font-medium", TONE_CLASS[status.tone])}>{status.label}</span>
                      </div>
                      <span className={cn("tabular text-price", order.status === "CANCELLED" && "text-text-muted line-through")}>{formatPrice(order.totalAmount)}</span>
                      <ChevronRightIcon className="size-4 text-text-muted" aria-hidden="true" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
