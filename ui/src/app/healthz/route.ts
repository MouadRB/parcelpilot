import { connection } from "next/server"

/** Liveness/readiness probe for Kubernetes: the Next.js server answers.
 *  `version` is the image build (APP_VERSION, the CI tag) and `uptimeSeconds` the age of this container:
 *  together they show which release serves the traffic and when its pods started. */
export async function GET() {
  await connection() // evaluated per request, so the values come from the running container, not the build
  return Response.json({
    status: "UP",
    service: "storefront",
    version: process.env.APP_VERSION ?? "dev",
    uptimeSeconds: Math.round(process.uptime()),
  })
}
