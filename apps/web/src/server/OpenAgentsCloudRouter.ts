/**
 * OpenAgents Cloud Front-Door Router (`OpenAgentsCloudRouter`) — Issue #14602 (U2).
 *
 * Implements One Router (`docs/router/README.md` + `docs/architecture/2026-12-08-openagents-unified-local-cloud-spec.md`):
 *   - Accepts `model: "openagents"` (or default Cloud turns) on `/v1/chat/completions`,
 *     `/v1/messages`, `/v1/responses`, and Cloud chat routes.
 *   - Evaluates enrolled host eligibility from `DescribeStation` facts obeying the exact
 *     `#authority` rules from `runtime/agent/router/policy.coax` (`keep_clear`, safe disk/RAM
 *     floors, CPU load ceiling, active agent limits, `os_kind` macOS requirement for Mac-only
 *     tasks, GPU availability, and `account_capacity_ok`).
 *   - Cascades System One doors in canonical order (`gemini-decision-1` -> `elephant-1` ->
 *     `mammoth-1`) with deterministic offline fallback and injectable adapters for tests.
 *   - Dispatches to enrolled local Agent Q hosts (`world.remote-host` / Split Inference at
 *     `$0.00` compute cost) or Cloud frontier / `world.cloud-boat` sandboxes.
 *   - Emits structured `coder.route.v3` decision records (`model_identity`,
 *     `question_set_digest`, `raw_probs`, `chosen_station`, `chosen_engine`, `chosen_effort`,
 *     `latency_ms`, optional `user_override`) for offline ReAnchor (`D2`/`D3`) calibration.
 *   - Returns transparent post-route receipt metadata (`Cloud · Routed -> <target>`).
 */
import crypto from "node:crypto"
import { Config, Context, Data, Effect, Layer, Option } from "effect"
import {
  formatDesktopGpuSummary,
  parseDesktopHostTelemetry,
  type DesktopHostPresence
} from "@openagentsinc/shared/desktop-host.ts"
import { GEMINI_DECISIONS_MODEL, GEMINI_DECISIONS_URL } from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  classifyEpisode289CapabilityRoute,
  EPISODE_289_ROUTE_DESCRIPTORS,
  isEpisode289CapabilityRoute,
  matchRegisteredPlugin,
  suggestPluginSlugFromPrompt,
  type Episode289CapabilityRoute,
  type MissingCapabilityDetection,
  type SynthesizedPluginManifestV1
} from "@openagentsinc/shared/test-time-capabilities.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import {
  TestTimeCapabilityService,
  type TestTimeCapabilityServiceApi
} from "./TestTimeCapabilityService.ts"

export const OPENAGENTS_CLOUD_MODEL_ID = "openagents" as const
export const CODER_ROUTE_V3_SCHEMA = "coder.route.v3" as const
export const RSI_SERVICE_ONBOARDING_DOC_PATH = "/agents/rsi.md" as const
export const RSI_SERVICE_TOOL_HINTS = [
  "openagents.rsi_chat.onboard",
  "openagents.rsi_chat.start",
  "openagents.rsi.run_shift",
  "openagents.rsi_chat.status",
  "openagents.rsi_chat.pause",
  "openagents.rsi_chat.resume",
  "openagents.rsi_chat.set_cap"
] as const

export const STATION_FRESH_MS = 120_000
export const DEFAULT_DISK_FLOOR_MB = 20_480
export const DEFAULT_RAM_FLOOR_MB = 2_048
export const DEFAULT_HEAVY_RAM_FLOOR_MB = 4_096
export const DEFAULT_MAX_CPU_LOAD_PCT = 95
export const SURE_PROBABILITY_THRESHOLD = 0.5
export const ROUTER_CAPABILITY_SURE_SETTING = "router.capability.sure_prob" as const
export const ROUTER_STATION_SURE_SETTING = "router.station.sure_prob" as const
export const ROUTER_ENGINE_SURE_SETTING = "router.engine.sure_prob" as const
export const CALIBRATED_CAPABILITY_SURE_THRESHOLD = 0.685
export const CALIBRATED_STATION_SURE_THRESHOLD = 0.5
export const CALIBRATED_ENGINE_SURE_THRESHOLD = 0.5
export const DEFAULT_DOOR_TIMEOUT_MS = 3_500

export interface CloudRouterDecisionThresholds {
  readonly [ROUTER_CAPABILITY_SURE_SETTING]?: number | undefined
  readonly [ROUTER_STATION_SURE_SETTING]?: number | undefined
  readonly [ROUTER_ENGINE_SURE_SETTING]?: number | undefined
}

export const SYSTEM_ONE_DOOR_ORDER = [
  "gemini-decision-1",
  "elephant-1",
  "mammoth-1"
] as const

export type SystemOneLiveDoor = (typeof SYSTEM_ONE_DOOR_ORDER)[number]
export type SystemOneDoor = SystemOneLiveDoor | "fallback"
export type StationOsKind = "macos" | "linux" | "windows" | ""
export type StationNeed = "none" | "apple" | "gpu" | "this_computer"
export type TaskWeight = "light" | "medium" | "heavy"
export type RouteEffort = "low" | "medium" | "high"
export type DispatchSubstrate =
  | "world.remote-host"
  | "split_inference"
  | "cloud_frontier"
  | "world.cloud-boat"
  | "registered_plugin"
  | "test_time_synthesis"

export class OpenAgentsCloudRouterError extends Data.TaggedError("OpenAgentsCloudRouterError")<{
  readonly code: "invalid_request" | "refused_by_door" | "no_eligible_target"
  readonly status: number
  readonly message: string
}> {}

export interface DescribeStationFacts {
  readonly stationId: string
  readonly displayName: string
  readonly reportedAtMs: number
  readonly disk_free_mb: number
  readonly ram_free_mb: number
  readonly cpu_load_pct: number
  readonly active_agents: number
  readonly os_kind: StationOsKind
  readonly has_gpu: boolean
  readonly keep_clear: boolean
  readonly account_capacity_ok: boolean
  readonly disk_floor_mb?: number | undefined
  readonly ram_floor_mb?: number | undefined
  readonly max_cpu_load_pct?: number | undefined
  readonly max_agents?: number | undefined
  readonly nothing_heavy?: boolean | undefined
  readonly apple_builds?: boolean | undefined
  readonly gpu_label?: string | undefined
  readonly repos?: ReadonlyArray<string> | undefined
  readonly agent_q_ready?: boolean | undefined
  readonly split_inference_url?: string | undefined
  readonly engines?: ReadonlyArray<string> | undefined
}

export interface StationEligibilityResult {
  readonly stationId: string
  readonly eligible: boolean
  readonly blockingFact: string | null
}

export interface StationEligibilityCheckInput {
  readonly weight: TaskWeight
  readonly needs: StationNeed
  readonly nowMs: number
  readonly currentStationId?: string | undefined
}

export interface SystemOneQuestionSet {
  readonly task: string
  readonly repo?: string | undefined
  readonly eligibleStations: ReadonlyArray<DescribeStationFacts>
  readonly registeredPlugins?: ReadonlyArray<{
    readonly pluginId: string
    readonly name: string
    readonly triggerIntent: string
  }> | undefined
  readonly questions: Readonly<Record<string, unknown>>
}

export interface SystemOneDoorReply {
  readonly modelIdentity: string
  readonly rawProbs: Readonly<Record<string, Readonly<Record<string, number>>>>
  readonly capability?: Episode289CapabilityRoute | undefined
  readonly capabilityProb?: number | undefined
  readonly pluginId?: string | undefined
  readonly station?: string | undefined
  readonly stationProb?: number | undefined
  readonly engine?: string | undefined
  readonly engineProb?: number | undefined
  readonly effort?: RouteEffort | undefined
  readonly weight?: TaskWeight | undefined
  readonly needs?: StationNeed | undefined
  readonly difficulty?: number | undefined
  readonly latencyMs?: number | undefined
}

export interface SystemOneDoorFailure {
  readonly reason: string
  readonly final?: boolean | undefined
}

export type SystemOneDoorAdapter = (
  door: SystemOneLiveDoor,
  questionSet: SystemOneQuestionSet
) => Effect.Effect<SystemOneDoorReply, SystemOneDoorFailure>

export interface CoderRouteV3Record {
  readonly kind: "route"
  readonly schema: typeof CODER_ROUTE_V3_SCHEMA
  readonly model_identity: string
  readonly question_set_digest: string
  readonly raw_probs: Readonly<Record<string, Readonly<Record<string, number>>>>
  readonly chosen_capability: Episode289CapabilityRoute
  readonly chosen_plugin_id?: string | undefined
  readonly chosen_station: string
  readonly chosen_engine: string
  readonly chosen_effort: RouteEffort
  readonly latency_ms: number
  readonly user_override?: string | undefined
  readonly eligible_stations: ReadonlyArray<string>
  readonly blocked_stations: ReadonlyArray<{ readonly station_id: string; readonly fact: string }>
  readonly dispatch_substrate: DispatchSubstrate
  readonly receipt_line: string
  readonly recorded_at_ms: number
}

export interface CloudRouteReceipt {
  readonly line: string
  readonly target: string
  readonly capabilityRoute: Episode289CapabilityRoute
  readonly pluginId?: string | undefined
  readonly stationId: string
  readonly stationName: string
  readonly engine: string
  readonly model: string
  readonly effort: RouteEffort
  readonly door: SystemOneDoor
  readonly dispatchSubstrate: DispatchSubstrate
  readonly splitInference: boolean
  readonly computeCostUsdMicros: number | null
  readonly fallbackReason?: string | undefined
  readonly onboardingDocPath?: string | undefined
  readonly toolHints?: ReadonlyArray<string> | undefined
}

export interface CloudRouteTurnInput {
  readonly prompt: string
  readonly requestedModel?: string | undefined
  readonly repo?: string | undefined
  readonly currentStationId?: string | undefined
  readonly userOverride?: string | undefined
  readonly capabilityHint?: Episode289CapabilityRoute | undefined
  readonly needsHint?: StationNeed | undefined
  readonly weightHint?: TaskWeight | undefined
  readonly stations?: ReadonlyArray<DescribeStationFacts> | undefined
  readonly registeredPlugins?: ReadonlyArray<SynthesizedPluginManifestV1> | undefined
  readonly preferLocalAgentQ?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface CloudRouteDecision {
  readonly ok: true
  readonly requestedModel: string
  readonly resolvedModel: string
  readonly capabilityRoute: Episode289CapabilityRoute
  readonly matchedPlugin: SynthesizedPluginManifestV1 | null
  readonly missingCapability: MissingCapabilityDetection | null
  readonly chosenStation: string
  readonly chosenEngine: string
  readonly chosenEffort: RouteEffort
  readonly dispatchSubstrate: DispatchSubstrate
  readonly splitInferenceUrl: string | null
  readonly door: SystemOneDoor
  readonly receipt: CloudRouteReceipt
  readonly routeRecord: CoderRouteV3Record
  readonly eligibleStations: ReadonlyArray<string>
  readonly blockedStations: ReadonlyArray<{ readonly station_id: string; readonly fact: string }>
}

export interface OpenAgentsCloudRouterDeps {
  readonly desktopHub?: DesktopHostHubApi | undefined
  readonly capabilityService?: TestTimeCapabilityServiceApi | undefined
  readonly doorAdapter?: SystemOneDoorAdapter | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly doorTimeoutMs?: number | undefined
  readonly decisionThresholds?: CloudRouterDecisionThresholds | undefined
  readonly onRouteRecord?: ((accountId: string, record: CoderRouteV3Record) => void) | undefined
}

export interface OpenAgentsCloudRouterApi {
  readonly registerStationFacts: (
    accountId: string,
    station: DescribeStationFacts
  ) => Effect.Effect<void>
  readonly listStationFacts: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<DescribeStationFacts>>
  readonly evaluateStations: (
    stations: ReadonlyArray<DescribeStationFacts>,
    opts: StationEligibilityCheckInput
  ) => ReadonlyArray<StationEligibilityResult>
  readonly routeTurn: (
    accountId: string,
    input: CloudRouteTurnInput
  ) => Effect.Effect<CloudRouteDecision, OpenAgentsCloudRouterError>
  readonly listRouteRecords: (
    accountId?: string | undefined,
    limit?: number | undefined
  ) => Effect.Effect<ReadonlyArray<CoderRouteV3Record>>
}

const normalizeOsKind = (platform: string): StationOsKind => {
  const lower = platform.trim().toLowerCase()
  if (lower === "macos" || lower === "darwin") return "macos"
  if (lower === "linux") return "linux"
  if (lower === "windows" || lower === "win32") return "windows"
  return ""
}

/**
 * Pure mirror of `#authority runtime/agent/router/policy.coax` (`rtr_station_fact` +
 * `rtr_station_facts_block` + `rtr_need_ok` + `rtr_weight_ok`).
 */
export const evaluateStationEligibility = (
  station: DescribeStationFacts,
  opts: StationEligibilityCheckInput
): StationEligibilityResult => {
  const { weight, needs, nowMs, currentStationId } = opts
  if (
    station.reportedAtMs <= 0 ||
    nowMs < station.reportedAtMs ||
    nowMs - station.reportedAtMs > STATION_FRESH_MS
  ) {
    return { stationId: station.stationId, eligible: false, blockingFact: "not_reachable" }
  }
  if (station.keep_clear) {
    return { stationId: station.stationId, eligible: false, blockingFact: "keep_clear" }
  }
  if (!station.account_capacity_ok) {
    return {
      stationId: station.stationId,
      eligible: false,
      blockingFact: "account_capacity_exhausted"
    }
  }
  const diskFloor =
    station.disk_floor_mb !== undefined && station.disk_floor_mb > 0
      ? station.disk_floor_mb
      : DEFAULT_DISK_FLOOR_MB
  if (station.disk_free_mb < diskFloor) {
    return { stationId: station.stationId, eligible: false, blockingFact: "disk_below_floor" }
  }
  const ramFloor =
    station.ram_floor_mb !== undefined && station.ram_floor_mb > 0
      ? station.ram_floor_mb
      : weight === "heavy"
        ? DEFAULT_HEAVY_RAM_FLOOR_MB
        : DEFAULT_RAM_FLOOR_MB
  if (station.ram_free_mb < ramFloor) {
    return { stationId: station.stationId, eligible: false, blockingFact: "ram_below_floor" }
  }
  const cpuLimit =
    station.max_cpu_load_pct !== undefined && station.max_cpu_load_pct > 0
      ? station.max_cpu_load_pct
      : DEFAULT_MAX_CPU_LOAD_PCT
  if (station.cpu_load_pct >= cpuLimit) {
    return { stationId: station.stationId, eligible: false, blockingFact: "cpu_overloaded" }
  }
  if (
    station.max_agents !== undefined &&
    station.max_agents > 0 &&
    station.active_agents >= station.max_agents
  ) {
    return { stationId: station.stationId, eligible: false, blockingFact: "at_agent_limit" }
  }
  if (station.nothing_heavy && weight === "heavy") {
    return { stationId: station.stationId, eligible: false, blockingFact: "too_heavy_for_station" }
  }
  if (needs === "apple" && (station.os_kind !== "macos" || station.apple_builds === false)) {
    return { stationId: station.stationId, eligible: false, blockingFact: "requires_macos" }
  }
  if (needs === "gpu" && !station.has_gpu) {
    return { stationId: station.stationId, eligible: false, blockingFact: "requires_gpu" }
  }
  if (
    needs === "this_computer" &&
    currentStationId &&
    currentStationId.length > 0 &&
    station.stationId !== currentStationId
  ) {
    return { stationId: station.stationId, eligible: false, blockingFact: "station_lacks_need" }
  }
  return { stationId: station.stationId, eligible: true, blockingFact: null }
}

/**
 * Deterministic roominess tie-breaker matching `rtr_more_room` in `policy.coax`:
 * fewer active agents -> more free RAM -> more free disk.
 */
export const selectRoomiestEligibleStation = (
  stations: ReadonlyArray<DescribeStationFacts>
): DescribeStationFacts | null => {
  let best: DescribeStationFacts | null = null
  for (const s of stations) {
    if (!best) {
      best = s
      continue
    }
    if (s.active_agents !== best.active_agents) {
      if (s.active_agents < best.active_agents) best = s
      continue
    }
    if (s.ram_free_mb !== best.ram_free_mb) {
      if (s.ram_free_mb > best.ram_free_mb) best = s
      continue
    }
    if (s.disk_free_mb > best.disk_free_mb) {
      best = s
    }
  }
  return best
}

/**
 * Bridge a live enrolled `DesktopHostPresence` from `DesktopHostHub` into `DescribeStationFacts`.
 */
export const desktopHostPresenceToStationFacts = (
  host: DesktopHostPresence
): DescribeStationFacts => {
  const telemetry = parseDesktopHostTelemetry(host.capabilities)
  const osKind = normalizeOsKind(host.platform)
  const diskFreeMb =
    typeof host.diskFreeGb === "number" && Number.isFinite(host.diskFreeGb)
      ? Math.max(0, Math.round(host.diskFreeGb * 1024))
      : DEFAULT_DISK_FLOOR_MB
  const ramFreeMb =
    typeof telemetry.memFreeGb === "number" && Number.isFinite(telemetry.memFreeGb)
      ? Math.max(0, Math.round(telemetry.memFreeGb * 1024))
      : 8_192
  const cpus = typeof telemetry.cpus === "number" && telemetry.cpus > 0 ? telemetry.cpus : 8
  const load1m = typeof telemetry.load1m === "number" && telemetry.load1m >= 0 ? telemetry.load1m : 0
  const cpuLoadPct = Math.max(0, Math.round((load1m / cpus) * 100))
  const keepClear =
    (host.drainState !== undefined && host.drainState !== "active") ||
    host.capabilities.some((c) => c === "rule:keep_clear" || c === "keep_clear")
  const nothingHeavy = host.capabilities.some(
    (c) => c === "rule:nothing_heavy" || c === "nothing_heavy"
  )
  const accountExhausted = host.capabilities.some(
    (c) => c === "account:quota_used_up" || c === "account:capacity_exhausted"
  )
  const gpuSummary = formatDesktopGpuSummary(telemetry.gpu)
  const hasGpu =
    Boolean(gpuSummary && gpuSummary.trim().length > 0) ||
    host.capabilities.some((c) => c.startsWith("gpu:") || c === "psionic_gpu")
  const splitCap = host.capabilities.find((c) => c.startsWith("split_inference:"))
  const splitInferenceUrl = splitCap ? splitCap.slice("split_inference:".length).trim() : undefined
  const agentQReady = host.capabilities.some(
    (c) => c === "agent_q" || c === "psionic" || c === "infer" || c.startsWith("split_inference:")
  )
  const appleBuilds =
    osKind === "macos" &&
    (host.capabilities.some((c) => c === "apple_builds" || c === "xcode") ||
      !host.capabilities.includes("no_xcode"))

  return {
    stationId: host.id,
    displayName: host.label || host.hostname || host.id,
    reportedAtMs: host.online ? host.lastSeenMs : 0,
    disk_free_mb: diskFreeMb,
    ram_free_mb: ramFreeMb,
    cpu_load_pct: cpuLoadPct,
    active_agents: host.activeRuns ?? 0,
    os_kind: osKind,
    has_gpu: hasGpu,
    keep_clear: keepClear,
    account_capacity_ok: !accountExhausted,
    max_agents: host.maxRuns,
    nothing_heavy: nothingHeavy,
    apple_builds: appleBuilds,
    gpu_label: gpuSummary,
    repos: telemetry.localRepos.map((r) => r.slug),
    agent_q_ready: agentQReady,
    split_inference_url: splitInferenceUrl
  }
}

export const isOpenAgentsRoutedModel = (model: string | undefined): boolean => {
  const clean = (model ?? "").trim().toLowerCase()
  return (
    clean.length === 0 ||
    clean === OPENAGENTS_CLOUD_MODEL_ID ||
    clean === "openagents/cloud" ||
    clean === "openagents/auto"
  )
}

const isSafeSystemOneEndpoint = (url: string, allowRemote: boolean): boolean => {
  if (!url || !url.endsWith("/v1/systemone")) return false
  if (/[\x00-\x20\x7f@?#\\]/.test(url)) return false
  if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) return true
  return allowRemote && url.startsWith("https://")
}

const inferFallbackSignals = (
  prompt: string,
  input: CloudRouteTurnInput
): {
  readonly needs: StationNeed
  readonly weight: TaskWeight
  readonly difficulty: number
  readonly effort: RouteEffort
  readonly isCodingOrWorkspace: boolean
} => {
  const lower = prompt.toLowerCase()
  const needs: StationNeed =
    input.needsHint ??
    (/(ios|xcode|swiftui|testflight|macos app|simulator|ipa|xcrun)/i.test(lower)
      ? "apple"
      : /(cuda|gpu|train lora|metal kernel|vulkan|tensorrt|rtx)/i.test(lower)
        ? "gpu"
        : "none")
  const isHeavy = /(full build|compile|benchmark|train|archive|xcodebuild|docker build|migration|multi-agent)/i.test(
    lower
  )
  const isCodingOrWorkspace =
    Boolean(input.repo && input.repo.trim().length > 0) ||
    needs === "apple" ||
    needs === "gpu" ||
    /(fix |bug|refactor|test|build|deploy|commit|pull request|\.ts|\.coax|\.swift|\.py|repo|codebase)/i.test(
      lower
    )
  const weight: TaskWeight =
    input.weightHint ?? (isHeavy ? "heavy" : isCodingOrWorkspace ? "medium" : "light")
  const difficulty = isHeavy ? 3 : isCodingOrWorkspace ? 2 : prompt.length > 260 ? 2 : 0
  const effort: RouteEffort = difficulty >= 3 ? "high" : difficulty >= 2 ? "medium" : "low"
  return { needs, weight, difficulty, effort, isCodingOrWorkspace }
}

export const buildCloudRouteQuestionSet = (
  input: CloudRouteTurnInput,
  eligibleStations: ReadonlyArray<DescribeStationFacts>,
  registeredPlugins: ReadonlyArray<SynthesizedPluginManifestV1> = []
): SystemOneQuestionSet => {
  const stationCriteria: Record<string, string> = {
    cloud_frontier: "OpenAgents Cloud frontier model (low-latency synthesis and reasoning)",
    cloud_sandbox: "OpenAgents Cloud isolated sandbox (world.cloud-boat) for repo builds and tests"
  }
  for (const s of eligibleStations) {
    stationCriteria[s.stationId] =
      `${s.displayName}: ${s.os_kind || "unknown"}, ${Math.round(s.ram_free_mb / 1024)}GB RAM free, ` +
      `${Math.round(s.disk_free_mb / 1024)}GB disk free, cpu ${s.cpu_load_pct}%, ` +
      `${s.active_agents} active agents${s.has_gpu ? ", GPU ready" : ""}${s.agent_q_ready ? ", Agent Q ready" : ""}`
  }
  const verifiedPlugins = registeredPlugins.filter((p) => p.quarantineReceipt?.passed === true)
  const pluginSummary =
    verifiedPlugins.length > 0
      ? ` (${verifiedPlugins.map((p) => `${p.pluginId}: ${p.triggerIntent}`).join("; ")})`
      : ""
  const questions: Record<string, unknown> = {
    capability: {
      type: "choice",
      instruction: "Which Episode 289 capability route handles this OpenAgents turn?",
      criteria: {
        knowledge_rag: EPISODE_289_ROUTE_DESCRIPTORS.knowledge_rag.description,
        coder_repos: EPISODE_289_ROUTE_DESCRIPTORS.coder_repos.description,
        pro_projects: EPISODE_289_ROUTE_DESCRIPTORS.pro_projects.description,
        company_operator: EPISODE_289_ROUTE_DESCRIPTORS.company_operator.description,
        eval_authoring: EPISODE_289_ROUTE_DESCRIPTORS.eval_authoring.description,
        rsi_service: EPISODE_289_ROUTE_DESCRIPTORS.rsi_service.description,
        registered_plugin: `${EPISODE_289_ROUTE_DESCRIPTORS.registered_plugin.description}${pluginSummary}`,
        missing_capability: EPISODE_289_ROUTE_DESCRIPTORS.missing_capability.description
      }
    },
    station: {
      type: "choice",
      instruction: "Which execution station should handle this OpenAgents Cloud turn?",
      criteria: stationCriteria
    },
    engine: {
      type: "choice",
      instruction: "Which engine should execute this task?",
      criteria: {
        "agent-q": "Enrolled local Agent Q host (world.remote-host / Split Inference, $0.00 compute)",
        claude: "Claude Code coding agent for multi-file engineering",
        codex: "Codex coding agent for fast contained edits and commands",
        "openagents-cloud": "OpenAgents Cloud frontier model synthesis",
        "pro-projects": "OpenAgents Pro Projects, Work Graph, and MCP Apps /surface",
        "company-operator": "Company-Aligned Operators and Slack @OpenAgents",
        "eval-author": "Eval suite authoring and rubric designer",
        "rsi-service":
          "OpenAgents RSI recursive self-improvement loops, Day-Zero calibration, ReAnchor, and USD-capped autonomous shifts (/agents/rsi.md, openagents.rsi_chat.*)",
        "test-time-plugin": "Dynamically registered Ch 274 verified test-time plugin",
        "capability-synthesizer": "Interactive Test-Time Capability Synthesis loop"
      }
    },
    difficulty: {
      type: "score",
      instruction: "How difficult is this request?",
      levels: ["trivial", "easy", "moderate", "hard", "very_hard"]
    },
    effort: {
      type: "choice",
      instruction: "How much reasoning effort is needed?",
      criteria: {
        low: "Direct concise response",
        medium: "Standard engineering or analysis effort",
        high: "Deep multi-step reasoning or architecture work"
      }
    },
    weight: {
      type: "score",
      instruction: "How heavy is the compute footprint?",
      levels: ["light", "medium", "heavy"]
    },
    needs: {
      type: "choice",
      instruction: "What hardware or OS requirement does this task have?",
      criteria: {
        none: "No special OS or GPU required",
        apple: "Requires macOS / Xcode for Apple builds",
        gpu: "Requires local or dedicated GPU",
        this_computer: "Requires the conversation's current enrolled station"
      }
    }
  }
  return {
    task: input.prompt,
    ...(input.repo ? { repo: input.repo } : {}),
    eligibleStations,
    ...(verifiedPlugins.length > 0
      ? {
          registeredPlugins: verifiedPlugins.map((p) => ({
            pluginId: p.pluginId,
            name: p.name,
            triggerIntent: p.triggerIntent
          }))
        }
      : {}),
    questions
  }
}

export const computeQuestionSetDigest = (questionSet: SystemOneQuestionSet): string =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify(questionSet.questions))
    .digest("hex")

const parseSystemOneAnswers = (
  door: SystemOneLiveDoor,
  body: Record<string, unknown>,
  latencyMs: number
): SystemOneDoorReply => {
  const answers = (body["answers"] ?? {}) as Record<string, Record<string, unknown>>
  const rawProbs: Record<string, Record<string, number>> = {}
  for (const [k, v] of Object.entries(answers)) {
    const probs = v?.["probabilities"]
    if (probs && typeof probs === "object" && !Array.isArray(probs)) {
      const clean: Record<string, number> = {}
      for (const [opt, p] of Object.entries(probs as Record<string, unknown>)) {
        if (typeof p === "number" && Number.isFinite(p)) {
          clean[opt] = p
        }
      }
      rawProbs[k] = clean
    }
  }
  const capabilityAns = answers["capability"]
  const stationAns = answers["station"]
  const engineAns = answers["engine"]
  const effortAns = answers["effort"]
  const weightAns = answers["weight"]
  const needsAns = answers["needs"]
  const diffAns = answers["difficulty"]

  const rawCapability =
    typeof capabilityAns?.["choice"] === "string" ? capabilityAns["choice"] : undefined
  const capability: Episode289CapabilityRoute | undefined = isEpisode289CapabilityRoute(
    rawCapability
  )
    ? rawCapability
    : undefined
  const pluginId =
    typeof capabilityAns?.["plugin_id"] === "string"
      ? capabilityAns["plugin_id"]
      : typeof capabilityAns?.["pluginId"] === "string"
        ? capabilityAns["pluginId"]
        : undefined

  const effortVal = typeof effortAns?.["choice"] === "string" ? effortAns["choice"] : undefined
  const effort: RouteEffort | undefined =
    effortVal === "low" || effortVal === "medium" || effortVal === "high" ? effortVal : undefined
  const weightLevel = typeof weightAns?.["level"] === "number" ? weightAns["level"] : undefined
  const weight: TaskWeight | undefined =
    weightLevel === 0 ? "light" : weightLevel === 1 ? "medium" : weightLevel === 2 ? "heavy" : undefined
  const needsVal = typeof needsAns?.["choice"] === "string" ? needsAns["choice"] : undefined
  const needs: StationNeed | undefined =
    needsVal === "none" ||
    needsVal === "apple" ||
    needsVal === "gpu" ||
    needsVal === "this_computer"
      ? needsVal
      : undefined
  const stationChoice = typeof stationAns?.["choice"] === "string" ? stationAns["choice"] : undefined
  const engineChoice = typeof engineAns?.["choice"] === "string" ? engineAns["choice"] : undefined

  return {
    modelIdentity:
      typeof body["model"] === "string" && body["model"].trim().length > 0 ? body["model"] : door,
    rawProbs,
    capability,
    capabilityProb:
      typeof capabilityAns?.["confidence"] === "number"
        ? capabilityAns["confidence"]
        : capability
          ? rawProbs["capability"]?.[capability]
          : undefined,
    pluginId,
    station: stationChoice,
    stationProb:
      typeof stationAns?.["confidence"] === "number"
        ? stationAns["confidence"]
        : stationChoice
          ? rawProbs["station"]?.[stationChoice]
          : undefined,
    engine: engineChoice,
    engineProb:
      typeof engineAns?.["confidence"] === "number"
        ? engineAns["confidence"]
        : engineChoice
          ? rawProbs["engine"]?.[engineChoice]
          : undefined,
    effort,
    weight,
    needs,
    difficulty: typeof diffAns?.["level"] === "number" ? diffAns["level"] : undefined,
    latencyMs
  }
}

const makeHttpDoorAdapter = (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  timeoutMs: number
): SystemOneDoorAdapter =>
  (door, questionSet) =>
    Effect.tryPromise({
      try: async () => {
        const started = Date.now()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          if (door === "gemini-decision-1") {
            const key = (env["OA_GEMINI_DECISIONS_KEY"] ?? env["GEMINI_API_KEY"] ?? "").trim()
            if (!key) {
              throw { reason: "no_gemini_key", final: false } satisfies SystemOneDoorFailure
            }
            const res = await fetchImpl(GEMINI_DECISIONS_URL, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-goog-api-key": key
              },
              body: JSON.stringify({
                model: GEMINI_DECISIONS_MODEL,
                input: [{ type: "text", text: JSON.stringify({ task: questionSet.task, repo: questionSet.repo }) }],
                questions: questionSet.questions
              }),
              signal: controller.signal
            })
            const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>
            if (!res.ok) {
              const isFinal = res.status === 400 || res.status === 422
              throw {
                reason: `gemini_http_${res.status}`,
                final: isFinal
              } satisfies SystemOneDoorFailure
            }
            return parseSystemOneAnswers(door, parsed, Math.max(0, Date.now() - started))
          }

          if (door === "elephant-1") {
            const url = (env["PSIONIC_SYSTEMONE_URL"] ?? env["OA_ELEPHANT_URL"] ?? "").trim()
            const allowRemote = env["CODER_ROUTE_REMOTE"] === "1"
            if (!url || !isSafeSystemOneEndpoint(url, allowRemote)) {
              throw { reason: "no_elephant_url", final: false } satisfies SystemOneDoorFailure
            }
            const headers: Record<string, string> = { "content-type": "application/json" }
            const psionicKey = (env["PSIONIC_API_KEY"] ?? "").trim()
            if (psionicKey) headers["authorization"] = `Bearer ${psionicKey}`
            const res = await fetchImpl(url, {
              method: "POST",
              headers,
              body: JSON.stringify({
                model: "elephant-1",
                state: { task: questionSet.task, repo: questionSet.repo },
                questions: questionSet.questions
              }),
              signal: controller.signal
            })
            const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>
            if (!res.ok) {
              throw { reason: `elephant_http_${res.status}`, final: false } satisfies SystemOneDoorFailure
            }
            return parseSystemOneAnswers(door, parsed, Math.max(0, Date.now() - started))
          }

          // mammoth-1 (Baseten hosted System One fallback)
          const basetenKey = (env["BASETEN_API_KEY"] ?? "").trim()
          if (!basetenKey) {
            throw { reason: "no_baseten_key", final: false } satisfies SystemOneDoorFailure
          }
          const basetenUrl = (
            env["OA_MAMMOTH_URL"] ?? "https://inference.baseten.co/v1/systemone"
          ).trim()
          const res = await fetchImpl(basetenUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Api-Key ${basetenKey}`
            },
            body: JSON.stringify({
              model: "mammoth-1",
              state: { task: questionSet.task, repo: questionSet.repo },
              questions: questionSet.questions
            }),
            signal: controller.signal
          })
          const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>
          if (!res.ok) {
            throw { reason: `mammoth_http_${res.status}`, final: false } satisfies SystemOneDoorFailure
          }
          return parseSystemOneAnswers(door, parsed, Math.max(0, Date.now() - started))
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err): SystemOneDoorFailure => {
        if (err && typeof err === "object" && "reason" in err) {
          return err as SystemOneDoorFailure
        }
        return {
          reason: err instanceof Error ? err.message : "door_transport_error",
          final: false
        }
      }
    })

const modelDisplayLabel = (modelId: string): string => {
  if (modelId.includes("gemini-4-neon")) return "Gemini 4 Neon"
  if (modelId.includes("gemini-4-carbon")) return "Gemini 4 Carbon"
  if (modelId.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash"
  return modelId
}

export const makeOpenAgentsCloudRouter = (
  deps: OpenAgentsCloudRouterDeps = {}
): OpenAgentsCloudRouterApi => {
  const env = deps.env ?? {}
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const timeoutMs = deps.doorTimeoutMs ?? DEFAULT_DOOR_TIMEOUT_MS
  const doorAdapter = deps.doorAdapter ?? makeHttpDoorAdapter(env, fetchImpl, timeoutMs)
  const stationSureThreshold =
    deps.decisionThresholds?.[ROUTER_STATION_SURE_SETTING] ?? CALIBRATED_STATION_SURE_THRESHOLD
  const capabilitySureThreshold =
    deps.decisionThresholds?.[ROUTER_CAPABILITY_SURE_SETTING] ?? CALIBRATED_CAPABILITY_SURE_THRESHOLD
  const engineSureThreshold =
    deps.decisionThresholds?.[ROUTER_ENGINE_SURE_SETTING] ?? CALIBRATED_ENGINE_SURE_THRESHOLD

  const registeredStations = new Map<string, Map<string, DescribeStationFacts>>()
  const routeLogsByAccount = new Map<string, Array<CoderRouteV3Record>>()
  const allRouteLogs: Array<CoderRouteV3Record> = []

  const recordLog = (accountId: string, rec: CoderRouteV3Record) => {
    const acctList = routeLogsByAccount.get(accountId) ?? []
    acctList.unshift(rec)
    if (acctList.length > 500) acctList.length = 500
    routeLogsByAccount.set(accountId, acctList)
    allRouteLogs.unshift(rec)
    if (allRouteLogs.length > 1000) allRouteLogs.length = 1000
    deps.onRouteRecord?.(accountId, rec)
  }

  const collectStations = (
    accountId: string,
    explicit?: ReadonlyArray<DescribeStationFacts>
  ): Effect.Effect<ReadonlyArray<DescribeStationFacts>> =>
    Effect.gen(function*() {
      const merged = new Map<string, DescribeStationFacts>()
      if (deps.desktopHub) {
        const listed = yield* deps.desktopHub
          .listHosts(accountId)
          .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
        for (const host of listed.hosts) {
          const facts = desktopHostPresenceToStationFacts(host)
          merged.set(facts.stationId, facts)
        }
      }
      const registered = registeredStations.get(accountId)
      if (registered) {
        for (const [id, facts] of registered.entries()) {
          merged.set(id, facts)
        }
      }
      for (const s of explicit ?? []) {
        merged.set(s.stationId, s)
      }
      return Array.from(merged.values())
    })

  const collectVerifiedPlugins = (
    accountId: string,
    explicit?: ReadonlyArray<SynthesizedPluginManifestV1>
  ): Effect.Effect<ReadonlyArray<SynthesizedPluginManifestV1>> =>
    Effect.gen(function*() {
      const merged = new Map<string, SynthesizedPluginManifestV1>()
      if (deps.capabilityService) {
        const listed = yield* deps.capabilityService
          .listVerifiedPlugins(accountId)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<SynthesizedPluginManifestV1>))
        for (const plugin of listed) {
          if (plugin.quarantineReceipt?.passed === true) {
            merged.set(plugin.pluginId, plugin)
          }
        }
      }
      for (const plugin of explicit ?? []) {
        if (plugin.quarantineReceipt?.passed === true) {
          merged.set(plugin.pluginId, plugin)
        }
      }
      return Array.from(merged.values())
    })

  return {
    registerStationFacts: (accountId, station) =>
      Effect.sync(() => {
        const byId = registeredStations.get(accountId) ?? new Map<string, DescribeStationFacts>()
        byId.set(station.stationId, station)
        registeredStations.set(accountId, byId)
      }),

    listStationFacts: (accountId) => collectStations(accountId),

    evaluateStations: (stations, opts) =>
      stations.map((station) => evaluateStationEligibility(station, opts)),

    routeTurn: (accountId, input) =>
      Effect.gen(function*() {
        const prompt = input.prompt.trim()
        if (prompt.length === 0) {
          return yield* Effect.fail(
            new OpenAgentsCloudRouterError({
              code: "invalid_request",
              status: 400,
              message: "Cannot route an empty prompt."
            })
          )
        }
        const startedMs = Date.now()
        const nowMs = input.nowMs ?? startedMs
        const requestedModel = (input.requestedModel ?? OPENAGENTS_CLOUD_MODEL_ID).trim() || OPENAGENTS_CLOUD_MODEL_ID
        const fallbackSignals = inferFallbackSignals(prompt, input)
        const allStations = yield* collectStations(accountId, input.stations)
        const verifiedPlugins = yield* collectVerifiedPlugins(accountId, input.registeredPlugins)
        const capabilityClassification = classifyEpisode289CapabilityRoute(prompt, {
          repo: input.repo,
          registeredPlugins: verifiedPlugins,
          capabilityHint: input.capabilityHint
        })

        // First eligibility pass for building the question set (using inferred weight/needs).
        const preEval = allStations.map((s) =>
          evaluateStationEligibility(s, {
            weight: fallbackSignals.weight,
            needs: fallbackSignals.needs,
            nowMs,
            currentStationId: input.currentStationId
          })
        )
        const preEligibleIds = new Set(preEval.filter((e) => e.eligible).map((e) => e.stationId))
        const preEligibleStations = allStations.filter((s) => preEligibleIds.has(s.stationId))

        const questionSet = buildCloudRouteQuestionSet(
          input,
          preEligibleStations,
          verifiedPlugins
        )
        const questionSetDigest = computeQuestionSetDigest(questionSet)

        // Cascade System One doors: gemini-decision-1 -> elephant-1 -> mammoth-1 -> fallback
        let doorUsed: SystemOneDoor = "fallback"
        let doorReply: SystemOneDoorReply | null = null
        const doorFailures: Array<string> = []

        for (const door of SYSTEM_ONE_DOOR_ORDER) {
          const outcome = yield* doorAdapter(door, questionSet).pipe(
            Effect.map((reply) => ({ ok: true as const, reply })),
            Effect.catch((failure) => Effect.succeed({ ok: false as const, failure }))
          )
          if (outcome.ok) {
            doorUsed = door
            doorReply = outcome.reply
            break
          }
          doorFailures.push(`${door}:${outcome.failure.reason}`)
          if (outcome.failure.final) {
            return yield* Effect.fail(
              new OpenAgentsCloudRouterError({
                code: "refused_by_door",
                status: 400,
                message: `Routing refused by ${door}: ${outcome.failure.reason}`
              })
            )
          }
        }

        // Final #authority eligibility check using the door's weight/needs (never trusting unverified door picks!)
        const finalWeight: TaskWeight = input.weightHint ?? doorReply?.weight ?? fallbackSignals.weight
        const finalNeeds: StationNeed = input.needsHint ?? doorReply?.needs ?? fallbackSignals.needs
        const finalDifficulty = doorReply?.difficulty ?? fallbackSignals.difficulty
        const finalEffort: RouteEffort = doorReply?.effort ?? fallbackSignals.effort

        const finalEval = allStations.map((s) =>
          evaluateStationEligibility(s, {
            weight: finalWeight,
            needs: finalNeeds,
            nowMs,
            currentStationId: input.currentStationId
          })
        )
        const eligibleStations = allStations.filter((s) =>
          finalEval.some((e) => e.stationId === s.stationId && e.eligible)
        )
        const eligibleById = new Map(eligibleStations.map((s) => [s.stationId, s]))
        const blockedStations = finalEval
          .filter((e) => !e.eligible && e.blockingFact !== null)
          .map((e) => ({ station_id: e.stationId, fact: e.blockingFact! }))

        const overrideClean = input.userOverride?.trim() || undefined
        let chosenStationObj: DescribeStationFacts | null = null
        let dispatchSubstrate: DispatchSubstrate = "cloud_frontier"
        let chosenEngine = "openagents-cloud"
        let resolvedModel =
          finalDifficulty >= 3 || finalEffort === "high"
            ? "google/gemini-4-neon"
            : finalDifficulty === 0 && finalEffort === "low"
              ? "google/gemini-3.8-flash"
              : "google/gemini-4-neon"

        // 1. Honor explicit user_override when eligible
        if (overrideClean) {
          const overrideStation = eligibleById.get(overrideClean)
          if (overrideStation) {
            chosenStationObj = overrideStation
          } else if (
            overrideClean === "agent-q" ||
            overrideClean === "claude" ||
            overrideClean === "codex"
          ) {
            chosenEngine = overrideClean
            if (overrideClean === "agent-q") {
              chosenStationObj =
                selectRoomiestEligibleStation(
                  eligibleStations.filter((s) => s.agent_q_ready !== false)
                ) ?? selectRoomiestEligibleStation(eligibleStations)
            }
          } else if (overrideClean === "cloud_sandbox") {
            dispatchSubstrate = "world.cloud-boat"
            chosenEngine = "claude"
          } else if (overrideClean.startsWith("google/") || overrideClean.startsWith("gemini-")) {
            resolvedModel = overrideClean.startsWith("google/")
              ? overrideClean
              : `google/${overrideClean}`
            dispatchSubstrate = "cloud_frontier"
            chosenEngine = "openagents-cloud"
          }
        }

        const isDedicatedServiceRoute =
          capabilityClassification.route === "pro_projects" ||
          capabilityClassification.route === "company_operator" ||
          capabilityClassification.route === "eval_authoring" ||
          capabilityClassification.route === "rsi_service"

        // 2. Otherwise apply System One decision (gated strictly by #authority station eligibility!)
        if (!chosenStationObj) {
          const doorStation = doorReply?.station
          const doorStationSure = (doorReply?.stationProb ?? 1) >= stationSureThreshold
          if (doorStation && doorStationSure && eligibleById.has(doorStation)) {
            chosenStationObj = eligibleById.get(doorStation)!
          } else if (doorStation === "cloud_sandbox" && doorStationSure) {
            dispatchSubstrate = "world.cloud-boat"
            chosenEngine =
              doorReply?.engine && doorReply.engine !== "openagents-cloud"
                ? doorReply.engine
                : "claude"
          } else if (finalNeeds === "apple" || finalNeeds === "gpu" || input.preferLocalAgentQ) {
            // Hard hardware/OS need or enrolled Agent Q preference: pick roomiest eligible station
            chosenStationObj = selectRoomiestEligibleStation(eligibleStations)
          } else if (
            !doorReply &&
            !isDedicatedServiceRoute &&
            fallbackSignals.isCodingOrWorkspace &&
            eligibleStations.length > 0
          ) {
            chosenStationObj = selectRoomiestEligibleStation(eligibleStations)
          } else if (
            !doorReply &&
            !isDedicatedServiceRoute &&
            fallbackSignals.isCodingOrWorkspace &&
            eligibleStations.length === 0
          ) {
            dispatchSubstrate = "world.cloud-boat"
            chosenEngine = "claude"
          }
        }

        // If task strictly requires Apple (macOS) and NO eligible Mac exists -> fail closed!
        if (finalNeeds === "apple" && !chosenStationObj) {
          return yield* Effect.fail(
            new OpenAgentsCloudRouterError({
              code: "no_eligible_target",
              status: 422,
              message:
                "This task requires macOS (Apple builds), and no eligible enrolled macOS station is available."
            })
          )
        }

        let capabilityRoute: Episode289CapabilityRoute = capabilityClassification.route
        let matchedPlugin: SynthesizedPluginManifestV1 | null = capabilityClassification.matchedPlugin
        const doorCapSure = (doorReply?.capabilityProb ?? 1) >= capabilitySureThreshold
        if (!input.capabilityHint) {
          if (capabilityRoute === "registered_plugin" && matchedPlugin !== null) {
            // Live verified plugin match takes precedence in the Ep. 289 capability graph
          } else if (doorReply?.capability && doorCapSure) {
            if (doorReply.capability === "registered_plugin") {
              const explicitPlugin = doorReply.pluginId
                ? verifiedPlugins.find((p) => p.pluginId === doorReply.pluginId) ?? null
                : null
              const fallbackPlugin =
                explicitPlugin ?? matchRegisteredPlugin(prompt, verifiedPlugins)?.plugin ?? null
              if (fallbackPlugin) {
                capabilityRoute = "registered_plugin"
                matchedPlugin = fallbackPlugin
              }
            } else {
              capabilityRoute = doorReply.capability
            }
          }
        } else if (capabilityRoute === "registered_plugin" && !matchedPlugin) {
          matchedPlugin = matchRegisteredPlugin(prompt, verifiedPlugins)?.plugin ?? null
        }

        const missingCapability: MissingCapabilityDetection | null =
          capabilityRoute === "missing_capability"
            ? capabilityClassification.detection.missing
              ? capabilityClassification.detection
              : {
                  missing: true,
                  route: "missing_capability",
                  reason:
                    "No built-in route or registered verified plugin covers this capability; triggering Test-Time Capability Synthesis.",
                  matchedPluginId: null,
                  suggestedPluginId: suggestPluginSlugFromPrompt(prompt),
                  suggestedName: suggestPluginSlugFromPrompt(prompt),
                  clarifyingQuestions: [
                    "We don't have a built-in plugin for this yet. Do you want to build it as a test-time plugin?",
                    "What should it do on valid inputs?",
                    "What shouldn't it do (negative and boundary cases)?"
                  ]
                }
            : null

        let chosenStationId = "cloud"
        let chosenStationName = "OpenAgents Cloud"
        let splitInferenceUrl: string | null = null
        let computeCostUsdMicros: number | null = null
        let receiptTarget = modelDisplayLabel(resolvedModel)

        if (capabilityRoute === "registered_plugin" && matchedPlugin !== null) {
          chosenStationId = `plugin:${matchedPlugin.pluginId}`
          chosenStationName = matchedPlugin.name
          dispatchSubstrate = "registered_plugin"
          chosenEngine = "test-time-plugin"
          splitInferenceUrl = null
          receiptTarget = `Plugin / ${matchedPlugin.name}`
        } else if (capabilityRoute === "missing_capability") {
          chosenStationId = "test_time_synthesis"
          chosenStationName = "Test-Time Capability Synthesis"
          dispatchSubstrate = "test_time_synthesis"
          chosenEngine = "capability-synthesizer"
          splitInferenceUrl = null
          receiptTarget = "Test-Time Synthesis"
        } else if (chosenStationObj) {
          chosenStationId = chosenStationObj.stationId
          chosenStationName = chosenStationObj.displayName
          const hasSplit = Boolean(chosenStationObj.split_inference_url)
          dispatchSubstrate = hasSplit ? "split_inference" : "world.remote-host"
          splitInferenceUrl = chosenStationObj.split_inference_url ?? null
          chosenEngine =
            overrideClean === "claude" || overrideClean === "codex"
              ? overrideClean
              : doorReply?.engine &&
                  (doorReply.engineProb ?? 1) >= engineSureThreshold &&
                  doorReply.engine !== "openagents-cloud"
                ? doorReply.engine
                : chosenStationObj.agent_q_ready !== false
                  ? "agent-q"
                  : "claude"
          resolvedModel = chosenEngine === "agent-q" ? "agent-q-local" : resolvedModel
          computeCostUsdMicros = 0 // Enrolled local Agent Q compute runs at $0.00
          receiptTarget = hasSplit
            ? `Split Inference / ${chosenStationName}`
            : chosenEngine === "agent-q"
              ? `Agent Q / ${chosenStationName}`
              : `${chosenEngine === "claude" ? "Coder" : chosenEngine} / ${chosenStationName}`
        } else if (dispatchSubstrate === "world.cloud-boat") {
          chosenStationId = "cloud_sandbox"
          chosenStationName = "Cloud Sandbox"
          receiptTarget = "Coder / Cloud Sandbox"
        } else if (
          !overrideClean &&
          doorReply?.engine !== "openagents-cloud" &&
          (capabilityRoute === "pro_projects" ||
            capabilityRoute === "company_operator" ||
            capabilityRoute === "eval_authoring" ||
            capabilityRoute === "rsi_service")
        ) {
          chosenEngine = EPISODE_289_ROUTE_DESCRIPTORS[capabilityRoute].defaultEngine
          receiptTarget = EPISODE_289_ROUTE_DESCRIPTORS[capabilityRoute].label
        }

        const latencyMs =
          doorReply?.latencyMs !== undefined
            ? Math.max(0, Math.round(doorReply.latencyMs))
            : Math.max(0, Date.now() - startedMs)
        const modelIdentity = doorReply?.modelIdentity ?? "fallback"
        const rawProbs: Readonly<Record<string, Readonly<Record<string, number>>>> =
          doorReply?.rawProbs ?? {
            capability: { [capabilityRoute]: 1 },
            station: { [chosenStationId]: 1 },
            engine: { [chosenEngine]: 1 },
            effort: { [finalEffort]: 1 }
          }
        const receiptLine = `Cloud · Routed -> ${receiptTarget}`
        const fallbackReason =
          doorFailures.length > 0 && doorUsed !== "gemini-decision-1"
            ? doorFailures.join(", ")
            : undefined

        const routeRecord: CoderRouteV3Record = {
          kind: "route",
          schema: CODER_ROUTE_V3_SCHEMA,
          model_identity: modelIdentity,
          question_set_digest: questionSetDigest,
          raw_probs: rawProbs,
          chosen_capability: capabilityRoute,
          ...(matchedPlugin !== null ? { chosen_plugin_id: matchedPlugin.pluginId } : {}),
          chosen_station: chosenStationId,
          chosen_engine: chosenEngine,
          chosen_effort: finalEffort,
          latency_ms: latencyMs,
          ...(overrideClean !== undefined ? { user_override: overrideClean } : {}),
          eligible_stations: eligibleStations.map((s) => s.stationId),
          blocked_stations: blockedStations,
          dispatch_substrate: dispatchSubstrate,
          receipt_line: receiptLine,
          recorded_at_ms: nowMs
        }
        recordLog(accountId, routeRecord)

        const receipt: CloudRouteReceipt = {
          line: receiptLine,
          target: receiptTarget,
          capabilityRoute,
          ...(matchedPlugin !== null ? { pluginId: matchedPlugin.pluginId } : {}),
          stationId: chosenStationId,
          stationName: chosenStationName,
          engine: chosenEngine,
          model: resolvedModel,
          effort: finalEffort,
          door: doorUsed,
          dispatchSubstrate,
          splitInference: splitInferenceUrl !== null,
          computeCostUsdMicros,
          ...(fallbackReason !== undefined ? { fallbackReason } : {}),
          ...(capabilityRoute === "rsi_service"
            ? {
                onboardingDocPath: RSI_SERVICE_ONBOARDING_DOC_PATH,
                toolHints: RSI_SERVICE_TOOL_HINTS
              }
            : {})
        }

        return {
          ok: true,
          requestedModel,
          resolvedModel,
          capabilityRoute,
          matchedPlugin,
          missingCapability,
          chosenStation: chosenStationId,
          chosenEngine,
          chosenEffort: finalEffort,
          dispatchSubstrate,
          splitInferenceUrl,
          door: doorUsed,
          receipt,
          routeRecord,
          eligibleStations: eligibleStations.map((s) => s.stationId),
          blockedStations
        }
      }),

    listRouteRecords: (accountId, limit = 100) =>
      Effect.sync(() => {
        const cap = Math.max(1, Math.min(500, limit))
        const src = accountId ? (routeLogsByAccount.get(accountId) ?? []) : allRouteLogs
        return src.slice(0, cap)
      })
  }
}

export class OpenAgentsCloudRouter extends Context.Service<
  OpenAgentsCloudRouter,
  OpenAgentsCloudRouterApi
>()("openagents/OpenAgentsCloudRouter") {
  static readonly make = makeOpenAgentsCloudRouter

  static readonly layerMemory = (
    deps: OpenAgentsCloudRouterDeps = {}
  ): Layer.Layer<OpenAgentsCloudRouter> =>
    Layer.sync(OpenAgentsCloudRouter, () => makeOpenAgentsCloudRouter(deps))

  static readonly layerFromEnv: Layer.Layer<OpenAgentsCloudRouter> = Layer.effect(
    OpenAgentsCloudRouter,
    Effect.gen(function*() {
      const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const capabilityServiceOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const routerConfig = yield* Config.all({
        OA_GEMINI_DECISIONS_KEY: Config.option(Config.String("OA_GEMINI_DECISIONS_KEY")),
        GEMINI_API_KEY: Config.option(Config.String("GEMINI_API_KEY")),
        PSIONIC_SYSTEMONE_URL: Config.option(Config.String("PSIONIC_SYSTEMONE_URL")),
        OA_ELEPHANT_URL: Config.option(Config.String("OA_ELEPHANT_URL")),
        CODER_ROUTE_REMOTE: Config.option(Config.String("CODER_ROUTE_REMOTE")),
        PSIONIC_API_KEY: Config.option(Config.String("PSIONIC_API_KEY")),
        BASETEN_API_KEY: Config.option(Config.String("BASETEN_API_KEY")),
        OA_MAMMOTH_URL: Config.option(Config.String("OA_MAMMOTH_URL"))
      }).pipe(
        Effect.orElseSucceed(() => ({
          OA_GEMINI_DECISIONS_KEY: Option.none<string>(),
          GEMINI_API_KEY: Option.none<string>(),
          PSIONIC_SYSTEMONE_URL: Option.none<string>(),
          OA_ELEPHANT_URL: Option.none<string>(),
          CODER_ROUTE_REMOTE: Option.none<string>(),
          PSIONIC_API_KEY: Option.none<string>(),
          BASETEN_API_KEY: Option.none<string>(),
          OA_MAMMOTH_URL: Option.none<string>()
        }))
      )
      const env: Record<string, string | undefined> = {
        OA_GEMINI_DECISIONS_KEY: Option.getOrUndefined(routerConfig.OA_GEMINI_DECISIONS_KEY),
        GEMINI_API_KEY: Option.getOrUndefined(routerConfig.GEMINI_API_KEY),
        PSIONIC_SYSTEMONE_URL: Option.getOrUndefined(routerConfig.PSIONIC_SYSTEMONE_URL),
        OA_ELEPHANT_URL: Option.getOrUndefined(routerConfig.OA_ELEPHANT_URL),
        CODER_ROUTE_REMOTE: Option.getOrUndefined(routerConfig.CODER_ROUTE_REMOTE),
        PSIONIC_API_KEY: Option.getOrUndefined(routerConfig.PSIONIC_API_KEY),
        BASETEN_API_KEY: Option.getOrUndefined(routerConfig.BASETEN_API_KEY),
        OA_MAMMOTH_URL: Option.getOrUndefined(routerConfig.OA_MAMMOTH_URL)
      }
      return makeOpenAgentsCloudRouter({
        env,
        desktopHub: Option.getOrUndefined(desktopHubOpt),
        capabilityService: Option.getOrUndefined(capabilityServiceOpt)
      })
    })
  )
}
