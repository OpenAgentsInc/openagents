import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { OpenAgentsMark } from "./icons/index.ts"
import { RingGlyph, type RingGlyphTone } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"

/**
 * Reusable Darklit v2 authentication screen primitives inspired by Tailwind Plus
 * Sign-in and Registration layouts:
 *   - `AuthScreen` (`"split"`, `"card"`, and `"simple"` variants)
 *   - `AuthProviderDivider` (hairline divider with centered quiet label)
 *   - `AuthShowcasePanel` (Darklit geometric orbital stage + live status card for split screens)
 */

export interface AuthShowcaseNode {
  readonly label: string
  readonly icon?: IconName | undefined
  readonly tone?: RingGlyphTone | undefined
}

export interface AuthShowcaseStatusRow {
  readonly label: string
  readonly detail?: string | undefined
  readonly meta: string
  readonly tone: RingGlyphTone
}

export interface AuthShowcasePanelOptions {
  readonly nodes: ReadonlyArray<AuthShowcaseNode>
  readonly statusRows: ReadonlyArray<AuthShowcaseStatusRow>
  readonly caption?: string | undefined
  readonly testId?: string | undefined
}

export interface AuthScreenOptions<Msg, R = never> {
  /** Layout variant: `"split"` (two-column with visual stage), `"card"` (elevated hairline card), or `"simple"` (bare on void). */
  readonly variant?: "split" | "card" | "simple" | undefined
  /** Optional top navigation header rendered above the auth layout. */
  readonly header?: UiSlot<Msg, R> | undefined
  /** Primary heading (always "Log in…", never "Sign in"). */
  readonly heading: string
  /** Optional muted subtitle below the heading. */
  readonly subtitle?: string | undefined
  /** Optional `data-testid` on the brand mark container. */
  readonly brandTestId?: string | undefined
  /** Brand mark presentation: `"tile"` (rounded square tile) or `"glyph"` (bare power symbol on void). */
  readonly brandVariant?: "tile" | "glyph" | undefined
  /** Optional link URL on the brand mark (e.g. `"/"` when no top header is rendered). */
  readonly brandHref?: string | undefined
  /** Optional `data-testid` on the subtitle element. */
  readonly subtitleTestId?: string | undefined
  /** Optional inline alert slot rendered above the form body. */
  readonly alert?: UiSlot<Msg, R> | undefined
  /** Main auth form / interactive state slot. */
  readonly body: UiSlot<Msg, R>
  /** Optional quiet legal / helper footer rendered below the auth card. */
  readonly footer?: UiSlot<Msg, R> | undefined
  /** Optional right-hand visual stage slot for `variant: "split"`. */
  readonly aside?: UiSlot<Msg, R> | undefined
  /** Optional extra CSS class on the outer container. */
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const AuthProviderDivider = <Msg>(
  h: Html.H<Msg>,
  label = "Or continue with"
) =>
  h.div.class("oa-auth-divider").attrs({ role: "separator" }).children(
    h.span.class("oa-auth-divider-line").attrs({ "aria-hidden": "true" }),
    h.span.class("oa-auth-divider-label").children(label),
    h.span.class("oa-auth-divider-line").attrs({ "aria-hidden": "true" })
  )

export const AuthShowcasePanel = <Msg>(
  h: Html.H<Msg>,
  options: AuthShowcasePanelOptions
) => {
  const nodes = options.nodes.slice(0, 4)

  return h.aside
    .class("oa-auth-showcase")
    .attrs({ "aria-label": "Platform preview", "data-testid": options.testId })
    .children(
      h.div.class("oa-auth-showcase-stage").children(
        h.div.class("oa-auth-orbit").attrs({ "aria-hidden": "true" }).children(
          h.span.class("oa-auth-orbit-ring oa-auth-orbit-ring-outer"),
          h.span.class("oa-auth-orbit-ring oa-auth-orbit-ring-inner"),
          h.span.class("oa-auth-orbit-axis oa-auth-orbit-axis-h"),
          h.span.class("oa-auth-orbit-axis oa-auth-orbit-axis-v")
        ),
        h.div.class("oa-auth-orbit-hub").children(
          OpenAgentsMark(h, { variant: "tile", size: 48, className: "oa-auth-hub-mark" })
        ),
        ...nodes.map((node, index) =>
          h.div
            .key(`${index}-${node.label}`)
            .class("oa-auth-orbit-node")
            .attrs({ "data-slot": String(index) })
            .children(
              node.icon !== undefined
                ? Icon(h, { name: node.icon, size: 14, className: "oa-auth-node-icon" })
                : RingGlyph(h, { state: "semantic", tone: node.tone ?? "ok", size: 10 }),
              h.span(node.label)
            )
        )
      ),
      h.div.class("oa-auth-status-card").children(
        ...options.statusRows.map((row) =>
          h.div.key(row.label).class("oa-auth-status-row").children(
            h.div.class("oa-auth-status-left").children(
              RingGlyph(h, { state: "semantic", tone: row.tone, size: 10 }),
              h.span.class("oa-auth-status-label").children(row.label),
              row.detail !== undefined
                ? h.span.class("oa-auth-status-detail").children(row.detail)
                : null
            ),
            h.span.class("oa-auth-status-meta").children(row.meta)
          )
        )
      ),
      options.caption !== undefined
        ? h.p.class("oa-auth-showcase-caption").children(options.caption)
        : null
    )
}

export const AuthScreen = <Msg, R = never>(
  h: Html.H<Msg>,
  options: AuthScreenOptions<Msg, R>
) => {
  const variant = options.variant ?? "split"
  const brandVariant = options.brandVariant ?? "tile"
  const rootClass = options.className ? `oa-auth-screen ${options.className}` : "oa-auth-screen"

  const brandMark =
    brandVariant === "glyph"
      ? OpenAgentsMark(h, { variant: "glyph", size: 44, className: "oa-auth-glyph-svg" })
      : OpenAgentsMark(h, { variant: "tile", size: 44, className: "oa-auth-tile-svg" })
  const brandNode =
    options.brandHref !== undefined
      ? h.a
          .class("oa-auth-brand-tile")
          .attrs({
            href: options.brandHref,
            "aria-label": "OpenAgents home",
            "data-brand-variant": brandVariant,
            "data-testid": options.brandTestId ?? "auth-brand"
          })
          .children(brandMark)
      : h.div
          .class("oa-auth-brand-tile")
          .attrs({
            "data-brand-variant": brandVariant,
            "data-testid": options.brandTestId ?? "auth-brand"
          })
          .children(brandMark)

  const head = h.div.class("oa-auth-head").children(
    brandNode,
    h.h1.class("oa-auth-heading").children(options.heading),
    options.subtitle !== undefined
      ? h.p
          .class("oa-auth-subtitle")
          .attrs({ "data-testid": options.subtitleTestId })
          .children(options.subtitle)
      : null
  )

  const formColumn = h.section.class("oa-auth-panel").children(
    head,
    options.alert ?? null,
    h.div.class("oa-auth-body").children(options.body),
    options.footer !== undefined ? h.div.class("oa-auth-footer").children(options.footer) : null
  )

  return h.main
    .class(rootClass)
    .attrs({ "data-variant": variant, "data-testid": options.testId ?? "auth-screen" })
    .children(
      options.header ?? null,
      variant === "split"
        ? h.div.class("oa-auth-split").children(
            h.div.class("oa-auth-split-main").children(formColumn),
            options.aside !== undefined
              ? h.div.class("oa-auth-split-aside").children(options.aside)
              : null
          )
        : h.div.class("oa-auth-center").children(formColumn)
    )
}
