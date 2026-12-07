import type { Html } from "effect/ui/html"
import {
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS
} from "@openagentsinc/shared/credits.ts"
import { OpenAgentsMark } from "@openagentsinc/ui/icons"

/**
 * The head of the login and claim screens: the mark on a hairline tile, an
 * optional title, and one muted line (docs/design/DESIGN-THEORY.md §3).
 */
export interface AuthCardHeadOptions {
  /** At most 4 words. Leave it out when the line says enough. */
  readonly title?: string | undefined
  readonly titleTestId?: string | undefined
  /** The one line under the mark. */
  readonly line?: string | undefined
  readonly lineTestId?: string | undefined
  /** A bright lead for the line, such as a balance. */
  readonly lineLead?: string | undefined
  readonly lineLeadTestId?: string | undefined
  /** Makes the mark a link to `/`. */
  readonly homeHref?: string | undefined
  readonly brandTestId?: string | undefined
}

export const AuthCardHead = <Msg>(h: Html.H<Msg>, options: AuthCardHeadOptions) => {
  const mark = OpenAgentsMark(h, { variant: "tile", size: 56, className: "lw-tile-mark" })
  return h.header.class("lw-head").children(
    options.homeHref !== undefined
      ? h.a
        .class("lw-tile")
        .attrs({
          href: options.homeHref,
          "aria-label": "OpenAgents home",
          "data-testid": options.brandTestId
        })
        .children(mark)
      : h.div
        .class("lw-tile")
        .attrs({ role: "img", "aria-label": "OpenAgents", "data-testid": options.brandTestId })
        .children(mark),
    options.title !== undefined
      ? h.h1.class("lw-title").attrs({ "data-testid": options.titleTestId }).children(options.title)
      : null,
    options.line !== undefined || options.lineLead !== undefined
      ? h.p.class("lw-sub").attrs({ "data-testid": options.lineTestId }).children(
        options.lineLead !== undefined
          ? h.strong.attrs({ "data-testid": options.lineLeadTestId }).children(options.lineLead)
          : null,
        options.line ?? null
      )
      : null
  )
}

/** The claim title: the amount and what it is. */
export const STARTER_CREDITS_TITLE = `$${STARTER_CREDIT_DOLLARS} starter credits`

/** The claim line: how many claims are left and how long the credits last. */
export const starterPoolLine = (remaining: number, cap: number): string =>
  `${Math.max(0, remaining)} of ${cap} left · valid ${STARTER_CREDIT_EXPIRY_DAYS} days`
