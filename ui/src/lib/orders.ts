/** Order API shapes (order-service) and their storefront presentation (DESIGN.md §2, §6). */
export type OrderStatus = "PENDING" | "PENDING_PAYMENT" | "PAID" | "SHIPPED" | "DELIVERED" | "CANCELLED" | "FAILED" | "PAYMENT_FAILED"

export interface OrderItem {
  productId: string
  productName: string | null
  sku: string | null
  unitPrice: number | null
  quantity: number
}

export interface Order {
  id: string
  customerId: string
  status: OrderStatus
  totalAmount: number
  currency: string
  shippingAddress: { street: string; city: string; postalCode: string; country: string }
  paymentId: string | null
  shipmentId: string | null
  trackingNumber: string | null
  failureCode: string | null
  failureReason: string | null
  refundStatus: "NONE" | "PENDING" | "DONE"
  createdAt: string
  updatedAt: string
  items: OrderItem[]
}

export interface Shipment {
  id: string
  status: "CREATED" | "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED"
  carrier: string
  trackingNumber: string
  estimatedDelivery: string
}

export interface StatusChange {
  from: OrderStatus | null
  to: OrderStatus
  reason: string | null
  changedAt: string
}

/** DESIGN.md §6 order status microcopy + §2 status colors. */
export const STATUS_PRESENTATION: Record<OrderStatus, { label: string; tone: "accent" | "success" | "muted" | "error" }> = {
  PENDING: { label: "Processing", tone: "muted" },
  PENDING_PAYMENT: { label: "Payment pending", tone: "muted" },
  PAID: { label: "Payment received", tone: "accent" },
  SHIPPED: { label: "On its way", tone: "accent" },
  DELIVERED: { label: "Delivered", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "muted" },
  FAILED: { label: "Not completed", tone: "error" },
  PAYMENT_FAILED: { label: "Payment declined", tone: "error" },
}

export const TONE_CLASS = {
  accent: "text-accent-cta",
  success: "text-status-success",
  muted: "text-text-muted",
  error: "text-status-error",
} as const

export const SHIPMENT_STEPS: Array<{ status: Shipment["status"]; label: string }> = [
  { status: "CREATED", label: "Preparing" },
  { status: "IN_TRANSIT", label: "In transit" },
  { status: "OUT_FOR_DELIVERY", label: "Out for delivery" },
  { status: "DELIVERED", label: "Delivered" },
]

export const shortOrderId = (id: string) => id.slice(0, 8).toUpperCase()

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })
const dateTimeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
export const formatDate = (value: string) => dateFormat.format(new Date(value))
export const formatDateTime = (value: string) => dateTimeFormat.format(new Date(value))
