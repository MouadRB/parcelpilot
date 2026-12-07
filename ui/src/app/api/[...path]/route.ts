import { NextResponse, type NextRequest } from "next/server"
import { gatewayFetch } from "@/lib/server/gateway"
import { ACCESS_COOKIE, forwardHeaders, refreshTokens, relay, setSessionCookies, type TokenPair } from "@/lib/server/session"

/**
 * Backend-for-frontend proxy: /api/<resource>/... → gateway /api/<resource>/...
 * Adds the access token from the httpOnly cookie; on 401 refreshes the session once and retries.
 * Only the resources the storefront needs are proxied (no admin APIs).
 */
const ALLOWED = new Set(["catalog", "carts", "orders", "customers", "shipments", "payments", "notifications"])

async function proxy(request: NextRequest, ctx: RouteContext<"/api/[...path]">) {
  const { path } = await ctx.params
  if (!ALLOWED.has(path[0] ?? "")) {
    return NextResponse.json({ error: { code: "ROUTE_NOT_FOUND", message: "No such API route" } }, { status: 404 })
  }
  const target = `/api/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text()
  const send = (token?: string) => gatewayFetch(target, { method: request.method, headers: forwardHeaders(request, token), body })

  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value
  let refreshed: TokenPair | null = null
  let upstream = await send(accessToken)
  if (upstream.status === 401 && path[0] !== "catalog") {
    refreshed = await refreshTokens(request)
    if (refreshed) upstream = await send(refreshed.accessToken)
  }
  const response = await relay(upstream)
  if (refreshed) setSessionCookies(response, request, refreshed)
  return response
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE }
