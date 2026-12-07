import type { Metadata } from "next"
import { CheckoutForm } from "@/components/store/checkout-form"

export const metadata: Metadata = { title: "Checkout" }

export default function CheckoutPage() {
  return (
    <div className="mx-auto max-w-wide px-4 py-12 md:px-6 lg:py-16 xl:px-8">
      <CheckoutForm />
    </div>
  )
}
