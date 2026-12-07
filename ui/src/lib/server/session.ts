import "server-only"
import { NextResponse, type NextRequest } from "next/server"
import { gatewayFetch } from "@/lib/server/gateway"

/**
 * Session = the API's JWT pair, kept in httpOnly cookies so page scripts can never read them.
 *   pp_at: access token (15 min), sent to the gateway as `Authorization: Bearer`
 *   pp_rt: refresh token (7 days), rotated by /auth/refresh
 */
export const ACCESS_COOKIE = "pp_at"
export const REFRESH_COOKIE = "pp_rt"

export interface TokenPair {
  accessToken: string
  expiresIn: number
  refreshToken: string
  refreshExpiresIn: number
}

/** Secure cookies only when the shopper is on HTTPS (the Learner Lab load balancer is plain HTTP). */
function isHttps(request: NextRequest): boolean {
  return (request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "")) === "https"
}

export function setSessionCookies(response: NextResponse, request: NextRequest, tokens: TokenPair): void {
  const base = { httpOnly: true, sameSite: "lax" as const, secure: isHttps(request), path: "/" }
  response.cookies.set(ACCESS_COOKIE, tokens.accessToken, { ...base, maxAge: tokens.expiresIn })
  response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, { ...base, maxAge: tokens.refreshExpiresIn })
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.delete(ACCESS_COOKIE)
  response.cookies.delete(REFRESH_COOKIE)
}

/** Headers forwarded to the gateway: the real shopper IP (rate limits) and a correlation id. */
export function forwardHeaders(request: NextRequest, accessToken?: string): Headers {
  const headers = new Headers()
  const contentType = request.headers.get("content-type")
  if (contentType) headers.set("content-type", contentType)
  headers.set("accept", "application/json")
  const correlationId = request.headers.get("x-correlation-id")
  if (correlationId) headers.set("x-correlation-id", correlationId)
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")
  if (clientIp) headers.set("x-forwarded-for", clientIp)
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`)
  return headers
}

/** Exchanges the refresh cookie for a new token pair (rotation). Returns null when the session is over. */
export async function refreshTokens(request: NextRequest): Promise<TokenPair | null> {
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value
  if (!refreshToken) return null
  const response = await gatewayFetch("/auth/refresh", {
    method: "POST",
    headers: { "content-type": "application/json", ...Object.fromEntries(forwardHeaders(request)) },
    body: JSON.stringify({ refreshToken }),
  })
  if (!response.ok) return null
  return (await response.json()) as TokenPair
}

/** Copies an upstream JSON/empty response into a NextResponse, keeping status and correlation id. */
export async function relay(upstream: Response): Promise<NextResponse> {
  const body = upstream.status === 204 ? null : await upstream.text()
  const response = new NextResponse(body, { status: upstream.status })
  const contentType = upstream.headers.get("content-type")
  if (contentType) response.headers.set("content-type", contentType)
  const correlationId = upstream.headers.get("x-correlation-id")
  if (correlationId) response.headers.set("x-correlation-id", correlationId)
  const retryAfter = upstream.headers.get("retry-after")
  if (retryAfter) response.headers.set("retry-after", retryAfter)
  return response
}
