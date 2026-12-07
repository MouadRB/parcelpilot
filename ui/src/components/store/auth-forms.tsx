"use client"

import * as React from "react"
import { CircleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FloatingField } from "@/components/store/floating-field"
import { useSession } from "@/components/store/session-provider"
import { ApiError } from "@/lib/api-client"
import { cn } from "@/lib/utils"

function FormError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p role="alert" className="flex items-start gap-2 rounded-md bg-status-error-bg px-4 py-3 text-body-sm text-status-error">
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {message}
    </p>
  )
}

function messageFor(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback
  if (error.code === "INVALID_CREDENTIALS") return "That email and password don't match. Try again."
  if (error.code === "EMAIL_ALREADY_REGISTERED" || error.code === "EMAIL_ALREADY_USED") return "An account with this email already exists. Sign in instead."
  if (error.status === 429) return "Too many attempts. Please wait a few minutes and try again."
  if (error.code === "VALIDATION_ERROR" && Array.isArray(error.details)) {
    const first = (error.details as Array<{ path: string; message: string }>)[0]
    if (first?.path?.startsWith("password")) return "Use at least 8 characters with a letter and a digit."
    if (first) return `Check the ${first.path.replace("address.", "")} field.`
  }
  return error.message || fallback
}

export function SignInForm({ onSuccess }: { onSuccess?: () => void }) {
  const { signIn } = useSession()
  const [email, setEmail] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={async (event) => {
        event.preventDefault()
        setPending(true)
        setError(null)
        try {
          await signIn(email.trim(), password)
          onSuccess?.()
        } catch (caught) {
          setError(messageFor(caught, "We couldn't sign you in. Please try again."))
        } finally {
          setPending(false)
        }
      }}
    >
      <FormError message={error} />
      <FloatingField label="Email address" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
      <FloatingField label="Password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
      <Button type="submit" size="lg" className="w-full" disabled={!email || !password} loading={pending}>
        Sign In
      </Button>
    </form>
  )
}

export function RegisterForm({ onSuccess }: { onSuccess?: () => void }) {
  const { register } = useSession()
  const [values, setValues] = React.useState({ firstName: "", lastName: "", email: "", password: "", street: "", city: "", postalCode: "", country: "" })
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const bind = (name: keyof typeof values) => ({
    value: values[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValues((current) => ({ ...current, [name]: event.target.value })),
  })
  const hasAddress = Boolean(values.street || values.city || values.postalCode || values.country)
  const passwordHint = values.password && !(values.password.length >= 8 && /[A-Za-z]/.test(values.password) && /[0-9]/.test(values.password))

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={async (event) => {
        event.preventDefault()
        setPending(true)
        setError(null)
        try {
          await register({
            email: values.email.trim(),
            password: values.password,
            firstName: values.firstName.trim(),
            lastName: values.lastName.trim(),
            ...(hasAddress
              ? { address: { street: values.street.trim(), city: values.city.trim(), postalCode: values.postalCode.trim(), country: values.country.trim() } }
              : {}),
          })
          onSuccess?.()
        } catch (caught) {
          setError(messageFor(caught, "We couldn't create your account. Please try again."))
        } finally {
          setPending(false)
        }
      }}
    >
      <FormError message={error} />
      <div className="grid gap-6 sm:grid-cols-2">
        <FloatingField label="First name" autoComplete="given-name" required {...bind("firstName")} />
        <FloatingField label="Last name" autoComplete="family-name" required {...bind("lastName")} />
      </div>
      <FloatingField label="Email address" type="email" autoComplete="email" required {...bind("email")} />
      <FloatingField
        label="Password"
        type="password"
        autoComplete="new-password"
        required
        error={passwordHint ? "Use at least 8 characters with a letter and a digit" : undefined}
        {...bind("password")}
      />
      <fieldset className="flex flex-col gap-6">
        <legend className="mb-4 text-body-sm text-text-muted">Shipping address (optional — you can add it at checkout)</legend>
        <FloatingField label="Street address" autoComplete="street-address" {...bind("street")} />
        <div className="grid gap-6 sm:grid-cols-3">
          <FloatingField label="City" autoComplete="address-level2" {...bind("city")} />
          <FloatingField label="Postal code" autoComplete="postal-code" {...bind("postalCode")} />
          <FloatingField label="Country" autoComplete="country-name" {...bind("country")} />
        </div>
      </fieldset>
      <Button type="submit" size="lg" className="w-full" loading={pending} disabled={!values.firstName || !values.lastName || !values.email || !values.password || Boolean(passwordHint)}>
        Create Account
      </Button>
    </form>
  )
}

/** Sign in / Create account switcher (pill segmented control). */
export function AuthPanel({ onSuccess }: { onSuccess?: () => void }) {
  const [mode, setMode] = React.useState<"sign-in" | "register">("sign-in")
  const tab = (value: typeof mode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      onClick={() => setMode(value)}
      className={cn(
        "flex-1 rounded-pill px-4 py-2 text-body-sm transition-colors duration-200 ease-standard",
        mode === value ? "bg-bg-primary text-text-primary shadow-card" : "text-text-secondary hover:text-text-primary"
      )}
    >
      {label}
    </button>
  )
  return (
    <div className="flex flex-col gap-8">
      <div role="tablist" aria-label="Account" className="flex gap-1 rounded-pill bg-bg-secondary p-1">
        {tab("sign-in", "Sign in")}
        {tab("register", "Create account")}
      </div>
      {mode === "sign-in" ? <SignInForm onSuccess={onSuccess} /> : <RegisterForm onSuccess={onSuccess} />}
    </div>
  )
}
