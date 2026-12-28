/**
 * Canonical OpenAgents Open-Source Pricing Ladder & Coalesce Page (`#15123` `M1d`, `#15083`).
 *
 * Implements the 6-tier USD-credit pricing surface once in React-free `CoalescePage.define`
 * (`@openagentsinc/coalesce/server`, `defaultTheme: "psionic"`, runtime switching across
 * `"psionic" | "darklit" | "arcade"`) + `effect/ui/html` + `@openagentsinc/ui`:
 *   1. Free / Local ($0/mo + $5.00 one-time starter credit on Google/Apple login)
 *   2. Plus ($20/mo -> $22.00 monthly credits, $10.00 rollover cap, 1 Cloud Agent)
 *   3. Super ($100/mo -> $110.00 monthly credits, $50.00 rollover cap, 2 Cloud Agents)
 *   4. Ultra ($200/mo -> $220.00 monthly credits, $100.00 rollover cap, 4 Cloud Agents)
 *   5. PAYG Credits ($10 / $25 / $50 / $100 / custom, never expires, overflow ready)
 *   6. Enterprise (Custom committed volume, dedicated fleet, ZDR + CMEK + HIPAA, self-hostable)
 *
 * Strictly USD credits only in buyer UI (`0` crypto nouns, `0` hex literals, crisp copy budgets).
 */
import { CoalescePage } from "@openagentsinc/coalesce/server"
import {
  SUBSCRIPTION_PLANS,
  SubscriptionPlanIdSchema,
  type SubscriptionPlanId
} from "@openagentsinc/shared/credits.ts"
import {
  InlinePair,
  PricingClosingCta,
  PricingComparisonTable,
  PricingFaq,
  PricingTierCard,
  PricingTierGrid,
  RingGlyph,
  ThemeSwitcher,
  type PricingComparisonCellValue,
  type PricingComparisonGroupSpec,
  type UiColorThemeId
} from "@openagentsinc/ui"
import { Schema } from "effect"
import type { Html } from "effect/ui/html"

export type PricingTierId = SubscriptionPlanId | "local" | "pro"

export interface PricingTier {
  readonly id: SubscriptionPlanId
  readonly name: string
  readonly badge?: string | undefined
  readonly featured?: boolean | undefined
  readonly summary: string
  readonly price: string
  readonly cadence: string
  readonly monthlyCreditsUsd: number
  readonly rolloverCapUsd: number
  readonly includedCloudAgents: number
  readonly ctaLabel: string
  readonly ctaHref: string
  readonly secondaryLink?: { readonly label: string; readonly href: string } | undefined
  readonly features: ReadonlyArray<string>
}

export type PricingCellValue =
  | boolean
  | string
  | {
      readonly label: string
      readonly check?: boolean | undefined
      readonly underlined?: boolean | undefined
    }

export interface PricingComparisonRow {
  readonly feature: string
  readonly hint?: string | undefined
  readonly free: PricingCellValue
  readonly plus: PricingCellValue
  readonly super: PricingCellValue
  readonly ultra: PricingCellValue
  readonly payg: PricingCellValue
  readonly enterprise: PricingCellValue
}

export interface PricingComparisonGroup {
  readonly title?: string | undefined
  readonly link?: { readonly label: string; readonly href: string } | undefined
  readonly rows: ReadonlyArray<PricingComparisonRow>
}

export interface PricingFaqItem {
  readonly question: string
  readonly answer: string
}

export const PRICING_HERO = {
  eyebrow: "Pricing",
  headline: "Open-source cloud plans",
  subhead: "Run locally at $0. Scale cloud agents with monthly bonus credits."
} as const

export const PRICING_CLOSING_CTA = {
  headline: "Built for autonomous work.",
  secondLine: "Available today.",
  primaryLabel: "Get started",
  primaryHref: "/chat",
  secondaryLabel: "Contact sales",
  secondaryHref: "/contact?topic=enterprise"
} as const

export const PRICING_TIERS: ReadonlyArray<PricingTier> = [
  {
    id: "free",
    name: "Free / Local",
    summary: "Run local Zeratul and Fenix at $0 with $5.00 starter credits.",
    price: "$0",
    cadence: "forever",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.free.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.free.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.free.includedCloudAgents,
    ctaLabel: "Download",
    ctaHref: "/download",
    features: [
      "Desktop, TUI, web, and offline mobile apps",
      "Local 3-tier Zeratul and Fenix ($0 per token)",
      "$5.00 starter credit on Google or Apple login",
      "Free fast web search and bring your own keys",
      "Self-hosted Slack Socket Mode ($0 compute)"
    ]
  },
  {
    id: "plus",
    name: "Plus",
    summary: "$22 monthly credits (+10% bonus), $10 rollover, one cloud agent.",
    price: "$20",
    cadence: "per month",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.plus.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.plus.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.plus.includedCloudAgents,
    ctaLabel: "Start Plus",
    ctaHref: "/settings/billing?plan=plus",
    features: [
      "$22.00 monthly USD credits (+10% bonus)",
      "Up to $10.00 unused credit rollover",
      "1 persistent cloud agent (4 GB RAM, 25 GB disk)",
      "Unlimited team seats ($0 headcount tax)",
      "300+ cloud models, Tool Gateway, and hybrid GPU offload"
    ]
  },
  {
    id: "super",
    name: "Super",
    badge: "Most popular",
    featured: true,
    summary: "$110 monthly credits (+10% bonus), $50 rollover, two cloud agents.",
    price: "$100",
    cadence: "per month",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.super.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.super.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.super.includedCloudAgents,
    ctaLabel: "Start Super",
    ctaHref: "/settings/billing?plan=super",
    secondaryLink: {
      label: "or add PAYG credits",
      href: "/settings/billing"
    },
    features: [
      "$110.00 monthly USD credits (+10% bonus)",
      "Up to $50.00 unused credit rollover",
      "2 persistent cloud agents (4 GB RAM, 100 GB disk each)",
      "Priority confidential queue and swarm routing",
      "Multiplayer Slack channels with 75% and 95% spend caps"
    ]
  },
  {
    id: "ultra",
    name: "Ultra",
    summary: "$220 monthly credits (+10% bonus), $100 rollover, four cloud agents.",
    price: "$200",
    cadence: "per month",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.ultra.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.ultra.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.ultra.includedCloudAgents,
    ctaLabel: "Start Ultra",
    ctaHref: "/settings/billing?plan=ultra",
    features: [
      "$220.00 monthly USD credits (+10% bonus)",
      "Up to $100.00 unused credit rollover",
      "4 persistent cloud agents (8 GB RAM, 100 GB disk each)",
      "Confidential H100 1M-context burst and K=8 Fenix branches",
      "Private team LoRA hosting and ATIF-v2.0 compliance export"
    ]
  },
  {
    id: "payg",
    name: "PAYG Credits",
    summary: "Prepaid $10 to $1,000 USD credits that never expire.",
    price: "$10+",
    cadence: "prepaid",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.payg.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.payg.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.payg.includedCloudAgents,
    ctaLabel: "Add credits",
    ctaHref: "/settings/billing",
    features: [
      "Prepay $10, $25, $50, $100, or custom USD amount",
      "Credits never expire with zero monthly commitment",
      "Ephemeral cloud sandboxes ($0 while sleeping)",
      "Optional overflow balance for Plus, Super, and Ultra",
      "1% referral credit grant on workspace top-ups"
    ]
  },
  {
    id: "enterprise",
    name: "Enterprise",
    summary: "Dedicated confidential fleet, SSO, CMEK, and 100% self-hostable control.",
    price: "Custom",
    cadence: "annual contract",
    monthlyCreditsUsd: SUBSCRIPTION_PLANS.enterprise.monthlyCreditsUsd,
    rolloverCapUsd: SUBSCRIPTION_PLANS.enterprise.rolloverCapUsd,
    includedCloudAgents: SUBSCRIPTION_PLANS.enterprise.includedCloudAgents,
    ctaLabel: "Contact sales",
    ctaHref: "/contact?topic=enterprise",
    features: [
      "Dedicated H100 confidential GPU and Cloud TPU fleet",
      "Zero Data Retention (ZDR), CMEK, and HIPAA posture",
      "WorkOS SSO, SAML, RBAC, and managed policy locks",
      "Company-Aligned Operators and sovereign LoRA post-training",
      "100% self-hostable open-source control plane and custom SLA"
    ]
  }
] as const

export const PRICING_COMPARISON: ReadonlyArray<PricingComparisonGroup> = [
  {
    rows: [
      {
        feature: "Monthly credits included",
        free: "$0 (+$5 starter)",
        plus: { label: "$22 (+10%)", check: true },
        super: { label: "$110 (+10%)", check: true },
        ultra: { label: "$220 (+10%)", check: true },
        payg: { label: "$10–$1,000", check: true },
        enterprise: { label: "Committed", check: true }
      },
      {
        feature: "Unused credit rollover cap",
        free: false,
        plus: { label: "$10", check: true },
        super: { label: "$50", check: true },
        ultra: { label: "$100", check: true },
        payg: { label: "Never expires", check: true },
        enterprise: { label: "Custom", check: true }
      },
      {
        feature: "Persistent cloud agents",
        hint: "Sleeping cloud agents hibernate at $0 while disks persist.",
        free: false,
        plus: { label: "1 (4G / 25G)", check: true },
        super: { label: "2 (4G / 100G)", check: true },
        ultra: { label: "4 (8G / 100G)", check: true },
        payg: { label: "Ephemeral", check: true, underlined: true },
        enterprise: { label: "Dedicated fleet", check: true }
      },
      {
        feature: "Per-seat headcount tax",
        free: { label: "$0", check: true },
        plus: { label: "$0", check: true },
        super: { label: "$0", check: true },
        ultra: { label: "$0", check: true },
        payg: { label: "$0", check: true },
        enterprise: { label: "Custom", check: true }
      }
    ]
  },
  {
    title: "Models & execution",
    link: { label: "API reference", href: "/docs/api" },
    rows: [
      {
        feature: "Desktop, TUI, web & mobile",
        free: true,
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "Local Zeratul & Fenix ($0/tok)",
        free: true,
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "300+ cloud models & Tool Gateway",
        free: { label: "Starter / BYOK", check: true },
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "Keep going on credits overflow",
        hint: "Optional toggle to draw from prepaid PAYG credits after monthly credits finish.",
        free: false,
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "Private LoRA hosting & K=8 branches",
        free: false,
        plus: false,
        super: false,
        ultra: true,
        payg: false,
        enterprise: true
      }
    ]
  },
  {
    title: "Teams, governance & security",
    link: { label: "Sandbox docs", href: "/docs/sandboxes" },
    rows: [
      {
        feature: "Zero-Secret #authority proxy",
        hint: "Sandboxes never hold raw OAuth tokens or keys in memory or disk.",
        free: true,
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "Member spend caps (75% & 95% alerts)",
        free: false,
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: true
      },
      {
        feature: "Multiplayer @OpenAgents in Slack",
        free: { label: "Socket Mode", check: true },
        plus: true,
        super: true,
        ultra: true,
        payg: true,
        enterprise: { label: "Multi-workspace", check: true }
      },
      {
        feature: "ATIF-v2.0 compliance export",
        free: false,
        plus: false,
        super: false,
        ultra: true,
        payg: false,
        enterprise: true
      },
      {
        feature: "ZDR, CMEK, HIPAA & SAML SSO",
        free: { label: "Local only", check: true },
        plus: false,
        super: false,
        ultra: false,
        payg: false,
        enterprise: true
      }
    ]
  }
] as const

export const PRICING_FAQS: ReadonlyArray<PricingFaqItem> = [
  {
    question: "How do monthly bonus credits and rollover work?",
    answer:
      "Plus ($20/mo), Super ($100/mo), and Ultra ($200/mo) include a 10% monthly credit bonus ($22, $110, and $220). Unused monthly credits roll over up to $10, $50, and $100 on each paid renewal."
  },
  {
    question: "What does Keep going on credits do?",
    answer:
      "Your spend draws expiring starter credits first, then monthly plan and rollover credits. When Keep going on credits is enabled, turns continue on prepaid PAYG credits instead of pausing at 402."
  },
  {
    question: "Do teams pay per user seat?",
    answer:
      "No. Plus, Super, Ultra, and PAYG charge $0 per seat. Unlimited teammates share workspace credits, and owners can set per-member USD spend caps with 75% and 95% alerts."
  },
  {
    question: "What happens while persistent cloud agents sleep?",
    answer:
      "Sleeping cloud agents hibernate at $0 compute cost while preserving workspace disks (25 GB on Plus, 100 GB on Super and Ultra). Background status polls never wake sleeping containers."
  },
  {
    question: "How does Free / Local differ from Enterprise self-hosted?",
    answer:
      "Free / Local runs on your personal Mac, Linux, or mobile hardware at $0 per token. Enterprise adds dedicated GPU/TPU fleets, WorkOS SAML SSO, CMEK, ZDR, and managed policy enforcement."
  },
  {
    question: "How do we start an Enterprise deployment?",
    answer:
      "Reach out at /contact with your team size, preferred deployment model (Cloud, Hybrid, or 100% self-hosted), and compliance requirements."
  }
] as const

export const PricingColorThemeSchema = Schema.Literals(["psionic", "darklit", "arcade"])

export const PricingPagePropsSchema = Schema.Struct({
  activeTheme: PricingColorThemeSchema,
  selectedPlanId: Schema.optional(SubscriptionPlanIdSchema)
})
export type PricingPageProps = typeof PricingPagePropsSchema.Type

export type PricingPageMsg =
  | { readonly _tag: "ThemeSelected"; readonly theme: UiColorThemeId }
  | { readonly _tag: "PlanSelected"; readonly planId: SubscriptionPlanId }

const toUiComparisonCell = (cell: PricingCellValue): PricingComparisonCellValue => {
  if (typeof cell === "boolean" || typeof cell === "string") return cell
  return {
    included: cell.check ?? true,
    label: cell.label,
    ...(cell.underlined !== undefined ? { underlined: cell.underlined } : {})
  }
}

export const PRICING_COMPARISON_SPECS: ReadonlyArray<PricingComparisonGroupSpec> =
  PRICING_COMPARISON.map((group) => ({
    ...(group.title !== undefined ? { title: group.title } : {}),
    ...(group.link !== undefined ? { link: group.link } : {}),
    rows: group.rows.map((row) => ({
      feature: row.feature,
      ...(row.hint !== undefined ? { hint: row.hint } : {}),
      values: [
        toUiComparisonCell(row.free),
        toUiComparisonCell(row.plus),
        toUiComparisonCell(row.super),
        toUiComparisonCell(row.ultra),
        toUiComparisonCell(row.payg),
        toUiComparisonCell(row.enterprise)
      ]
    }))
  }))

export const renderPricingCoalesceView = <Msg extends PricingPageMsg>(
  h: Html.H<Msg>,
  props: PricingPageProps
) =>
  h.main
    .class("oa-pricing-coalesce-page")
    .attrs({
      "data-color-theme": props.activeTheme,
      "data-testid": "coalesce-pricing-page"
    })
    .children(
      h.header.class("oa-pricing-hero").children(
        h.div.class("oa-pricing-toolbar").children(
          h.div.class("oa-pricing-kicker").children(
            RingGlyph(h, { state: "active", size: 12, decorative: true }),
            InlinePair(h, {
              primary: "USD credits",
              muted: "Zero seat tax",
              separator: "·"
            })
          ),
          ThemeSwitcher(h, {
            value: props.activeTheme,
            size: "sm",
            syncDocument: true,
            persist: true,
            label: "Theme",
            testId: "pricing-theme-switcher",
            onChange: (theme) => ({ _tag: "ThemeSelected", theme }) as Msg
          })
        ),
        h.h1.class("oa-pricing-title").children(PRICING_HERO.headline),
        h.p.class("oa-pricing-subhead").children(PRICING_HERO.subhead)
      ),
      PricingTierGrid(h, {
        columns: 3,
        variant: "joined",
        testId: "pricing-tier-grid",
        children: PRICING_TIERS.map((tier) =>
          PricingTierCard(h, {
            key: tier.id,
            name: tier.name,
            ...(tier.badge !== undefined ? { badge: tier.badge } : {}),
            ...(tier.featured !== undefined ? { featured: tier.featured } : {}),
            summary: tier.summary,
            price: tier.price,
            cadence: tier.cadence,
            cta: {
              label: tier.ctaLabel,
              href: tier.ctaHref,
              testId: `pricing-cta-${tier.id}`
            },
            ...(tier.secondaryLink !== undefined ? { secondaryLink: tier.secondaryLink } : {}),
            features: tier.features,
            testId: `pricing-card-${tier.id}`
          })
        )
      }),
      PricingComparisonTable(h, {
        featureHeader: "Features",
        tiers: PRICING_TIERS.map((t) => t.name),
        groups: PRICING_COMPARISON_SPECS,
        footerCtas: PRICING_TIERS.map((tier) => ({
          label: tier.ctaLabel,
          href: tier.ctaHref,
          ...(tier.featured !== undefined ? { featured: tier.featured } : {}),
          ...(tier.secondaryLink !== undefined ? { secondaryLink: tier.secondaryLink } : {}),
          testId: `pricing-foot-cta-${tier.id}`
        })),
        testId: "pricing-comparison-table"
      }),
      PricingFaq(h, {
        title: "Frequently asked questions",
        subtitle: "Questions on plans or self-hosted fleets?",
        items: PRICING_FAQS,
        testId: "pricing-faq"
      }),
      PricingClosingCta(h, {
        headline: PRICING_CLOSING_CTA.headline,
        secondLine: PRICING_CLOSING_CTA.secondLine,
        primaryCta: {
          label: PRICING_CLOSING_CTA.primaryLabel,
          href: PRICING_CLOSING_CTA.primaryHref,
          testId: "pricing-closing-primary"
        },
        secondaryCta: {
          label: PRICING_CLOSING_CTA.secondaryLabel,
          href: PRICING_CLOSING_CTA.secondaryHref,
          testId: "pricing-closing-secondary"
        },
        testId: "pricing-closing"
      })
    )

export const PricingPage = CoalescePage.define({
  component: "PricingPage",
  theme: "psionic",
  title: "OpenAgents Pricing",
  propsSchema: PricingPagePropsSchema,
  render: renderPricingCoalesceView
})

const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const CHECK_CIRCLE_SVG =
  `<svg class="oa-pricing-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 12.2l2 2 4-4.2"/></svg>`

const CROSS_SVG =
  `<svg class="oa-pricing-cross" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 7L7 17"/><path d="M7 7l10 10"/></svg>`

const INFO_SVG =
  `<svg class="oa-pricing-info" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`

const ARROW_RIGHT_SVG =
  `<svg class="oa-pricing-group-arrow" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>`

const renderCell = (value: PricingCellValue, tierName: string): string => {
  if (value === true) {
    return `<span class="oa-pricing-cell">${CHECK_CIRCLE_SVG}<span class="sr-only">Included in ${escapeHtml(tierName)}</span></span>`
  }
  if (value === false) {
    return `<span class="oa-pricing-cell">${CROSS_SVG}<span class="sr-only">Not included in ${escapeHtml(tierName)}</span></span>`
  }
  if (typeof value === "string") {
    return `<span class="oa-pricing-cell"><span class="oa-pricing-cell-text">${escapeHtml(value)}</span></span>`
  }
  const textClass = value.underlined
    ? "oa-pricing-cell-text oa-pricing-cell-underlined"
    : "oa-pricing-cell-text"
  return (
    `<span class="oa-pricing-cell">` +
    (value.check ? CHECK_CIRCLE_SVG : "") +
    `<span class="${textClass}">${escapeHtml(value.label)}</span>` +
    `</span>`
  )
}

export const PRICING_PAGE_CSS = `
      body[data-layout="pricing"] main { max-width: 1180px; padding: 64px 40px 104px; }
      .oa-pricing-hero { max-width: 680px; margin: 0 auto 56px; text-align: center; }
      .oa-pricing-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 16px; margin-bottom: 20px; }
      .oa-pricing-kicker { display: inline-flex; align-items: center; gap: 8px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-pricing-theme-row { display: inline-flex; align-items: center; gap: 4px; padding: 2px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-0); }
      .oa-pricing-theme-btn { height: 28px; padding: 0 10px; border: 0; border-radius: var(--oa-radius-full); background: transparent; color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; cursor: pointer; }
      .oa-pricing-theme-btn[aria-selected="true"] { background: var(--oa-surface-2); color: var(--oa-ink-primary); }
      body[data-layout="pricing"] h1.oa-pricing-title { margin: 0 0 16px; color: var(--oa-ink-primary); font-size: 52px; line-height: 56px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-subhead { margin: 0; color: var(--oa-ink-muted); font-size: 16px; line-height: 24px; text-wrap: pretty; }

      .oa-pricing-tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: stretch; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-composer); overflow: hidden; background: var(--oa-surface-0); }
      .oa-pricing-card { display: flex; flex-direction: column; padding: 28px 24px 24px; background: var(--oa-surface-0); border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-card:nth-child(-n+3) { border-top: 0; }
      .oa-pricing-card:not(:nth-child(3n+1)) { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-card[data-featured="true"] { background: var(--oa-surface-1); }
      .oa-pricing-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .oa-pricing-tier-name { margin: 0; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; font-weight: 500; letter-spacing: -0.018em; }
      .oa-pricing-badge { display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border: 1px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-full); color: var(--oa-ink-primary); font-size: 12px; line-height: 16px; font-weight: 500; white-space: nowrap; }
      .oa-pricing-price-row { display: flex; align-items: baseline; gap: 8px; margin: 18px 0 0; font-variant-numeric: tabular-nums; }
      .oa-pricing-price { color: var(--oa-ink-primary); font-size: 32px; line-height: 38px; font-weight: 500; letter-spacing: -0.03em; }
      .oa-pricing-cadence { color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-pricing-tier-summary { margin: 12px 0 0; color: var(--oa-ink-muted); font-size: 13px; line-height: 20px; min-height: 44px; }
      .oa-pricing-list { display: flex; flex-direction: column; gap: 10px; margin: 20px 0 0; padding: 20px 0 0; border-top: 1px solid var(--oa-hairline-subtle); list-style: none; }
      .oa-pricing-list li { display: flex; align-items: flex-start; gap: 10px; margin: 0; color: var(--oa-ink-body); font-size: 13px; line-height: 20px; }
      .oa-pricing-card-foot { display: flex; flex-direction: column; align-items: center; gap: 10px; min-height: 76px; margin-top: auto; padding-top: 24px; }
      .oa-pricing-cta { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 38px; padding: 0 18px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-cta:hover, .oa-pricing-cta:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-cta[data-variant="primary"], .oa-pricing-card[data-featured="true"] .oa-pricing-cta { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-cta[data-variant="primary"]:hover, .oa-pricing-card[data-featured="true"] .oa-pricing-cta:hover { opacity: 0.9; background: var(--oa-ink-primary); }
      .oa-pricing-cta-sub { color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-cta-sub:hover, .oa-pricing-cta-sub:focus-visible { color: var(--oa-ink-primary); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--oa-hairline-strong); }
      .oa-pricing-check { flex: none; margin-top: 2px; color: var(--oa-ink-primary); }
      .oa-pricing-cross { flex: none; color: var(--oa-ink-faint); }
      .oa-pricing-info { flex: none; color: var(--oa-ink-faint); transition: color var(--oa-dur-fast) var(--oa-ease); }

      .oa-pricing-compare-section { margin-top: 88px; }
      .oa-pricing-compare-wrap { width: 100%; overflow-x: auto; }
      table.oa-pricing-compare { display: table; width: 100%; min-width: 860px; margin: 0; border-collapse: separate; border-spacing: 0; table-layout: fixed; overflow: visible; font-size: 13px; line-height: 18px; }
      .oa-pricing-compare thead th { position: sticky; top: 0; z-index: 2; padding: 18px 12px; border-bottom: 1px solid var(--oa-hairline); background: var(--oa-void); color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; letter-spacing: -0.015em; font-weight: 500; text-align: left; vertical-align: middle; }
      .oa-pricing-compare thead th:first-child { width: 26%; padding-left: 12px; }
      .oa-pricing-compare tbody tr.oa-pricing-group-row th { padding: 44px 12px 14px; border-bottom: 0; background: transparent; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; letter-spacing: -0.02em; font-weight: 500; vertical-align: middle; }
      .oa-pricing-group-head { display: inline-flex; align-items: baseline; gap: 16px; }
      .oa-pricing-group-link { display: inline-flex; align-items: center; gap: 5px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 400; text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-group-link:hover, .oa-pricing-group-link:focus-visible { color: var(--oa-ink-primary); text-decoration: none; }
      .oa-pricing-group-arrow { display: block; flex: none; transition: transform var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-group-link:hover .oa-pricing-group-arrow { transform: translateX(2px); }

      .oa-pricing-compare tbody tr.oa-pricing-row td { padding: 12px; border-bottom: 0; color: var(--oa-ink-body); vertical-align: middle; transition: background-color var(--oa-dur-fast) var(--oa-ease), color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-compare tbody tr.oa-pricing-row td:first-child { padding-left: 12px; color: var(--oa-ink-muted); border-radius: var(--oa-radius-control) 0 0 var(--oa-radius-control); }
      .oa-pricing-compare tbody tr.oa-pricing-row td + td { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-compare tbody tr.oa-pricing-row td:last-child { border-radius: 0 var(--oa-radius-control) var(--oa-radius-control) 0; }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover td { background: var(--oa-surface-1); }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover td:first-child { color: var(--oa-ink-primary); }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover .oa-pricing-info { color: var(--oa-ink-muted); }
      .oa-pricing-compare tbody tr.oa-pricing-row:first-child td { padding-top: 20px; }
      .oa-pricing-feature-cell { display: inline-flex; align-items: center; gap: 6px; }
      .oa-pricing-hint { display: inline-flex; align-items: center; cursor: help; }
      .oa-pricing-cell { display: inline-flex; align-items: center; gap: 6px; }
      .oa-pricing-cell .oa-pricing-check { margin-top: 0; }
      .oa-pricing-cell-text { color: var(--oa-ink-body); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
      .oa-pricing-cell-underlined { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; text-decoration-color: var(--oa-hairline-strong); }

      .oa-pricing-compare tfoot td { padding: 28px 12px 0; border-bottom: 0; vertical-align: top; }
      .oa-pricing-foot-action { display: flex; flex-direction: column; align-items: center; gap: 8px; }

      .oa-pricing-faq-section { margin-top: 96px; padding-top: 56px; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-section-head { margin-bottom: 32px; }
      .oa-pricing-section-title { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 24px; line-height: 30px; letter-spacing: -0.024em; font-weight: 500; }
      .oa-pricing-section-sub { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }
      .oa-pricing-faq-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 36px 56px; margin: 0; }
      .oa-pricing-faq-item dt { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; font-weight: 500; letter-spacing: -0.015em; }
      .oa-pricing-faq-item dd { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }

      .oa-pricing-closing { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; margin-top: 104px; padding: 72px 24px 40px; border-top: 1px solid var(--oa-hairline-subtle); text-align: center; }
      .oa-pricing-closing-title { margin: 0; color: var(--oa-ink-primary); font-size: 48px; line-height: 52px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-closing-actions { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px; }
      .oa-pricing-closing-btn { display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 22px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-closing-btn:hover, .oa-pricing-closing-btn:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-closing-btn[data-variant="primary"] { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-closing-btn[data-variant="primary"]:hover { opacity: 0.9; background: var(--oa-ink-primary); }

      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

      @media (max-width: 960px) {
        .oa-pricing-tiers { grid-template-columns: 1fr; max-width: 520px; margin: 0 auto; }
        .oa-pricing-card, .oa-pricing-card:not(:nth-child(3n+1)) { border-left: 0; border-top: 1px solid var(--oa-hairline-subtle); }
        .oa-pricing-card:first-child { border-top: 0; }
        .oa-pricing-faq-grid { grid-template-columns: 1fr; gap: 28px; }
      }
      @media (max-width: 720px) {
        body[data-layout="pricing"] main { padding: 40px 24px 72px; }
        body[data-layout="pricing"] h1.oa-pricing-title { font-size: 36px; line-height: 40px; }
        .oa-pricing-closing { margin-top: 72px; padding: 56px 12px 24px; }
        .oa-pricing-closing-title { font-size: 32px; line-height: 36px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .oa-pricing-cta, .oa-pricing-cta-sub, .oa-pricing-group-link, .oa-pricing-group-arrow, .oa-pricing-compare tbody tr.oa-pricing-row td, .oa-pricing-closing-btn { transition: none; }
      }
`

export const renderPricingMainHtml = (
  defaultTheme: UiColorThemeId = "psionic"
): string => {
  const themeButtonsHtml = (["psionic", "darklit", "arcade"] as const)
    .map((id) => {
      const label = id === "psionic" ? "Psionic" : id === "darklit" ? "Darklit" : "Arcade"
      const active = id === defaultTheme
      return (
        `<button type="button" role="tab" class="oa-pricing-theme-btn"` +
        ` data-pricing-theme="${id}" aria-selected="${active ? "true" : "false"}"` +
        ` onclick="document.documentElement.setAttribute('data-color-theme','${id}');this.parentElement.querySelectorAll('button').forEach(function(b){b.setAttribute('aria-selected',b.dataset.pricingTheme==='${id}'?'true':'false')})"` +
        `>${label}</button>`
      )
    })
    .join("")

  const cardsHtml = PRICING_TIERS.map((tier) => {
    const badgeHtml =
      tier.badge !== undefined ? `<span class="oa-pricing-badge">${escapeHtml(tier.badge)}</span>` : ""
    const featuresHtml = tier.features
      .map((item) => `<li>${CHECK_CIRCLE_SVG}<span>${escapeHtml(item)}</span></li>`)
      .join("")
    const secondaryHtml =
      tier.secondaryLink !== undefined
        ? `<a class="oa-pricing-cta-sub" href="${escapeHtml(tier.secondaryLink.href)}">${escapeHtml(tier.secondaryLink.label)}</a>`
        : ""
    return (
      `<article class="oa-pricing-card" data-tier="${tier.id}"${tier.featured ? ' data-featured="true"' : ""}>` +
      `<div class="oa-pricing-card-head"><h2 class="oa-pricing-tier-name">${escapeHtml(tier.name)}</h2>${badgeHtml}</div>` +
      `<p class="oa-pricing-price-row"><span class="oa-pricing-price">${escapeHtml(tier.price)}</span><span class="oa-pricing-cadence">${escapeHtml(tier.cadence)}</span></p>` +
      `<p class="oa-pricing-tier-summary">${escapeHtml(tier.summary)}</p>` +
      `<ul class="oa-pricing-list">${featuresHtml}</ul>` +
      `<div class="oa-pricing-card-foot">` +
      `<a class="oa-pricing-cta" href="${escapeHtml(tier.ctaHref)}"${tier.featured ? ' data-variant="primary"' : ""}>${escapeHtml(tier.ctaLabel)}</a>` +
      secondaryHtml +
      `</div>` +
      `</article>`
    )
  }).join("")

  const tableGroupsHtml = PRICING_COMPARISON.map((group) => {
    const linkHtml =
      group.link !== undefined
        ? `<a class="oa-pricing-group-link" href="${escapeHtml(group.link.href)}"><span>${escapeHtml(group.link.label)}</span>${ARROW_RIGHT_SVG}</a>`
        : ""
    const headerRow =
      group.title !== undefined
        ? `<tr class="oa-pricing-group-row"><th colspan="7" scope="colgroup"><span class="oa-pricing-group-head"><span>${escapeHtml(group.title)}</span>${linkHtml}</span></th></tr>`
        : ""
    const rowsHtml = group.rows
      .map((row) => {
        const hintHtml =
          row.hint !== undefined
            ? `<span class="oa-pricing-hint" title="${escapeHtml(row.hint)}" aria-label="${escapeHtml(row.hint)}">${INFO_SVG}</span>`
            : ""
        return (
          `<tr class="oa-pricing-row">` +
          `<td><span class="oa-pricing-feature-cell"><span>${escapeHtml(row.feature)}</span>${hintHtml}</span></td>` +
          `<td>${renderCell(row.free, "Free / Local")}</td>` +
          `<td>${renderCell(row.plus, "Plus")}</td>` +
          `<td>${renderCell(row.super, "Super")}</td>` +
          `<td>${renderCell(row.ultra, "Ultra")}</td>` +
          `<td>${renderCell(row.payg, "PAYG Credits")}</td>` +
          `<td>${renderCell(row.enterprise, "Enterprise")}</td>` +
          `</tr>`
        )
      })
      .join("")
    return headerRow + rowsHtml
  }).join("")

  const footerCtasHtml = PRICING_TIERS.map((tier) => {
    const secondaryHtml =
      tier.secondaryLink !== undefined
        ? `<a class="oa-pricing-cta-sub" href="${escapeHtml(tier.secondaryLink.href)}">${escapeHtml(tier.secondaryLink.label)}</a>`
        : ""
    return (
      `<td><div class="oa-pricing-foot-action">` +
      `<a class="oa-pricing-cta" href="${escapeHtml(tier.ctaHref)}"${tier.featured ? ' data-variant="primary"' : ""}>${escapeHtml(tier.ctaLabel)}</a>` +
      secondaryHtml +
      `</div></td>`
    )
  }).join("")

  const faqHtml = PRICING_FAQS.map(
    (item) =>
      `<div class="oa-pricing-faq-item"><dt>${escapeHtml(item.question)}</dt><dd>${escapeHtml(item.answer)}</dd></div>`
  ).join("")

  const headColsHtml = PRICING_TIERS.map(
    (t) => `<th scope="col">${escapeHtml(t.name)}</th>`
  ).join("")

  return (
    `<main data-color-theme="${escapeHtml(defaultTheme)}">` +
    `<header class="oa-pricing-hero">` +
    `<div class="oa-pricing-toolbar">` +
    `<div class="oa-pricing-theme-row" role="tablist" aria-label="Color theme">${themeButtonsHtml}</div>` +
    `</div>` +
    `<h1 class="oa-pricing-title">${escapeHtml(PRICING_HERO.headline)}</h1>` +
    `<p class="oa-pricing-subhead">${escapeHtml(PRICING_HERO.subhead)}</p>` +
    `</header>` +
    `<section class="oa-pricing-tiers" aria-label="Plans">${cardsHtml}</section>` +
    `<section class="oa-pricing-compare-section" aria-label="Feature comparison">` +
    `<div class="oa-pricing-compare-wrap">` +
    `<table class="oa-pricing-compare">` +
    `<thead><tr><th scope="col">Features</th>${headColsHtml}</tr></thead>` +
    `<tbody>${tableGroupsHtml}</tbody>` +
    `<tfoot><tr><td></td>${footerCtasHtml}</tr></tfoot>` +
    `</table>` +
    `</div>` +
    `</section>` +
    `<section class="oa-pricing-faq-section" aria-label="Frequently asked questions">` +
    `<div class="oa-pricing-section-head">` +
    `<h2 class="oa-pricing-section-title">Frequently asked questions</h2>` +
    `<p class="oa-pricing-section-sub">Questions on plans, team caps, or self-hosted deployments? <a href="/contact">Contact us</a>.</p>` +
    `</div>` +
    `<dl class="oa-pricing-faq-grid">${faqHtml}</dl>` +
    `</section>` +
    `<section class="oa-pricing-closing" aria-label="Get started">` +
    `<h2 class="oa-pricing-closing-title">${escapeHtml(PRICING_CLOSING_CTA.headline)}<br />${escapeHtml(PRICING_CLOSING_CTA.secondLine)}</h2>` +
    `<div class="oa-pricing-closing-actions">` +
    `<a class="oa-pricing-closing-btn" data-variant="primary" href="${escapeHtml(PRICING_CLOSING_CTA.primaryHref)}">${escapeHtml(PRICING_CLOSING_CTA.primaryLabel)}</a>` +
    `<a class="oa-pricing-closing-btn" href="${escapeHtml(PRICING_CLOSING_CTA.secondaryHref)}">${escapeHtml(PRICING_CLOSING_CTA.secondaryLabel)}</a>` +
    `</div>` +
    `</section>` +
    `</main>`
  )
}

const mdCell = (value: PricingCellValue): string => {
  if (value === true) return "Included"
  if (value === false) return "—"
  if (typeof value === "string") return value
  return value.label
}

export const buildPricingMarkdown = (): string => {
  const tiersMd = PRICING_TIERS.map((tier) => {
    const bullets = tier.features.map((f) => `- ${f}`).join("\n")
    return `## ${tier.name} — ${tier.price} (${tier.cadence})\n\n${tier.summary}\n\n${bullets}`
  }).join("\n\n")

  const tablesMd = PRICING_COMPARISON.map((group) => {
    const heading = group.title ?? "Overview"
    const rows = group.rows
      .map(
        (r) =>
          `| ${r.feature} | ${mdCell(r.free)} | ${mdCell(r.plus)} | ${mdCell(r.super)} | ${mdCell(r.ultra)} | ${mdCell(r.payg)} | ${mdCell(r.enterprise)} |`
      )
      .join("\n")
    return (
      `### ${heading}\n\n` +
      `| Features | Free / Local | Plus ($20) | Super ($100) | Ultra ($200) | PAYG | Enterprise |\n` +
      `| --- | --- | --- | --- | --- | --- | --- |\n` +
      rows
    )
  }).join("\n\n")

  const faqMd = PRICING_FAQS.map((q) => `### ${q.question}\n\n${q.answer}`).join("\n\n")

  return `# ${PRICING_HERO.headline}\n\n${PRICING_HERO.subhead}\n\n${tiersMd}\n\n## Features\n\n${tablesMd}\n\n## Frequently asked questions\n\n${faqMd}`
}
