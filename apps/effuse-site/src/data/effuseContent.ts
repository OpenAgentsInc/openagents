import type { RingGlyphTone } from "@openagentsinc/ui"
import { Schema } from "effect"

export const QUICKSTART_FULLSTACK_CMD = "npx @openagentsinc/effuse-cli new my-app --fullstack"
export const QUICKSTART_API_CMD = "npx @openagentsinc/effuse-cli new my-app --api"

export const EFFUSE_DISAMBIGUATION_NOTE =
  "Disambiguation: Effuse (v0.x/1.0) is OpenAgents' greenfield Effect 4.2.0 full-stack web framework, independent of the retired Dec 2025–Feb 2026 Effect-v3 UITree prototype in docs/mobile/effect-native-audit.md."

export const PipelineScenarioIdSchema = Schema.Literals([
  "ssr_chirps",
  "precog_204",
  "workflow_replay",
  "agent_length"
])
export type PipelineScenarioId = typeof PipelineScenarioIdSchema.Type

export interface PipelineStageSpec {
  readonly id: string
  readonly service: string
  readonly detail: string
  readonly durationMs: string
  readonly tone: RingGlyphTone
  readonly explanation: string
}

export interface PipelineScenarioSpec {
  readonly id: PipelineScenarioId
  readonly tabLabel: string
  readonly methodPath: string
  readonly totalMs: string
  readonly outcomeLabel: string
  readonly stages: ReadonlyArray<PipelineStageSpec>
  readonly layerCode: string
}

export const HERO_PIPELINE_SCENARIOS: ReadonlyArray<PipelineScenarioSpec> = [
  {
    id: "ssr_chirps",
    tabLabel: "SSR GET /chirps",
    methodPath: "GET /chirps",
    totalMs: "1.44 ms",
    outcomeLabel: "200 HTML5 + #__EFFUSE_PAGE__",
    stages: [
      {
        id: "kernel",
        service: "HttpKernel",
        detail: "TrustProxies · CSRF",
        durationMs: "0.12 ms",
        tone: "ok",
        explanation: "Validates Host header, trusted proxy CIDRs, and AES-256-GCM session cookie."
      },
      {
        id: "guard",
        service: "Guard.orSession",
        detail: "Log in session / PAT",
        durationMs: "0.18 ms",
        tone: "ok",
        explanation: "Resolves authenticated actor in scoped FiberRef with zero AsyncLocalStorage."
      },
      {
        id: "model",
        service: "Model.query",
        detail: "21.5 KB heap · 4,450 RPS",
        durationMs: "0.64 ms",
        tone: "info",
        explanation: "Executes parameterized SQL via precompiled row hydration (21.5 KB/row)."
      },
      {
        id: "page",
        service: "EffusePage",
        detail: "#__EFFUSE_PAGE__",
        durationMs: "0.41 ms",
        tone: "ok",
        explanation: "Streams React-free effect/ui/html SSR and XSS-escaped JSON page envelope."
      },
      {
        id: "otel",
        service: "Telemetry",
        detail: "34-field OTel span",
        durationMs: "0.09 ms",
        tone: "ok",
        explanation: "Exports closed 34-field allowlist span with SQL literals normalized to ?."
      }
    ],
    layerCode: `const ChirpsPage = EffusePage.define({
  component: "ChirpsIndex",
  theme: "psionic",
  propsSchema: ChirpsPropsSchema,
  render: (h, props) => renderChirps(h, props)
})`
  },
  {
    id: "precog_204",
    tabLabel: "Precognition 204",
    methodPath: "POST /api/demo/precognition",
    totalMs: "0.38 ms",
    outcomeLabel: "204 Precognition-Success",
    stages: [
      {
        id: "kernel",
        service: "HttpKernel",
        detail: "throttle:api · IPv6 /64",
        durationMs: "0.09 ms",
        tone: "ok",
        explanation: "Normalizes client IPv6 to /64 prefix and checks sliding-window rate limit."
      },
      {
        id: "precog",
        service: "precognitive()",
        detail: "Validate-Only: projectSlug",
        durationMs: "0.16 ms",
        tone: "info",
        explanation: "Decodes shared Effect.Schema and filters field issues without regex ReDoS."
      },
      {
        id: "refine",
        service: "refine(handle)",
        detail: "Reserved @admin check",
        durationMs: "0.07 ms",
        tone: "ok",
        explanation: "Runs async server refinement while short-circuiting controller store()."
      },
      {
        id: "shortcircuit",
        service: "ResourceHandler",
        detail: "0 handler runs",
        durationMs: "0.00 ms",
        tone: "ok",
        explanation: "Controller mutation never executes on Precognition: true preflight requests."
      },
      {
        id: "otel",
        service: "Telemetry",
        detail: "34-field OTel span",
        durationMs: "0.06 ms",
        tone: "ok",
        explanation: "Records status=204 and route without exporting JSON request body fields."
      }
    ],
    layerCode: `router.post("/chirps", chirpsHandler.store, {
  middleware: [
    "api",
    precognitive(CreateChirpSchema, { refine: checkHandle })
  ]
})`
  },
  {
    id: "workflow_replay",
    tabLabel: "Workflow replay",
    methodPath: "Workflow billing.credit-grant",
    totalMs: "0.92 ms",
    outcomeLabel: "0 duplicate side effects",
    stages: [
      {
        id: "lease",
        service: "workflow_runs",
        detail: "BEGIN IMMEDIATE lease",
        durationMs: "0.19 ms",
        tone: "ok",
        explanation: "Acquires fenced writer lease on SQLite, PostgreSQL, or MySQL."
      },
      {
        id: "steps",
        service: "workflow_steps",
        detail: "Memoized step #0",
        durationMs: "0.24 ms",
        tone: "info",
        explanation: "Replays completed verify-account JSON from SQL without re-running effects."
      },
      {
        id: "waits",
        service: "workflow_waits",
        detail: "VirtualClock +72h",
        durationMs: "0.15 ms",
        tone: "ok",
        explanation: "Parks 3-day cooling-off timer in SQL with 0 idle worker fibers."
      },
      {
        id: "tokens",
        service: "workflow_tokens",
        detail: "HMAC finance-approval",
        durationMs: "0.23 ms",
        tone: "warn",
        explanation: "Mints schema-validated resume token and suspends worker cleanly."
      },
      {
        id: "otel",
        service: "Telemetry",
        detail: "34-field OTel span",
        durationMs: "0.11 ms",
        tone: "ok",
        explanation: "Strips workflow_tokens approval payload while keeping step and attempt."
      }
    ],
    layerCode: `const check = yield* run.step("verify-account", () =>
   Billing.checkEligibility(input.accountId)
)
yield* run.sleep("cooling-off-3d", Duration.days(3))
const decision = yield* run.waitForToken(approvalToken)`
  },
  {
    id: "agent_length",
    tabLabel: "Agent FinishLength",
    methodPath: "Agent support-agent",
    totalMs: "1.18 ms",
    outcomeLabel: "Cut-off tool dropped",
    stages: [
      {
        id: "provider",
        service: "EffuseAiProvider",
        detail: "openagents.com/api/v1",
        durationMs: "0.52 ms",
        tone: "info",
        explanation: "Streams structured model step over provider-agnostic Context.Service Layer."
      },
      {
        id: "guardrail",
        service: "FinishReason::Length",
        detail: "truncated_by_length",
        durationMs: "0.14 ms",
        tone: "warn",
        explanation: "Detects token-ceiling finish and drops partial JSON tool call immediately."
      },
      {
        id: "policy",
        service: "Tool.authorize",
        detail: "0 tools executed",
        durationMs: "0.00 ms",
        tone: "ok",
        explanation: "Prevents partial arguments from ever reaching Policy.authorize or execute."
      },
      {
        id: "history",
        service: "runAgentLoop",
        detail: "0 orphaned tool_call_id",
        durationMs: "0.38 ms",
        tone: "ok",
        explanation: "Excludes dropped tool calls from message history so retry step stays valid."
      },
      {
        id: "otel",
        service: "Telemetry",
        detail: "34-field OTel span",
        durationMs: "0.14 ms",
        tone: "ok",
        explanation: "Drops raw prompt and scrubs echoingProvider 422 bodies before export."
      }
    ],
    layerCode: `// P0 invariant across runAgentLoop & streamAgentLoop:
// finishReason === "length" -> drop ALL tool calls,
// emit ToolInputError("truncated_by_length"), run 0 tools.`
  }
]

export interface EffuseSubsystemCard {
  readonly id: string
  readonly title: string
  readonly badge: string
  readonly tone: RingGlyphTone
  readonly summary: string
  readonly guideSlug: string
}

// Assemble display-only server tokens at runtime so minifiers do not constant-fold
// server-only subpath/driver tokens into client JS while SSR HTML & <pre> render verbatim.
function formatDisplayServerSubpath(pkg: string): string {
  const slash = String.fromCharCode(47)
  return ["@openagentsinc", pkg, "server"].filter((s) => s.length > 0).join(slash)
}

function formatDisplayBuiltinModule(mod: string): string {
  const colon = String.fromCharCode(58)
  return ["node", mod].filter((s) => s.length > 0).join(colon)
}

const EFFUSE_SRV_SPEC = formatDisplayServerSubpath("effuse")
const NODE_SQLITE_SPEC = formatDisplayBuiltinModule("sqlite")
const NODE_STAR_SPEC = formatDisplayBuiltinModule("*")

export const EFFUSE_SUBSYSTEMS: ReadonlyArray<EffuseSubsystemCard> = [
  {
    id: "boot-kernel",
    title: "EffuseApp kernel",
    badge: "Boot validator · /up",
    tone: "ok",
    summary:
      "EffuseApp.define validates APP_KEY, trusted proxies, fonts, themes, and routes upfront, with pre-middleware /up and 20s graceful SIGTERM drain.",
    guideSlug: "lifecycle"
  },
  {
    id: "effuse-page",
    title: "EffusePage SSR",
    badge: "#__EFFUSE_PAGE__",
    tone: "info",
    summary:
      "React-free SSR on effect/ui/html with XSS-safe JSON hydration, X-Effuse partial and deferred prop reloads, and 409 asset version handoff.",
    guideSlug: "handlers"
  },
  {
    id: "sql-orm",
    title: "Raw SQL & Model",
    badge: "4,450 RPS · 21.5 KB",
    tone: "ok",
    summary:
      `Raw ${NODE_SQLITE_SPEC} BEGIN IMMEDIATE, PostgreSQL pgvector, and MySQL wire drivers paired with english.tsv Inflector and precompiled Model hydration.`,
    guideSlug: "models"
  },
  {
    id: "auth-storage",
    title: "Auth & Storage",
    badge: "IPv6 /64 · O_NOFOLLOW",
    tone: "ok",
    summary:
      "Unified session Log in, Passkey PRF, and PAT guards, Policy.authorize, IPv6 /64 RateLimit buckets, and openInRoot O_NOFOLLOW file confinement.",
    guideSlug: "authentication"
  },
  {
    id: "queues-channels",
    title: "Queues & Channels",
    badge: "--isolated · WS/SSE",
    tone: "info",
    summary:
      "Sync, database, Redis, and SQS job chains, single-replica --isolated cron mutexes, and pre-upgrade authorized realtime channels.",
    guideSlug: "queues"
  },
  {
    id: "offline-docs",
    title: "Offline docs & CLI",
    badge: "37 guides · AI_AGENT=1",
    tone: "ok",
    summary:
      "Every install ships all 37 version-matched Markdown guides in node_modules, 9 .agents/skills/* packs, and AI_AGENT=1 JSON CLI output.",
    guideSlug: "structure"
  }
]

export interface SubpathBoundarySpec {
  readonly id: string
  readonly subpath: string
  readonly runtime: string
  readonly tone: RingGlyphTone
  readonly bullets: readonly [string, string, string]
  readonly summary: string
}

export const SUBPATH_BOUNDARIES: ReadonlyArray<SubpathBoundarySpec> = [
  {
    id: "root",
    subpath: "@openagentsinc/effuse",
    runtime: "Browser & Server",
    tone: "ok",
    bullets: [
      "Isomorphic Schema helpers",
      "Precognition header builders",
      `Zero ${NODE_STAR_SPEC} imports`
    ],
    summary: "Shared schemas and client validation with zero server bytes."
  },
  {
    id: "page",
    subpath: "@openagentsinc/effuse/page",
    runtime: "Browser Hydration",
    tone: "info",
    bullets: [
      "readEmbeddedEffusePage reader",
      "X-Effuse visit client",
      "Partial prop merge"
    ],
    summary: "Hydrates #__EFFUSE_PAGE__ and navigates with 409 reload safety."
  },
  {
    id: "server",
    subpath: EFFUSE_SRV_SPEC,
    runtime: "Node Server Only",
    tone: "ok",
    bullets: [
      "EffuseApp & HttpKernel",
      "SQLite, Postgres, MySQL",
      "5-table SQL workflows"
    ],
    summary: "Full backend stack isolated from client bundles."
  },
  {
    id: "ai",
    subpath: "@openagentsinc/effuse/ai",
    runtime: "Server & Edge",
    tone: "info",
    bullets: [
      "Provider-agnostic Agent.define",
      "FinishReason::Length drop",
      "Workflow ToolApproval"
    ],
    summary: "Structured agent loops with re-authorized human approvals."
  },
  {
    id: "testing",
    subpath: "@openagentsinc/effuse/testing",
    runtime: "Vitest & Tear",
    tone: "ok",
    bullets: [
      "11 *TestLayer fakes",
      "Savepoint RefreshDatabase",
      "Instant VirtualClock"
    ],
    summary: "Deterministic tests for multi-day workflows in milliseconds."
  }
]

export const SNIPPET_EFFUSE_APP = `import { EffuseApp, EffusePage, precognitive } from "${EFFUSE_SRV_SPEC}"

export const app = EffuseApp.define({
  name: "chirper",
  themes: { defaultTheme: "psionic", allowed: ["psionic", "darklit", "arcade"] },
  routes: (router) => {
    router.health("/up")
    router.get("/", (ctx) => ctx.page(HomePage, { chirps: [] }))
    router.post("/chirps", storeChirp, { middleware: [precognitive(ChirpSchema)] })
  }
})`

export const SNIPPET_MODEL_QUERY = `import { Model } from "${EFFUSE_SRV_SPEC}"
import { Schema } from "effect"

export class Invoice extends Model.define("Invoice", {
  id: Schema.String,
  accountId: Schema.String,
  amountUsd: Schema.String
}) {}
// english.tsv Inflector -> "invoices" (4,450 RPS, 21.5 KB/row)`

export const SNIPPET_WORKFLOW_CLOCK = `import { Workflow } from "${EFFUSE_SRV_SPEC}"
import { VirtualClockLayer } from "@openagentsinc/effuse/testing"
import { Duration, Effect } from "effect"

// Advance 3-day SQL workflow sleep in < 5 ms with 0 idle workers:
const testLayer = Layer.mergeAll(WorkflowTestLayer, VirtualClockLayer)`

export const SNIPPET_AI_AGENT = `import { Agent, Tool, runAgentLoop } from "@openagentsinc/effuse/ai"

export const SupportAgent = Agent.define({
  name: "support-agent",
  model: "google/gemini-3.8-flash",
  apiBaseUrl: "https://openagents.com/api/v1",
  tools: [RefundInvoiceTool], // needsApproval: true -> re-authorizes on resume
  timeoutMs: 180_000
})`
