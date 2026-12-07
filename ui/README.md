# ParcelPilot storefront

Next.js 16 (App Router, Cache Components) + Tailwind CSS v4 + shadcn/ui. The design system is
specified in [`../DESIGN.md`](../DESIGN.md); tokens live in `src/app/globals.css`.

The browser only talks to this app. Its `/api/*` route handlers (backend-for-frontend) call the
ParcelPilot API gateway server-side and keep the JWT pair in httpOnly cookies.

```bash
cp .env.example .env.local     # set GATEWAY_URL to the API gateway
npm ci
npm run build && npx next start -p 3100
```

| Path | What |
|---|---|
| `src/app/` | pages: home, shop, product, checkout, account, orders; `api/` = BFF routes |
| `src/components/store/` | storefront components (nav, product card, cart drawer, checkout…) |
| `src/components/ui/` | shadcn/ui primitives restyled to DESIGN.md |
| `src/lib/catalog.ts` | merchandising (category, images, copy) merged with live API data by SKU |
| `src/lib/server/` | server-only: gateway client, cached catalog, session cookies |
| `public/products/` | original product illustrations |
