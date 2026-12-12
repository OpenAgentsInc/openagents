import type { Html } from "effect/ui/html"
import { ExternalLink } from "./ExternalLink.ts"
import { Icon, type IconName } from "./Icon.ts"
import { OpenAgentsMark, strokeForPx } from "./icons/index.ts"

/**
 * Reusable Darklit v2 public footer components inspired by Tailwind Plus
 * 4-column mission, call-to-action, simple centered, and compact layouts.
 *
 * Auth-gated destinations (such as `/playground`) set `requiresAuth: true`
 * to render an inline outline `log-in` glyph and quiet `"Log in"` cue.
 */

export interface SiteFooterLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
  readonly native?: boolean | undefined
  /** Highlights destinations that require logging in with an inline outline `log-in` icon. */
  readonly requiresAuth?: boolean | undefined
  readonly testId?: string | undefined
}

export interface SiteFooterColumn {
  readonly heading: string
  readonly links: ReadonlyArray<SiteFooterLink>
}

export interface SiteFooterCtaAction<Msg> {
  readonly label: string
  readonly href?: string | undefined
  readonly native?: boolean | undefined
  readonly onPress?: Msg | undefined
  readonly testId?: string | undefined
}

export interface SiteFooterCta<Msg> {
  readonly eyebrow?: string | undefined
  readonly headline: string
  readonly subhead?: string | undefined
  readonly primaryCta: SiteFooterCtaAction<Msg>
  readonly secondaryCta?: SiteFooterCtaAction<Msg> | undefined
}

export interface SiteFooterSocialLink {
  readonly label: string
  readonly href: string
  readonly icon: IconName
}

export interface SiteFooterOptions<Msg> {
  /** Layout variant: `"columns"` (4-col editorial), `"centered"` (single centered nav), or `"compact"` (single row). */
  readonly variant?: "columns" | "centered" | "compact" | undefined
  readonly brandName?: string | undefined
  readonly mission?: string | undefined
  readonly socialLinks?: ReadonlyArray<SiteFooterSocialLink> | undefined
  readonly columns?: ReadonlyArray<SiteFooterColumn> | undefined
  readonly links?: ReadonlyArray<SiteFooterLink> | undefined
  readonly cta?: SiteFooterCta<Msg> | undefined
  readonly copyright: string
  readonly bottomNote?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly testIdPrefix?: string | undefined
  readonly currentPath?: string | undefined
  readonly testId?: string | undefined
  readonly onAction?: ((name: string) => Msg) | undefined
}

const slugify = (label: string): string =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const isExternalHref = (link: SiteFooterLink): boolean =>
  link.external === true || /^https?:\/\//.test(link.href)

const renderCtaAction = <Msg>(
  h: Html.H<Msg>,
  action: SiteFooterCtaAction<Msg>,
  variant: "primary" | "secondary"
) => {
  const cls = "oa-footer-cta-btn"
  if (action.href !== undefined) {
    const link = h.a
      .class(cls)
      .attrs({
        href: action.href,
        "data-variant": variant,
        "data-native-nav": action.native === true ? "true" : undefined,
        "data-testid": action.testId
      })
    return (action.onPress !== undefined ? link.on("click", action.onPress) : link).children(action.label)
  }
  const btn = h.button
    .class(cls)
    .attrs({
      type: "button",
      "data-variant": variant,
      "data-testid": action.testId
    })
  return (action.onPress !== undefined ? btn.on("click", action.onPress) : btn).children(action.label)
}

const renderFooterLink = <Msg>(
  h: Html.H<Msg>,
  link: SiteFooterLink,
  testIdPrefix: string,
  currentPath: string | undefined,
  onAction: ((name: string) => Msg) | undefined
) => {
  const testId = link.testId ?? `${testIdPrefix}-${slugify(link.label)}`
  const isCurrent =
    currentPath !== undefined &&
    (link.href === currentPath ||
      (link.href !== "/" && !link.href.startsWith("http") && currentPath.startsWith(`${link.href}/`)))
  const actionName = `Footer:${link.label}`

  if (isExternalHref(link)) {
    return ExternalLink(h, {
      key: link.label,
      href: link.href,
      className: "oa-footer-link",
      attrs: { "data-testid": testId },
      onClick: onAction !== undefined ? onAction(actionName) : undefined,
      children: link.label
    })
  }

  const authIcon =
    link.requiresAuth === true
      ? Icon(h, { name: "log-in", size: 14, className: "oa-footer-auth-icon" })
      : null

  const anchor = h.a
    .key(link.label)
    .class("oa-footer-link")
    .attrs({
      href: link.href,
      title: link.requiresAuth === true ? "Log in required" : undefined,
      "aria-label": link.requiresAuth === true ? `${link.label} (Log in required)` : undefined,
      "aria-current": isCurrent ? "page" : undefined,
      "data-native-nav": link.native === true ? "true" : undefined,
      "data-requires-auth": link.requiresAuth === true ? "true" : undefined,
      "data-testid": testId
    })

  return (onAction !== undefined ? anchor.on("click", onAction(actionName)) : anchor).children(
    h.span(link.label),
    authIcon
  )
}

export const SiteFooter = <Msg>(h: Html.H<Msg>, options: SiteFooterOptions<Msg>) => {
  const variant = options.variant ?? (options.columns && options.columns.length > 0 ? "columns" : "compact")
  const prefix = options.testIdPrefix ?? "site-footer"
  const flatLinks = options.links ?? []
  const columns = options.columns ?? []

  const ctaBand =
    options.cta !== undefined
      ? h.div.class("oa-footer-cta-band").children(
          options.cta.eyebrow !== undefined
            ? h.p.class("oa-footer-cta-eyebrow").children(options.cta.eyebrow)
            : null,
          h.h2.class("oa-footer-cta-title").children(options.cta.headline),
          options.cta.subhead !== undefined
            ? h.p.class("oa-footer-cta-sub").children(options.cta.subhead)
            : null,
          h.div.class("oa-footer-cta-actions").children(
            renderCtaAction(h, options.cta.primaryCta, "primary"),
            options.cta.secondaryCta !== undefined
              ? renderCtaAction(h, options.cta.secondaryCta, "secondary")
              : null
          )
        )
      : null

  if (variant === "compact") {
    return h.footer
      .class("oa-footer")
      .attrs({ "data-variant": "compact", "data-testid": options.testId })
      .children(
        h.div.class("oa-footer-inner oa-footer-compact-inner").children(
          h.span.class("oa-footer-copy").children(options.copyright),
          h.nav
            .class("oa-footer-inline-nav")
            .attrs({ "aria-label": options.ariaLabel ?? "Footer" })
            .children(
              ...flatLinks.map((link) =>
                renderFooterLink(h, link, prefix, options.currentPath, options.onAction)
              )
            )
        )
      )
  }

  if (variant === "centered") {
    return h.footer
      .class("oa-footer")
      .attrs({ "data-variant": "centered", "data-testid": options.testId })
      .children(
        h.div.class("oa-footer-inner oa-footer-centered-inner").children(
          h.nav
            .class("oa-footer-inline-nav")
            .attrs({ "aria-label": options.ariaLabel ?? "Footer" })
            .children(
              ...flatLinks.map((link) =>
                renderFooterLink(h, link, prefix, options.currentPath, options.onAction)
              )
            ),
          h.p.class("oa-footer-copy").children(options.copyright)
        )
      )
  }

  const brandBlock = h.div.class("oa-footer-brand-col").children(
    h.div.class("oa-footer-brand-row").children(
      OpenAgentsMark(h, {
        variant: "glyph",
        size: 20,
        stroke: strokeForPx(1.75, 20),
        className: "oa-footer-mark"
      }),
      h.span.class("oa-footer-brand-name").children(options.brandName ?? "OpenAgents")
    ),
    options.mission !== undefined
      ? h.p.class("oa-footer-mission").children(options.mission)
      : null,
    options.socialLinks !== undefined && options.socialLinks.length > 0
      ? h.div.class("oa-footer-social").children(
          ...options.socialLinks.map((item) =>
            h.a
              .key(item.label)
              .class("oa-footer-social-link")
              .attrs({
                href: item.href,
                target: /^https?:\/\//.test(item.href) ? "_blank" : undefined,
                rel: /^https?:\/\//.test(item.href) ? "noopener noreferrer" : undefined,
                "aria-label": item.label
              })
              .children(Icon(h, { name: item.icon, size: 16 }))
          )
        )
      : null
  )

  const columnsGrid = h.nav
    .class("oa-footer-columns")
    .attrs({
      "aria-label": options.ariaLabel ?? "Footer"
    })
    .children(
      ...columns.map((col) =>
        h.div.key(col.heading).class("oa-footer-col").children(
          h.h3.class("oa-footer-col-heading").children(col.heading),
          h.ul.class("oa-footer-col-list").children(
            ...col.links.map((link) =>
              h.li
                .key(link.label)
                .class("oa-footer-col-item")
                .children(renderFooterLink(h, link, prefix, options.currentPath, options.onAction))
            )
          )
        )
      )
    )

  return h.footer
    .class("oa-footer")
    .attrs({ "data-variant": "columns", "data-testid": options.testId })
    .children(
      h.div.class("oa-footer-inner").children(
        ctaBand,
        h.div.class("oa-footer-main").children(brandBlock, columnsGrid),
        h.div.class("oa-footer-bottom").children(
          h.span.class("oa-footer-copy").children(options.copyright),
          options.bottomNote !== undefined
            ? h.span.class("oa-footer-bottom-note").children(options.bottomNote)
            : null
        )
      )
    )
}
