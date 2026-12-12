import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * Reusable Darklit v2 Pricing primitives:
 *   - `PricingTierCard`: single plan tier card (featured or standard)
 *   - `PricingTierGrid`: container-query responsive 2/3/4-column pricing grid
 *   - `PricingComparisonTable`: grouped feature comparison matrix across tiers
 *   - `PricingFaq`: responsive two-column FAQ definition list
 *
 * Uses Darklit tokens exclusively (`#000000` void, surface-0/1/2/3, 1px hairlines,
 * 8/12/18/9999px radii, zero shadows, zero gradients, USD credits only).
 */

export type PricingCardTone = "surface-1" | "surface-0"
export type PricingGridAlign = "start" | "center"
export type PricingGridColumns = 2 | 3 | 4

export interface PricingCardCta<Msg> {
  /** At most 3 words: `Download`, `Get started`, `Contact us`. */
  readonly label: string
  readonly href?: string | undefined
  readonly onPress?: Msg | undefined
  readonly testId?: string | undefined
}

export interface PricingTierCardOptions<Msg> {
  readonly key?: string | undefined
  /** Tier name, e.g. `Free / Local`, `Pro`, `Enterprise`. At most 4 words. */
  readonly name: string
  /** Optional single quiet badge, e.g. `Most popular`. At most 3 words. */
  readonly badge?: string | undefined
  /** Emphasizes this tier with a strong hairline and inverted primary CTA. */
  readonly featured?: boolean | undefined
  /** Concise tier summary. At most 16 words. */
  readonly summary: string
  /** Tabular price display, e.g. `$0`, `USD credits`, `Custom`. */
  readonly price: string
  /** Optional billing cadence beside price, e.g. `forever`, `pay as you go`. */
  readonly cadence?: string | undefined
  /** Primary action link or button for this tier. */
  readonly cta: PricingCardCta<Msg>
  /** Feature bullet list rendered with outline check icons. */
  readonly features: ReadonlyArray<string>
  /** Card surface tier. Defaults to `surface-1`. */
  readonly tone?: PricingCardTone | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PRICING_NAME_WORDS = 4
export const PRICING_BADGE_WORDS = 3
export const PRICING_SUMMARY_WORDS = 16
export const PRICING_CTA_WORDS = 3

export const PricingTierCard = <Msg>(h: Html.H<Msg>, options: PricingTierCardOptions<Msg>) => {
  checkWordBudget("PricingTierCard", "name", options.name, PRICING_NAME_WORDS)
  checkWordBudget("PricingTierCard", "badge", options.badge, PRICING_BADGE_WORDS)
  checkWordBudget("PricingTierCard", "summary", options.summary, PRICING_SUMMARY_WORDS)
  checkWordBudget("PricingTierCard", "cta", options.cta.label, PRICING_CTA_WORDS)

  const featured = options.featured === true
  const tone: PricingCardTone = options.tone ?? "surface-1"

  const ctaNode =
    options.cta.href !== undefined
      ? h.a
        .class("oa-pricing-card-cta")
        .attrs({
          href: options.cta.href,
          "data-testid": options.cta.testId
        })
        .children(options.cta.label)
      : (() => {
        const button = h.button
          .class("oa-pricing-card-cta")
          .attrs({
            type: "button",
            "data-testid": options.cta.testId
          })
          .children(options.cta.label)
        return options.cta.onPress !== undefined ? button.on("click", options.cta.onPress) : button
      })()

  const article = h.article
    .class(options.className ? `oa-pricing-card ${options.className}` : "oa-pricing-card")
    .attrs({
      "data-tone": tone,
      "data-featured": featured ? "true" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.div.class("oa-pricing-card-head").children(
        h.h3.class("oa-pricing-card-name").children(options.name),
        options.badge !== undefined
          ? h.span.class("oa-pricing-card-badge").children(options.badge)
          : null
      ),
      h.p.class("oa-pricing-card-summary").children(options.summary),
      h.p.class("oa-pricing-card-price-row").children(
        h.span.class("oa-pricing-card-price").children(options.price),
        options.cadence !== undefined
          ? h.span.class("oa-pricing-card-cadence").children(options.cadence)
          : null
      ),
      ctaNode,
      h.ul.class("oa-pricing-card-list").children(
        ...options.features.map((feature, index) =>
          h.li.key(`feat-${index}`).class("oa-pricing-card-item").children(
            Icon(h, { name: "check", size: 16, className: "oa-pricing-card-check" }),
            h.span(feature)
          )
        )
      )
    )

  return options.key !== undefined ? article.key(options.key) : article
}

// ---------------------------------------------------------------------------
// PricingTierGrid
// ---------------------------------------------------------------------------

export interface PricingTierGridOptions<Msg, R = never> {
  /** Optional muted eyebrow above the heading. At most 4 words. */
  readonly eyebrow?: string | undefined
  /** Optional section heading. At most 8 words. */
  readonly heading?: string | undefined
  /** Optional supporting subhead. At most 24 words. */
  readonly subhead?: string | undefined
  /** Header alignment. Defaults to `center`. */
  readonly align?: PricingGridAlign | undefined
  /** Desktop column count. Defaults to `3`. */
  readonly columns?: PricingGridColumns | undefined
  /** `PricingTierCard` children. */
  readonly children: ReadonlyArray<UiSlot<Msg, R>>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingTierGrid = <Msg, R = never>(
  h: Html.H<Msg>,
  options: PricingTierGridOptions<Msg, R>
) => {
  checkWordBudget("PricingTierGrid", "eyebrow", options.eyebrow, 4)
  checkWordBudget("PricingTierGrid", "heading", options.heading, 8)
  const align: PricingGridAlign = options.align ?? "center"
  const columns: PricingGridColumns = options.columns ?? 3
  const hasHeader =
    options.eyebrow !== undefined || options.heading !== undefined || options.subhead !== undefined

  return h.section
    .class(options.className ? `oa-pricing-grid-section ${options.className}` : "oa-pricing-grid-section")
    .attrs({ "data-testid": options.testId })
    .children(
      hasHeader
        ? h.header
          .class("oa-pricing-grid-header")
          .attrs({ "data-align": align })
          .children(
            options.eyebrow !== undefined ? h.p.class("oa-pricing-grid-eyebrow").children(options.eyebrow) : null,
            options.heading !== undefined ? h.h2.class("oa-pricing-grid-heading").children(options.heading) : null,
            options.subhead !== undefined ? h.p.class("oa-pricing-grid-subhead").children(options.subhead) : null
          )
        : null,
      h.div
        .class("oa-pricing-grid")
        .attrs({ "data-columns": String(columns) })
        .children(...options.children)
    )
}

// ---------------------------------------------------------------------------
// PricingComparisonTable
// ---------------------------------------------------------------------------

export interface PricingComparisonRowSpec {
  readonly feature: string
  /** One cell value per tier column (`true` = check, `false` = dash, `string` = label). */
  readonly values: ReadonlyArray<boolean | string>
}

export interface PricingComparisonGroupSpec {
  readonly title: string
  readonly rows: ReadonlyArray<PricingComparisonRowSpec>
}

export interface PricingComparisonTableOptions {
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly capabilityHeader?: string | undefined
  readonly tiers: ReadonlyArray<string>
  readonly groups: ReadonlyArray<PricingComparisonGroupSpec>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingComparisonTable = <Msg>(
  h: Html.H<Msg>,
  options: PricingComparisonTableOptions
) => {
  checkWordBudget("PricingComparisonTable", "title", options.title, 6)
  const colSpan = String(options.tiers.length + 1)

  const bodyRows = options.groups.flatMap((group, gIdx) => [
    h.tr.key(`grp-${gIdx}`).class("oa-pricing-compare-group").children(
      h.th.attrs({ colspan: colSpan, scope: "colgroup" }).children(group.title)
    ),
    ...group.rows.map((row, rIdx) =>
      h.tr.key(`row-${gIdx}-${rIdx}`).children(
        h.td.class("oa-pricing-compare-feature").children(row.feature),
        ...options.tiers.map((tierName, tIdx) => {
          const val = row.values[tIdx] ?? false
          return h.td.key(`cell-${tIdx}`).class("oa-pricing-compare-cell").children(
            val === true
              ? [
                  Icon(h, { name: "check", size: 16, className: "oa-pricing-card-check" }),
                  h.span.class("oa-sr-only").children(`Included in ${tierName}`)
                ]
              : val === false
                ? [
                    Icon(h, { name: "minus", size: 16, className: "oa-pricing-compare-minus" }),
                    h.span.class("oa-sr-only").children(`Not included in ${tierName}`)
                  ]
                : h.span.class("oa-pricing-compare-text").children(val)
          )
        })
      )
    )
  ])

  return h.section
    .class(options.className ? `oa-pricing-compare ${options.className}` : "oa-pricing-compare")
    .attrs({ "data-testid": options.testId })
    .children(
      options.title !== undefined || options.subtitle !== undefined
        ? h.div.class("oa-pricing-section-head").children(
          options.title !== undefined ? h.h2.class("oa-pricing-section-title").children(options.title) : null,
          options.subtitle !== undefined ? h.p.class("oa-pricing-section-sub").children(options.subtitle) : null
        )
        : null,
      h.div.class("oa-pricing-compare-wrap").children(
        h.table.class("oa-pricing-compare-table").children(
          h.thead.children(
            h.tr.children(
              h.th.attrs({ scope: "col" }).children(options.capabilityHeader ?? "Capability"),
              ...options.tiers.map((tier, index) =>
                h.th.key(`th-${index}`).attrs({ scope: "col" }).children(tier)
              )
            )
          ),
          h.tbody.children(...bodyRows)
        )
      )
    )
}

// ---------------------------------------------------------------------------
// PricingFaq
// ---------------------------------------------------------------------------

export interface PricingFaqItemSpec {
  readonly question: string
  readonly answer: string
}

export interface PricingFaqOptions {
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly items: ReadonlyArray<PricingFaqItemSpec>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingFaq = <Msg>(h: Html.H<Msg>, options: PricingFaqOptions) => {
  checkWordBudget("PricingFaq", "title", options.title, 6)
  return h.section
    .class(options.className ? `oa-pricing-faq ${options.className}` : "oa-pricing-faq")
    .attrs({ "data-testid": options.testId })
    .children(
      options.title !== undefined || options.subtitle !== undefined
        ? h.div.class("oa-pricing-section-head").children(
          options.title !== undefined ? h.h2.class("oa-pricing-section-title").children(options.title) : null,
          options.subtitle !== undefined ? h.p.class("oa-pricing-section-sub").children(options.subtitle) : null
        )
        : null,
      h.dl.class("oa-pricing-faq-grid").children(
        ...options.items.map((item, index) =>
          h.div.key(`faq-${index}`).class("oa-pricing-faq-item").children(
            h.dt.class("oa-pricing-faq-q").children(item.question),
            h.dd.class("oa-pricing-faq-a").children(item.answer)
          )
        )
      )
    )
}
