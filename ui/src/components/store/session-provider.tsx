"use client"

import * as React from "react"
import { apiFetch, ApiError } from "@/lib/api-client"

export interface SessionUser {
  id: string
  email: string
  role: "admin" | "staff" | "customer"
  customerId: string | null
}

export interface Address {
  street: string
  city: string
  postalCode: string
  country: string
}

export interface CustomerProfile {
  id: string
  firstName: string
  lastName: string
  email: string
  phone: string | null
  address: Address | null
}

export interface RegisterInput {
  email: string
  password: string
  firstName: string
  lastName: string
  phone?: string
  address?: Address
}

interface SessionState {
  status: "loading" | "guest" | "authenticated"
  user: SessionUser | null
  customer: CustomerProfile | null
  signIn: (email: string, password: string) => Promise<void>
  register: (input: RegisterInput) => Promise<void>
  signOut: () => Promise<void>
  reload: () => Promise<void>
}

const SessionContext = React.createContext<SessionState | null>(null)

/** Session lives in httpOnly cookies set by the storefront's /api/session routes. */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<{ status: SessionState["status"]; user: SessionUser | null; customer: CustomerProfile | null }>({
    status: "loading",
    user: null,
    customer: null,
  })

  const reload = React.useCallback(async () => {
    try {
      const session = await apiFetch<{ user: SessionUser | null; customer: CustomerProfile | null }>("/api/session")
      setState(session.user ? { status: "authenticated", user: session.user, customer: session.customer } : { status: "guest", user: null, customer: null })
    } catch {
      setState({ status: "guest", user: null, customer: null })
    }
  }, [])

  React.useEffect(() => {
    let cancelled = false
    apiFetch<{ user: SessionUser | null; customer: CustomerProfile | null }>("/api/session")
      .then((session) => {
        if (!cancelled) setState(session.user ? { status: "authenticated", user: session.user, customer: session.customer } : { status: "guest", user: null, customer: null })
      })
      .catch(() => {
        if (!cancelled) setState({ status: "guest", user: null, customer: null })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const signIn = React.useCallback(
    async (email: string, password: string) => {
      await apiFetch("/api/session/login", { method: "POST", body: { email, password } })
      await reload()
    },
    [reload]
  )

  const register = React.useCallback(
    async (input: RegisterInput) => {
      await apiFetch("/api/session/register", { method: "POST", body: input })
      await reload()
    },
    [reload]
  )

  const signOut = React.useCallback(async () => {
    await apiFetch("/api/session", { method: "DELETE" }).catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error
    })
    setState({ status: "guest", user: null, customer: null })
  }, [])

  const value = React.useMemo<SessionState>(() => ({ ...state, signIn, register, signOut, reload }), [state, signIn, register, signOut, reload])
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionState {
  const context = React.useContext(SessionContext)
  if (!context) throw new Error("useSession must be used inside <SessionProvider>")
  return context
}
