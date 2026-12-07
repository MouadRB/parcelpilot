import { NextResponse, type NextRequest } from "next/server"
import { gatewayFetch } from "@/lib/server/gateway"
import { ACCESS_COOKIE, REFRESH_COOKIE, clearSessionCookies, forwardHeaders, refreshTokens, setSessionCookies, type TokenPair } from "@/lib/server/session"

/** GET /api/session → { user, customer } for the signed-in shopper, or { user: null }. */
export async function GET(request: NextRequest) {
  let accessToken = request.cookies.get(ACCESS_COOKIE)?.value
  let refreshed: TokenPair | null = null
  if (!accessToken) {
    refreshed = await refreshTokens(request)
    accessToken = refreshed?.accessToken
  }
  if (!accessToken) {
    const response = NextResponse.json({ user: null })
    if (request.cookies.get(REFRESH_COOKIE)) clearSessionCookies(response)
    return response
  }

  let me = await gatewayFetch("/auth/me", { headers: forwardHeaders(request, accessToken) })
  if (me.status === 401 && !refreshed) {
    refreshed = await refreshTokens(request)
    if (refreshed) me = await gatewayFetch("/auth/me", { headers: forwardHeaders(request, refreshed.accessToken) })
  }
  if (!me.ok) {
    const response = NextResponse.json({ user: null })
    clearSessionCookies(response)
    return response
  }
  const user = (await me.json()) as { customerId: string | null }
  let customer: unknown = null
  if (user.customerId) {
    const profile = await gatewayFetch("/api/customers/me", { headers: forwardHeaders(request, refreshed?.accessToken ?? accessToken) })
    if (profile.ok) customer = await profile.json()
  }
  const response = NextResponse.json({ user, customer })
  if (refreshed) setSessionCookies(response, request, refreshed)
  return response
}

/** DELETE /api/session → revokes the refresh token and clears the cookies. */
export async function DELETE(request: NextRequest) {
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value
  if (refreshToken) {
    await gatewayFetch("/auth/logout", {
      method: "POST",
      headers: { ...Object.fromEntries(forwardHeaders(request)), "content-type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => undefined)
  }
  const response = new NextResponse(null, { status: 204 })
  clearSessionCookies(response)
  return response
}
