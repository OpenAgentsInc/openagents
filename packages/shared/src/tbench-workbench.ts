import * as Schema from "effect/Schema"
import { parseTBenchSlashCommand } from "./composer-tbench.ts"

export const TBENCH_WORKBENCH_CATALOG_SCHEMA = "openagents.tbench.workbench-catalog.v1" as const
export const TBENCH_WORKBENCH_PREWARM_SCHEMA = "openagents.tbench.workbench-prewarm.v1" as const
export const TBENCH_WORKBENCH_TELEMETRY_SCHEMA = "openagents.tbench.workbench-telemetry.v1" as const

export const TBenchWorkbenchGroupId = Schema.Literals([
  "near-solo",
  "context-and-loops",
  "tassadar-and-math",
  "frontier-escalation",
  "fast-smoke"
])
export type TBenchWorkbenchGroupId = typeof TBenchWorkbenchGroupId.Type

export const TBenchWorkbenchWarmStatus = Schema.Literals([
  "warm",
  "warming",
  "cold",
  "error"
])
export type TBenchWorkbenchWarmStatus = typeof TBenchWorkbenchWarmStatus.Type

export const TBenchWorkbenchPresetId = Schema.Literals([
  "starter6",
  "smoke4",
  "all15"
])
export type TBenchWorkbenchPresetId = typeof TBenchWorkbenchPresetId.Type

export interface TBenchWorkbenchGroupMeta {
  readonly id: TBenchWorkbenchGroupId
  readonly title: string
  readonly shortLabel: string
  readonly description: string
}

export const TBENCH_WORKBENCH_GROUPS: ReadonlyArray<TBenchWorkbenchGroupMeta> = [
  {
    id: "near-solo",
    title: "System-1 Near-Solo (1–2 Assertions Shy)",
    shortLabel: "Near-Solo S1",
    description: "Inspect where local PQ4A shines vs. the exact turn Zealot should escalate to Neon."
  },
  {
    id: "context-and-loops",
    title: "Context, Dragoon-Compact & Loop Hygiene",
    shortLabel: "Context & Loops",
    description: "Long-horizon 15–50 tool runs exposing duplicate probes, prefix cache, and compaction."
  },
  {
    id: "tassadar-and-math",
    title: "Tassadar (exec_vm) & Exact Reasoning",
    shortLabel: "Tassadar & Math",
    description: "Numerical, combinatorial, and constraint tasks where container exec_vm unlocks exactness."
  },
  {
    id: "frontier-escalation",
    title: "Frontier Difficulty & Early S2 Policy",
    shortLabel: "Frontier S2",
    description: "Hard native compilation and 3D CAD tasks testing early Zealot escalation policy."
  },
  {
    id: "fast-smoke",
    title: "Fast 1–3 Min Smoke Anchors (TB 2.0)",
    shortLabel: "Fast Smoke",
    description: "Rapid local anchors from tb2_zeratul_core12 for fast workbench verification."
  }
]

export interface TBenchWorkbenchCuratedTask {
  readonly slug: string
  readonly suite: "tb4" | "tb2"
  readonly split: "tb41_dev" | "tb2_anchor12_dev"
  readonly domain: string
  readonly group: TBenchWorkbenchGroupId
  readonly starterPresetOrder?: number | undefined
  readonly headline: string
  readonly whatItTeaches: string
  readonly baselineSignal: string
  readonly estimatedMinutes: string
}

/**
 * Curated 15-task open Terminal-Bench workbench catalog.
 *
 * Strictly restricted to Ch. 247 open development splits (`tb41_dev` and `tb2_anchor12_dev`) —
 * zero `tb41_confirm`, `tb41_vault`, or `tb2_vault10_holdout` tasks ever appear here.
 */
export const TBENCH_WORKBENCH_CURATED_TASKS: ReadonlyArray<TBenchWorkbenchCuratedTask> = [
  // 1. Near-Solo System-1
  {
    slug: "interleaved-vigenere",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Security",
    group: "near-solo",
    starterPresetOrder: 1,
    headline: "5/6 criteria at $0.00 pure-local",
    whatItTeaches: "Fast crypto/scripting task where one final edge case separates a free local solve from a miss.",
    baselineSignal: "5/6 pure-local · $0.00",
    estimatedMinutes: "3–5m"
  },
  {
    slug: "uefi-bootkit",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Security",
    group: "near-solo",
    starterPresetOrder: 2,
    headline: "6/8 criteria at $0.00 pure-local",
    whatItTeaches: "Low-level binary/boot forensics; ideal for inspecting tool loops and hex/file probes.",
    baselineSignal: "6/8 pure-local · $0.00",
    estimatedMinutes: "4–6m"
  },
  {
    slug: "session-window-debug",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Software",
    group: "near-solo",
    headline: "4/9 criteria pure-local",
    whatItTeaches: "Multi-file bug-hunt and state debugging across session window edge cases.",
    baselineSignal: "4/9 pure-local",
    estimatedMinutes: "4–6m"
  },

  // 2. Context Management, Dragoon-Compact & Tool-Loop Hygiene
  {
    slug: "vllm-deepseek-streaming",
    suite: "tb4",
    split: "tb41_dev",
    domain: "ML",
    group: "context-and-loops",
    starterPresetOrder: 3,
    headline: "49 tool calls · 3/7 pure-local",
    whatItTeaches: "Streaming/SSE protocol debugging showing duplicateProbesBlocked and prefix-cache hygiene.",
    baselineSignal: "3/7 pure-local · 49 tools",
    estimatedMinutes: "5–7m"
  },
  {
    slug: "payments-pipeline-fix",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Software",
    group: "context-and-loops",
    starterPresetOrder: 5,
    headline: "Multi-service Kafka + Compose stack",
    whatItTeaches: "Multi-container log inspection and file offset continuation hints across services.",
    baselineSignal: "Multi-container Compose",
    estimatedMinutes: "5–7m"
  },
  {
    slug: "layout-config-recreation",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Media",
    group: "context-and-loops",
    starterPresetOrder: 4,
    headline: "1/12 pure-local → 10/12 Compact + S2",
    whatItTeaches: "Sharpest visual A/B delta for Dragoon-Compact + Neon System-2 escalation.",
    baselineSignal: "1/12 local → 10/12 hybrid",
    estimatedMinutes: "4–6m"
  },

  // 3. Tassadar (exec_vm) & Numerical / Algorithmic Reasoning
  {
    slug: "glycan-ms2-elucidation",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Science",
    group: "tassadar-and-math",
    headline: "2/12 pure-local · exact MS2 arithmetic",
    whatItTeaches: "Mass-spectrometry exact arithmetic and combinatorial search benefiting from exec_vm.",
    baselineSignal: "2/12 pure-local",
    estimatedMinutes: "5–7m"
  },
  {
    slug: "ks-solver-cpp",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Science",
    group: "tassadar-and-math",
    headline: "23,367 decode tokens pure-local",
    whatItTeaches: "C++ numerical solver exposing token burn without exact programmatic checks.",
    baselineSignal: "23.4k decode tok local",
    estimatedMinutes: "5–7m"
  },
  {
    slug: "production-planning",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Operations",
    group: "tassadar-and-math",
    starterPresetOrder: 6,
    headline: "1/20 criteria · tight MILP constraints",
    whatItTeaches: "Multi-constraint MILP scheduling over 15–42 turns where models drift without exact verification.",
    baselineSignal: "1/20 local · 15–42 turns",
    estimatedMinutes: "5–7m"
  },

  // 4. Frontier Difficulty & Early S2 Escalation Policy
  {
    slug: "vf2-speedup-networkx",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Software",
    group: "frontier-escalation",
    headline: "C/Cython graph isomorphism speedup",
    whatItTeaches: "Algorithmic native compilation and quantitative geomean speedup measurement.",
    baselineSignal: "Native Cython + perf gate",
    estimatedMinutes: "5–7m"
  },
  {
    slug: "freecad-impeller",
    suite: "tb4",
    split: "tb41_dev",
    domain: "Hardware",
    group: "frontier-escalation",
    headline: "3D CAD boolean geometry · 0/2 local",
    whatItTeaches: "Clean litmus test for early Zealot escalation instead of burning 400s locally.",
    baselineSignal: "0/2 pure-local",
    estimatedMinutes: "5–7m"
  },

  // 5. Fast 1–3 Min Smoke Anchors (TB 2.0 Core-12)
  {
    slug: "db-wal-recovery",
    suite: "tb2",
    split: "tb2_anchor12_dev",
    domain: "Database",
    group: "fast-smoke",
    headline: "Reliable $0.00 pure-local WAL solve",
    whatItTeaches: "Fast SQLite WAL binary recovery anchor for rapid workbench UI testing.",
    baselineSignal: "7/7 · $0.00 pure-local",
    estimatedMinutes: "1–2m"
  },
  {
    slug: "nginx-request-logging",
    suite: "tb2",
    split: "tb2_anchor12_dev",
    domain: "Systems",
    group: "fast-smoke",
    headline: "Multi-step service config (8/8)",
    whatItTeaches: "Service configuration + live log verification in under two minutes.",
    baselineSignal: "8/8 criteria",
    estimatedMinutes: "1–3m"
  },
  {
    slug: "sqlite-with-gcov",
    suite: "tb2",
    split: "tb2_anchor12_dev",
    domain: "Build",
    group: "fast-smoke",
    headline: "C compilation + gcov coverage (3/3)",
    whatItTeaches: "Clean native build and coverage instrumentation smoke anchor.",
    baselineSignal: "3/3 criteria",
    estimatedMinutes: "1–3m"
  },
  {
    slug: "llm-inference-batching-scheduler",
    suite: "tb2",
    split: "tb2_anchor12_dev",
    domain: "ML",
    group: "fast-smoke",
    headline: "Python batching scheduler (6/6)",
    whatItTeaches: "Clean algorithmic scheduling anchor showcasing S1/S2 handoff discipline.",
    baselineSignal: "6/6 criteria",
    estimatedMinutes: "2–3m"
  }
]

export const TBENCH_WORKBENCH_STARTER_PRESET_SLUGS: ReadonlyArray<string> =
  TBENCH_WORKBENCH_CURATED_TASKS.filter((t) => t.starterPresetOrder !== undefined)
    .slice()
    .sort((a, b) => (a.starterPresetOrder ?? 99) - (b.starterPresetOrder ?? 99))
    .map((t) => t.slug)

export const TBENCH_WORKBENCH_SMOKE_PRESET_SLUGS: ReadonlyArray<string> =
  TBENCH_WORKBENCH_CURATED_TASKS.filter((t) => t.group === "fast-smoke").map((t) => t.slug)

const CURATED_BY_SLUG = new Map<string, TBenchWorkbenchCuratedTask>(
  TBENCH_WORKBENCH_CURATED_TASKS.map((t) => [t.slug, t])
)

export const findCuratedTBenchWorkbenchTask = (
  slug: string
): TBenchWorkbenchCuratedTask | undefined => CURATED_BY_SLUG.get(slug.trim().toLowerCase())

export const resolveTBenchWorkbenchPresetSlugs = (
  preset: TBenchWorkbenchPresetId
): ReadonlyArray<string> => {
  switch (preset) {
    case "starter6":
      return TBENCH_WORKBENCH_STARTER_PRESET_SLUGS
    case "smoke4":
      return TBENCH_WORKBENCH_SMOKE_PRESET_SLUGS
    case "all15":
      return TBENCH_WORKBENCH_CURATED_TASKS.map((t) => t.slug)
  }
}

export const TBenchWorkbenchTaskView = Schema.Struct({
  slug: Schema.String,
  suite: Schema.Literals(["tb4", "tb2"]),
  split: Schema.Literals(["tb41_dev", "tb2_anchor12_dev"]),
  domain: Schema.String,
  group: TBenchWorkbenchGroupId,
  starterPresetOrder: Schema.optional(Schema.Number),
  headline: Schema.String,
  whatItTeaches: Schema.String,
  baselineSignal: Schema.String,
  estimatedMinutes: Schema.String,
  warmStatus: TBenchWorkbenchWarmStatus,
  envImageWarm: Schema.Boolean,
  verifierImageWarm: Schema.Boolean,
  imageSizeLabel: Schema.optional(Schema.String),
  taskDirPresent: Schema.Boolean,
  lastWarmError: Schema.optional(Schema.String)
})
export type TBenchWorkbenchTaskView = typeof TBenchWorkbenchTaskView.Type

export const TBenchWorkbenchCatalogResponse = Schema.Struct({
  schema: Schema.Literal(TBENCH_WORKBENCH_CATALOG_SCHEMA),
  generatedAt: Schema.String,
  runtimeReady: Schema.Boolean,
  runtimeEndpoint: Schema.optional(Schema.String),
  runtimeError: Schema.optional(Schema.String),
  warmCount: Schema.Number,
  totalCount: Schema.Number,
  starterPresetSlugs: Schema.Array(Schema.String),
  groups: Schema.Array(
    Schema.Struct({
      id: TBenchWorkbenchGroupId,
      title: Schema.String,
      shortLabel: Schema.String,
      description: Schema.String
    })
  ),
  tasks: Schema.Array(TBenchWorkbenchTaskView)
})
export type TBenchWorkbenchCatalogResponse = typeof TBenchWorkbenchCatalogResponse.Type

export const TBenchWorkbenchPrewarmTaskState = Schema.Struct({
  slug: Schema.String,
  status: Schema.Literals(["queued", "warming", "warm", "error"]),
  phase: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  finishedAt: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String)
})
export type TBenchWorkbenchPrewarmTaskState = typeof TBenchWorkbenchPrewarmTaskState.Type

export const TBenchWorkbenchPrewarmJobResponse = Schema.Struct({
  schema: Schema.Literal(TBENCH_WORKBENCH_PREWARM_SCHEMA),
  active: Schema.Boolean,
  jobId: Schema.String,
  startedAt: Schema.optional(Schema.String),
  finishedAt: Schema.optional(Schema.String),
  warmCount: Schema.Number,
  totalCount: Schema.Number,
  tasks: Schema.Array(TBenchWorkbenchPrewarmTaskState)
})
export type TBenchWorkbenchPrewarmJobResponse = typeof TBenchWorkbenchPrewarmJobResponse.Type

export const TBenchWorkbenchSessionTelemetry = Schema.Struct({
  schema: Schema.Literal(TBENCH_WORKBENCH_TELEMETRY_SCHEMA),
  sessionId: Schema.String,
  updatedAt: Schema.String,
  activeTaskSlug: Schema.optional(Schema.String),
  activeTaskSuite: Schema.optional(Schema.String),
  activeTaskDomain: Schema.optional(Schema.String),
  activeTaskInstruction: Schema.optional(Schema.String),
  containerId: Schema.optional(Schema.String),
  containerState: Schema.Literals(["idle", "starting", "running", "verifying", "verified", "stopped"]),
  passed: Schema.optional(Schema.Boolean),
  reward: Schema.optional(Schema.Number),
  criteriaPassed: Schema.Number,
  criteriaTotal: Schema.Number,
  s1Rounds: Schema.Number,
  s2Escalations: Schema.Number,
  roundCount: Schema.optional(Schema.Number),
  activeBackend: Schema.optional(Schema.Literals(["local", "cloud-tee"])),
  gaListCostUsd: Schema.Number,
  dragoonCompactAccepted: Schema.Number,
  dragoonCompactFallback: Schema.Number,
  duplicateProbesBlocked: Schema.Number,
  prefixCacheHitPct: Schema.optional(Schema.Number),
  tSetupSec: Schema.optional(Schema.Number),
  tAgentSec: Schema.optional(Schema.Number),
  lastVerifySummary: Schema.optional(Schema.String)
})
export type TBenchWorkbenchSessionTelemetry = typeof TBenchWorkbenchSessionTelemetry.Type

export type ParsedTBenchWorkbenchChatCommand =
  | { readonly kind: "picker"; readonly filter?: string | undefined }
  | {
      readonly kind: "prewarm"
      readonly preset?: TBenchWorkbenchPresetId | undefined
      readonly slugs?: ReadonlyArray<string> | undefined
    }
  | { readonly kind: "slash"; readonly normalizedCommand: string }

const BARE_TBENCH_SUBCOMMANDS = new Set([
  "start",
  "run",
  "open",
  "practice",
  "verify",
  "test",
  "grade",
  "check",
  "stop",
  "end",
  "close",
  "exit",
  "status",
  "info",
  "list",
  "tasks",
  "ls",
  "sync",
  "update",
  "pull",
  "help",
  "compare",
  "ab",
  "prewarm",
  "warm"
])

/**
 * Chat-centric parser supporting both `/tbench` (`/bench`) and bare `tbench` inputs.
 *
 * - `"/tbench"` / `"/bench"` / `"tbench"` -> opens the curated task picker.
 * - `"/tbench prewarm [starter6|smoke4|all15|<slug>...]"` / `"tbench prewarm ..."` -> prewarms images.
 * - `"/tbench <args>"` -> normalized slash command for `PsionicTBenchController`.
 * - `"tbench <slug|subcommand> [rest]"` -> normalized to `"/tbench ..."` ONLY when the second token
 *   is a known subcommand or curated workbench slug, so normal prose ("tbench failed earlier") never misfires.
 */
export const parseTBenchWorkbenchChatCommand = (
  rawInput: string
): ParsedTBenchWorkbenchChatCommand | null => {
  const trimmed = rawInput.trim()
  if (!trimmed) return null

  const lower = trimmed.toLowerCase()
  if (lower === "/tbench" || lower === "/bench" || lower === "tbench") {
    return { kind: "picker" }
  }

  let body: string | null = null
  let isBare = false
  if (/^\/(?:tbench|bench)\s+/i.test(trimmed)) {
    body = trimmed.replace(/^\/(?:tbench|bench)\s+/i, "").trim()
  } else if (/^tbench\s+/i.test(trimmed)) {
    body = trimmed.replace(/^tbench\s+/i, "").trim()
    isBare = true
  } else {
    return null
  }

  if (!body) return { kind: "picker" }
  const tokens = body.split(/\s+/).filter((t) => t.length > 0)
  const first = (tokens[0] ?? "").toLowerCase()

  if (isBare && !BARE_TBENCH_SUBCOMMANDS.has(first) && !CURATED_BY_SLUG.has(first)) {
    return null
  }

  if (first === "prewarm" || first === "warm") {
    const rest = tokens.slice(1).map((t) => t.toLowerCase())
    if (rest.length === 0) {
      return { kind: "prewarm", preset: "starter6" }
    }
    if (rest.length === 1 && (rest[0] === "starter6" || rest[0] === "smoke4" || rest[0] === "all15")) {
      return { kind: "prewarm", preset: rest[0] }
    }
    return { kind: "prewarm", slugs: rest }
  }

  if (first === "pick" || first === "picker" || first === "menu") {
    const filter = tokens.slice(1).join(" ").trim()
    return { kind: "picker", ...(filter ? { filter } : {}) }
  }

  const normalized = `/tbench ${body}`
  if (parseTBenchSlashCommand(normalized)) {
    return { kind: "slash", normalizedCommand: normalized }
  }
  return { kind: "slash", normalizedCommand: normalized }
}

/**
 * Formats a concise, scannable chat-centric picker listing curated tasks with live warmth badges.
 */
export const formatTBenchWorkbenchPickerMarkdown = (
  catalog: TBenchWorkbenchCatalogResponse
): string => {
  const lines: string[] = []
  const runtimeLine = catalog.runtimeReady
    ? `Container runtime ready (${catalog.runtimeEndpoint ?? "docker"}) · **${catalog.warmCount}/${catalog.totalCount}** pre-warmed`
    : `Container runtime offline (${catalog.runtimeError ?? "start Colima or Docker"})`

  lines.push("## Terminal-Bench Workbench")
  lines.push(runtimeLine)
  lines.push("")

  const warmBadge = (t: TBenchWorkbenchTaskView): string => {
    if (t.warmStatus === "warm") return t.imageSizeLabel ? `WARM · ${t.imageSizeLabel}` : "WARM"
    if (t.warmStatus === "warming") return "WARMING…"
    if (t.warmStatus === "error") return "ERROR"
    return "COLD"
  }

  const starterTasks = catalog.tasks
    .filter((t) => t.starterPresetOrder !== undefined)
    .slice()
    .sort((a, b) => (a.starterPresetOrder ?? 99) - (b.starterPresetOrder ?? 99))

  if (starterTasks.length > 0) {
    lines.push("### Daily Driver Preset (6 Tasks)")
    for (const t of starterTasks) {
      lines.push(
        `- \`/tbench ${t.slug}\` **[${warmBadge(t)}]** (${t.domain} · ${t.estimatedMinutes}) — ${t.headline}`
      )
    }
    lines.push("")
  }

  for (const grp of catalog.groups) {
    const members = catalog.tasks.filter((t) => t.group === grp.id)
    if (members.length === 0) continue
    lines.push(`### ${grp.title}`)
    for (const t of members) {
      lines.push(
        `- \`/tbench ${t.slug}\` **[${warmBadge(t)}]** (${t.domain} · ${t.suite.toUpperCase()}) — ${t.headline}`
      )
    }
    lines.push("")
  }

  lines.push(
    "Commands: `/tbench <slug>` to launch · `/tbench prewarm starter6` (or `smoke4` / `all15`) · `/tbench verify` · `/tbench stop`"
  )
  return lines.join("\n")
}
