import { hostname } from "node:os"
import { connection } from "next/server"

/** Liveness/readiness probe for Kubernetes: the Next.js server answers.
 *  `version` is the image build (APP_VERSION, the CI tag), `pod` the pod that answered (in Kubernetes the
 *  hostname is the pod name) and `uptimeSeconds` the age of its container: together they show which release
 *  serves the traffic, from which replicas, and when they started. */
export async function GET() {
  await connection() // evaluated per request, so the values come from the running container, not the build
  return Response.json({
    status: "UP",
    service: "storefront",
    version: process.env.APP_VERSION ?? "dev",
    pod: hostname(),
    uptimeSeconds: Math.round(process.uptime()),
  })
}
