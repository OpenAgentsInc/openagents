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
import { CoalesceApp, CoalescePage, serializeSafePageJson } from "@openagentsinc/coalesce/server"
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
import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"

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
  h.main.children(
    h.div
      .class("oa-pricing-coalesce-page")
      .attrs({
        "data-color-theme": props.activeTheme,
        "data-active-theme": props.activeTheme,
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
  )

export const PricingPage = CoalescePage.define({
  component: "PricingPage",
  theme: "psionic",
  title: "OpenAgents Pricing",
  propsSchema: PricingPagePropsSchema,
  render: renderPricingCoalesceView
})

export const resolvePricingColorTheme = (raw: string | null | undefined): UiColorThemeId =>
  raw === "darklit" || raw === "arcade" ? raw : "psionic"

export const PRICING_COALESCE_APP = CoalesceApp.define({
  name: "openagents-pricing",
  config: { assetVersion: "v1" },
  routes: (router) => {
    router.get("/pricing", (ctx) => {
      const url = new URL(ctx.request.url, "http://localhost")
      const activeTheme = resolvePricingColorTheme(url.searchParams.get("theme"))
      return PricingPage.render(ctx, { activeTheme })
    })
  }
})

export const PRICING_PAGE_CSS = `
      body[data-layout="pricing"] main { max-width: 1180px; padding: 64px 40px 104px; }
      .oa-pricing-coalesce-page { width: 100%; }
      .oa-pricing-hero { max-width: 680px; margin: 0 auto 56px; text-align: center; }
      .oa-pricing-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 16px; margin-bottom: 20px; }
      .oa-pricing-kicker { display: inline-flex; align-items: center; gap: 8px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-inline-pair { display: inline-flex; align-items: baseline; gap: 6px; }
      .oa-inline-pair-primary { color: var(--oa-ink-primary); font-weight: 450; }
      .oa-inline-pair-sep, .oa-inline-pair-muted { color: var(--oa-ink-muted); }
      .oa-ring { display: inline-flex; align-items: center; justify-content: center; color: var(--oa-ink-primary); }
      .oa-word-switcher, .oa-theme-switcher { display: inline-flex; align-items: center; gap: 4px; padding: 2px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-0); }
      .oa-word-switcher button, .oa-theme-switcher button { height: 28px; padding: 0 10px; border: 0; border-radius: var(--oa-radius-full); background: transparent; color: var(--oa-ink-muted); font-family: inherit; font-size: 12px; line-height: 16px; cursor: pointer; }
      .oa-word-switcher button[aria-selected="true"], .oa-word-switcher button[aria-checked="true"], .oa-word-switcher button[data-active="true"], .oa-theme-switcher button[aria-selected="true"], .oa-theme-switcher button[aria-checked="true"], .oa-theme-switcher button[data-active="true"] { background: var(--oa-surface-2); color: var(--oa-ink-primary); }
      body[data-layout="pricing"] h1.oa-pricing-title { margin: 0 0 16px; color: var(--oa-ink-primary); font-size: 52px; line-height: 56px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-subhead { margin: 0; color: var(--oa-ink-muted); font-size: 16px; line-height: 24px; text-wrap: pretty; }

      .oa-pricing-grid-section { width: 100%; }
      .oa-pricing-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: stretch; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-composer); overflow: hidden; background: var(--oa-surface-0); }
      .oa-pricing-card { display: flex; flex-direction: column; padding: 28px 24px 24px; background: var(--oa-surface-0); border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-card:nth-child(-n+3) { border-top: 0; }
      .oa-pricing-card:not(:nth-child(3n+1)) { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-card[data-featured="true"] { background: var(--oa-surface-1); }
      .oa-pricing-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .oa-pricing-card-name { margin: 0; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; font-weight: 500; letter-spacing: -0.018em; }
      .oa-pricing-card-badge { display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border: 1px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-full); color: var(--oa-ink-primary); font-size: 12px; line-height: 16px; font-weight: 500; white-space: nowrap; }
      .oa-pricing-card-price-row { display: flex; align-items: baseline; gap: 8px; margin: 18px 0 0; font-variant-numeric: tabular-nums; }
      .oa-pricing-card-price { color: var(--oa-ink-primary); font-size: 32px; line-height: 38px; font-weight: 500; letter-spacing: -0.03em; }
      .oa-pricing-card-cadence { color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-pricing-card-summary { margin: 12px 0 0; color: var(--oa-ink-muted); font-size: 13px; line-height: 20px; min-height: 44px; }
      .oa-pricing-card-list { display: flex; flex-direction: column; gap: 10px; margin: 20px 0 0; padding: 20px 0 0; border-top: 1px solid var(--oa-hairline-subtle); list-style: none; }
      .oa-pricing-card-item { display: flex; align-items: flex-start; gap: 10px; margin: 0; color: var(--oa-ink-body); font-size: 13px; line-height: 20px; }
      .oa-pricing-card-actions { display: flex; flex-direction: column; align-items: center; gap: 10px; min-height: 76px; margin-top: auto; padding-top: 24px; }
      .oa-pricing-card-cta, .oa-pricing-compare-cta, .oa-pricing-closing-cta { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 38px; padding: 0 18px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-closing-cta { width: auto; height: 40px; padding: 0 22px; }
      .oa-pricing-card-cta:hover, .oa-pricing-card-cta:focus-visible, .oa-pricing-compare-cta:hover, .oa-pricing-closing-cta:hover { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-card-cta[data-variant="primary"], .oa-pricing-card[data-featured="true"] .oa-pricing-card-cta, .oa-pricing-compare-cta[data-variant="primary"], .oa-pricing-closing-cta[data-variant="primary"] { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-card-sublink { margin: 0; font-size: 12px; line-height: 16px; }
      .oa-pricing-card-sublink a { color: var(--oa-ink-muted); text-decoration: none; }
      .oa-pricing-card-sublink a:hover { color: var(--oa-ink-primary); text-decoration: underline; }
      .oa-pricing-card-check, .oa-pricing-compare-check { flex: none; margin-top: 2px; color: var(--oa-ink-primary); }
      .oa-pricing-compare-cross { flex: none; color: var(--oa-ink-faint); }

      .oa-pricing-compare { margin-top: 88px; }
      .oa-pricing-compare-wrap { width: 100%; overflow-x: auto; }
      table.oa-pricing-compare-table { display: table; width: 100%; min-width: 860px; margin: 0; border-collapse: separate; border-spacing: 0; table-layout: fixed; overflow: visible; font-size: 13px; line-height: 18px; }
      .oa-pricing-compare-table thead th { position: sticky; top: 0; z-index: 2; padding: 18px 12px; border-bottom: 1px solid var(--oa-hairline); background: var(--oa-void); color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; letter-spacing: -0.015em; font-weight: 500; text-align: left; vertical-align: middle; }
      .oa-pricing-compare-table thead th:first-child { width: 26%; padding-left: 12px; }
      .oa-pricing-compare-table tbody tr.oa-pricing-compare-group th { padding: 44px 12px 14px; border-bottom: 0; background: transparent; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; letter-spacing: -0.02em; font-weight: 500; vertical-align: middle; }
      .oa-pricing-compare-group-link { display: inline-flex; align-items: center; gap: 5px; margin-left: 16px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 400; text-decoration: none; }
      .oa-pricing-compare-table tbody tr.oa-pricing-compare-row td { padding: 12px; border-bottom: 0; color: var(--oa-ink-body); vertical-align: middle; }
      .oa-pricing-compare-table tbody tr.oa-pricing-compare-row td:first-child { padding-left: 12px; color: var(--oa-ink-muted); border-radius: var(--oa-radius-control) 0 0 var(--oa-radius-control); }
      .oa-pricing-compare-table tbody tr.oa-pricing-compare-row td + td { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-compare-table tbody tr.oa-pricing-compare-row:hover td { background: var(--oa-surface-1); }
      .oa-pricing-compare-val { display: inline-flex; align-items: center; gap: 6px; }
      .oa-pricing-compare-text { color: var(--oa-ink-body); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
      .oa-pricing-compare-table tfoot td { padding: 28px 12px 0; border-bottom: 0; vertical-align: top; }
      .oa-pricing-compare-foot-cell { text-align: center; }

      .oa-pricing-faq { margin-top: 96px; padding-top: 56px; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-section-head { margin-bottom: 32px; }
      .oa-pricing-section-title { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 24px; line-height: 30px; letter-spacing: -0.024em; font-weight: 500; }
      .oa-pricing-section-sub { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }
      .oa-pricing-faq-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 36px 56px; margin: 0; }
      .oa-pricing-faq-q { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; font-weight: 500; letter-spacing: -0.015em; }
      .oa-pricing-faq-a { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }

      .oa-pricing-closing { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; margin-top: 104px; padding: 72px 24px 40px; border-top: 1px solid var(--oa-hairline-subtle); text-align: center; }
      .oa-pricing-closing-heading { display: flex; flex-direction: column; margin: 0; color: var(--oa-ink-primary); font-size: 48px; line-height: 52px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-closing-actions { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px; }

      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

      @media (max-width: 960px) {
        .oa-pricing-grid { grid-template-columns: 1fr; max-width: 520px; margin: 0 auto; }
        .oa-pricing-card, .oa-pricing-card:not(:nth-child(3n+1)) { border-left: 0; border-top: 1px solid var(--oa-hairline-subtle); }
        .oa-pricing-card:first-child { border-top: 0; }
        .oa-pricing-faq-grid { grid-template-columns: 1fr; gap: 28px; }
      }
      @media (max-width: 720px) {
        body[data-layout="pricing"] main { padding: 40px 24px 72px; }
        body[data-layout="pricing"] h1.oa-pricing-title { font-size: 36px; line-height: 40px; }
        .oa-pricing-closing { margin-top: 72px; padding: 56px 12px 24px; }
        .oa-pricing-closing-heading { font-size: 32px; line-height: 36px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .oa-pricing-card-cta, .oa-pricing-compare-cta, .oa-pricing-closing-cta { transition: none; }
      }
`

export const PRICING_PAGE_SCRIPT =
  `<script>(function(){var sw=document.querySelector('[data-testid="pricing-theme-switcher"]');if(!sw)return;sw.addEventListener('click',function(ev){var btn=ev.target&&ev.target.closest?ev.target.closest('button'):null;if(!btn)return;var tid=btn.getAttribute('data-testid')||'';var next=tid.endsWith('-darklit')?'darklit':tid.endsWith('-arcade')?'arcade':tid.endsWith('-psionic')?'psionic':null;if(!next)return;document.documentElement.setAttribute('data-color-theme',next);var root=document.querySelector('[data-testid="coalesce-pricing-page"]');if(root){root.setAttribute('data-color-theme',next);root.setAttribute('data-active-theme',next)}sw.setAttribute('data-active-theme',next);sw.querySelectorAll('button').forEach(function(b){var bt=b.getAttribute('data-testid')||'';var match=bt.endsWith('-'+next);b.setAttribute('aria-checked',match?'true':'false');b.setAttribute('aria-selected',match?'true':'false');if(match)b.setAttribute('data-active','true');else b.removeAttribute('data-active')});try{localStorage.setItem('oa-color-theme',next)}catch(_e){}});})();</script>`

const PricingPageMsgSchema = Schema.Union([
  Schema.TaggedStruct("ThemeSelected", { theme: PricingColorThemeSchema }),
  Schema.TaggedStruct("PlanSelected", { planId: SubscriptionPlanIdSchema })
])

const makePricingSsrComponent = (theme: UiColorThemeId) =>
  Html.component({
    name: "PricingPageSsr",
    model: Schema.Struct({}),
    message: PricingPageMsgSchema
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) => renderPricingCoalesceView(h, { activeTheme: theme })
  })

const prewarmedViewByTheme = new Map<UiColorThemeId, string>()
for (const theme of ["psionic", "darklit", "arcade"] as const) {
  void Effect.runPromise(HtmlServer.renderToHtml(makePricingSsrComponent(theme), {}, { budget: 0 })).then(
    ({ html }) => {
      prewarmedViewByTheme.set(theme, html)
    }
  )
}

const formatCoalescePricingPayload = (
  viewHtml: string,
  defaultTheme: UiColorThemeId,
  requestUrl: string
): string => {
  const safeJson = serializeSafePageJson({
    component: "PricingPage",
    props: { activeTheme: defaultTheme },
    url: requestUrl,
    version: "v1"
  })
  return `${viewHtml}<script id="__COALESCE_PAGE__" type="application/json">${safeJson}</script>`
}

export const renderPricingMainHtmlEffect = (
  defaultTheme: UiColorThemeId = "psionic",
  requestUrl = "/pricing"
): Effect.Effect<string> => {
  const cached = prewarmedViewByTheme.get(defaultTheme)
  if (cached !== undefined) {
    return Effect.succeed(formatCoalescePricingPayload(cached, defaultTheme, requestUrl))
  }
  return HtmlServer.renderToHtml(makePricingSsrComponent(defaultTheme), {}, { budget: 0 }).pipe(
    Effect.map(({ html }) => {
      prewarmedViewByTheme.set(defaultTheme, html)
      return formatCoalescePricingPayload(html, defaultTheme, requestUrl)
    })
  )
}

export const renderPricingMainHtml = (
  defaultTheme: UiColorThemeId = "psionic",
  requestUrl = "/pricing"
): string => {
  const cached = prewarmedViewByTheme.get(defaultTheme)
  if (cached !== undefined) {
    return formatCoalescePricingPayload(cached, defaultTheme, requestUrl)
  }
  return formatCoalescePricingPayload(
    `<main><div class="oa-pricing-coalesce-page" data-color-theme="${defaultTheme}" data-active-theme="${defaultTheme}" data-testid="coalesce-pricing-page"><h1 class="oa-pricing-title">${PRICING_HERO.headline}</h1></div></main>`,
    defaultTheme,
    requestUrl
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
