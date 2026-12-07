"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { CheckIcon, CircleCheckIcon, ClockIcon, TruckIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useSession } from "@/components/store/session-provider"
import { AuthPanel } from "@/components/store/auth-forms"
import { apiFetch, ApiError } from "@/lib/api-client"
import { MERCHANDISING, formatPrice } from "@/lib/catalog"
import { SHIPMENT_STEPS, STATUS_PRESENTATION, TONE_CLASS, formatDate, formatDateTime, shortOrderId, type Order, type Shipment, type StatusChange } from "@/lib/orders"
import { cn } from "@/lib/utils"

const imageForSku = (sku: string | null) => MERCHANDISING.find((merch) => merch.sku === sku)?.images.primary ?? "/products/placeholder.svg"

export function OrderView({ id }: { id: string }) {
  const session = useSession()
  const placed = useSearchParams().get("placed") === "1"
  const [order, setOrder] = React.useState<Order | null>(null)
  const [history, setHistory] = React.useState<StatusChange[]>([])
  const [shipment, setShipment] = React.useState<Shipment | null>(null)
  const [state, setState] = React.useState<"loading" | "ready" | "missing" | "error">("loading")
  const [cancelling, setCancelling] = React.useState(false)
  const [version, setVersion] = React.useState(0)

  React.useEffect(() => {
    if (session.status !== "authenticated") return
    let cancelled = false
    Promise.all([
      apiFetch<Order>(`/api/orders/${id}`),
      apiFetch<{ history: StatusChange[] }>(`/api/orders/${id}/history`).catch(() => ({ history: [] })),
      apiFetch<Shipment>(`/api/shipments/order/${id}`).catch(() => null),
    ])
      .then(([loadedOrder, loadedHistory, loadedShipment]) => {
        if (cancelled) return
        setOrder(loadedOrder)
        setHistory(loadedHistory.history)
        setShipment(loadedShipment)
        setState("ready")
      })
      .catch((error: unknown) => {
        if (!cancelled) setState(error instanceof ApiError && (error.status === 404 || error.status === 400) ? "missing" : "error")
      })
    return () => {
      cancelled = true
    }
  }, [id, session.status, version])

  // the order moves on in the background (payment events, shipment): refresh while it is in flight
  React.useEffect(() => {
    if (!order || !["PENDING", "PENDING_PAYMENT", "PAID"].includes(order.status)) return
    const timer = window.setInterval(() => setVersion((v) => v + 1), 4000)
    return () => window.clearInterval(timer)
  }, [order])

  if (session.status === "loading") return <OrderSkeleton />
  if (session.status === "guest") {
    return (
      <div className="mx-auto flex max-w-[480px] flex-col gap-8 px-4 py-24">
        <h1 className="text-center text-h2">Sign in to see this order.</h1>
        <AuthPanel />
      </div>
    )
  }
  if (state === "loading") return <OrderSkeleton />
  if (state === "missing" || state === "error" || !order) {
    return (
      <div className="mx-auto flex max-w-text flex-col items-center gap-4 px-4 py-24 text-center">
        <h1 className="text-h2">{state === "missing" ? "We couldn't find that order." : "We couldn't load this order."}</h1>
        <Button asChild size="md" variant="secondary">
          <Link href="/account">Back to your orders</Link>
        </Button>
      </div>
    )
  }

  const status = STATUS_PRESENTATION[order.status]
  const cancellable = order.status === "PAID" || order.status === "PENDING_PAYMENT"
  const currentStep = shipment ? SHIPMENT_STEPS.findIndex((step) => step.status === shipment.status) : -1

  return (
    <div className="mx-auto max-w-content px-4 py-12 md:px-6 lg:py-16">
      {placed ? (
        <div className="mb-10 flex flex-col items-center gap-3 rounded-lg bg-bg-secondary px-6 py-10 text-center" role="status">
          <CircleCheckIcon className="size-12 text-status-success" strokeWidth={1.5} aria-hidden="true" />
          <h1 className="text-h2">You&apos;re all set.</h1>
          <p className="text-body text-text-secondary">
            {order.status === "PENDING_PAYMENT"
              ? "Your order is confirmed. Your payment will be processed shortly."
              : "We'll email you when it ships."}
          </p>
        </div>
      ) : null}

      <Link href="/account" className="text-caption text-text-muted hover:text-text-primary hover:underline">
        ‹ All orders
      </Link>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-micro text-text-muted uppercase">Order #{shortOrderId(order.id)}</p>
          <h2 className={cn("mt-2 text-h1", TONE_CLASS[status.tone])}>{status.label}</h2>
          <p className="mt-2 text-body-sm text-text-muted">Placed {formatDate(order.createdAt)}</p>
          {order.failureReason && order.status !== "CANCELLED" ? <p className="mt-2 text-body-sm text-status-error">{order.failureReason}</p> : null}
          {order.status === "CANCELLED" && order.refundStatus !== "NONE" ? (
            <p className="mt-2 text-body-sm text-text-muted">{order.refundStatus === "DONE" ? "Your payment has been refunded." : "Your refund is on its way."}</p>
          ) : null}
        </div>
        {cancellable ? (
          <Button
            variant="secondary"
            size="sm"
            loading={cancelling}
            onClick={async () => {
              setCancelling(true)
              try {
                await apiFetch(`/api/orders/${order.id}/cancel`, { method: "POST", body: { reason: "Cancelled by customer" } })
                toast.success("Order cancelled. Any payment will be refunded.")
                setVersion((v) => v + 1)
              } catch (error) {
                toast.error(error instanceof ApiError ? error.message : "We couldn't cancel this order.")
              } finally {
                setCancelling(false)
              }
            }}
          >
            Cancel Order
          </Button>
        ) : null}
      </div>

      {shipment && shipment.status !== "CANCELLED" ? (
        <section className="mt-10 rounded-lg bg-bg-secondary p-6" aria-labelledby="tracking-title">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="tracking-title" className="flex items-center gap-2 text-h4">
              <TruckIcon className="size-5" strokeWidth={1.5} aria-hidden="true" />
              {shipment.carrier} · <span className="font-mono text-body">{shipment.trackingNumber}</span>
            </h3>
            <p className="text-body-sm text-text-muted">Estimated delivery {formatDate(shipment.estimatedDelivery)}</p>
          </div>
          <ol className="mt-6 grid grid-cols-4 gap-2">
            {SHIPMENT_STEPS.map((step, index) => {
              const done = index <= currentStep
              return (
                <li key={step.status} className="flex flex-col gap-2">
                  <span className={cn("h-1 rounded-pill", done ? "bg-accent-cta" : "bg-bg-tertiary")} />
                  <span className={cn("text-caption", done ? "text-text-primary" : "text-text-muted")}>{step.label}</span>
                </li>
              )
            })}
          </ol>
        </section>
      ) : null}

      <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_320px]">
        <section aria-labelledby="items-title">
          <h3 id="items-title" className="text-h4">Items</h3>
          <ul className="mt-4 divide-y divide-border-subtle">
            {order.items.map((item) => (
              <li key={item.productId} className="flex items-center gap-4 py-4">
                <span className="relative size-[72px] shrink-0 overflow-hidden rounded-sm bg-bg-secondary">
                  <Image src={imageForSku(item.sku)} alt="" fill unoptimized sizes="72px" className="object-contain p-2" />
                </span>
                <div className="flex-1">
                  <p className="text-body-sm font-semibold">{item.productName ?? "Product"}</p>
                  <p className="font-mono text-caption text-text-muted">{item.sku} · Qty {item.quantity}</p>
                </div>
                <span className="tabular text-body-sm">{item.unitPrice !== null ? formatPrice(item.unitPrice * item.quantity) : "—"}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-4 grid grid-cols-[1fr_auto] gap-y-2 border-t border-border-subtle pt-4">
            <dt className="text-price">Total</dt>
            <dd className={cn("tabular text-right text-price", order.status === "CANCELLED" && "text-text-muted line-through")}>{formatPrice(order.totalAmount)}</dd>
          </dl>
        </section>

        <aside className="flex flex-col gap-8">
          <section aria-labelledby="ship-to-title">
            <h3 id="ship-to-title" className="text-h4">Shipping to</h3>
            <p className="mt-2 text-body-sm text-text-secondary">
              {order.shippingAddress.street}
              <br />
              {order.shippingAddress.postalCode} {order.shippingAddress.city}
              <br />
              {order.shippingAddress.country}
            </p>
          </section>
          {history.length > 0 ? (
            <section aria-labelledby="history-title">
              <h3 id="history-title" className="text-h4">Timeline</h3>
              <ol className="mt-4 flex flex-col gap-4">
                {[...history].reverse().map((change, index) => (
                  <li key={`${change.to}-${change.changedAt}`} className="flex gap-3">
                    {index === 0 ? (
                      <ClockIcon className="mt-0.5 size-4 shrink-0 text-accent-cta" aria-hidden="true" />
                    ) : (
                      <CheckIcon className="mt-0.5 size-4 shrink-0 text-text-muted" aria-hidden="true" />
                    )}
                    <div>
                      <p className="text-body-sm">{STATUS_PRESENTATION[change.to].label}</p>
                      <p className="text-caption text-text-muted">{formatDateTime(change.changedAt)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  )
}

function OrderSkeleton() {
  return (
    <div className="mx-auto flex max-w-content flex-col gap-4 px-4 py-16" aria-busy="true">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-12 w-1/2" />
      <Skeleton className="h-28 w-full rounded-lg" />
      <Skeleton className="h-40 w-full rounded-lg" />
    </div>
  )
}
