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
  readonly features: ReadonlyArray<string>
}

export interface PricingComparisonRow {
  readonly feature: string
  readonly local: boolean | string
  readonly pro: boolean | string
  readonly enterprise: boolean | string
}

export interface PricingComparisonGroup {
  readonly title: string
  readonly rows: ReadonlyArray<PricingComparisonRow>
}

export interface PricingFaqItem {
  readonly question: string
  readonly answer: string
}

export const PRICING_HERO = {
  eyebrow: "Pricing",
  headline: "Start local. Scale with credits.",
  subhead:
    "Run open models locally for $0, or add prepaid USD credits for cloud sandboxes, multiplayer Slack agents, and team memory."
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
    ctaLabel: "Contact us",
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
    title: "Execution & compute",
    rows: [
      { feature: "Local Psionic & Agent Q ($0 / token)", local: true, pro: true, enterprise: true },
      { feature: "Ephemeral cloud sandboxes ($0 while idle)", local: false, pro: "Pay as you go", enterprise: "Dedicated" },
      { feature: "Enrolled self-hosted Mac Studio / GPU fleet", local: "Single host", pro: "Team fleet", enterprise: "Unlimited" },
      { feature: "Full /v1 Messages & Managed Agents API", local: "Loopback", pro: true, enterprise: "Custom limits" }
    ]
  },
  {
    title: "Team & Slack collaboration",
    rows: [
      { feature: "OpenAgents in Slack (@OpenAgents)", local: "Socket Mode", pro: "Unlimited channels", enterprise: "Multi-persona & Connect" },
      { feature: "Company-Aligned Operators (Role, Mission, Inbox)", local: false, pro: "Optional", enterprise: true },
      { feature: "Scoped memory ledger & hybrid RAG (ACL-before-rank)", local: "Local", pro: "User, Project & Team", enterprise: "Sovereign + LoRA" },
      { feature: "Live MCP Apps decision canvases & Work Graph", local: "Local", pro: "Shared & revisioned", enterprise: "Shared & revisioned" }
    ]
  },
  {
    title: "Security & governance",
    rows: [
      { feature: "Zero-Secret Agent Proxy & encrypted Vaults", local: "Keychain", pro: "AES-256-GCM", enterprise: "CMEK & keyring rotation" },
      { feature: "Pre-execution Action Review & approvals", local: true, pro: true, enterprise: "Custom #authority policy" },
      { feature: "Workload identity (AWS OIDC, GCP WIF, OAuth 2.1)", local: false, pro: true, enterprise: true },
      { feature: "WorkOS SSO / SAML, RBAC & compliance JSONL export", local: false, pro: false, enterprise: true }
    ]
  },
  {
    title: "Billing & support",
    rows: [
      { feature: "Per-seat headcount tax", local: "$0", pro: "$0 (credits only)", enterprise: "Custom" },
      { feature: "Team & per-channel monthly USD spend caps", local: false, pro: "Hard caps + 75%/95% alerts", enterprise: "Org-wide + chargeback" },
      { feature: "Support & SLA", local: "Community", pro: "Email", enterprise: "Dedicated SLA" }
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

const CHECK_SVG =
  `<svg class="oa-pricing-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>`

const MINUS_SVG =
  `<svg class="oa-pricing-minus" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>`

const renderCell = (value: boolean | string, tierName: string): string => {
  if (value === true) {
    return `${CHECK_SVG}<span class="sr-only">Included in ${escapeHtml(tierName)}</span>`
  }
  if (value === false) {
    return `${MINUS_SVG}<span class="sr-only">Not included in ${escapeHtml(tierName)}</span>`
  }
  return `<span class="oa-pricing-cell-text">${escapeHtml(value)}</span>`
}

export const PRICING_PAGE_CSS = `
      body[data-layout="pricing"] main { max-width: 1080px; padding: 56px 40px 96px; }
      .oa-pricing-hero { max-width: 680px; margin: 0 auto 56px; text-align: center; }
      .oa-pricing-eyebrow { margin: 0 0 12px; color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; font-weight: 500; }
      body[data-layout="pricing"] h1.oa-pricing-title { margin: 0 0 16px; color: var(--oa-ink-primary); font-size: 44px; line-height: 48px; letter-spacing: -0.032em; font-weight: 500; text-wrap: balance; }
      .oa-pricing-subhead { margin: 0; color: var(--oa-ink-body); font-size: 16px; line-height: 24px; text-wrap: pretty; }

      .oa-pricing-tiers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; align-items: stretch; }
      .oa-pricing-card { display: flex; flex-direction: column; padding: 28px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-composer); background: var(--oa-surface-1); }
      .oa-pricing-card[data-featured="true"] { border-color: var(--oa-hairline-strong); background: var(--oa-surface-1); }
      .oa-pricing-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .oa-pricing-tier-name { margin: 0; color: var(--oa-ink-primary); font-size: 18px; line-height: 24px; font-weight: 500; letter-spacing: -0.018em; }
      .oa-pricing-badge { display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border: 1px solid var(--oa-hairline-strong); border-radius: var(--oa-radius-full); color: var(--oa-ink-primary); font-size: 12px; line-height: 16px; font-weight: 500; white-space: nowrap; }
      .oa-pricing-tier-summary { margin: 12px 0 0; color: var(--oa-ink-body); font-size: 13px; line-height: 20px; min-height: 60px; }
      .oa-pricing-price-row { display: flex; align-items: baseline; gap: 8px; margin: 24px 0 0; font-variant-numeric: tabular-nums; }
      .oa-pricing-price { color: var(--oa-ink-primary); font-size: 32px; line-height: 38px; font-weight: 500; letter-spacing: -0.03em; }
      .oa-pricing-cadence { color: var(--oa-ink-muted); font-size: 13px; line-height: 18px; }
      .oa-pricing-cta { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 40px; margin: 24px 0 0; padding: 0 16px; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-control); background: var(--oa-surface-2); color: var(--oa-ink-primary); font-size: 13px; line-height: 18px; font-weight: 500; text-decoration: none; transition: border-color var(--oa-dur-fast) var(--oa-ease), background-color var(--oa-dur-fast) var(--oa-ease), opacity var(--oa-dur-fast) var(--oa-ease); }
      .oa-pricing-cta:hover { border-color: var(--oa-hairline-strong); background: var(--oa-surface-3); text-decoration: none; }
      .oa-pricing-card[data-featured="true"] .oa-pricing-cta { border-color: var(--oa-ink-primary); background: var(--oa-ink-primary); color: var(--oa-ink-inverse); }
      .oa-pricing-card[data-featured="true"] .oa-pricing-cta:hover { opacity: 0.9; background: var(--oa-ink-primary); }
      .oa-pricing-list { display: flex; flex-direction: column; gap: 12px; margin: 28px 0 0; padding: 24px 0 0; border-top: 1px solid var(--oa-hairline-subtle); list-style: none; }
      .oa-pricing-list li { display: flex; align-items: flex-start; gap: 10px; margin: 0; color: var(--oa-ink-body); font-size: 13px; line-height: 20px; }
      .oa-pricing-check { flex: none; margin-top: 2px; color: var(--oa-sem-ok); }
      .oa-pricing-minus { flex: none; color: var(--oa-ink-faint); }

      .oa-pricing-section { margin-top: 88px; }
      .oa-pricing-section-head { margin-bottom: 24px; }
      .oa-pricing-section-title { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 24px; line-height: 30px; letter-spacing: -0.024em; font-weight: 500; }
      .oa-pricing-section-sub { margin: 0; color: var(--oa-ink-muted); font-size: 14px; line-height: 22px; }

      .oa-pricing-table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--oa-hairline); border-radius: var(--oa-radius-card); background: var(--oa-surface-0); }
      table.oa-pricing-table { display: table; width: 100%; min-width: 640px; margin: 0; border-collapse: collapse; table-layout: fixed; font-size: 13px; line-height: 18px; }
      .oa-pricing-table th, .oa-pricing-table td { padding: 14px 20px; border-bottom: 1px solid var(--oa-hairline-subtle); text-align: left; vertical-align: middle; }
      .oa-pricing-table thead th { padding: 18px 20px; border-bottom: 1px solid var(--oa-hairline); color: var(--oa-ink-primary); font-size: 14px; font-weight: 500; background: var(--oa-surface-1); }
      .oa-pricing-table thead th:first-child { width: 40%; color: var(--oa-ink-muted); font-weight: 400; }
      .oa-pricing-table tbody tr.oa-pricing-group-row th { padding: 14px 20px; background: var(--oa-void); color: var(--oa-ink-primary); font-size: 13px; font-weight: 500; border-bottom-color: var(--oa-hairline); }
      .oa-pricing-table tbody td { color: var(--oa-ink-body); }
      .oa-pricing-table tbody td:first-child { color: var(--oa-ink-primary); }
      .oa-pricing-table tbody tr:last-child td { border-bottom: 0; }
      .oa-pricing-cell-text { color: var(--oa-ink-body); font-variant-numeric: tabular-nums; }

      .oa-pricing-faq-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 32px 48px; margin: 0; padding-top: 28px; border-top: 1px solid var(--oa-hairline-subtle); }
      .oa-pricing-faq-item dt { margin: 0 0 8px; color: var(--oa-ink-primary); font-size: 15px; line-height: 21px; font-weight: 500; letter-spacing: -0.015em; }
      .oa-pricing-faq-item dd { margin: 0; color: var(--oa-ink-body); font-size: 14px; line-height: 22px; }
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }

      @media (max-width: 960px) {
        .oa-pricing-tiers { grid-template-columns: 1fr; max-width: 520px; margin: 0 auto; }
        .oa-pricing-faq-grid { grid-template-columns: 1fr; gap: 28px; }
      }
      @media (max-width: 720px) {
        body[data-layout="pricing"] main { padding: 36px 24px 72px; }
        body[data-layout="pricing"] h1.oa-pricing-title { font-size: 32px; line-height: 38px; }
      }
`

export const renderPricingMainHtml = (): string => {
  const cardsHtml = PRICING_TIERS.map((tier) => {
    const badgeHtml =
      tier.badge !== undefined ? `<span class="oa-pricing-badge">${escapeHtml(tier.badge)}</span>` : ""
    const featuresHtml = tier.features
      .map((item) => `<li>${CHECK_SVG}<span>${escapeHtml(item)}</span></li>`)
      .join("")
    return (
      `<article class="oa-pricing-card" data-tier="${tier.id}"${tier.featured ? ' data-featured="true"' : ""}>` +
      `<div class="oa-pricing-card-head"><h2 class="oa-pricing-tier-name">${escapeHtml(tier.name)}</h2>${badgeHtml}</div>` +
      `<p class="oa-pricing-tier-summary">${escapeHtml(tier.summary)}</p>` +
      `<p class="oa-pricing-price-row"><span class="oa-pricing-price">${escapeHtml(tier.price)}</span><span class="oa-pricing-cadence">${escapeHtml(tier.cadence)}</span></p>` +
      `<a class="oa-pricing-cta" href="${escapeHtml(tier.ctaHref)}">${escapeHtml(tier.ctaLabel)}</a>` +
      `<ul class="oa-pricing-list">${featuresHtml}</ul>` +
      `</article>`
    )
  }).join("")

  const tableGroupsHtml = PRICING_COMPARISON.map((group) => {
    const headerRow = `<tr class="oa-pricing-group-row"><th colspan="4" scope="colgroup">${escapeHtml(group.title)}</th></tr>`
    const rowsHtml = group.rows
      .map(
        (row) =>
          `<tr>` +
          `<td>${escapeHtml(row.feature)}</td>` +
          `<td>${renderCell(row.local, "Free / Local")}</td>` +
          `<td>${renderCell(row.pro, "Pro")}</td>` +
          `<td>${renderCell(row.enterprise, "Enterprise")}</td>` +
          `</tr>`
      )
      .join("")
    return headerRow + rowsHtml
  }).join("")

  const faqHtml = PRICING_FAQS.map(
    (item) =>
      `<div class="oa-pricing-faq-item"><dt>${escapeHtml(item.question)}</dt><dd>${escapeHtml(item.answer)}</dd></div>`
  ).join("")

  return (
    `<main>` +
    `<header class="oa-pricing-hero">` +
    `<p class="oa-pricing-eyebrow">${escapeHtml(PRICING_HERO.eyebrow)}</p>` +
    `<h1 class="oa-pricing-title">${escapeHtml(PRICING_HERO.headline)}</h1>` +
    `<p class="oa-pricing-subhead">${escapeHtml(PRICING_HERO.subhead)}</p>` +
    `</header>` +
    `<section class="oa-pricing-tiers" aria-label="Plans">${cardsHtml}</section>` +
    `<section class="oa-pricing-section" aria-label="Feature comparison">` +
    `<div class="oa-pricing-section-head">` +
    `<h2 class="oa-pricing-section-title">Compare plans</h2>` +
    `<p class="oa-pricing-section-sub">Same protocol primitives across local hardware, prepaid cloud credits, and dedicated fleets.</p>` +
    `</div>` +
    `<div class="oa-pricing-table-wrap">` +
    `<table class="oa-pricing-table">` +
    `<thead><tr><th scope="col">Capability</th><th scope="col">Free / Local</th><th scope="col">Pro</th><th scope="col">Enterprise</th></tr></thead>` +
    `<tbody>${tableGroupsHtml}</tbody>` +
    `</table>` +
    `</div>` +
    `</section>` +
    `<section class="oa-pricing-section" aria-label="Frequently asked questions">` +
    `<div class="oa-pricing-section-head">` +
    `<h2 class="oa-pricing-section-title">Frequently asked questions</h2>` +
    `<p class="oa-pricing-section-sub">Questions about credits, Slack teams, or self-hosted deployments? Email <a href="mailto:support@openagents.com">support@openagents.com</a>.</p>` +
    `</div>` +
    `<dl class="oa-pricing-faq-grid">${faqHtml}</dl>` +
    `</section>` +
    `</main>`
  )
}

const mdCell = (value: boolean | string): string =>
  value === true ? "Included" : value === false ? "—" : value

export const buildPricingMarkdown = (): string => {
  const tiersMd = PRICING_TIERS.map((tier) => {
    const bullets = tier.features.map((f) => `- ${f}`).join("\n")
    return `## ${tier.name} — ${tier.price} (${tier.cadence})\n\n${tier.summary}\n\n${bullets}`
  }).join("\n\n")

  const tablesMd = PRICING_COMPARISON.map((group) => {
    const rows = group.rows
      .map((r) => `| ${r.feature} | ${mdCell(r.local)} | ${mdCell(r.pro)} | ${mdCell(r.enterprise)} |`)
      .join("\n")
    return `### ${group.title}\n\n| Capability | Free / Local | Pro | Enterprise |\n| --- | --- | --- | --- |\n${rows}`
  }).join("\n\n")

  const faqMd = PRICING_FAQS.map((q) => `### ${q.question}\n\n${q.answer}`).join("\n\n")

  return `# ${PRICING_HERO.eyebrow}\n\n${PRICING_HERO.headline} ${PRICING_HERO.subhead}\n\n${tiersMd}\n\n## Compare plans\n\n${tablesMd}\n\n## Frequently asked questions\n\n${faqMd}`
}
