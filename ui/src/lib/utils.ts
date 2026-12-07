import { createCn } from "cn/config"

/**
 * Class merger that knows the DESIGN.md tokens. Without this, custom font sizes like
 * `text-body` or `text-nav` are mistaken for colors and silently override `text-accent-cta`.
 * Keep these lists in sync with the @theme block in globals.css.
 */
export const cn = createCn({
  extend: {
    theme: {
      text: ["hero", "h1", "h2", "h3", "h4", "body", "body-sm", "price", "price-lg", "price-was", "micro", "caption", "button", "button-sm", "nav", "badge"],
      radius: ["xs", "sm", "md", "lg", "xl", "pill"],
      shadow: ["card", "card-hover", "popover", "drawer", "sticky"],
    },
  },
})
