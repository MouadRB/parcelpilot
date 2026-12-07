# ParcelPilot — DESIGN.md

> **Single source of truth for the ParcelPilot storefront.** Every color, font, radius, shadow,
> spacing value and component state used in the UI must come from this file. If a value is not
> here, it does not exist: add it here first, then use it.

**Stack:** Next.js (App Router) · Tailwind CSS · shadcn/ui.
**Niche:** a premium store for the modern desk: laptops, displays, audio and peripherals for
people who work, study and create at a computer.
**Brand line:** *Everything your desk is missing.*

### Reference & provenance
The visual language is modeled on the **Apple Online Store**, the benchmark for premium tech
retail:
- quiet neutral canvases;
- product-first photography on soft-gray stages;
- one blue action color;
- pill-shaped CTAs;
- translucent sticky navigation;
- large, tightly tracked headlines.

Values marked **(measured)** were extracted from the live apple.com/store stylesheets on
2026-12-07. Everything else is our own. We copy the *design system* (proportions, hierarchy,
interaction patterns), **never the brand**:
- no Apple fonts (SF Pro is proprietary), logos, product names, photography or copy;
- typography uses open Google Fonts;
- the brand mark, voice and imagery are ParcelPilot's own.

---

## 1. Design philosophy & aesthetic rules

1. **The product is the hero.** UI chrome recedes. Product imagery sits on a soft-gray stage
   (`--bg-secondary`) with generous padding, never cropped, never on a busy background.
2. **Whitespace is structural.** At least 60% of any viewport is empty space. Sections breathe
   with 80–120px vertical rhythm on desktop. Never fill space just because it exists.
3. **One action color.** `--accent-cta` (blue) is reserved for things you can click to move
   forward: primary buttons, links, focus rings. It never decorates. Orange (`--badge-sale`) is
   only for offers/"New". Red is only for errors.
4. **Separation by surface, not by line.** Prefer a change of background (`--bg-primary` ↔
   `--bg-secondary`) or a soft shadow over borders. Borders (`--border-subtle`) are allowed only
   for form controls, dividers inside the cart drawer and table rows. Never put a border *and* a
   shadow on the same element.
5. **Soft, lifted cards.** Cards are white with large radii and a faint diffused shadow that grows
   on hover with a 1% scale. No hard edges, no outlines.
6. **Editorial at the top, utilitarian below.**
   - Hero and landing sections are editorial: one message, one image, one or two CTAs, centred.
   - Listing, cart and checkout are utilitarian: dense, aligned, scannable, with left-aligned
     text and tabular numbers.
7. **Calm motion.** Transitions are 200–300ms with `cubic-bezier(0,0,.5,1)` (measured). No bounce,
   no parallax, nothing that delays a purchase. Respect `prefers-reduced-motion` (disable the
   scale and the image crossfade).
8. **Honest microcopy.** Short, concrete, confident. Talk about the desk outcome, not specs
   soup. Prices are always visible; stock scarcity is only shown when true (backend
   `stock <= lowStockThreshold`).

### Photography framing
- Product shots: isolated product on a transparent or white background, placed on a
  `--bg-secondary` stage. The product occupies **70–80% of the stage width**, centred, with a
  subtle contact shadow baked into the image (no CSS shadow on images).
- Lifestyle shots (hero/campaign only): a real desk setup, natural daylight, the product in use,
  warm-neutral tones. Full-bleed or inside an 18–28px rounded tile.
- Image aspect ratios: product card **1:1**; product detail gallery **1:1**; hero **16:9**
  desktop / **4:5** mobile; campaign tile **4:3**.

---

## 2. Color tokens (semantic)

All colors are CSS variables on `:root`. Tailwind and shadcn read only these variables. Contrast
ratios are against the background they are used on (WCAG 2.1 AA: ≥ 4.5:1 for text, ≥ 3:1 for
large text and UI boundaries).

| Token | Hex | Use | Contrast |
|---|---|---|---|
| `--bg-primary` | `#FFFFFF` | page background, cards, drawer | — |
| `--bg-secondary` | `#F5F5F7` (measured) | alternate sections, product image stage, footer | — |
| `--bg-tertiary` | `#E8E8ED` (measured) | input fills on gray, skeletons, swatch track | — |
| `--bg-inverse` | `#1D1D1F` (measured) | dark campaign tiles, toasts | — |
| `--bg-nav` | `rgba(250,250,252,0.8)` (from measured `#FAFAFC`) | sticky nav (with blur) | — |
| `--text-primary` | `#1D1D1F` (measured) | headings, body, prices | 16.8:1 on white, 15.4:1 on `#F5F5F7` ✅ |
| `--text-secondary` | `#424245` | long descriptions, nav links | 10.0:1 on white ✅ |
| `--text-muted` | `#6E6E73` (measured) | meta, captions, SKU, helper text | 5.1:1 on white, 4.6:1 on `#F5F5F7` ✅ |
| `--text-inverse` | `#F5F5F7` | text on `--bg-inverse` | 15.4:1 ✅ |
| `--text-disabled` | `#86868B` (measured) | **non-text only** (disabled icons, strikethrough decoration) | 3.6:1, not for body text ⚠️ |
| `--border-subtle` | `#D2D2D7` (measured) | input borders, dividers | UI 1.5:1, decorative only |
| `--border-strong` | `#86868B` | input border on hover, unselected size pill | 3.6:1 ✅ (UI ≥ 3:1) |
| `--accent-cta` | `#0071E3` (measured) | primary buttons, links, selected states, focus | 4.7:1 white-on-blue ✅ |
| `--accent-hover` | `#0076DF` (measured) | primary button hover | 4.5:1 ✅ |
| `--accent-active` | `#006EDB` (measured) | primary button pressed | 4.9:1 ✅ |
| `--accent-link-hover` | `#0066CC` (measured) | text link hover | 5.6:1 ✅ |
| `--focus-ring` | `rgba(0,125,250,0.6)` (measured) | 4px focus outline on any control | ✅ (≥ 3:1 vs white) |
| `--badge-sale` | `#B64400` (measured) | "Save $50", "New", offer text | 5.5:1 on white ✅ |
| `--status-error` | `#E30000` | errors, invalid inputs | 4.9:1 ✅ |
| `--status-success` | `#008009` | "In stock", "Delivered" | 5.0:1 ✅ |
| `--status-warning` | `#B64400` | "Only 3 left" (same as sale orange) | 5.5:1 ✅ |
| `--overlay-scrim` | `rgba(0,0,0,0.4)` | drawer/mega-menu backdrop | — |

Order status → color (order tracking): `PAID`, `SHIPPED` → `--accent-cta`;
`DELIVERED` → `--status-success`; `PENDING`, `PENDING_PAYMENT` → `--text-muted`;
`PAYMENT_FAILED`, `FAILED` → `--status-error`; `CANCELLED` → `--text-muted` with strikethrough
total.

```css
:root {
  --bg-primary: #ffffff;
  --bg-secondary: #f5f5f7;
  --bg-tertiary: #e8e8ed;
  --bg-inverse: #1d1d1f;
  --bg-nav: rgba(250, 250, 252, 0.8);
  --text-primary: #1d1d1f;
  --text-secondary: #424245;
  --text-muted: #6e6e73;
  --text-inverse: #f5f5f7;
  --text-disabled: #86868b;
  --border-subtle: #d2d2d7;
  --border-strong: #86868b;
  --accent-cta: #0071e3;
  --accent-hover: #0076df;
  --accent-active: #006edb;
  --accent-link-hover: #0066cc;
  --focus-ring: rgba(0, 125, 250, 0.6);
  --badge-sale: #b64400;
  --status-error: #e30000;
  --status-success: #008009;
  --status-warning: #b64400;
  --overlay-scrim: rgba(0, 0, 0, 0.4);
}
```

**shadcn/ui variable mapping** (shadcn components must only consume these aliases):

| shadcn var | maps to |
|---|---|
| `--background` | `--bg-primary` |
| `--foreground` | `--text-primary` |
| `--card` / `--popover` | `--bg-primary` |
| `--card-foreground` / `--popover-foreground` | `--text-primary` |
| `--primary` | `--accent-cta` |
| `--primary-foreground` | `#FFFFFF` |
| `--secondary` | `--bg-secondary` |
| `--secondary-foreground` | `--text-primary` |
| `--muted` | `--bg-secondary` |
| `--muted-foreground` | `--text-muted` |
| `--accent` | `--bg-tertiary` |
| `--accent-foreground` | `--text-primary` |
| `--destructive` | `--status-error` |
| `--border` / `--input` | `--border-subtle` |
| `--ring` | `--accent-cta` |
| `--radius` | `--radius-md` |

Dark mode: **not in scope** for v1. The store is light-only, like the reference.

---

## 3. Typography

**Fonts** (Google Fonts, loaded with `next/font/google`):
- **Geist**: display and text. A neutral, precise grotesk with tight default metrics, the closest
  open match to the reference's SF Pro.
- **Geist Mono**: SKUs, order numbers, tracking numbers, micro-labels. This is ParcelPilot's
  distinctive "engineered" touch.

```css
--font-sans: "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
--font-mono: "Geist Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
```

Rules:
- Headlines are weight **600** with negative tracking. Body is **400**. Never use 700+ (it shouts).
- Prices and all numbers use `font-variant-numeric: tabular-nums`.
- Max line length: 68ch for body text.
- Measured reference: body 17px / 1.47 / −0.022em; headlines 600 weight, −0.015em at 80px,
  −0.003em at 48px.

| Role | Size (`clamp`, mobile → desktop) | Weight | Line height | Letter spacing | Font |
|---|---|---|---|---|---|
| **Hero** | `clamp(3rem, 2.2rem + 4vw, 5rem)` (48 → 80px) | 600 | 1.05 | −0.015em | sans |
| **H1** | `clamp(2rem, 1.6rem + 2vw, 3rem)` (32 → 48px) | 600 | 1.083 | −0.005em | sans |
| **H2** | `clamp(1.75rem, 1.5rem + 1.25vw, 2.5rem)` (28 → 40px) | 600 | 1.1 | −0.005em | sans |
| **H3** | `clamp(1.5rem, 1.4rem + 0.5vw, 1.75rem)` (24 → 28px) | 600 | 1.14 | 0.007em | sans |
| **H4** | `clamp(1.1875rem, 1.15rem + 0.2vw, 1.3125rem)` (19 → 21px) | 600 | 1.19 | 0.011em | sans |
| **Body** | `1.0625rem` (17px) | 400 | 1.47 | −0.022em | sans |
| **Body small** | `0.875rem` (14px) | 400 | 1.43 | −0.016em | sans |
| **Price (card)** | `1.0625rem` (17px) | 600 | 1.24 | −0.022em | sans, tabular |
| **Price (PDP)** | `clamp(1.3125rem, 1.25rem + 0.3vw, 1.5rem)` (21 → 24px) | 600 | 1.17 | 0.009em | sans, tabular |
| **Price (was)** | `0.875rem` (14px) | 400 | 1.43 | 0 | sans, `--text-muted`, line-through |
| **Micro-label** | `0.75rem` (12px) | 500 | 1.33 | 0.06em, UPPERCASE | mono |
| **Caption / meta** | `0.75rem` (12px) | 400 | 1.33 | −0.01em | sans |
| **Button** | `1.0625rem` (17px) large / `0.875rem` (14px) small | 400 | 1.18 | −0.022em | sans |
| **Nav link** | `0.75rem` (12px) | 400 | 1 | −0.01em | sans |

---

## 4. Spacing, layout, radius & elevation

### Spacing: 4px base grid
Only these values may be used for padding, margin and gap:

| Token | px | Tailwind |
|---|---|---|
| `--space-1` | 4 | `1` |
| `--space-2` | 8 | `2` |
| `--space-3` | 12 | `3` |
| `--space-4` | 16 | `4` |
| `--space-5` | 20 | `5` |
| `--space-6` | 24 | `6` |
| `--space-8` | 32 | `8` |
| `--space-10` | 40 | `10` |
| `--space-12` | 48 | `12` |
| `--space-16` | 64 | `16` |
| `--space-20` | 80 | `20` |
| `--space-24` | 96 | `24` |
| `--space-30` | 120 | `30` |

Section rhythm: `py-16` mobile, `py-24` desktop; hero `py-20` / `py-30`.

### Containers
| Token | Value | Use |
|---|---|---|
| `--container-text` | 692px | long-form text, checkout single column |
| `--container-content` | 980px (measured) | PDP, cart page, account |
| `--container-wide` | 1280px | product grids, mega-menu |
| `--container-max` | 1440px (measured) | full-bleed tiles cap |
| `--gutter` | 16px mobile, 24px ≥ 768px, 32px ≥ 1280px | side padding |

Breakpoints (Tailwind default, aligned to the measured 768/1023): `sm 640`, `md 768`, `lg 1024`, `xl 1280`, `2xl 1440`.
Product grid: 2 cols < 768, 3 cols ≥ 768, 4 cols ≥ 1280; gap `--space-6` (24px), `--space-4` on mobile.

### Border radius
Rule: **pills for actions, large soft radii for surfaces, circles for swatches. Nothing is sharp
except full-bleed images.**

| Token | Value | Use |
|---|---|---|
| `--radius-xs` | 5px (measured) | tooltips, small tags |
| `--radius-sm` | 8px (measured) | badges, inputs inside tables |
| `--radius-md` | 12px | inputs, selects, size pills (non-pill variant), dropdowns |
| `--radius-lg` | 18px (measured) | product cards, image stages, drawer inner panels |
| `--radius-xl` | 28px (measured) | campaign tiles, hero tiles |
| `--radius-pill` | 980px (measured) | buttons, size pills, chips, cart badge |
| `--radius-full` | 50% | color swatches, icon buttons, avatar |

### Elevation (exact box-shadows)
| Token | Value | Use |
|---|---|---|
| `--shadow-none` | `none` | default for flat surfaces |
| `--shadow-card` | `2px 4px 12px rgba(0,0,0,0.08)` (measured) | product card, tiles at rest |
| `--shadow-card-hover` | `2px 4px 16px rgba(0,0,0,0.16)` (measured) | card hover / focus-within (+ `scale(1.01)`) |
| `--shadow-popover` | `0 8px 28px rgba(0,0,0,0.12)` | mega-menu panel, dropdowns, toasts |
| `--shadow-drawer` | `-8px 0 32px rgba(0,0,0,0.12)` | slide-out cart drawer |
| `--shadow-sticky` | `0 1px 0 rgba(0,0,0,0.06)` | nav once page is scrolled |

### Motion
`--ease-standard: cubic-bezier(0, 0, 0.5, 1)` (measured) · `--duration-fast: 200ms` · `--duration-base: 300ms` · `--duration-drawer: 400ms`.

---

## 5. Ecommerce component specs

Global state rules (apply to every interactive element):
- **Focus:** `outline: 4px solid var(--focus-ring); outline-offset: 2px;` on `:focus-visible`
  only. Never remove focus without replacing it.
- **Disabled:** opacity `0.42` (measured), `cursor: not-allowed`, no hover effect,
  `aria-disabled="true"`.
- **Hit target:** ≥ 44×44px on touch.
- **Transitions:** color/background/box-shadow/transform with `--duration-fast` and `--ease-standard`.

### 5.1 Sticky navigation bar (with mega-menu & cart badge)

**Layout**
- Height **48px** (measured) on desktop and mobile; full width.
- Inner container `--container-wide`.
- `position: sticky; top: 0; z-index: 50`.
- Background `--bg-nav` with `backdrop-filter: saturate(180%) blur(20px)` (blur measured). Falls
  back to `--bg-primary` when unsupported.
- `--shadow-sticky` appears only after 8px of scroll.

**Content (left → right)**
- **Wordmark:** "ParcelPilot", 17px, weight 600, `--text-primary`.
- **Category links, centred:** Laptops · Phones · Displays · Audio · Keyboards & Mice ·
  Accessories (the six catalog categories; no "Deals" link until real discounts exist). 12px nav-link style, `--text-secondary`.
- **Right:** search icon, account icon, cart icon with badge. Icons are 17px, 1.5px stroke,
  inside a 44×44 hit area.

**Link states**
- default `--text-secondary`;
- hover `--text-primary`;
- active page `--text-primary` + weight 500;
- focus ring per global rules.

**Mega-menu (desktop ≥ 1024)**
- Opens on hover after a 150ms intent delay, or on click/Enter/ArrowDown.
- Full-width panel below the bar, background `#FAFAFC` (measured), same blur, `--shadow-popover`.
  Slides down 300ms.
- The page content behind gets the `--overlay-scrim` with blur(4px).
- Panel content, in 3 columns:
  1. **Shop** (H4-size links, 24px, weight 600): e.g. "Laptops", "Displays";
  2. **Quick links** (12px muted micro-label "QUICK LINKS" + 14px links): "Best sellers",
     "New arrivals", "Under $50";
  3. **Featured product mini-card:** image on `--bg-secondary` stage, name, price.
- Closes on mouse leave (300ms grace), Esc, or clicking the scrim.
- Keyboard: Tab moves through the panel, Esc returns focus to the trigger.

**Mobile (< 1024)**
- Links collapse into a menu icon. Tapping opens a full-height panel from the top (same blur
  background), with links at 28px weight 600 and 16px gaps.

**Cart badge**
- Shape: pill, min-width 16px, height 16px, padding 0 4px, positioned top-right of the cart icon
  (−4px offset).
- Colors: background `--text-primary`, text `--text-inverse`, 10px weight 600, tabular numbers.
- Hidden when the cart is empty.
- On add-to-cart: pops `scale 1 → 1.2 → 1` over 300ms; skipped under reduced motion.
- Announced with `aria-live="polite"`, e.g. "Cart, 2 items".

### 5.2 Product card

**Structure (top → bottom), inside a 16px padded card**
1. **Image stage:**
   - aspect-ratio **1:1**;
   - background `--bg-secondary`;
   - radius `--radius-lg` (18px);
   - product image `object-fit: contain`, 75% of the stage width.
2. **Badge:** absolutely positioned **top-left, 12px inset**, on the stage.
3. **Name:** H4 style clamped to 2 lines, 12px below the stage.
4. **One-line benefit:** body-small, `--text-muted`, 1 line (e.g. "Silent switches, all-day
   comfort").
5. **Price row:** price (card) + optional was-price + optional stock note. 8px gap, 12px above.
6. **Quick-add trigger.**

**Card surface**
- background `--bg-primary`, radius `--radius-lg`, `--shadow-card`.
- The whole card is one link to the product page; the quick-add button is a separate focusable
  element.

**States**
- **Hover / focus-within:**
  - `--shadow-card-hover` + `transform: scale(1.01)` (300ms, measured);
  - the secondary image crossfades in (opacity 0 → 1, 300ms);
  - the quick-add trigger appears.
- **Active (pressed):** `scale(0.995)`.
- **Out of stock** (`stock === 0`):
  - image at 60% opacity;
  - badge "Sold out" (neutral style);
  - price stays visible;
  - quick-add replaced by a "Notify me" text link;
  - the card still links to the product page.
- **Loading skeleton:** stage and text lines in `--bg-tertiary` with a 1.5s pulse.

**Secondary hover image**
- If a second image exists (angle or in-use shot), it is stacked on top at opacity 0.
- Desktop pointer devices only. Touch shows the primary image only.

**Badges** (one max per card; priority Sold out > Sale > New > Low stock):
- Sale: text `--badge-sale`, background `#FFFFFF`, 12px micro-label mono, padding 4px 8px,
  radius `--radius-sm`, e.g. "SAVE $20".
- New: text `--badge-sale`, same shape, "NEW".
- Low stock (`stock ≤ lowStockThreshold`): not a badge. Shown in the price row as 12px
  `--status-warning` text, e.g. "Only 3 left".
- Sold out: text `--text-muted`, background `#FFFFFF`, "SOLD OUT".

**Quick-add trigger**
- Circular icon button, 36×36, bottom-right of the image stage, 12px inset.
- Background `--bg-primary`, `--shadow-card`, "+" icon in `--text-primary`.
- Hover: background `--accent-cta`, icon white. Active: `--accent-active`.
- Desktop: visible on card hover/focus only. Touch: always visible.
- Tooltip / aria-label: "Add Wireless Mouse to cart".
- On success: the icon morphs to a check (✓) for 1.2s, the cart badge pops, and the drawer opens.
- While pending: spinner icon, disabled.

### 5.3 Primary & secondary CTA buttons

Shared: `--radius-pill` (980px, measured), font Button style, `display: inline-flex`, centered,
`gap: 8px` for icon + label, border 1px solid (transparent unless stated), min-width 90px
(measured basis).

| Size | Padding (measured) | Height | Font |
|---|---|---|---|
| **Large** (PDP, hero, checkout) | 18px 31px | 56px | 17px |
| **Medium** (default) | 12px 22px | 44px | 17px |
| **Small** (cards, drawer secondary) | 8px 16px | 32px | 14px |

**Primary** ("Add to Cart", "Check Out", "Place Order"):

| State | Rule |
|---|---|
| default | background `--accent-cta`, text `#FFFFFF` |
| hover | background `--accent-hover` |
| active | background `--accent-active`, `scale(0.98)` |
| focus | global focus ring |
| disabled | opacity 0.42, no hover |
| loading | label replaced by a 16px spinner, `aria-busy="true"`, width locked |

**Secondary** ("View details", "Continue shopping"):

| State | Rule |
|---|---|
| default | transparent background, 1px border `--accent-cta`, text `--accent-cta` |
| hover | background `rgba(0,113,227,0.06)` |
| active | background `rgba(0,113,227,0.12)` |
| disabled | opacity 0.42 |

**Tertiary / text link** ("Learn more ›"):
- default: text `--accent-cta`, no underline;
- hover: `--accent-link-hover` + underline;
- the chevron `›` always trails the label.

**Dark surfaces:** primary stays blue. Secondary uses `--text-inverse` for border and text.

### 5.4 Variant selectors (color swatches, size pills, out-of-stock)

> **Data note:** the ParcelPilot catalog API has **no variants today** (a product has one SKU,
> price and stock). These specs are the contract for when variants are added; until then, only
> the **out-of-stock** and **quantity** rules apply. Do not fake variants in the UI.

**Label row**
- Micro-label "COLOR" or "CONFIGURATION" plus the current selection in body-small, e.g.
  "COLOR — Space Black".

**Color swatch**

| State | Rule |
|---|---|
| default | 28px circle (`--radius-full`), fill = the product color, 1px inner border `rgba(0,0,0,0.1)` so white swatches stay visible; 44px hit area; 12px gap between swatches |
| hover | outer ring 2px `--border-strong` with a 2px gap (`box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--border-strong)`) |
| selected | ring `0 0 0 2px #fff, 0 0 0 4px var(--accent-cta)`, `aria-checked="true"` |
| out of stock | swatch at 40% opacity with a 1.5px diagonal strike line in `--text-muted`; still selectable (shows "Sold out — Notify me") |
| focus | global focus ring |

**Size / configuration pill**
- Default: min-height 44px, padding 12px 20px, `--radius-pill`, background `--bg-primary`,
  1px border `--border-strong`, text `--text-primary` body-small; optional price delta on the
  right in `--text-muted` ("+$100").
- Hover: border `--text-primary`.
- Selected: 2px border `--accent-cta` (no layout shift: the 1px default border is compensated
  with padding), text weight 500.
- Out of stock: text `--text-disabled`, strikethrough, background `--bg-secondary`,
  `aria-disabled`, tooltip "Sold out".
- Disabled (incompatible combination): opacity 0.42.

**Quantity stepper** (cart drawer, PDP)
- A pill group: [−] value [+], height 36px, border 1px `--border-subtle`, buttons 36×36.
- Value in tabular body-small.
- At 1, "−" turns into a trash icon. At stock max, "+" is disabled with the helper "Max available".

**Keyboard and accessibility**
- Swatch and pill groups are `role="radiogroup"`; arrow keys move the selection.

### 5.5 Slide-out cart drawer

**Container**
- Right side, width **420px** desktop, 100% mobile, full height.
- Background `--bg-primary`, `--shadow-drawer`.
- Enters with `translateX(100%) → 0` over 400ms `--ease-standard`. The scrim `--overlay-scrim`
  fades in over 300ms.
- Focus is trapped inside; Esc or a scrim click closes it; focus returns to the cart icon.
- `role="dialog"`, `aria-label="Shopping cart"`.

**Header** (64px)
- "Your Cart" in H4, plus the count "(2 items)" in `--text-muted`, and a close icon button.
- 1px `--border-subtle` divider below.

**Shipping line**
- One row under the header: a 16px truck icon and "Free shipping on every order", 14px
  `--status-success`.
- ParcelPilot ships every order free: the order API charges exactly the items total, so the UI
  never shows a fee or a threshold that the backend would not apply.

**Line item** (repeating, 16px vertical padding, divider between items)
- 72×72 image on a `--bg-secondary` stage, radius `--radius-sm`.
- Name in 14px weight 600 (2 lines max).
- SKU in 12px mono, `--text-muted` (e.g. "KEYBOARD-MECH").
- Quantity stepper.
- Line price right-aligned in tabular numbers.
- "Remove" as a 12px text link in `--text-muted`, hover `--status-error`.

**Empty state**
- Centred in the drawer: a 48px muted icon, H4 "Your cart is empty", body-small "Start with the
  essentials — a great keyboard changes everything.", and a primary Medium "Shop best sellers"
  button.

**Footer** (sticky at the bottom)
- Top border 1px `--border-subtle`, padding 24px, background `--bg-primary`.
- Rows "Subtotal" / "Shipping" ("Free" in `--status-success`) / "Total" (17px weight 600,
  tabular).
- Primary Large "Check Out" button, full width.
- Text link "View cart" centred below.
- Trust line, 12px muted: "Free returns within 14 days · Secure checkout".

**Loading / error**
- Quantity updates show an inline spinner on the stepper.
- On failure: an inline `--status-error` 12px message under the item, e.g. "Couldn't update —
  try again", and the previous value is restored.

### 5.6 Checkout form inputs

**Layout**
- Single column, max `--container-text`.
- Fieldsets "Contact", "Shipping address", "Payment", each with an H4 legend and 24px between
  fields.

**Text input / select**

| State | Rule |
|---|---|
| default | height 56px (floating-label pattern), padding 18px 16px 8px, radius `--radius-md` (12px), background `--bg-primary`, border 1px `--border-subtle`, text 17px `--text-primary` |
| label | floats inside: 17px `--text-muted` when empty, animates to 12px at top 8px when focused or filled |
| hover | border `--border-strong` |
| focus | border `--accent-cta` + global 4px focus ring; label `--accent-cta` |
| filled valid | border `--border-subtle`; optional check icon `--status-success` |
| error | border `--status-error`, background `#FFF2F2`, label `--status-error`; message below in 12px `--status-error` with a ⚠ icon, linked via `aria-describedby`, e.g. "Enter a valid postal code" |
| disabled | background `--bg-secondary`, text `--text-disabled`, opacity 1 (readability) |
| autofill | override the browser yellow with `--bg-primary` |

**Other controls**
- **Checkbox / radio:** 20px, radius 5px (radio full), border 1.5px `--border-strong`; checked:
  fill `--accent-cta` with a white check.
- **Payment method cards:** selectable tiles, radius `--radius-md`, border 1px `--border-subtle`;
  selected: 2px `--accent-cta`; content shows the card brand and a masked token.

**Order summary** (right column on desktop, collapsible accordion on mobile)
- Background `--bg-secondary`, radius `--radius-lg`, padding 24px.
- Line items as in the drawer (compact), then subtotal, shipping, total.

**Submit**
- Primary Large, full width: "Place Order — $129.89".
- Disabled until the form is valid; loading state while submitting.

---

## 6. Content & microcopy (use these, never lorem ipsum)

**Hero (home)**
- Micro-label: "NEW SEASON SETUPS".
- Hero headline: "Build the desk you'll love working at."
- Body: "Displays, keyboards and audio chosen for long days and deep focus."
- Buttons: [Shop the desk] [Explore best sellers ›].

**Catalog** (matches the backend seed data; prices in USD)

| SKU | Name | Price | Card benefit line |
|---|---|---|---|
| LAPTOP-PRO-14 | Laptop Pro 14" | $1,299.99 | 16GB RAM, 512GB SSD. Built to go all day. |
| PHONE-X | Smartphone X | $799.00 | 6.1-inch display, 128GB. Your desk, in your pocket. |
| MONITOR-27-4K | 27" 4K Monitor | $349.00 | Sharp 4K IPS for code, color and calls. |
| HEADPHONES-NC | Noise Cancelling Headphones | $249.50 | Silence the open office. 30-hour battery. |
| KEYBOARD-MECH | Mechanical Keyboard | $89.90 | Tactile switches, per-key RGB, built to last. |
| WEBCAM-HD | HD Webcam | $59.00 | 1080p with a built-in mic. Look sharp on every call. |
| USB-C-HUB | USB-C Hub | $39.90 | Seven ports, one cable. Clear the clutter. |
| MOUSE-WL | Wireless Mouse | $29.99 | Ergonomic shape, silent clicks, months per charge. |

**Microcopy**

| Moment | Copy |
|---|---|
| Add-to-cart toast | "Added to cart — Wireless Mouse" |
| Low stock | "Only 3 left" |
| Sold out | "Sold out — Notify me" |
| Shipping promise | "Free shipping on every order · Delivered in 3–5 business days" |
| Order confirmation | "You're all set. We'll email you when it ships." |
| Order statuses | "Payment received" (PAID) · "On its way" (SHIPPED) · "Delivered" · "Payment pending" (PENDING_PAYMENT) · "Payment declined" (PAYMENT_FAILED) · "Cancelled" |
| Tracking line | "DHL · `DHLE27C875A95`" (tracking number in mono) |

**Voice:** calm, competent, desk-focused. Second person. No exclamation marks, no "awesome", no
emoji in UI copy.

---

## 7. Implementation contract (Tailwind v4 / shadcn)

Implemented in `ui/` (Next.js 16 App Router, Tailwind CSS v4, shadcn/ui on Radix).

1. **Tokens live in `ui/src/app/globals.css`.** Tailwind v4 is configured in CSS, so there is no
   `tailwind.config`:
   - `:root` defines every §2–4 token plus the shadcn aliases;
   - `@theme inline` maps them to utilities:
     - colors keep the DESIGN names (`bg-bg-secondary`, `text-text-muted`, `bg-accent-cta`,
       `border-border-subtle`…);
     - font sizes are `text-hero`, `text-h1`…`text-h4`, `text-body`, `text-body-sm`,
       `text-price`, `text-price-lg`, `text-price-was`, `text-micro`, `text-caption`,
       `text-button`, `text-button-sm`, `text-nav`, `text-badge` (each with its line height,
       tracking and weight);
     - radii are `rounded-xs/sm/md/lg/xl/pill/full`;
     - shadows are `shadow-card/card-hover/popover/drawer/sticky`;
     - containers are `max-w-text/content/wide/max`;
     - easing is `ease-standard`; durations use `duration-200/300/400` (fast/base/drawer).
2. **Tailwind's defaults are removed** (`--color-*`, `--radius-*`, `--shadow-*`, `--text-*:
   initial`). `blue-500`, `gray-100`, `text-sm`, `rounded-lg`-from-Tailwind and so on no longer
   exist, so off-system values fail visibly.
3. **Class merging:** always import `cn` from `@/lib/utils`. It is configured with the custom
   font-size, radius and shadow names. The stock helper would mistake `text-body` for a color
   and drop the real color class. Keep its lists in sync with `globals.css`.
4. **Forbidden:**
   - Tailwind default palette colors;
   - arbitrary *colors* (`bg-[#…]`);
   - spacing outside the §4 scale.

   **Arbitrary values are allowed only for literal component dimensions specified in §5**
   (e.g. `px-[31px] py-[18px]` large button, `sm:max-w-[420px]` drawer, `size-[72px]` cart
   thumbnail, `opacity-[0.42]` disabled, `scale-[1.01]` card hover, `p-[12.5%]` image stage).
   Each one must trace to a number in this file.
5. shadcn components in `ui/src/components/ui` are restyled to these tokens and variants (no
   per-instance overrides). Storefront components live in `ui/src/components/store`.
6. Every component ships with all states in §5 (default, hover, active, focus, disabled, plus
   loading/empty/error where listed) and keyboard support.
7. **Framework notes (Next.js 16 with Cache Components):**
   - pages stay mounted when you navigate away (React Activity), so transient UI (mega-menu,
     mobile menu, search) is closed when the pathname changes;
   - anything reading `searchParams` must be wrapped in `<Suspense>`.
