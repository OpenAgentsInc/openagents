/**
 * Canonical OpenAgents Pricing data & Darklit v2 HTML / Markdown renderers.
 *
 * Grounded directly in `docs/pro/README.md`, `docs/pro/SLACK_AGENT_SPEC.md`,
 * and `docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md`.
 *
 * Three tiers:
 *   1. Free / Local ($0 Apache-2.0 on your own hardware)
 *   2. Pro (Pay-as-you-go USD credits, zero per-seat tax)
 *   3. Enterprise (Dedicated infrastructure, compliance & company-aligned operators)
 */

export interface PricingTier {
  readonly id: "local" | "pro" | "enterprise"
  readonly name: string
  readonly badge?: string | undefined
  readonly featured?: boolean | undefined
  readonly summary: string
  readonly price: string
  readonly cadence: string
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
  readonly local: PricingCellValue
  readonly pro: PricingCellValue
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
  headline: "Pricing",
  subhead:
    "Use OpenAgents locally for free. Add prepaid USD credits for cloud sandboxes, multiplayer Slack agents, and team memory."
} as const

export const PRICING_CLOSING_CTA = {
  headline: "Built for autonomous work.",
  secondLine: "Available today.",
  primaryLabel: "Get started",
  primaryHref: "/chat",
  secondaryLabel: "Contact sales",
  secondaryHref: "mailto:enterprise@openagents.com?subject=OpenAgents%20Enterprise"
} as const

export const PRICING_TIERS: ReadonlyArray<PricingTier> = [
  {
    id: "local",
    name: "Free / Local",
    summary: "Apache-2.0 open source on your own hardware with zero compute fees.",
    price: "$0",
    cadence: "forever",
    ctaLabel: "Download",
    ctaHref: "/download",
    features: [
      "Desktop, web, CLI, iOS, and Android apps",
      "Local Psionic inference ($0 per token on Apple Silicon & CUDA)",
      "Agent Q in local macOS Micro-VM and Linux seccomp worlds",
      "Bring your own API keys (BYOK)",
      "Local hash-chained memory ledger, diffs, and terminal",
      "Self-hosted Slack Agent via Socket Mode ($0 compute)"
    ]
  },
  {
    id: "pro",
    name: "Pro",
    badge: "Most popular",
    featured: true,
    summary: "Pay-as-you-go USD credits for cloud sandboxes, Slack teams, and shared projects.",
    price: "USD credits",
    cadence: "pay as you go",
    ctaLabel: "Get started",
    ctaHref: "/chat",
    secondaryLink: {
      label: "or contact sales",
      href: "mailto:enterprise@openagents.com?subject=OpenAgents%20Pro"
    },
    features: [
      "Everything in Free / Local",
      "Zero per-user headcount tax — pay only for model & sandbox usage",
      "Ephemeral cloud sandboxes ($0 while idle, durable output files)",
      "OpenAgents in Slack (@OpenAgents) with multiplayer thread steering",
      "Shared projects, scoped memory RAG, and live MCP Apps canvases",
      "Zero-Secret Agent Proxy, encrypted Vaults, and Action Review approvals",
      "Full /v1 Messages, Batches & Managed Agents API parity",
      "Team & per-channel monthly USD spend caps with 75% and 95% alerts"
    ]
  },
  {
    id: "enterprise",
    name: "Enterprise",
    summary: "Dedicated fleet, Zero Data Retention, SSO/RBAC, and company-aligned operators.",
    price: "Custom",
    cadence: "annual contract",
    ctaLabel: "Contact sales",
    ctaHref: "mailto:enterprise@openagents.com?subject=OpenAgents%20Enterprise",
    features: [
      "Everything in Pro",
      "Company-Aligned Operators with dedicated role email & Promise Ledger",
      "Self-hosted Agent Q fleet with Zero Data Retention (ZDR)",
      "Customer-managed encryption keys (CMEK) & HIPAA / PHI posture",
      "WorkOS SSO / SAML, RBAC capability gating, and Slack Connect taint rules",
      "Sovereign company-alignment LoRA post-training on Psionic",
      "Compliance session export (JSONL / ATIF-v1.8) for SIEM & eDiscovery",
      "Dedicated SLA, architecture support, and custom deployment"
    ]
  }
] as const

export const PRICING_COMPARISON: ReadonlyArray<PricingComparisonGroup> = [
  {
    rows: [
      {
        feature: "Team members",
        local: { label: "Unlimited", check: true },
        pro: { label: "Unlimited", check: true },
        enterprise: { label: "Unlimited", check: true }
      },
      {
        feature: "Local model inference",
        local: { label: "$0 / token", check: true },
        pro: { label: "$0 / token", check: true },
        enterprise: { label: "$0 / token", check: true }
      },
      {
        feature: "Cloud sandboxes",
        hint: "Idle cloud Micro-VMs hibernate automatically at $0 while durable output files persist in /v1/files.",
        local: false,
        pro: { label: "Usage-based", check: true, underlined: true },
        enterprise: { label: "Dedicated fleet", check: true }
      },
      {
        feature: "Enrolled Agent Q hosts",
        local: { label: "Single host", check: true },
        pro: { label: "Team fleet", check: true },
        enterprise: { label: "Unlimited", check: true }
      }
    ]
  },
  {
    title: "Core & execution",
    link: { label: "API reference", href: "/docs/api" },
    rows: [
      {
        feature: "Desktop, web, CLI, iOS & Android apps",
        local: true,
        pro: true,
        enterprise: true
      },
      {
        feature: "Local Psionic Qwen 4 & Inkling 2",
        local: true,
        pro: true,
        enterprise: true
      },
      {
        feature: "Bring your own API keys (BYOK)",
        local: true,
        pro: true,
        enterprise: true
      },
      {
        feature: "Managed cloud inference (USD credits)",
        local: false,
        pro: { label: "Usage-based", check: true, underlined: true },
        enterprise: { label: "Committed volume", check: true }
      },
      {
        feature: "Full /v1 Messages, Batches & Managed Agents API",
        local: { label: "Loopback", check: true },
        pro: true,
        enterprise: { label: "Custom limits", check: true }
      },
      {
        feature: "Step-Zero probe battery & Exact Cores",
        hint: "Self-checking tool calls and verified code execution with full receipts.",
        local: true,
        pro: true,
        enterprise: true
      }
    ]
  },
  {
    title: "Slack & multiplayer",
    rows: [
      {
        feature: "OpenAgents in Slack (@OpenAgents)",
        local: { label: "Socket Mode", check: true },
        pro: { label: "Unlimited channels", check: true },
        enterprise: { label: "Multi-workspace", check: true }
      },
      {
        feature: "Zero-mention thread steering (< 5 ms)",
        hint: "Follow up naturally in an active agent thread without repeating @OpenAgents.",
        local: true,
        pro: true,
        enterprise: true
      },
      {
        feature: "Ambient channel triage & thread summaries",
        local: false,
        pro: { label: "Usage-based", check: true, underlined: true },
        enterprise: true
      },
      {
        feature: "Multi-department personas (@Q-Eng, @Q-Data, @Q-Ops)",
        local: false,
        pro: true,
        enterprise: true
      },
      {
        feature: "Shared projects, Work Graph & live MCP Apps canvases",
        local: { label: "Local", check: true },
        pro: true,
        enterprise: true
      },
      {
        feature: "Slack Connect external taint isolation",
        hint: "Forces read-only execution and strips internal Vault tools whenever external guests join a channel.",
        local: false,
        pro: false,
        enterprise: true
      }
    ]
  },
  {
    title: "Company-Aligned Operators",
    link: { label: "Agent docs", href: "/docs/agents" },
    rows: [
      {
        feature: "Role, Mission & First-Month Goals contract",
        local: false,
        pro: { label: "Optional", check: true },
        enterprise: true
      },
      {
        feature: "Dedicated role email inbox & calendar loop",
        local: false,
        pro: { label: "Usage-based", check: true, underlined: true },
        enterprise: true
      },
      {
        feature: "Promise Ledger & proactive deadline nudges",
        local: false,
        pro: true,
        enterprise: true
      },
      {
        feature: "Scoped memory ledger & ACL-before-rank hybrid RAG",
        local: { label: "Local", check: true },
        pro: { label: "User, Project & Team", check: true },
        enterprise: { label: "Org-wide sovereign", check: true }
      },
      {
        feature: "Sovereign company-alignment LoRA on Psionic",
        hint: "Fine-tune lightweight Psionic adapters on your own verified company workflows without data leaving your fleet.",
        local: false,
        pro: false,
        enterprise: true
      },
      {
        feature: "Two-tier ambient room voice",
        local: false,
        pro: false,
        enterprise: true
      }
    ]
  },
  {
    title: "Security & governance",
    link: { label: "Sandbox docs", href: "/docs/sandboxes" },
    rows: [
      {
        feature: "Zero-Secret #authority Agent Proxy",
        hint: "Sandboxes never hold raw credentials on disk or in environment variables.",
        local: true,
        pro: true,
        enterprise: true
      },
      {
        feature: "Write-only encrypted Vaults",
        local: { label: "Keychain", check: true },
        pro: { label: "AES-256-GCM", check: true },
        enterprise: { label: "CMEK & rotation", check: true }
      },
      {
        feature: "Pre-execution Action Review & approvals",
        local: true,
        pro: true,
        enterprise: { label: "Custom #authority", check: true }
      },
      {
        feature: "Workload identity (AWS OIDC, GCP WIF, OAuth 2.1)",
        local: false,
        pro: true,
        enterprise: true
      },
      {
        feature: "SSO & identity",
        local: false,
        pro: { label: "WorkOS", check: true },
        enterprise: { label: "WorkOS + SAML", check: true }
      },
      {
        feature: "RBAC capability gating",
        local: false,
        pro: false,
        enterprise: true
      },
      {
        feature: "Zero Data Retention (ZDR) & HIPAA / PHI mode",
        local: true,
        pro: false,
        enterprise: true
      },
      {
        feature: "Compliance JSONL & ATIF-v1.8 export",
        local: false,
        pro: false,
        enterprise: true
      }
    ]
  },
  {
    title: "Billing & support",
    rows: [
      {
        feature: "Per-seat headcount tax",
        local: { label: "$0", check: true },
        pro: { label: "$0 (credits only)", check: true },
        enterprise: { label: "Custom", check: true }
      },
      {
        feature: "Team & per-channel monthly USD spend caps",
        local: false,
        pro: { label: "Hard caps + alerts", check: true },
        enterprise: { label: "Org-wide + chargeback", check: true }
      },
      {
        feature: "Priority support & account architect",
        local: false,
        pro: false,
        enterprise: true
      },
      {
        feature: "Custom terms & uptime SLA",
        local: false,
        pro: false,
        enterprise: true
      }
    ]
  }
] as const

export const PRICING_FAQS: ReadonlyArray<PricingFaqItem> = [
  {
    question: "How do Pro USD credits work?",
    answer:
      "Prepay a USD credit balance and pay published model token and cloud sandbox active-second rates. Every turn receipt reports exact token counts and USD spend, and idle cloud sandboxes hibernate automatically so they cost $0."
  },
  {
    question: "Is there a per-user seat fee for Slack?",
    answer:
      "No. OpenAgents Pro charges zero per-Slack-user headcount tax. Channel runs draw from your team's shared USD credit balance, and channels bound to self-hosted Agent Q hardware incur $0.00 compute charges."
  },
  {
    question: "What happens when a monthly spend cap is hit?",
    answer:
      "In-flight turns finish cleanly, push their git branch, and persist output files to /v1/files. Subsequent requests pause politely with a one-click Request Cap Increase approval card for a Team Owner."
  },
  {
    question: "How are secrets protected inside sandboxes?",
    answer:
      "Sandboxes never hold raw credentials on disk or in environment variables. Outbound calls pass through the #authority Agent Proxy, which injects write-only AES-256-GCM Vault secrets or short-lived OIDC tokens only for allowlisted hosts and methods."
  },
  {
    question: "What is the difference between Free / Local and Enterprise self-hosted?",
    answer:
      "Free / Local runs on your own machine under Apache-2.0. Enterprise lets organizations enroll dedicated Mac Studio or GPU fleets with WorkOS SSO, RBAC, Zero Data Retention, CMEK, compliance JSONL exports, and sovereign company-alignment LoRAs."
  },
  {
    question: "How do we start an Enterprise deployment?",
    answer:
      "Email enterprise@openagents.com with your team size, preferred deployment mode (Cloud, Hybrid, or Self-Hosted ZDR), and security requirements."
  }
] as const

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
      body[data-layout="pricing"] main { max-width: 1080px; padding: 64px 40px 104px; }
      .oa-pricing-hero { max-width: 620px; margin: 0 auto 56px; text-align: center; }
      body[data-layout="pricing"] h1.oa-pricing-title { margin: 0 0 16px; color: var(--oa-ink-primary); font-size: 52px; line-height: 56px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-subhead { margin: 0; color: var(--oa-ink-muted); font-size: 16px; line-height: 24px; text-wrap: pretty; }

      .oa-pricing-tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: stretch; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-composer); overflow: hidden; background: var(--oa-surface-0); }
      .oa-pricing-card { display: flex; flex-direction: column; padding: 32px 28px 28px; background: var(--oa-surface-0); }
      .oa-pricing-card + .oa-pricing-card { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-card[data-featured="true"] { background: var(--oa-surface-1); }
      .oa-pricing-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .oa-pricing-tier-name { margin: 0; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; font-weight: 500; letter-spacing: -0.018em; }
      .oa-pricing-badge { display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border: 1px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-full); color: var(--oa-ink-primary); font-size: 12px; line-height: 16px; font-weight: 500; white-space: nowrap; }
      .oa-pricing-price-row { display: flex; align-items: baseline; gap: 8px; margin: 18px 0 0; font-variant-numeric: tabular-nums; }
      .oa-pricing-price { color: var(--oa-ink-primary); font-size: 32px; line-height: 38px; font-weight: 500; letter-spacing: -0.03em; }
      .oa-pricing-cadence { color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-pricing-tier-summary { margin: 12px 0 0; color: var(--oa-ink-muted); font-size: 13px; line-height: 20px; min-height: 60px; }
      .oa-pricing-list { display: flex; flex-direction: column; gap: 12px; margin: 24px 0 0; padding: 24px 0 0; border-top: 1px solid var(--oa-hairline-subtle); list-style: none; }
      .oa-pricing-list li { display: flex; align-items: flex-start; gap: 10px; margin: 0; color: var(--oa-ink-body); font-size: 13px; line-height: 20px; }
      .oa-pricing-card-foot { display: flex; flex-direction: column; align-items: center; gap: 10px; min-height: 92px; margin-top: auto; padding-top: 28px; }
      .oa-pricing-cta { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 38px; padding: 0 18px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-cta:hover, .oa-pricing-cta:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-cta[data-variant="primary"], .oa-pricing-card[data-featured="true"] .oa-pricing-cta { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-cta[data-variant="primary"]:hover, .oa-pricing-card[data-featured="true"] .oa-pricing-cta:hover { opacity: 0.9; background: var(--oa-ink-primary); }
      .oa-pricing-cta-sub { color: var(--oa-ink-muted); font-size: 12px; line-height: 16px; text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-cta-sub:hover, .oa-pricing-cta-sub:focus-visible { color: var(--oa-ink-primary); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--oa-hairline-strong); }
      .oa-pricing-check { flex: none; margin-top: 2px; color: var(--oa-ink-primary); }
      .oa-pricing-cross { flex: none; color: var(--oa-ink-faint); }
      .oa-pricing-info { flex: none; color: var(--oa-ink-faint); transition: color var(--oa-dur-fast) var(--oa-ease); }

      /* Linear-inspired borderless void comparison matrix */
      .oa-pricing-compare-section { margin-top: 88px; }
      .oa-pricing-compare-wrap { width: 100%; overflow-x: clip; }
      table.oa-pricing-compare { display: table; width: 100%; min-width: 680px; margin: 0; border-collapse: separate; border-spacing: 0; table-layout: fixed; overflow: visible; font-size: 13px; line-height: 18px; }
      .oa-pricing-compare thead th { position: sticky; top: 0; z-index: 2; padding: 20px 18px 18px; border-bottom: 1px solid var(--oa-hairline); background: var(--oa-void); color: var(--oa-ink-primary); font-size: 20px; line-height: 26px; letter-spacing: -0.022em; font-weight: 500; text-align: left; vertical-align: middle; }
      .oa-pricing-compare thead th:first-child { width: 34%; padding-left: 12px; }
      .oa-pricing-compare tbody tr.oa-pricing-group-row th { padding: 52px 12px 16px; border-bottom: 0; background: transparent; color: var(--oa-ink-primary); font-size: 20px; line-height: 26px; letter-spacing: -0.022em; font-weight: 500; vertical-align: middle; }
      .oa-pricing-group-head { display: inline-flex; align-items: baseline; gap: 16px; }
      .oa-pricing-group-link { display: inline-flex; align-items: center; gap: 5px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 400; letter-spacing: -0.004em; text-decoration: none; transition: color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-group-link:hover, .oa-pricing-group-link:focus-visible { color: var(--oa-ink-primary); text-decoration: none; }
      .oa-pricing-group-arrow { display: block; flex: none; transition: transform var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-group-link:hover .oa-pricing-group-arrow { transform: translateX(2px); }

      .oa-pricing-compare tbody tr.oa-pricing-row td { padding: 13px 18px; border-bottom: 0; color: var(--oa-ink-body); vertical-align: middle; transition: background-color var(--oa-dur-fast) var(--oa-ease), color var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-compare tbody tr.oa-pricing-row td:first-child { padding-left: 12px; color: var(--oa-ink-muted); border-radius: var(--oa-radius-control) 0 0 var(--oa-radius-control); }
      .oa-pricing-compare tbody tr.oa-pricing-row td + td { border-left: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-compare tbody tr.oa-pricing-row td:last-child { border-radius: 0 var(--oa-radius-control) var(--oa-radius-control) 0; }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover td { background: var(--oa-surface-1); }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover td:first-child { color: var(--oa-ink-primary); }
      .oa-pricing-compare tbody tr.oa-pricing-row:hover .oa-pricing-info { color: var(--oa-ink-muted); }
      .oa-pricing-compare tbody tr.oa-pricing-row:first-child td { padding-top: 24px; }
      .oa-pricing-feature-cell { display: inline-flex; align-items: center; gap: 6px; }
      .oa-pricing-hint { display: inline-flex; align-items: center; cursor: help; }
      .oa-pricing-cell { display: inline-flex; align-items: center; gap: 8px; }
      .oa-pricing-cell .oa-pricing-check { margin-top: 0; }
      .oa-pricing-cell-text { color: var(--oa-ink-body); font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
      .oa-pricing-cell-underlined { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; text-decoration-color: var(--oa-hairline-strong); }

      .oa-pricing-compare tfoot td { padding: 32px 18px 0; border-bottom: 0; vertical-align: top; }
      .oa-pricing-compare tfoot td:first-child { padding-left: 12px; }
      .oa-pricing-foot-action { display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 176px; }

      /* FAQ band */
      .oa-pricing-faq-section { margin-top: 104px; padding-top: 64px; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-section-head { margin-bottom: 32px; }
      .oa-pricing-section-title { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 24px; line-height: 30px; letter-spacing: -0.024em; font-weight: 500; }
      .oa-pricing-section-sub { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }
      .oa-pricing-faq-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 36px 56px; margin: 0; }
      .oa-pricing-faq-item dt { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; font-weight: 500; letter-spacing: -0.015em; }
      .oa-pricing-faq-item dd { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }

      /* Closing editorial CTA band */
      .oa-pricing-closing { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; margin-top: 112px; padding: 72px 24px 40px; border-top: 1px solid var(--oa-hairline-subtle); text-align: center; }
      .oa-pricing-closing-title { margin: 0; color: var(--oa-ink-primary); font-size: 48px; line-height: 52px; letter-spacing: -0.036em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-closing-actions { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px; }
      .oa-pricing-closing-btn { display: inline-flex; align-items: center; justify-content: center; height: 40px; padding: 0 22px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-full); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; white-space: nowrap; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-closing-btn:hover, .oa-pricing-closing-btn:focus-visible { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-closing-btn[data-variant="primary"] { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-closing-btn[data-variant="primary"]:hover { opacity: 0.9; background: var(--oa-ink-primary); }

      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

      @media (max-width: 960px) {
        .oa-pricing-tiers { grid-template-columns: 1fr; max-width: 520px; margin: 0 auto; }
        .oa-pricing-card + .oa-pricing-card { border-left: 0; border-top: 1px solid var(--oa-hairline-subtle); }
        .oa-pricing-faq-grid { grid-template-columns: 1fr; gap: 28px; }
      }
      @media (max-width: 820px) {
        .oa-pricing-compare-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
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

export const renderPricingMainHtml = (): string => {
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
        ? `<tr class="oa-pricing-group-row"><th colspan="4" scope="colgroup"><span class="oa-pricing-group-head"><span>${escapeHtml(group.title)}</span>${linkHtml}</span></th></tr>`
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
          `<td>${renderCell(row.local, "Free / Local")}</td>` +
          `<td>${renderCell(row.pro, "Pro")}</td>` +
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

  return (
    `<main>` +
    `<header class="oa-pricing-hero">` +
    `<h1 class="oa-pricing-title">${escapeHtml(PRICING_HERO.headline)}</h1>` +
    `<p class="oa-pricing-subhead">${escapeHtml(PRICING_HERO.subhead)}</p>` +
    `</header>` +
    `<section class="oa-pricing-tiers" aria-label="Plans">${cardsHtml}</section>` +
    `<section class="oa-pricing-compare-section" aria-label="Feature comparison">` +
    `<div class="oa-pricing-compare-wrap">` +
    `<table class="oa-pricing-compare">` +
    `<thead><tr><th scope="col">Features</th><th scope="col">Free / Local</th><th scope="col">Pro</th><th scope="col">Enterprise</th></tr></thead>` +
    `<tbody>${tableGroupsHtml}</tbody>` +
    `<tfoot><tr><td></td>${footerCtasHtml}</tr></tfoot>` +
    `</table>` +
    `</div>` +
    `</section>` +
    `<section class="oa-pricing-faq-section" aria-label="Frequently asked questions">` +
    `<div class="oa-pricing-section-head">` +
    `<h2 class="oa-pricing-section-title">Frequently asked questions</h2>` +
    `<p class="oa-pricing-section-sub">Questions about credits, Slack teams, or self-hosted deployments? Email <a href="mailto:support@openagents.com">support@openagents.com</a>.</p>` +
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
      .map((r) => `| ${r.feature} | ${mdCell(r.local)} | ${mdCell(r.pro)} | ${mdCell(r.enterprise)} |`)
      .join("\n")
    return `### ${heading}\n\n| Features | Free / Local | Pro | Enterprise |\n| --- | --- | --- | --- |\n${rows}`
  }).join("\n\n")

  const faqMd = PRICING_FAQS.map((q) => `### ${q.question}\n\n${q.answer}`).join("\n\n")

  return `# ${PRICING_HERO.headline}\n\n${PRICING_HERO.subhead}\n\n${tiersMd}\n\n## Features\n\n${tablesMd}\n\n## Frequently asked questions\n\n${faqMd}`
}
