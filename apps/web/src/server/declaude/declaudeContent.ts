/**
 * Verified canonical content & 7-layer matrix for `openagents.com/declaude`
 * anchored strictly to `docs/anthropic/declaude-initiative.md` and published
 * vendor GA On-Demand list rates (`packages/agent/src/tbench/tbenchPareto.ts`).
 *
 * Copy discipline:
 *   - USD credits only (`$0 / $20 / $100 / $200`, `$5` Starter Credits).
 *   - "Log in" (never "Sign in").
 *   - Honest phase labels (`DC-1 Available Now` vs `DC-2..DC-4 Next / Rolling Out`).
 */
import * as Schema from "effect/Schema"

export const DeclaudePhaseStatusSchema = Schema.Literals(["available", "rolling-out"])
export type DeclaudePhaseStatus = typeof DeclaudePhaseStatusSchema.Type

export const DeclaudeEvidenceCardSchema = Schema.Struct({
  id: Schema.String,
  metric: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  sourceLabel: Schema.String
})
export type DeclaudeEvidenceCard = typeof DeclaudeEvidenceCardSchema.Type

export const DeclaudeMatrixRowSchema = Schema.Struct({
  layerNumber: Schema.Number,
  anthropicLayer: Schema.String,
  openAgentsReplacement: Schema.String,
  migrationPath: Schema.String,
  phaseLabel: Schema.String,
  phaseStatus: DeclaudePhaseStatusSchema
})
export type DeclaudeMatrixRow = typeof DeclaudeMatrixRowSchema.Type

export const DeclaudeGaRateRowSchema = Schema.Struct({
  model: Schema.String,
  inputPerMillion: Schema.String,
  cachedPerMillion: Schema.String,
  outputPerMillion: Schema.String
})
export type DeclaudeGaRateRow = typeof DeclaudeGaRateRowSchema.Type

export const DeclaudePagePropsSchema = Schema.Struct({
  authenticated: Schema.Boolean,
  heroCommand: Schema.String,
  quickstartScript: Schema.String,
  evidenceCards: Schema.Array(DeclaudeEvidenceCardSchema),
  matrixRows: Schema.Array(DeclaudeMatrixRowSchema),
  gaRateRows: Schema.Array(DeclaudeGaRateRowSchema)
})
export type DeclaudePageProps = typeof DeclaudePagePropsSchema.Type

export const DECLAUDE_DOSSIER_URL =
  "https://github.com/OpenAgentsInc/openagents/blob/main/docs/anthropic/declaude-initiative.md"

export const DECLAUDE_MASTER_PLAN_URL =
  "https://github.com/OpenAgentsInc/openagents/blob/main/docs/master-plan/README.md"

export const DECLAUDE_HERO_COMMAND = "psi declaude audit"

export const DECLAUDE_QUICKSTART_SCRIPT = [
  "psi declaude audit",
  "psi declaude migrate --dry-run",
  "psi declaude migrate --apply",
  "psi --agent zeratul   # or: psi --local ($0, zero cloud bytes)"
].join("\n")

export const DECLAUDE_EVIDENCE_CARDS: ReadonlyArray<DeclaudeEvidenceCard> = [
  {
    id: "oauth-cutoffs",
    metric: "11.4M",
    title: "Banned accounts and OAuth cutoffs",
    detail:
      "Overnight zero-notice third-party OAuth blocks and broad competing-products terms in Jan-Jun 2026.",
    sourceLabel: "Frontier Ledger §6"
  },
  {
    id: "research-kills",
    metric: "92%-100%",
    title: "Mid-stream research refusals",
    detail:
      "Opus 5.6 blocked 174 mid-stream probes across 3,459 AI-research, GPU-kernel, and protein-LM tests.",
    sourceLabel: "3,459-probe audit"
  },
  {
    id: "enterprise-spend",
    metric: "20x",
    title: "Top-5% Claude Code spend",
    detail:
      "Form S-1/A (p. 199) documents uncompacted frontier burn alongside $0 third-party plugin revshare.",
    sourceLabel: "Form S-1/A p. 199"
  },
  {
    id: "runtime-freedom",
    metric: "0",
    title: "Vendor runtime lock-in",
    detail:
      "Node 24, pnpm, Effect 4.2, and open local weights with zero Bun or closed-SDK capture.",
    sourceLabel: "MITNC-1.0 / MIT"
  }
]

export const DECLAUDE_MATRIX_ROWS: ReadonlyArray<DeclaudeMatrixRow> = [
  {
    layerNumber: 1,
    anthropicLayer: "Messages and Inference API",
    openAgentsReplacement:
      "Anthropic-wire adapter routing to Zeratul, local PQ4A, --zdr TEE, or Gemini 4",
    migrationPath: "1-line ANTHROPIC_BASE_URL + OpenAgents PAT env swap",
    phaseLabel: "DC-2 Rolling Out",
    phaseStatus: "rolling-out"
  },
  {
    layerNumber: 2,
    anthropicLayer: "Coding Harness (Claude Code)",
    openAgentsReplacement:
      "Psionic Code (psi) with /agent zeratul and --local ($0 local turns, 0 mid-stream kills)",
    migrationPath: "psi declaude audit + migrate (CLAUDE.md, .claude/*, .mcp.json, SKILL.md)",
    phaseLabel: "DC-1 Available Now",
    phaseStatus: "available"
  },
  {
    layerNumber: 3,
    anthropicLayer: "Projects, Knowledge and Exports",
    openAgentsReplacement:
      "Effuse + Coalesce Projects, indexed knowledge, ATIF-v2.0 transcripts, E2EE sync",
    migrationPath: "Preview-first ZIP import to PostgreSQL 17 or node:sqlite",
    phaseLabel: "DC-3 Rolling Out",
    phaseStatus: "rolling-out"
  },
  {
    layerNumber: 4,
    anthropicLayer: "Managed Agents, Sessions and Vaults",
    openAgentsReplacement:
      "Scale-to-zero Cloud Agents, sub-millisecond sandboxes, and encrypted vaults",
    migrationPath: "Open-source persistent agent and secret-isolation parity",
    phaseLabel: "DC-4 Rolling Out",
    phaseStatus: "rolling-out"
  },
  {
    layerNumber: 5,
    anthropicLayer: "Skills and Plugin Ecosystem",
    openAgentsReplacement:
      "Open SKILL.md, FenixNS sandbox, Managed Tool Gateway with 70/20/10 author revshare",
    migrationPath: "Existing MCP servers and skills run side-by-side unchanged",
    phaseLabel: "DC-1 Available Now",
    phaseStatus: "available"
  },
  {
    layerNumber: 6,
    anthropicLayer: "Organizations, Admin and Compliance",
    openAgentsReplacement:
      "Effuse Teams, zero per-seat tax, USD credits ($0/$20/$100/$200, $5 Starter), --zdr TEEs",
    migrationPath: "Predictable USD credits and hardware-attested Zero Data Retention",
    phaseLabel: "DC-4 Rolling Out",
    phaseStatus: "rolling-out"
  },
  {
    layerNumber: 7,
    anthropicLayer: "Runtime and Supply Chain",
    openAgentsReplacement:
      "Node >= 24, pnpm, Effect 4.2.0, Pure Coax and Psionic open weights",
    migrationPath: "Full source inspectability and self-hosting without Bun lock-in",
    phaseLabel: "DC-1 Available Now",
    phaseStatus: "available"
  }
]

/**
 * Published vendor GA On-Demand list rates (per 1M tokens) strictly matching
 * `packages/agent/src/tbench/tbenchPareto.ts`.
 */
export const DECLAUDE_GA_RATE_ROWS: ReadonlyArray<DeclaudeGaRateRow> = [
  {
    model: "Local PQ4A (psi --local)",
    inputPerMillion: "$0.00",
    cachedPerMillion: "$0.00",
    outputPerMillion: "$0.00"
  },
  {
    model: "Google Gemini Helium (GA list)",
    inputPerMillion: "$1.50",
    cachedPerMillion: "$0.075",
    outputPerMillion: "$7.50"
  },
  {
    model: "Google Gemini 4 Neon (GA list)",
    inputPerMillion: "$3.00",
    cachedPerMillion: "$0.15",
    outputPerMillion: "$15.00"
  },
  {
    model: "Google Gemini 4 Carbon (GA list)",
    inputPerMillion: "$4.00",
    cachedPerMillion: "$0.20",
    outputPerMillion: "$20.00"
  }
]

export function buildDeclaudePageProps(authenticated: boolean): DeclaudePageProps {
  return {
    authenticated,
    heroCommand: DECLAUDE_HERO_COMMAND,
    quickstartScript: DECLAUDE_QUICKSTART_SCRIPT,
    evidenceCards: [...DECLAUDE_EVIDENCE_CARDS],
    matrixRows: [...DECLAUDE_MATRIX_ROWS],
    gaRateRows: [...DECLAUDE_GA_RATE_ROWS]
  }
}

export function renderDeclaudeMarkdown(): string {
  const lines: Array<string> = [
    "# Declaude — OpenAgents",
    "",
    "Drop-in open-source replacements for the Anthropic stack — zero OAuth cutoffs, zero mid-stream research blocks, zero per-seat tax.",
    "",
    `- Start with $5 Starter Credits: https://openagents.com/login`,
    `- Full dossier: ${DECLAUDE_DOSSIER_URL}`,
    "",
    "## Start in 60 Seconds",
    "",
    "```sh",
    DECLAUDE_QUICKSTART_SCRIPT,
    "```",
    "",
    "## Why Businesses Declaude",
    ""
  ]
  for (const card of DECLAUDE_EVIDENCE_CARDS) {
    lines.push(`- **${card.metric} — ${card.title}** (${card.sourceLabel}): ${card.detail}`)
  }
  lines.push("", "## 7-Layer Drop-In Matrix", "")
  lines.push("| # | Anthropic Layer | OpenAgents Replacement | Migration Path | Status |")
  lines.push("| :-: | :--- | :--- | :--- | :--- |")
  for (const row of DECLAUDE_MATRIX_ROWS) {
    lines.push(
      `| ${row.layerNumber} | ${row.anthropicLayer} | ${row.openAgentsReplacement} | ${row.migrationPath} | ${row.phaseLabel} |`
    )
  }
  lines.push(
    "",
    "## Published Vendor GA List Rates (per 1M tokens)",
    "",
    "| Model | Input | Cached Read | Output |",
    "| :--- | ---: | ---: | ---: |"
  )
  for (const r of DECLAUDE_GA_RATE_ROWS) {
    lines.push(`| ${r.model} | ${r.inputPerMillion} | ${r.cachedPerMillion} | ${r.outputPerMillion} |`)
  }
  lines.push(
    "",
    "## Links",
    "",
    "- Docs: https://openagents.com/docs",
    "- Zealot: https://openagents.com/models/zealot",
    "- Effuse: https://effuse.openagents.com/",
    "- Coalesce: https://coalesce.openagents.com/",
    `- Master Plan: ${DECLAUDE_MASTER_PLAN_URL}`,
    ""
  )
  return lines.join("\n")
}
