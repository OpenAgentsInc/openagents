import type { Html } from "effect/ui/html"
import {
  BentoCard,
  BentoCodeWindow,
  BentoDeviceFrame,
  BentoFeedPreview,
  BentoMetricSpark,
  BentoNodeCluster,
  type BentoCodeWindowTab,
  type BentoDeviceRow,
  type BentoFeedItem,
  type BentoNodeItem
} from "../BentoCard.ts"
import { BentoGrid, type BentoGridPreset } from "../BentoGrid.ts"
import { ExternalLink } from "../ExternalLink.ts"
import { Icon, type IconName } from "../Icon.ts"
import type { RingGlyphOptions } from "../RingGlyph.ts"
import { SiteFooter, type SiteFooterColumn } from "../SiteFooter.ts"
import { OpenAgentsMark, strokeForPx } from "../icons/index.ts"

export interface LandingLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
  readonly native?: boolean | undefined
  readonly testId?: string | undefined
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

export type LandingBentoMedia =
  | {
      readonly kind: "feed"
      readonly items: ReadonlyArray<BentoFeedItem>
    }
  | {
      readonly kind: "cluster"
      readonly centerIcon?: IconName | undefined
      readonly nodes: ReadonlyArray<BentoNodeItem>
    }
  | {
      readonly kind: "code"
      readonly tabs: ReadonlyArray<BentoCodeWindowTab>
      readonly lines: ReadonlyArray<string>
    }
  | {
      readonly kind: "device"
      readonly header: string
      readonly ring?: RingGlyphOptions | undefined
      readonly rows: ReadonlyArray<BentoDeviceRow>
      readonly footerLabel?: string | undefined
    }
  | {
      readonly kind: "bars"
      readonly points: ReadonlyArray<number>
      readonly labels?: ReadonlyArray<string> | undefined
      readonly tone?: "ok" | "alert" | "info" | "warn" | undefined
    }

export interface LandingBentoCard {
  readonly key: string
  readonly eyebrow: string
  readonly title: string
  readonly summary: string
  readonly media: LandingBentoMedia
}

export interface LandingBentoSection {
  readonly id?: string | undefined
  readonly preset?: BentoGridPreset | undefined
  readonly eyebrow?: string | undefined
  readonly heading?: string | undefined
  readonly cards: ReadonlyArray<LandingBentoCard>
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
  readonly bento?: LandingBentoSection | undefined
  readonly bentos?: ReadonlyArray<LandingBentoSection> | undefined
  readonly footerCopy: string
  readonly footerMission?: string | undefined
  readonly footerBottomNote?: string | undefined
  readonly footerColumns?: ReadonlyArray<SiteFooterColumn> | undefined
  readonly footerLinks: ReadonlyArray<LandingLink>
  readonly navAriaLabel: string
  readonly footerAriaLabel: string
  readonly standalone?: boolean | undefined
  readonly testId?: string | undefined
  readonly onAction?: ((name: string) => Msg) | undefined
}

const slugify = (label: string): string =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const isExternalLink = (link: LandingLink): boolean =>
  link.external === true || /^https?:\/\//.test(link.href)

export interface LandingHeaderOptions<Msg> {
  readonly brandName: string
  readonly navLinks: ReadonlyArray<LandingLink>
  readonly loginLabel: string
  readonly loginHref: string
  readonly navAriaLabel: string
  readonly currentPath?: string | undefined
  readonly onAction?: ((name: string) => Msg) | undefined
}

export interface LandingFooterOptions<Msg> {
  readonly brandName?: string | undefined
  readonly footerMission?: string | undefined
  readonly footerBottomNote?: string | undefined
  readonly footerColumns?: ReadonlyArray<SiteFooterColumn> | undefined
  readonly footerCopy: string
  readonly footerLinks: ReadonlyArray<LandingLink>
  readonly footerAriaLabel: string
  readonly currentPath?: string | undefined
  readonly onAction?: ((name: string) => Msg) | undefined
}

const renderChromeLink = <Msg>(
  h: Html.H<Msg>,
  link: LandingLink,
  actionName: string,
  testIdPrefix: string,
  currentPath: string | undefined,
  onAction: ((name: string) => Msg) | undefined
) => {
  const testId = link.testId ?? `${testIdPrefix}-${slugify(link.label)}`
  const isCurrent =
    currentPath !== undefined &&
    (link.href === currentPath ||
      (link.href !== "/" && !link.href.startsWith("http") && currentPath.startsWith(`${link.href}/`)))
  if (isExternalLink(link)) {
    return ExternalLink(h, {
      key: link.label,
      href: link.href,
      className: "oa-landing-nav-link",
      attrs: { "data-testid": testId },
      onClick: onAction !== undefined ? onAction(actionName) : undefined,
      children: link.label
    })
  }
  const el = h.a
    .key(link.label)
    .class("oa-landing-nav-link")
    .attrs({
      href: link.href,
      "aria-current": isCurrent ? "page" : undefined,
      "data-native-nav": link.native === true ? "true" : undefined,
      "data-testid": testId
    })
  return (onAction !== undefined ? el.on("click", onAction(actionName)) : el).children(link.label)
}

/** Shared public top header matching `/` (`1080px` container, 20px mark, pill Log in button). */
export const LandingHeader = <Msg>(h: Html.H<Msg>, options: LandingHeaderOptions<Msg>) => {
  const onAction = options.onAction
  const brand = h.a.class("oa-landing-brand").attrs({ href: "/", "data-testid": "landing-brand" })
  const login = h.a.class("oa-landing-login-btn").attrs({
    href: options.loginHref,
    "data-native-nav": "true",
    "data-testid": "landing-login"
  })
  return h.header.class("oa-landing-header").children(
    h.div.class("oa-landing-container oa-landing-header-inner").children(
      (onAction !== undefined ? brand.on("click", onAction("ClickedBrand")) : brand).children(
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
            ...options.navLinks.map((link) =>
              renderChromeLink(h, link, `Nav:${link.label}`, "landing-nav", options.currentPath, onAction)
            )
          ),
        h.div.class("oa-landing-auth").children(
          (onAction !== undefined ? login.on("click", onAction("ClickedLogin")) : login).children(
            options.loginLabel
          )
        )
      )
    )
  )
}

/** Shared public footer rendered via the reusable `SiteFooter` primitive. */
export const LandingFooter = <Msg>(h: Html.H<Msg>, options: LandingFooterOptions<Msg>) =>
  SiteFooter(h, {
    variant:
      options.footerColumns !== undefined && options.footerColumns.length > 0
        ? "columns"
        : "compact",
    brandName: options.brandName ?? "OpenAgents",
    mission: options.footerMission,
    columns: options.footerColumns,
    links: options.footerLinks,
    copyright: options.footerCopy,
    bottomNote: options.footerBottomNote,
    ariaLabel: options.footerAriaLabel,
    testIdPrefix: "landing-footer",
    currentPath: options.currentPath,
    onAction: options.onAction
  })

/**
 * Edge-to-edge Darklit landing page with a left-brand right-nav header,
 * left-aligned editorial hero, asymmetric BentoGrid showcase, and quiet footer.
 */
export const LandingPage = <Msg>(h: Html.H<Msg>, options: LandingPageOptions<Msg>) => {
  const onAction = options.onAction

  const bindClick = <E extends ReturnType<typeof h.a.class>>(el: E, actionName: string) =>
    onAction !== undefined ? el.on("click", onAction(actionName)) : el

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
      LandingHeader(h, {
        brandName: options.brandName,
        navLinks: options.navLinks,
        loginLabel: options.loginLabel,
        loginHref: options.loginHref,
        navAriaLabel: options.navAriaLabel,
        onAction
      }),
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
        ...(() => {
          const sections: ReadonlyArray<LandingBentoSection> =
            options.bentos !== undefined && options.bentos.length > 0
              ? options.bentos
              : options.bento !== undefined
                ? [options.bento]
                : []
          return sections
            .filter((section) => section.cards.length > 0)
            .map((section, index) => {
              const sectionKey = section.id ?? slugify(section.eyebrow ?? `bento-${index}`)
              return h.div
                .key(sectionKey)
                .class("oa-landing-container oa-landing-bento-band")
                .attrs({
                  "data-testid":
                    sections.length === 1 ? "landing-bento" : `landing-bento-${sectionKey}`
                })
                .children(
                  BentoGrid(h, {
                    preset:
                      section.preset ??
                      (section.cards.length === 6 ? "three-row-asymmetric" : "two-row-asymmetric"),
                    maxWidth: "full",
                    eyebrow: section.eyebrow,
                    heading: section.heading,
                    align: "start",
                    testId:
                      sections.length === 1
                        ? "landing-bento-grid"
                        : `landing-bento-grid-${sectionKey}`,
                    children: section.cards.map((card) =>
                      BentoCard(h, {
                        key: card.key,
                        eyebrow: card.eyebrow,
                        title: card.title,
                        summary: card.summary,
                        mediaPosition: "top",
                        media:
                          card.media.kind === "feed"
                            ? BentoFeedPreview(h, { items: card.media.items })
                            : card.media.kind === "cluster"
                              ? BentoNodeCluster(h, {
                                  centerIcon: card.media.centerIcon,
                                  nodes: card.media.nodes
                                })
                              : card.media.kind === "code"
                                ? BentoCodeWindow(h, {
                                    tabs: card.media.tabs,
                                    lines: card.media.lines
                                  })
                                : card.media.kind === "device"
                                  ? BentoDeviceFrame(h, {
                                      header: card.media.header,
                                      ring: card.media.ring,
                                      rows: card.media.rows,
                                      footerLabel: card.media.footerLabel
                                    })
                                  : BentoMetricSpark(h, {
                                      points: card.media.points,
                                      kind: "bars",
                                      tone: card.media.tone ?? "ok",
                                      labels: card.media.labels
                                    })
                      })
                    )
                  })
                )
            })
        })()
      ),
      LandingFooter(h, {
        brandName: options.brandName,
        footerMission: options.footerMission,
        footerBottomNote: options.footerBottomNote,
        footerColumns: options.footerColumns,
        footerCopy: options.footerCopy,
        footerLinks: options.footerLinks,
        footerAriaLabel: options.footerAriaLabel,
        onAction
      })
    )
}
