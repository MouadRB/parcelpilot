/** Liveness/readiness probe for Kubernetes: the Next.js server answers. */
export function GET() {
  return Response.json({ status: "UP", service: "storefront" })
}
