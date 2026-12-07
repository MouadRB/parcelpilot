/**
 * Browser-side calls to the storefront's own /api/* routes (same origin; the session cookie
 * travels automatically). Errors keep the API's `{ error: { code, message, details } }` shape.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Some endpoints (order creation) return the persisted resource next to the error. */
    readonly payload?: unknown
  ) {
    super(message)
    this.name = "ApiError"
  }
}

export async function apiFetch<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      headers: options.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: "same-origin",
    })
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "We couldn't reach ParcelPilot. Check your connection and try again.")
  }
  const text = await response.text()
  const data = text ? safeJson(text) : undefined
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error
    throw new ApiError(response.status, error?.code ?? `HTTP_${response.status}`, error?.message ?? defaultMessage(response.status), error?.details, data)
  }
  return data as T
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function defaultMessage(status: number): string {
  if (status === 429) return "Too many requests — please wait a moment and try again."
  if (status >= 500) return "Something went wrong on our side. Please try again."
  return "That didn't work. Please check and try again."
}
