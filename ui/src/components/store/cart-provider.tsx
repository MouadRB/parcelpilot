"use client"

import * as React from "react"
import { toast } from "sonner"
import { apiFetch } from "@/lib/api-client"
import type { Product } from "@/lib/catalog"
import { useCatalog } from "@/components/store/catalog-provider"
import { useSession } from "@/components/store/session-provider"

/**
 * Cart.
 *  - Guests: kept in localStorage (this browser only).
 *  - Signed-in customers: stored by the cart-service in Amazon DynamoDB, so the cart follows the
 *    account across devices. On sign-in, the guest cart is merged into the account cart.
 * Lines hold product ids and quantities only; prices always come from the live catalog.
 */
export interface CartLine {
  productId: string
  quantity: number
}

interface ServerCart {
  items: CartLine[]
}

interface CartState {
  lines: CartLine[]
  /** lines whose product is in the live catalog (others are hidden until the catalog loads) */
  resolved: Array<{ line: CartLine; product: Product }>
  itemCount: number
  subtotal: number
  syncing: boolean
  isOpen: boolean
  addPulse: number
  open: () => void
  setOpen: (open: boolean) => void
  add: (product: Product, quantity?: number) => void
  setQuantity: (productId: string, quantity: number) => void
  remove: (productId: string) => void
  clear: () => Promise<void>
}

const CartContext = React.createContext<CartState | null>(null)
const STORAGE_KEY = "parcelpilot.cart.v2"
const EMPTY: CartLine[] = []
const isLine = (line: unknown): line is CartLine =>
  typeof (line as CartLine)?.productId === "string" && Number.isInteger((line as CartLine)?.quantity) && (line as CartLine).quantity > 0

/** Guest cart: tiny external store over localStorage (no hydration mismatch, tabs stay in sync). */
const guestStore = (() => {
  let cache: CartLine[] | null = null
  const listeners = new Set<() => void>()
  const read = (): CartLine[] => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]")
      return Array.isArray(parsed) ? parsed.filter(isLine) : EMPTY
    } catch {
      return EMPTY
    }
  }
  const emit = () => listeners.forEach((listener) => listener())
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      const onStorage = (event: StorageEvent) => {
        if (event.key === STORAGE_KEY) {
          cache = null
          emit()
        }
      }
      window.addEventListener("storage", onStorage)
      return () => {
        listeners.delete(listener)
        window.removeEventListener("storage", onStorage)
      }
    },
    getSnapshot: (): CartLine[] => (cache ??= read()),
    getServerSnapshot: (): CartLine[] => EMPTY,
    set(lines: CartLine[]) {
      cache = lines
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(lines))
      } catch {
        // storage unavailable (private mode): the cart still works for this visit
      }
      emit()
    },
  }
})()

function mergeLines(a: CartLine[], b: CartLine[]): CartLine[] {
  const merged = new Map<string, number>()
  for (const line of [...a, ...b]) merged.set(line.productId, Math.min((merged.get(line.productId) ?? 0) + line.quantity, 100))
  return [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity }))
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const session = useSession()
  const catalog = useCatalog()
  const guestLines = React.useSyncExternalStore(guestStore.subscribe, guestStore.getSnapshot, guestStore.getServerSnapshot)
  const [serverLines, setServerLines] = React.useState<CartLine[] | null>(null)
  const [syncing, setSyncing] = React.useState(false)
  const [isOpen, setOpen] = React.useState(false)
  const [addPulse, setAddPulse] = React.useState(0)
  const saveTimer = React.useRef<number | undefined>(undefined)

  const customerId = session.status === "authenticated" ? session.user?.customerId ?? null : null
  const serverMode = customerId !== null

  // Signed in as a customer: load the DynamoDB cart and merge the guest cart into it.
  React.useEffect(() => {
    if (!customerId) return
    let cancelled = false
    apiFetch<ServerCart>("/api/carts/me")
      .then(async (cart) => {
        const guest = guestStore.getSnapshot()
        let lines = cart.items
        if (guest.length > 0) {
          lines = mergeLines(cart.items, guest)
          await apiFetch<ServerCart>("/api/carts/me", { method: "PUT", body: { items: lines } })
          guestStore.set(EMPTY)
        }
        if (!cancelled) setServerLines(lines)
      })
      .catch(() => {
        if (!cancelled) {
          setServerLines(EMPTY)
          toast.error("We couldn't load your saved cart. Your changes will still be saved.")
        }
      })
    return () => {
      cancelled = true
      setServerLines(null)
    }
  }, [customerId])

  const lines = serverMode ? (serverLines ?? EMPTY) : guestLines

  /** Writes the new cart: localStorage for guests, debounced PUT to the cart-service for customers. */
  const commit = React.useCallback(
    (next: CartLine[]) => {
      if (!serverMode) {
        guestStore.set(next)
        return
      }
      setServerLines(next)
      window.clearTimeout(saveTimer.current)
      setSyncing(true)
      saveTimer.current = window.setTimeout(() => {
        apiFetch<ServerCart>("/api/carts/me", { method: "PUT", body: { items: next } })
          .catch(async () => {
            toast.error("Couldn't update your cart — try again")
            const cart = await apiFetch<ServerCart>("/api/carts/me").catch(() => null)
            if (cart) setServerLines(cart.items)
          })
          .finally(() => setSyncing(false))
      }, 400)
    },
    [serverMode]
  )

  const stockOf = React.useCallback((productId: string) => catalog.byId.get(productId)?.stock ?? 100, [catalog.byId])

  const add = React.useCallback(
    (product: Product, quantity = 1) => {
      const existing = lines.find((line) => line.productId === product.id)
      const nextQuantity = Math.min((existing?.quantity ?? 0) + quantity, product.stock)
      commit(
        existing
          ? lines.map((line) => (line.productId === product.id ? { ...line, quantity: nextQuantity } : line))
          : [...lines, { productId: product.id, quantity: Math.min(quantity, product.stock) }]
      )
      setAddPulse((pulse) => pulse + 1)
      toast.success(`Added to cart — ${product.name}`)
    },
    [lines, commit]
  )

  const setQuantity = React.useCallback(
    (productId: string, quantity: number) =>
      commit(
        quantity <= 0
          ? lines.filter((line) => line.productId !== productId)
          : lines.map((line) => (line.productId === productId ? { ...line, quantity: Math.min(quantity, stockOf(productId)) } : line))
      ),
    [lines, commit, stockOf]
  )

  const remove = React.useCallback((productId: string) => commit(lines.filter((line) => line.productId !== productId)), [lines, commit])

  const clear = React.useCallback(async () => {
    window.clearTimeout(saveTimer.current)
    if (serverMode) {
      setServerLines(EMPTY)
      await apiFetch("/api/carts/me", { method: "DELETE" }).catch(() => undefined)
    } else {
      guestStore.set(EMPTY)
    }
  }, [serverMode])

  const open = React.useCallback(() => setOpen(true), [])

  const value = React.useMemo<CartState>(() => {
    const resolved = lines.flatMap((line) => {
      const product = catalog.byId.get(line.productId)
      return product ? [{ line, product }] : []
    })
    const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0)
    const subtotal = Math.round(resolved.reduce((sum, { line, product }) => sum + product.price * line.quantity, 0) * 100) / 100
    return {
      lines,
      resolved,
      itemCount,
      subtotal,
      syncing,
      isOpen,
      addPulse,
      open,
      setOpen,
      add,
      setQuantity,
      remove,
      clear,
    }
  }, [lines, catalog.byId, syncing, isOpen, addPulse, open, add, setQuantity, remove, clear])

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}

export function useCart(): CartState {
  const context = React.useContext(CartContext)
  if (!context) throw new Error("useCart must be used inside <CartProvider>")
  return context
}
