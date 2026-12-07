import type { Metadata } from "next"
import { Geist, Geist_Mono } from "next/font/google"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { CartProvider } from "@/components/store/cart-provider"
import { CatalogProvider } from "@/components/store/catalog-provider"
import { SessionProvider } from "@/components/store/session-provider"
import { CartDrawer } from "@/components/store/cart-drawer"
import { SiteHeader } from "@/components/store/site-header"
import { SiteFooter } from "@/components/store/site-footer"
import "./globals.css"

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] })
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] })

export const metadata: Metadata = {
  title: { default: "ParcelPilot — Everything your desk is missing", template: "%s · ParcelPilot" },
  description: "Laptops, displays, audio and peripherals for people who work, study and create at a computer.",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body className="flex min-h-dvh flex-col">
        <TooltipProvider>
          <SessionProvider>
          <CatalogProvider>
          <CartProvider>
            <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[60] focus:rounded-sm focus:bg-bg-primary focus:px-4 focus:py-2">
              Skip to content
            </a>
            <SiteHeader />
            <main id="main" className="flex-1">
              {children}
            </main>
            <SiteFooter />
            <CartDrawer />
            <Toaster />
          </CartProvider>
          </CatalogProvider>
          </SessionProvider>
        </TooltipProvider>
      </body>
    </html>
  )
}
