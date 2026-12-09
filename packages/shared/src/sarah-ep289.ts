import { Schema } from "effect"
import {
  classifyEpisode289CapabilityRoute,
  EPISODE_289_CAPABILITY_ROUTES,
  EPISODE_289_ROUTE_DESCRIPTORS,
  suggestPluginSlugFromPrompt,
  type Episode289CapabilityRoute
} from "./test-time-capabilities.ts"

/**
 * Shared Episode 289 Composable General Agent contracts, knowledge deck, and
 * ReAnchor-calibrated decision settings for Sarah at `/sarah`
 * (`openagents.sarah.ep289_general.v1`).
 *
 * Quantum Cryptographic Risk & Hardening lives at `/quantum` (`sarah-funnel.ts`),
 * while `/sarah` is the live voice + text front door to the unified OpenAgents
 * Composable General Agent (`Local` Agent Q | `Cloud` Routed Collective).
 */

export const SARAH_EP289_SCHEMA_ID = "openagents.sarah.ep289_general.v1" as const

export const SarahExecutionMode = Schema.Literals(["local", "cloud"])
export type SarahExecutionMode = typeof SarahExecutionMode.Type

export const SarahEp289CanvasTab = Schema.Literals([
  "router",
  "plugins",
  "rsi",
  "knowledge",
  "repo"
])
export type SarahEp289CanvasTab = typeof SarahEp289CanvasTab.Type

export const SarahEp289CapabilityRouteSchema = Schema.Literals(EPISODE_289_CAPABILITY_ROUTES)

export const SarahSystemOneDoorSchema = Schema.Literals([
  "gemini-decision-1",
  "elephant-1",
  "mammoth-1",
  "agent-q-fastpath",
  "fallback"
])
export type SarahSystemOneDoor = typeof SarahSystemOneDoorSchema.Type

export const SarahEp289RouteReceipt = Schema.Struct({
  route: SarahEp289CapabilityRouteSchema,
  routeTitle: Schema.String,
  executionMode: SarahExecutionMode,
  badgeLabel: Schema.String,
  door: SarahSystemOneDoorSchema,
  confidenceProb: Schema.Number,
  sureThreshold: Schema.Number,
  latencyMs: Schema.Number,
  toolHints: Schema.Array(Schema.String),
  missingCapabilityDetected: Schema.Boolean,
  suggestedPluginSlug: Schema.NullOr(Schema.String),
  quantumHandoffSuggested: Schema.Boolean,
  costDisplayUsd: Schema.String,
  decidedAtIso: Schema.String
})
export type SarahEp289RouteReceipt = typeof SarahEp289RouteReceipt.Type

export const SarahPluginLifecycleStatus = Schema.Literals([
  "drafted",
  "evals_passed",
  "evals_failed",
  "registered_live"
])
export type SarahPluginLifecycleStatus = typeof SarahPluginLifecycleStatus.Type

export const SarahSynthesizedPluginItem = Schema.Struct({
  pluginId: Schema.String,
  capabilityId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  sourcePrompt: Schema.String,
  status: SarahPluginLifecycleStatus,
  positiveRule: Schema.String,
  negativeRule: Schema.String,
  evalCasesCount: Schema.Number,
  evalPassedCount: Schema.Number,
  quarantinePassed: Schema.Boolean,
  manifestDigestSha256: Schema.NullOr(Schema.String),
  creatorCreditDisplayUsd: Schema.String,
  lastOutputSummary: Schema.NullOr(Schema.String),
  updatedAtIso: Schema.String
})
export type SarahSynthesizedPluginItem = typeof SarahSynthesizedPluginItem.Type

export const SarahRsiLoopItem = Schema.Struct({
  loopId: Schema.String,
  goal: Schema.String,
  templateId: Schema.String,
  status: Schema.String,
  monthlyCapUsd: Schema.Number,
  spentUsd: Schema.Number,
  reserveFloorUsd: Schema.Number,
  baselineDisplay: Schema.String,
  championDisplay: Schema.String,
  confirmPValue: Schema.NullOr(Schema.Number),
  rescues: Schema.Number,
  regressions: Schema.Number,
  updatedAtIso: Schema.String
})
export type SarahRsiLoopItem = typeof SarahRsiLoopItem.Type

export interface SarahEp289KnowledgeFact {
  readonly id: string
  readonly category:
    | "ep289_vision"
    | "local_vs_cloud"
    | "dspy_jev_reanchor"
    | "test_time_plugins"
    | "rsi_service"
    | "surgical_lora"
    | "operators"
    | "mesh_and_quantum"
  readonly title: string
  readonly badge: string
  readonly summary: string
  readonly keyFacts: ReadonlyArray<string>
  readonly routeHref: string | null
  readonly keywords: ReadonlyArray<string>
}

export const SARAH_EP289_KNOWLEDGE_FACTS: ReadonlyArray<SarahEp289KnowledgeFact> = [
  {
    id: "ep289-composable-general-agent",
    category: "ep289_vision",
    title: "Episode 289: One Composable General Agent",
    badge: "EPISODE 289 · V1.0",
    summary:
      "After 288 videos and nearly three years, OpenAgents is one composable general agent across Web, Desktop, Mobile, CLI, Slack, and self-hosted APIs — replacing siloed vertical bots with typed System One routing and open protocols.",
    keyFacts: [
      "Single front door (`model: \"openagents\"`, `/chat`, `/sarah`, CLI, Mac/Windows/Linux, iOS/Android) backed by open signed JSON over WebSockets (`NIP-CAP`, `NIP-EVAL`, `NIP-EXT`).",
      "Two breakthroughs make general agents practical now: strong base models paired with fast non-generative System One decision routing (`Jev`) and Test-Time Capabilities contra Test-Time Compute.",
      "Downloads and release candidates live at `/download`; deep architecture essays live in `docs/essays/` and `docs/architecture/`."
    ],
    routeHref: "/download",
    keywords: [
      "289",
      "episode 289",
      "general agent",
      "composable",
      "gym",
      "openagents",
      "v1.0",
      "download",
      "protocol",
      "ecosystem"
    ]
  },
  {
    id: "unified-local-cloud-switch",
    category: "local_vs_cloud",
    title: "Unified OpenAgents: Local (Agent Q) | Cloud (One Router)",
    badge: "LOCAL $0.00 · CLOUD USD",
    summary:
      "You talk to one OpenAgents identity with a single inline `Local | Cloud` execution switch — zero model, harness, or effort pickers upfront.",
    keyFacts: [
      "`OpenAgents · Local` runs Agent Q (`Qwen4-35B-A3B` / `Q-Inkling` / `Olmicro` on Psionic, Fast-Path `R0–R2` `< 15 ms`, Class-E cores) at `$0.00` offline with fail-closed `#authority mode-authority.coax` egress walls.",
      "`OpenAgents · Cloud` runs One Router (`gemini-decision-1 -> elephant-1 -> mammoth-1`) dispatching across Cloud Boat sandboxes, Pro Projects/Memory/Operators, Test-Time Plugins, RSI loops, and enrolled local Pylon hosts.",
      "All v1.0 Cloud metering and plugin usage payouts use plain USD credits (`$10.00`, `$25.00`) with a protected `$5.00` chat reserve floor."
    ],
    routeHref: "/chat",
    keywords: [
      "local",
      "cloud",
      "agent q",
      "qwen4",
      "psionic",
      "one router",
      "khala",
      "242",
      "switch",
      "offline",
      "describe station"
    ]
  },
  {
    id: "dspy-jev-system-one-reanchor",
    category: "dspy_jev_reanchor",
    title: "Native DSPy + Jev System One & ReAnchor Calibration",
    badge: "DSPY + JEV · $0.00 FIT",
    summary:
      "OpenAgents implements DSPy's declarative Signatures, System One constrained decisions (`bool`, `Literal`, `Score`), and 5-fold group-CV `ReAnchor` threshold fitting natively in Effect v4 and Coax — with zero Python bridge.",
    keyFacts: [
      "Separated `decision` settings hash prompt wording independently from numeric probability cutoffs so `Olmicro`/`elephant-1` and `gemini-decision-1` swap in one line without invalidating logs.",
      "`ReAnchor` fits optimal decision cutoffs at `$0.00` token cost: calibrated One Router (`sure_prob: 0.50 -> 0.685`, `100%` blind Confirm), Agent Q Fast-Path R2 (`100%` recall, `0` hijacks), and Slack triage (`silence_bias: 0.78 -> 0.65`).",
      "3-stage JudgeBench verifier cascades and `#authority` Four-Kind Step-Algebra DAGs keep fast paths sub-200 ms while escalating ambiguous cases cleanly."
    ],
    routeHref: "/rsi",
    keywords: [
      "dspy",
      "jev",
      "system one",
      "typesafe",
      "reanchor",
      "threshold",
      "calibration",
      "isaac miller",
      "step algebra",
      "judgebench"
    ]
  },
  {
    id: "test-time-capabilities-plugins",
    category: "test_time_plugins",
    title: "Test-Time Capabilities contra Test-Time Compute",
    badge: "LIVE PLUGIN DECK",
    summary:
      "When you ask OpenAgents for a capability it doesn't yet have (like 'Turn my meeting notes into Linear tickets'), it drafts a typed plugin and eval suite on the spot, runs sandboxed tests, and promotes verified plugins to the shared registry.",
    keyFacts: [
      "Lifecycle (`NIP-CAP -> NIP-EVAL -> Ch 274 Quarantine -> NIP-EXT`): draft plugin contract + positive/negative rules -> execute isolated zero-host-FS eval grant -> verify `100%` eval pass & zero secret leaks -> register live.",
      "Once promoted, every OpenAgents surface can invoke the plugin immediately, and creators earn USD credit revenue shares on paid plugin runs.",
      "Try it live in the `Plugins (Test-Time)` tab right here on `/sarah`."
    ],
    routeHref: null,
    keywords: [
      "test-time",
      "plugin",
      "plugins",
      "linear",
      "meeting notes",
      "tickets",
      "capability",
      "eval",
      "evals",
      "registry",
      "quarantine",
      "yoink"
    ]
  },
  {
    id: "rsi-as-a-service",
    category: "rsi_service",
    title: "Recursive Self-Improvement (RSI) as a Service",
    badge: "LIVE AT /RSI",
    summary:
      "Define any agent, router, UI, or code benchmark in plain English (`/rsi`, `oa-pro rsi`, SDK, or MCP), cap monthly spend in Cloud USD Credits, and let autonomous background shifts promote only zero-regression winners.",
    keyFacts: [
      "Seals a 3-way `Train / Val / Confirm` benchmark (`403` holdout firewall) so candidate mutations can never peek at or overfit the final exam.",
      "Dogfood Runs #1–#3 on OpenAgents itself cut UI bloat words by `-92.3%` (`183 -> 14`), lifted One Router & Slack Operator blind Confirm accuracy to `100%`, and calibrated Sarah's Episode 289 launch.",
      "Enforces 4 automatic USD tripwires, protects your last `$5.00` for normal chat, and auto-resumes when credits are topped up."
    ],
    routeHref: "/rsi",
    keywords: [
      "rsi",
      "self-improvement",
      "recursive",
      "benchmark",
      "holdout",
      "dogfood",
      "wordiness",
      "bloat",
      "shift",
      "cap",
      "credits"
    ]
  },
  {
    id: "surgical-lora-3d-studio",
    category: "surgical_lora",
    title: "Behavioral Surgery (`--lora`), BEP 52 & 3D Surgery Studio",
    badge: "51.1 TOK/S · GATES 1-6",
    summary:
      "When prompt or threshold tuning plateaus (`L-F`), OpenAgents forges signed `behavioral-surgery-v1` attention LoRA adapters over stock `Qwen4-35B-A3B-Q4_K_M.gguf`, distributes them over BEP 52 swarms, and verifies them on a 6-gate scorecard.",
    keyFacts: [
      "Verified `0.000000` top-10 logit diff vs safetensors, `9/9` BIP-340 Schnorr receipts (`NIP-MKT -> NIP-CJ -> Checker NIP-EVAL 3189 -> NIP-EXT 3184`), and `51.1 tok/s` live Desktop Metal decode.",
      "Interactive `@openagentsinc/effect-3d` Behavioral Surgery 3D Studio inspects per-layer editing geometry and live `/v1/lora` hot-swaps."
    ],
    routeHref: "/download",
    keywords: [
      "lora",
      "surgery",
      "spellbreaker",
      "abliteration",
      "3d",
      "bep 52",
      "pirateface",
      "gguf",
      "adapter"
    ]
  },
  {
    id: "company-aligned-operators",
    category: "operators",
    title: "Company-Aligned Operators (`O1–O6`)",
    badge: "PROMISE LEDGER · COLLEAGUE",
    summary:
      "Persistent AI colleagues with typed Role boundaries, a durable Promise Ledger, context-conditioned memory, two-tier room-consent voice, and ReAnchor-calibrated Slack silence discipline.",
    keyFacts: [
      "Dual-identity `#authority` policy separates autonomous colleague actions from human-delegated approvals.",
      "Evaluated continuously on `CompanyAgentBench` so operators escalate high-signal blockers without spamming team channels."
    ],
    routeHref: "/chat",
    keywords: [
      "operator",
      "operators",
      "colleague",
      "promise",
      "slack",
      "triage",
      "ambient",
      "company"
    ]
  },
  {
    id: "model-mesh-earn-quantum",
    category: "mesh_and_quantum",
    title: "Model Mesh, Earn Mode XP, Confidential Inference & `/quantum`",
    badge: "MESH · RFC-001/002 · /QUANTUM",
    summary:
      "OpenAgents unifies PirateFace BEP-52 open-weight torrents, air-gapped LAN tensor-delta sync, default-enabled Earn Mode XP (`Pirate`, `Wizard`, `Rogue`), 4-tier confidential inference (`RFC-002`), and Post-Quantum Risk auditing at `/quantum`.",
    keyFacts: [
      "Model Mesh (`/ui/gputopia` / `/mesh`) brings Darklit GPUtopia Earn, Swarm seeding, Playground privacy tiers, Surgical Forge, and USD API credits together.",
      "Need a dedicated Post-Quantum Cryptography (`NIST FIPS 203/204/205`) exposure scorecard or live `X25519MLKEM768` TLS 1.3 domain probe? Visit `/quantum` anytime."
    ],
    routeHref: "/quantum",
    keywords: [
      "mesh",
      "gputopia",
      "torrent",
      "swarm",
      "earn",
      "xp",
      "confidential",
      "quantum",
      "pqc",
      "tls",
      "ml-kem",
      "ml-dsa",
      "airgapped"
    ]
  }
]

export function lookupSarahEp289Knowledge(query: string): ReadonlyArray<SarahEp289KnowledgeFact> {
  const q = query.trim().toLowerCase()
  if (!q) return SARAH_EP289_KNOWLEDGE_FACTS
  const tokens = q.split(/[^a-z0-9/.+-]+/).filter((t) => t.length >= 2)
  const scored = SARAH_EP289_KNOWLEDGE_FACTS.map((fact) => {
    const hay = `${fact.title} ${fact.badge} ${fact.summary} ${fact.keyFacts.join(" ")} ${fact.keywords.join(" ")}`.toLowerCase()
    let score = 0
    if (hay.includes(q)) score += 6
    for (const kw of fact.keywords) {
      if (q.includes(kw.toLowerCase())) score += 4
    }
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 1
    }
    return { fact, score }
  })
  const hits = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.fact)
  return hits.length > 0 ? hits : SARAH_EP289_KNOWLEDGE_FACTS.slice(0, 4)
}

/**
 * Separated Decision Settings for Sarah's Episode 289 Front Door (`D1`/`D2` pattern).
 * Question/feature scoring is decoupled from numeric probability cutoffs so `ReAnchor`
 * 5-fold group-CV (`rsi:sarah-ep289-launch`) tunes cutoffs at `$0.00` LLM cost.
 */
export const SARAH_EP289_SETTING_ROUTE_SURE = "sarah.ep289.route_sure_prob" as const
export const SARAH_EP289_SETTING_PLUGIN_SYNTH = "sarah.ep289.plugin_synthesis_prob" as const
export const SARAH_EP289_SETTING_RSI_LAUNCH = "sarah.ep289.rsi_launch_prob" as const
export const SARAH_EP289_SETTING_QUANTUM_HANDOFF = "sarah.ep289.quantum_handoff_prob" as const

export interface SarahEp289DecisionThresholds {
  readonly [SARAH_EP289_SETTING_ROUTE_SURE]: number
  readonly [SARAH_EP289_SETTING_PLUGIN_SYNTH]: number
  readonly [SARAH_EP289_SETTING_RSI_LAUNCH]: number
  readonly [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: number
}

/**
 * Day-Zero uncalibrated thresholds prior to RSI Run #3 (`rsi:sarah-ep289-launch`):
 * Legacy `/sarah` over-triggered Quantum PQC handoffs (`0.30`) and under-triggered
 * Test-Time Plugin Synthesis (`0.82`) and RSI loop onboarding (`0.80`).
 */
export const SARAH_EP289_DAY_ZERO_THRESHOLDS: SarahEp289DecisionThresholds = {
  [SARAH_EP289_SETTING_ROUTE_SURE]: 0.5,
  [SARAH_EP289_SETTING_PLUGIN_SYNTH]: 0.82,
  [SARAH_EP289_SETTING_RSI_LAUNCH]: 0.8,
  [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: 0.3
}

/**
 * Champion #1 thresholds fit by 5-fold group-CV `ReAnchor` and promoted on sealed
 * `Confirm` in Dogfood Run #3 (`docs/rsi/baselines/dogfood-run3-sarah-289-receipt.json`).
 */
export const SARAH_EP289_CHAMPION_THRESHOLDS: SarahEp289DecisionThresholds = {
  [SARAH_EP289_SETTING_ROUTE_SURE]: 0.67,
  [SARAH_EP289_SETTING_PLUGIN_SYNTH]: 0.44,
  [SARAH_EP289_SETTING_RSI_LAUNCH]: 0.445,
  [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: 0.665
}

export interface SarahEp289SignalScores {
  readonly baseRoute: Episode289CapabilityRoute
  readonly routeProb: number
  readonly pluginSynthesisProb: number
  readonly rsiLaunchProb: number
  readonly quantumHandoffProb: number
  readonly suggestedPluginSlug: string | null
}

/**
 * Deterministic System One feature/probability scorer over user utterances on `/sarah`.
 * Returns calibrated probability estimates across the Episode 289 decision axes.
 */
export function scoreSarahEp289Signals(
  message: string,
  registeredPluginSlugs: ReadonlyArray<string> = []
): SarahEp289SignalScores {
  const text = message.trim()
  const lower = text.toLowerCase()
  const baseClassified = classifyEpisode289CapabilityRoute(text)

  // Quantum / PQC specialization signal: distinguish genuine PQC/TLS/CBOM audit requests
  // from general security, encryption overview, or Model Mesh questions.
  let quantumHandoffProb = 0.08
  if (/\b(x25519mlkem768|ml-kem|ml-dsa|slh-dsa|fips\s*20[345]|cbom|cyclonedx|hndl|harvest[- ]now)\b/i.test(text)) {
    quantumHandoffProb = 0.91
  } else if (
    /\b(post[- ]quantum|quantum\s+(?:risk|exposure|scorecard|audit|hardening|tls)|probe\s+[a-z0-9.-]+\.[a-z]{2,}\s+(?:for\s+)?(?:pq|tls|hybrid))\b/i.test(
      text
    )
  ) {
    quantumHandoffProb = 0.84
  } else if (/\b(tls|jwt|rs256|certificate|encryption|quantum)\b/i.test(text)) {
    // Ambiguous crypto mention (could be RFC-001/002 knowledge or general stack chat)
    quantumHandoffProb = 0.42
  }

  // Test-Time Capability / Plugin Synthesis signal (Ep. 289 [01:30]):
  // e.g. "Turn my meeting notes into Linear tickets", "Connect Notion specs to Jira issues",
  // "Build a plugin that converts customer calls into CRM tasks", etc.
  let pluginSynthesisProb = baseClassified.route === "missing_capability" ? 0.78 : 0.12
  if (
    /\b(turn|convert|sync|pipe|bridge|import|export)\b.+\b(into|to|from)\b.+\b(linear|jira|asana|notion|hubspot|salesforce|zendesk|pagerduty|figma|airtable|stripe|shopify|tickets?|issues?|cards?)\b/i.test(
      text
    )
  ) {
    pluginSynthesisProb = Math.max(pluginSynthesisProb, 0.76)
  } else if (
    /\b(build|create|draft|make|synthesize|add)\s+(?:a\s+|an\s+|me\s+a\s+)?(?:new\s+)?(?:test[- ]time\s+)?(plugin|capability|connector|integration)\b/i.test(
      text
    )
  ) {
    pluginSynthesisProb = Math.max(pluginSynthesisProb, 0.88)
  } else if (
    /\b(can't\s+do\s+that\s+yet|missing\s+capability|test[- ]time\s+capabilit(?:y|ies))\b/i.test(text) &&
    /\b(try|demo|build|draft|create|run|turn)\b/i.test(text)
  ) {
    pluginSynthesisProb = Math.max(pluginSynthesisProb, 0.72)
  }

  // If the user is merely asking *what* test-time capabilities or Episode 289 are conceptually,
  // keep it in `knowledge_rag` rather than synthesizing a blank plugin.
  if (
    /^(what|why|how\s+does|explain|tell\s+me\s+about|summarize)\b/i.test(lower) &&
    !/\b(turn\s+my|build\s+a\s+plugin|draft\s+a\s+plugin|create\s+a\s+plugin)\b/i.test(lower)
  ) {
    pluginSynthesisProb = Math.min(pluginSynthesisProb, 0.34)
  }

  // RSI-as-a-Service launch / control signal:
  const isExplanatoryQuestion =
    /^(what|why|how\s+do(?:es)?|explain|tell\s+me|summarize)\b/i.test(lower) &&
    !/\b(start|launch|onboard|create|begin)\s+(?:a\s+|an\s+)?(?:rsi|self[- ]improvement|benchmark|loop)\b/i.test(
      lower
    )

  let rsiLaunchProb = baseClassified.route === "rsi_service" && !isExplanatoryQuestion ? 0.74 : 0.1
  if (
    !isExplanatoryQuestion &&
    /\b(\/rsi|rsi|self[- ]improv(?:e|ement|ing)|hill[- ]?climb|reanchor\s+shift|benchmark\s+loop)\b/i.test(
      text
    ) &&
    (/(?:\b(?:start|launch|onboard|create|begin|run|set|cap|improve|optimize|calibrate|cut)\b|\$\s*\d+)/i.test(
      text
    ))
  ) {
    rsiLaunchProb = Math.max(rsiLaunchProb, 0.79)
  } else if (
    !isExplanatoryQuestion &&
    /\b(recursively\s+improve|autonomous(?:ly)?\s+improve|keep\s+improving)\b/i.test(text)
  ) {
    rsiLaunchProb = Math.max(rsiLaunchProb, 0.72)
  }
  if (isExplanatoryQuestion) {
    rsiLaunchProb = Math.min(rsiLaunchProb, 0.24)
  }

  // Knowledge base / Episode 289 / Operators / Projects / Coder grounding:
  let baseRoute: Episode289CapabilityRoute = baseClassified.route
  let routeProb =
    typeof baseClassified.pluginMatchScore === "number" && baseClassified.pluginMatchScore > 0
      ? Math.min(0.96, Math.max(0.55, baseClassified.pluginMatchScore))
      : 0.82

  if (isExplanatoryQuestion) {
    baseRoute = "knowledge_rag"
    routeProb = 0.88
  } else if (
    /\b(company\s+operator|colleague\s+operator|operator\s+role|promise\s+ledger|#eng[- ]|#product|on[- ]call\s+colleague|slack\s+customer\s+escalations)\b/i.test(
      text
    )
  ) {
    baseRoute = "company_operator"
    routeProb = 0.85
  } else if (
    /\b(workspace\s+project|project\s+board|team\s+milestones|link\s+linear\s+milestones|q[1-4]\s+.*release.*milestones)\b/i.test(
      text
    )
  ) {
    baseRoute = "pro_projects"
    routeProb = 0.84
  } else if (
    baseRoute === "knowledge_rag" &&
    /\b(fix|refactor|clone|open\s+a\s+pull\s+request|compiler\s+errors)\b/i.test(text)
  ) {
    baseRoute = "coder_repos"
    routeProb = 0.84
  } else if (/^(hey|hi|hello|good\s+morning|awesome|thanks|thank\s+you)\b/i.test(lower)) {
    baseRoute = "knowledge_rag"
    routeProb = 0.52
  } else {
    routeProb = Math.max(routeProb, 0.8)
  }

  const candidateSlug = suggestPluginSlugFromPrompt(text)
  const alreadyRegistered = registeredPluginSlugs.some(
    (s) => s.toLowerCase() === candidateSlug.toLowerCase()
  )

  return {
    baseRoute,
    routeProb,
    pluginSynthesisProb: alreadyRegistered ? Math.min(pluginSynthesisProb, 0.25) : pluginSynthesisProb,
    rsiLaunchProb,
    quantumHandoffProb,
    suggestedPluginSlug: pluginSynthesisProb >= 0.5 ? candidateSlug : null
  }
}

export interface SarahEp289TurnDecision {
  readonly route: Episode289CapabilityRoute
  readonly confidenceProb: number
  readonly sureThreshold: number
  readonly missingCapabilityDetected: boolean
  readonly suggestedPluginSlug: string | null
  readonly quantumHandoffSuggested: boolean
  readonly recommendedTab: SarahEp289CanvasTab
}

export function decideSarahEp289Turn(
  message: string,
  thresholds: SarahEp289DecisionThresholds = SARAH_EP289_CHAMPION_THRESHOLDS,
  registeredPluginSlugs: ReadonlyArray<string> = []
): SarahEp289TurnDecision {
  const scores = scoreSarahEp289Signals(message, registeredPluginSlugs)
  const quantumHandoffSuggested =
    scores.quantumHandoffProb >= thresholds[SARAH_EP289_SETTING_QUANTUM_HANDOFF]

  // Legacy/uncalibrated failure mode: if quantumHandoffProb crosses an overly low cutoff
  // before checking specific Episode 289 routes, general crypto/security/architecture questions
  // get hijacked into Quantum-only talk. With calibrated cutoffs (`0.72`), only real PQC/TLS
  // audit prompts surface the `/quantum` handoff while keeping Sarah grounded in `knowledge_rag`.
  if (scores.pluginSynthesisProb >= thresholds[SARAH_EP289_SETTING_PLUGIN_SYNTH]) {
    const slug = scores.suggestedPluginSlug ?? suggestPluginSlugFromPrompt(message)
    return {
      route: "missing_capability",
      confidenceProb: scores.pluginSynthesisProb,
      sureThreshold: thresholds[SARAH_EP289_SETTING_PLUGIN_SYNTH],
      missingCapabilityDetected: true,
      suggestedPluginSlug: slug,
      quantumHandoffSuggested: false,
      recommendedTab: "plugins"
    }
  }

  if (scores.rsiLaunchProb >= thresholds[SARAH_EP289_SETTING_RSI_LAUNCH]) {
    return {
      route: "rsi_service",
      confidenceProb: scores.rsiLaunchProb,
      sureThreshold: thresholds[SARAH_EP289_SETTING_RSI_LAUNCH],
      missingCapabilityDetected: false,
      suggestedPluginSlug: null,
      quantumHandoffSuggested: false,
      recommendedTab: "rsi"
    }
  }

  if (quantumHandoffSuggested) {
    return {
      route: "knowledge_rag",
      confidenceProb: scores.quantumHandoffProb,
      sureThreshold: thresholds[SARAH_EP289_SETTING_QUANTUM_HANDOFF],
      missingCapabilityDetected: false,
      suggestedPluginSlug: null,
      quantumHandoffSuggested: true,
      recommendedTab: "knowledge"
    }
  }

  const route: Episode289CapabilityRoute =
    scores.routeProb >= thresholds[SARAH_EP289_SETTING_ROUTE_SURE]
      ? scores.baseRoute
      : "knowledge_rag"

  const recommendedTab: SarahEp289CanvasTab =
    route === "coder_repos"
      ? "repo"
      : route === "eval_authoring" || route === "rsi_service"
        ? "rsi"
        : route === "missing_capability" || route === "registered_plugin"
          ? "plugins"
          : scores.routeProb >= thresholds[SARAH_EP289_SETTING_ROUTE_SURE] &&
              route === "knowledge_rag"
            ? "knowledge"
            : "router"

  return {
    route,
    confidenceProb: scores.routeProb,
    sureThreshold: thresholds[SARAH_EP289_SETTING_ROUTE_SURE],
    missingCapabilityDetected: false,
    suggestedPluginSlug: null,
    quantumHandoffSuggested: false,
    recommendedTab
  }
}

export function describeEpisode289RouteTitle(route: Episode289CapabilityRoute): string {
  const rec = EPISODE_289_ROUTE_DESCRIPTORS as Record<
    string,
    { readonly title?: string; readonly label?: string }
  >
  const entry = rec[route]
  return entry?.title ?? entry?.label ?? route
}

export function renderSarahEp289BriefMarkdown(options: {
  readonly prospectRef: string
  readonly generatedAtIso?: string | undefined
  readonly executionMode: SarahExecutionMode
  readonly latestReceipt: SarahEp289RouteReceipt | null
  readonly plugins: ReadonlyArray<SarahSynthesizedPluginItem>
  readonly rsiLoops: ReadonlyArray<SarahRsiLoopItem>
  readonly transcripts: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>
}): string {
  const ts = options.generatedAtIso ?? new Date().toISOString()
  const lines: Array<string> = [
    "# OpenAgents · Sarah Session Brief (Episode 289 Composable General Agent)",
    "",
    `- **Session Reference:** \`${options.prospectRef}\``,
    `- **Generated:** ${ts}`,
    `- **Active Mode:** ${options.executionMode === "local" ? "OpenAgents · Local (Agent Q · $0.00)" : "OpenAgents · Cloud (One Router · USD Credits)"}`,
    ""
  ]
  if (options.latestReceipt) {
    const r = options.latestReceipt
    lines.push(
      "## Latest One Router Receipt (`coder.route.v3`)",
      `- **Route:** ${r.badgeLabel} (\`${r.route}\`)`,
      `- **System One Door:** \`${r.door}\` (confidence ${(r.confidenceProb * 100).toFixed(1)}% vs ${(r.sureThreshold * 100).toFixed(1)}% cutoff, ${r.latencyMs} ms)`,
      `- **Metering:** ${r.costDisplayUsd}`,
      ""
    )
  }
  if (options.plugins.length > 0) {
    lines.push("## Synthesized Test-Time Plugins")
    for (const p of options.plugins) {
      lines.push(
        `- **${p.title}** (\`${p.slug}\`) — status \`${p.status}\`, evals \`${p.evalPassedCount}/${p.evalCasesCount}\`, creator share ${p.creatorCreditDisplayUsd}`
      )
    }
    lines.push("")
  }
  if (options.rsiLoops.length > 0) {
    lines.push("## Active RSI-as-a-Service Loops")
    for (const l of options.rsiLoops) {
      lines.push(
        `- **${l.goal}** (\`${l.loopId}\`) — status \`${l.status}\`, cap $${l.monthlyCapUsd.toFixed(2)} USD ($${l.spentUsd.toFixed(2)} spent, $${l.reserveFloorUsd.toFixed(2)} chat reserve), ${l.baselineDisplay} -> ${l.championDisplay}`
      )
    }
    lines.push("")
  }
  if (options.transcripts.length > 0) {
    lines.push("## Conversation Transcript")
    for (const t of options.transcripts) {
      lines.push(`- **${t.role === "user" ? "You" : "Sarah"}:** ${t.text}`)
    }
    lines.push("")
  }
  return lines.join("\n")
}
