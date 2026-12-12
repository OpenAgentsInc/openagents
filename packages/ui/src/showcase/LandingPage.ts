import type { Html } from "effect/ui/html"
import { ExternalLink } from "../ExternalLink.ts"
import { Icon } from "../Icon.ts"
import { InlinePair } from "../InlinePair.ts"
import { OpenAgentsMark, strokeForPx } from "../icons/index.ts"

export interface LandingLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
  readonly native?: boolean | undefined
  readonly testId?: string | undefined
}

export interface LandingStatement {
  readonly primary: string
  readonly muted: string
}

export interface LandingAnnouncement {
  readonly lead: string
  readonly text: string
  readonly ctaLabel: string
  readonly href: string
}

export interface LandingReleasePill {
  readonly tag: string
  readonly label: string
  readonly href: string
}

export interface LandingPageOptions<Msg> {
  readonly brandName: string
  readonly headline: string
  readonly subhead: string
  readonly navLinks: ReadonlyArray<LandingLink>
  readonly loginLabel: string
  readonly loginHref: string
  readonly primaryCtaLabel: string
  readonly primaryCtaHref: string
  readonly secondaryCtaLabel: string
  readonly secondaryCtaHref: string
  readonly secondaryCtaNative?: boolean | undefined
  readonly announcement?: LandingAnnouncement | undefined
  readonly releasePill?: LandingReleasePill | undefined
  readonly statements?: ReadonlyArray<LandingStatement> | undefined
  readonly footerCopy: string
  readonly footerLinks: ReadonlyArray<LandingLink>
  readonly navAriaLabel: string
  readonly capabilitiesAriaLabel: string
  readonly footerAriaLabel: string
  readonly standalone?: boolean | undefined
  readonly testId?: string | undefined
  readonly onAction?: ((name: string) => Msg) | undefined
}

const SPLINE_ROW = 44
const SPLINE_WIDTH = 168

const statementSplinePath = (index: number, count: number): string => {
  const mid = (count * SPLINE_ROW) / 2
  const y = index * SPLINE_ROW + SPLINE_ROW / 2
  const bend = SPLINE_WIDTH / 2
  return `M0 ${mid}C${bend} ${mid} ${bend} ${y} ${SPLINE_WIDTH} ${y}`
}

const slugify = (label: string): string =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const isExternalLink = (link: LandingLink): boolean =>
  link.external === true || /^https?:\/\//.test(link.href)

/**
 * Edge-to-edge Darklit landing page with a left-brand right-nav header,
 * left-aligned editorial hero, OpenAgents Bezier spline fan, and quiet footer.
 */
export const LandingPage = <Msg>(h: Html.H<Msg>, options: LandingPageOptions<Msg>) => {
  const statements = options.statements ?? []
  const splineHeight = statements.length * SPLINE_ROW
  const onAction = options.onAction

  const bindClick = <E extends ReturnType<typeof h.a.class>>(el: E, actionName: string) =>
    onAction !== undefined ? el.on("click", onAction(actionName)) : el

  const renderNavLink = (link: LandingLink, actionName: string, testIdPrefix: string) => {
    const testId = link.testId ?? `${testIdPrefix}-${slugify(link.label)}`
    return isExternalLink(link)
      ? ExternalLink(h, {
          key: link.label,
          href: link.href,
          className: "oa-landing-nav-link",
          attrs: { "data-testid": testId },
          onClick: onAction !== undefined ? onAction(actionName) : undefined,
          children: link.label
        })
      : bindClick(
          h.a
            .key(link.label)
            .class("oa-landing-nav-link")
            .attrs({
              href: link.href,
              "data-native-nav": link.native === true ? "true" : undefined,
              "data-testid": testId
            }),
          actionName
        ).children(link.label)
  }

  return h.div
    .class("oa-landing-page")
    .attrs({
      "data-standalone": options.standalone === true ? "true" : undefined,
      "data-testid": options.testId ?? "landing-page-screen"
    })
    .children(
      options.announcement !== undefined
        ? h.div.class("oa-landing-announcement").attrs({ "data-testid": "landing-announcement" }).children(
            h.div.class("oa-landing-container oa-landing-ann-inner").children(
              h.p.class("oa-landing-ann-copy").children(
                h.strong.class("oa-landing-ann-lead").children(options.announcement.lead),
                h.span.class("oa-landing-ann-text").children(options.announcement.text)
              ),
              bindClick(
                h.a.class("oa-landing-ann-link").attrs({ href: options.announcement.href }),
                "OpenedAnnouncement"
              ).children(h.span(options.announcement.ctaLabel), Icon(h, { name: "arrow-right", size: 14 }))
            )
          )
        : null,
      h.header.class("oa-landing-header").children(
        h.div.class("oa-landing-container oa-landing-header-inner").children(
          bindClick(
            h.a.class("oa-landing-brand").attrs({ href: "/", "data-testid": "landing-brand" }),
            "ClickedBrand"
          ).children(
            OpenAgentsMark(h, {
              variant: "glyph",
              size: 20,
              stroke: strokeForPx(1.75, 20),
              className: "oa-landing-mark"
            }),
            h.span(options.brandName)
          ),
          h.div.class("oa-landing-nav-group").children(
            h.nav
              .class("oa-landing-nav")
              .attrs({ "aria-label": options.navAriaLabel })
              .children(
                ...options.navLinks.map((link) => renderNavLink(link, `Nav:${link.label}`, "landing-nav"))
              ),
            h.div.class("oa-landing-auth").children(
              bindClick(
                h.a
                  .class("oa-landing-login-btn")
                  .attrs({
                    href: options.loginHref,
                    "data-native-nav": "true",
                    "data-testid": "landing-login"
                  }),
                "ClickedLogin"
              ).children(options.loginLabel)
            )
          )
        )
      ),
      h.main.class("oa-landing-main").children(
        h.section.class("oa-landing-container oa-landing-hero").children(
          options.releasePill !== undefined
            ? bindClick(
                h.a.class("oa-landing-release-pill").attrs({
                  href: options.releasePill.href,
                  "data-testid": "landing-release-pill"
                }),
                "ClickedReleasePill"
              ).children(
                h.span.class("oa-landing-release-tag").children(options.releasePill.tag),
                h.span.class("oa-landing-release-label").children(options.releasePill.label),
                Icon(h, { name: "arrow-right", size: 14 })
              )
            : null,
          h.h1
            .class("oa-landing-headline")
            .attrs({ "data-testid": "landing-headline" })
            .children(options.headline),
          h.p
            .class("oa-landing-subhead")
            .attrs({ "data-testid": "landing-subhead" })
            .children(options.subhead),
          h.div.class("oa-landing-hero-row").children(
            h.div.class("oa-landing-hero-actions").children(
              bindClick(
                h.a
                  .class("oa-landing-btn-primary")
                  .attrs({ href: options.primaryCtaHref, "data-testid": "landing-cta-primary" }),
                "ClickedHeroPrimary"
              ).children(options.primaryCtaLabel),
              bindClick(
                h.a
                  .class("oa-landing-btn-secondary")
                  .attrs({
                    href: options.secondaryCtaHref,
                    "data-native-nav": options.secondaryCtaNative === true ? "true" : undefined,
                    "data-testid": "landing-cta-secondary"
                  }),
                "ClickedHeroSecondary"
              ).children(options.secondaryCtaLabel)
            )
          )
        ),
        statements.length > 0
          ? h.section
              .class("oa-landing-container oa-landing-spline-band")
              .attrs({ "aria-label": options.capabilitiesAriaLabel, "data-testid": "landing-capabilities" })
              .children(
                h.div.class("oa-landing-features").children(
                  h.div.class("oa-landing-spline").attrs({ "aria-hidden": "true" }).children(
                    h.div.class("oa-landing-tile").children(
                      OpenAgentsMark(h, { variant: "tile", size: 64, className: "oa-landing-tile-svg" })
                    ),
                    h.svg
                      .class("oa-landing-spline-svg")
                      .attrs({
                        viewBox: `0 0 ${SPLINE_WIDTH} ${splineHeight}`,
                        width: String(SPLINE_WIDTH),
                        height: String(splineHeight),
                        fill: "none"
                      })
                      .children(
                        ...statements.map((_, index) =>
                          h.path.key(String(index)).attrs({
                            d: statementSplinePath(index, statements.length)
                          })
                        )
                      )
                  ),
                  h.ul.class("oa-landing-statements").children(
                    ...statements.map((item) =>
                      h.li.key(item.primary).children(
                        InlinePair(h, { primary: item.primary, muted: item.muted, size: "body" })
                      )
                    )
                  )
                )
              )
          : null
      ),
      h.footer.class("oa-landing-footer").children(
        h.div.class("oa-landing-container oa-landing-footer-inner").children(
          h.span.class("oa-landing-footer-copy").children(options.footerCopy),
          h.nav
            .class("oa-landing-footer-nav")
            .attrs({ "aria-label": options.footerAriaLabel })
            .children(
              ...options.footerLinks.map((link) => renderNavLink(link, `Footer:${link.label}`, "landing-footer"))
            )
        )
      )
    )
}
