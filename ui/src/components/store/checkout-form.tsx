"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CircleAlertIcon, CreditCardIcon, FlaskConicalIcon, WalletIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { AuthPanel } from "@/components/store/auth-forms"
import { FloatingField } from "@/components/store/floating-field"
import { useCart } from "@/components/store/cart-provider"
import { useCatalog } from "@/components/store/catalog-provider"
import { useSession, type Address } from "@/components/store/session-provider"
import { apiFetch, ApiError } from "@/lib/api-client"
import { formatPrice } from "@/lib/catalog"
import type { Order } from "@/lib/orders"
import { cn } from "@/lib/utils"

/**
 * Payment methods. Card details never reach ParcelPilot: the payment gateway works with tokens
 * (like Stripe test tokens). The "declined" test card exists to demonstrate the failure path and
 * is only offered when NEXT_PUBLIC_SHOW_TEST_PAYMENTS=true.
 */
const PAYMENT_OPTIONS = [
  { value: "card", type: "card", token: "tok_visa", label: "Credit or debit card", hint: "Visa ending in 4242", icon: CreditCardIcon },
  { value: "paypal", type: "paypal", token: "tok_paypal", label: "PayPal", hint: "Linked PayPal account", icon: WalletIcon },
  ...(process.env.NEXT_PUBLIC_SHOW_TEST_PAYMENTS === "true"
    ? [{ value: "declined", type: "card", token: "tok_chargeDeclined", label: "Test card — always declined", hint: "Card ending in 0002 (demo)", icon: FlaskConicalIcon }]
    : []),
] as const

/** Mirrors the backend addressSchema (street ≤200, city ≤100, postal code ≤20, country 2–100). */
function validate(address: Address): Partial<Record<keyof Address, string>> {
  const errors: Partial<Record<keyof Address, string>> = {}
  if (!address.street.trim()) errors.street = "Enter your street address"
  if (!address.city.trim()) errors.city = "Enter your city"
  if (!address.postalCode.trim() || address.postalCode.trim().length > 20) errors.postalCode = "Enter a valid postal code"
  if (address.country.trim().length < 2) errors.country = "Enter your country"
  return errors
}

/** Turns order API errors into shopper-facing copy. */
function orderErrorMessage(error: ApiError): string {
  switch (error.code) {
    case "PAYMENT_DECLINED":
    case "CARD_DECLINED":
    case "INSUFFICIENT_FUNDS":
    case "EXPIRED_CARD":
      return "Your payment was declined. Try another payment method."
    case "INSUFFICIENT_STOCK": {
      const items = (error.details as { items?: Array<{ name: string; available: number }> } | undefined)?.items ?? []
      const detail = items.map((item) => `${item.name} (${item.available} left)`).join(", ")
      return detail ? `Some items just sold out: ${detail}. Update your cart and try again.` : "Some items just sold out. Update your cart and try again."
    }
    case "PRODUCT_NOT_FOUND":
      return "An item in your cart is no longer available. Remove it and try again."
    case "PAYMENT_RATE_LIMITED":
    case "RATE_LIMIT_EXCEEDED":
      return "Too many orders in a short time. Please wait a minute and try again."
    case "INVENTORY_UNAVAILABLE":
    case "CUSTOMER_SERVICE_UNAVAILABLE":
      return "We're having trouble placing orders right now. Nothing was charged — please try again shortly."
    default:
      return error.message || "We couldn't place your order. Please try again."
  }
}

export function CheckoutForm() {
  const session = useSession()
  const catalog = useCatalog()
  const { lines, resolved, subtotal } = useCart()

  if (session.status === "loading" || (lines.length > 0 && catalog.status === "loading")) return <CheckoutSkeleton />

  if (lines.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        <h1 className="text-h2">Your cart is empty</h1>
        <p className="text-body text-text-muted">Add a few desk essentials, then come back to check out.</p>
        <Button asChild size="md">
          <Link href="/shop">Shop best sellers</Link>
        </Button>
      </div>
    )
  }

  const summary = <OrderSummary resolved={resolved} subtotal={subtotal} />

  if (session.status === "guest") {
    return (
      <div className="grid gap-12 lg:grid-cols-[minmax(0,480px)_360px] lg:justify-between">
        <div className="flex flex-col gap-8">
          <div>
            <h1 className="text-h1">Checkout</h1>
            <p className="mt-2 text-body text-text-muted">Sign in or create an account to place your order. Your cart comes with you.</p>
          </div>
          <AuthPanel />
        </div>
        <SummaryAside>{summary}</SummaryAside>
      </div>
    )
  }

  if (!session.user?.customerId) {
    return (
      <div className="flex flex-col items-center gap-4 py-24 text-center">
        <h1 className="text-h2">Staff accounts can&apos;t check out</h1>
        <p className="text-body text-text-muted">Sign in with a customer account to place an order.</p>
        <Button variant="secondary" size="md" onClick={() => void session.signOut()}>
          Sign Out
        </Button>
      </div>
    )
  }

  return <CustomerCheckout summary={summary} />
}

function CustomerCheckout({ summary }: { summary: React.ReactNode }) {
  const router = useRouter()
  const { user, customer } = useSession()
  const { lines, resolved, subtotal, clear } = useCart()
  const [address, setAddress] = React.useState<Address>(customer?.address ?? { street: "", city: "", postalCode: "", country: "" })
  const [touched, setTouched] = React.useState<Partial<Record<keyof Address, boolean>>>({})
  const [payment, setPayment] = React.useState<string>("card")
  const [submitting, setSubmitting] = React.useState(false)
  const [orderError, setOrderError] = React.useState<string | null>(null)

  const errors = validate(address)
  const unavailable = resolved.filter(({ line, product }) => product.stock < line.quantity)
  const missing = lines.length - resolved.length
  const canSubmit = Object.keys(errors).length === 0 && unavailable.length === 0 && missing === 0

  const field = (name: keyof Address) => ({
    name,
    value: address[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAddress((current) => ({ ...current, [name]: event.target.value })),
    onBlur: () => setTouched((current) => ({ ...current, [name]: true })),
    error: touched[name] ? errors[name] : undefined,
    valid: Boolean(touched[name] && !errors[name] && address[name]),
  })

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setTouched({ street: true, city: true, postalCode: true, country: true })
    if (!canSubmit) return
    const option = PAYMENT_OPTIONS.find((item) => item.value === payment) ?? PAYMENT_OPTIONS[0]
    setSubmitting(true)
    setOrderError(null)
    try {
      const order = await apiFetch<Order>("/api/orders", {
        method: "POST",
        body: {
          items: lines.map((line) => ({ productId: line.productId, quantity: line.quantity })),
          shippingAddress: { street: address.street.trim(), city: address.city.trim(), postalCode: address.postalCode.trim(), country: address.country.trim() },
          paymentMethod: { type: option.type, token: option.token },
        },
      })
      await clear()
      router.push(`/account/orders/${order.id}?placed=1`)
    } catch (error) {
      setOrderError(error instanceof ApiError ? orderErrorMessage(error) : "We couldn't place your order. Please try again.")
      setSubmitting(false)
    }
  }

  return (
    <div className="grid gap-12 lg:grid-cols-[minmax(0,692px)_360px] lg:justify-between">
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-10">
        <h1 className="text-h1">Checkout</h1>

        <div className="rounded-lg bg-bg-secondary px-6 lg:hidden">
          <Accordion type="single" collapsible>
            <AccordionItem value="summary">
              <AccordionTrigger>
                <span className="flex flex-1 justify-between pr-2">
                  <span>Order summary</span>
                  <span className="tabular text-price">{formatPrice(subtotal)}</span>
                </span>
              </AccordionTrigger>
              <AccordionContent>{summary}</AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-h4">Contact</legend>
          <p className="text-body text-text-secondary">
            {customer ? `${customer.firstName} ${customer.lastName} · ` : ""}
            {user?.email}
          </p>
          <p className="text-caption text-text-muted">We&apos;ll send order updates to this address.</p>
        </fieldset>

        <fieldset className="flex flex-col gap-6">
          <legend className="mb-6 text-h4">Shipping address</legend>
          <FloatingField label="Street address" autoComplete="street-address" {...field("street")} />
          <div className="grid gap-6 sm:grid-cols-3">
            <FloatingField label="City" autoComplete="address-level2" {...field("city")} />
            <FloatingField label="Postal code" autoComplete="postal-code" {...field("postalCode")} />
            <FloatingField label="Country" autoComplete="country-name" {...field("country")} />
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-6">
          <legend className="mb-6 text-h4">Payment</legend>
          <RadioGroup value={payment} onValueChange={setPayment} aria-label="Payment method">
            {PAYMENT_OPTIONS.map((option) => (
              <label
                key={option.value}
                className={cn(
                  "flex cursor-pointer items-center gap-4 rounded-md border bg-bg-primary p-4 transition-colors duration-200 ease-standard hover:border-border-strong",
                  payment === option.value ? "border-2 border-accent-cta p-[15px]" : "border-border-subtle"
                )}
              >
                <RadioGroupItem value={option.value} />
                <option.icon className="size-5 text-text-secondary" strokeWidth={1.5} aria-hidden="true" />
                <span className="flex flex-col">
                  <span className="text-body-sm font-medium">{option.label}</span>
                  <span className="font-mono text-caption text-text-muted">{option.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>

        {unavailable.length > 0 || missing > 0 ? (
          <p role="alert" className="flex items-start gap-2 rounded-md bg-status-error-bg px-4 py-3 text-body-sm text-status-error">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {missing > 0
              ? "An item in your cart is no longer available. Open your cart to remove it."
              : `Not enough stock for ${unavailable.map(({ product }) => `${product.name} (${product.stock} left)`).join(", ")}. Update your cart to continue.`}
          </p>
        ) : null}
        {orderError ? (
          <p role="alert" className="flex items-start gap-2 rounded-md bg-status-error-bg px-4 py-3 text-body-sm text-status-error">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {orderError}
          </p>
        ) : null}

        <Button type="submit" size="lg" className="w-full" disabled={!canSubmit && Object.keys(touched).length > 0} loading={submitting}>
          Place Order — <span className="tabular">{formatPrice(subtotal)}</span>
        </Button>
        <p className="-mt-6 text-center text-caption text-text-muted">Free shipping · Free returns within 14 days · Secure checkout</p>
      </form>

      <SummaryAside>{summary}</SummaryAside>
    </div>
  )
}

function SummaryAside({ children }: { children: React.ReactNode }) {
  return (
    <aside className="hidden h-fit rounded-lg bg-bg-secondary p-6 lg:sticky lg:top-20 lg:block" aria-label="Order summary">
      <h2 className="mb-4 text-h4">Order summary</h2>
      {children}
    </aside>
  )
}

function OrderSummary({ resolved, subtotal }: { resolved: ReturnType<typeof useCart>["resolved"]; subtotal: number }) {
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-4">
        {resolved.map(({ line, product }) => (
          <li key={line.productId} className="flex items-center gap-3">
            <span className="relative size-14 shrink-0">
              <span className="absolute inset-0 overflow-hidden rounded-sm bg-bg-primary">
                <Image src={product.images.primary} alt={product.images.alt} fill unoptimized sizes="56px" className="object-contain p-1" />
              </span>
              <span className="tabular absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-pill bg-text-muted px-1 text-badge text-text-inverse">
                {line.quantity}
              </span>
            </span>
            <span className="flex-1 text-body-sm">{product.name}</span>
            <span className="tabular text-body-sm">{formatPrice(product.price * line.quantity)}</span>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-[1fr_auto] gap-y-2 border-t border-border-subtle pt-4 text-body-sm">
        <dt className="text-text-secondary">Subtotal</dt>
        <dd className="tabular text-right">{formatPrice(subtotal)}</dd>
        <dt className="text-text-secondary">Shipping</dt>
        <dd className="text-right text-status-success">Free</dd>
        <dt className="pt-2 text-price">Total</dt>
        <dd className="tabular pt-2 text-right text-price">{formatPrice(subtotal)}</dd>
      </dl>
    </div>
  )
}

function CheckoutSkeleton() {
  return (
    <div className="grid gap-12 lg:grid-cols-[minmax(0,692px)_360px] lg:justify-between" aria-busy="true">
      <div className="flex flex-col gap-6">
        <Skeleton className="h-12 w-1/3" />
        <Skeleton className="h-14 w-full rounded-md" />
        <Skeleton className="h-14 w-full rounded-md" />
        <Skeleton className="h-14 w-full rounded-pill" />
      </div>
      <Skeleton className="hidden h-64 rounded-lg lg:block" />
    </div>
  )
}
