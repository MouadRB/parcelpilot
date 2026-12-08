import { connection } from "next/server"

/** Liveness/readiness probe for Kubernetes: the Next.js server answers.
 *  `version` is the image build (APP_VERSION, the CI tag): it shows which release serves the traffic. */
export async function GET() {
  await connection() // evaluated per request, so the version comes from the running container, not the build
  return Response.json({ status: "UP", service: "storefront", version: process.env.APP_VERSION ?? "dev" })
}
