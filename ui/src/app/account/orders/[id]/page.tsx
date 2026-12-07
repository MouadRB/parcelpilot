import type { Metadata } from "next"
import { Suspense } from "react"
import { OrderView } from "./order-view"

export const metadata: Metadata = { title: "Order" }

/** Order ids are only known at request time: params are read inside the Suspense boundary. */
export default function OrderPage({ params }: PageProps<"/account/orders/[id]">) {
  return (
    <Suspense>
      <OrderLoader params={params} />
    </Suspense>
  )
}

async function OrderLoader({ params }: { params: PageProps<"/account/orders/[id]">["params"] }) {
  const { id } = await params
  return <OrderView id={id} />
}
