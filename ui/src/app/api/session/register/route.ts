import { NextResponse, type NextRequest } from "next/server"
import { gatewayFetch } from "@/lib/server/gateway"
import { forwardHeaders, relay, setSessionCookies, type TokenPair } from "@/lib/server/session"

/** POST /api/session/register → creates the account (auth + customer profile) and signs in. */
export async function POST(request: NextRequest) {
  const upstream = await gatewayFetch("/auth/register", {
    method: "POST",
    headers: forwardHeaders(request),
    body: await request.text(),
  })
  if (!upstream.ok) return relay(upstream)
  const { user, ...tokens } = (await upstream.json()) as TokenPair & { user: unknown }
  const response = NextResponse.json({ user }, { status: 201 })
  setSessionCookies(response, request, tokens)
  return response
}
