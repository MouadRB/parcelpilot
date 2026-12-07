import "server-only"

/**
 * Server-side access to the ParcelPilot API gateway. The browser never talks to the gateway
 * directly: it calls the storefront's /api/* route handlers, which add the user's access token
 * from an httpOnly cookie (backend-for-frontend).
 */
export const GATEWAY_URL = (process.env.GATEWAY_URL ?? "http://localhost:8081").replace(/\/$/, "")

export function gatewayFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${GATEWAY_URL}${path}`, { ...init, cache: "no-store", signal: init.signal ?? AbortSignal.timeout(15_000) })
}
