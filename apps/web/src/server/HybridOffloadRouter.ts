import { Context, Effect, Layer, Option } from "effect"
import {
  LocalSidecarRouter,
  OlmicroShadowSidecarCoordinator,
  type LocalOlmicroEndpointInfo,
  type LocalOlmicroHealthProbeResult,
  type LocalSidecarQuarantineState,
  type OlmicroSidecarRole,
  type QuarantineGateCertificate,
  type QuarantineGateInput,
  type ShadowSidecarObservation
} from "@openagentsinc/agent/sidecars/olmicroLayer2Sidecars.ts"
import {
  computeEstimatedSavedUsdMicros,
  DEFAULT_OFFLOAD_POLICY_CONFIG,
  isLoopbackPsionicUrl,
  normalizeLoopbackPsionicBaseUrl,
  normalizeOffloadPolicy,
  parseLocalModelCapabilityTags,
  probeLocalPsionicHealth,
  SYSTEM_ONE_TASK_KINDS,
  type LocalGpuRuntimeDiscovery,
  type LocalPsionicEndpointInfo,
  type OffloadDecision,
  type OffloadPolicyConfig,
  type OffloadPolicyPatch,
  type OffloadSavingsSummary,
  type OffloadSavingsTaskBreakdown,
  type PsionicHealthProbeResult,
  type SystemOneTaskKind
} from "@openagentsinc/shared/hybrid-offload.ts"
import { AgentRuntimeStore, type AgentRuntimeStoreApi } from "./AgentRuntimeStore.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"

export {
  isLoopbackPsionicUrl,
  normalizeLoopbackPsionicBaseUrl,
  probeLocalPsionicHealth,
  type LocalPsionicEndpointInfo,
  type PsionicHealthProbeResult
}

/**
 * Formats estimated local-GPU offload savings strictly as USD credits (`"Saved $X.XX"`,
 * `0` crypto nouns, integer `usd_micros`, `$1 = 1_000_000`).
 */
export const formatOffloadSavedUsd = (savedUsdMicros: number): string => {
  const clamped = Number.isFinite(savedUsdMicros) ? Math.max(0, Math.round(savedUsdMicros)) : 0
  const dollars = clamped / 1_000_000
  return `Saved $${dollars.toFixed(2)}`
}

/**
 * Tiered System-One Hybrid Offload Router (`HybridOffloadRouter`) — ADE-6 (#54).
 *
 * Pairs a frontier primary runtime (e.g., Neon) with local open-weight / Desktop GPU
 * (Inkling 2 Mini / Ollama / MLX / vLLM / llama.cpp) or Pylon GPU compute for fast,
 * bounded System-One sub-tasks (`slop_score`, `email_triage`, `prompt_suggestion`,
 * `grep_briefing`, `intent_classify`, `summary_compress`), transparently falling back
 * to the frontier runtime whenever local targets are offline, unhealthy, or over
 * latency budget.
 */

export interface RouteSubTaskInput {
  readonly taskKind: SystemOneTaskKind
  readonly primaryRuntimeId: string
  readonly primaryModelLabel?: string | undefined
  readonly estimatedTokens: number
  readonly desktopHostId?: string | undefined
  readonly latencyMsOverride?: number | undefined
  readonly nowMs?: number | undefined
}

export interface PylonHealthState {
  readonly healthy: boolean
  readonly modelLabel?: string | undefined
  readonly latencyMs?: number | undefined
  readonly costPer1kMicros?: number | undefined
  readonly updatedAtMs?: number | undefined
}

export interface HybridOffloadRouterDeps {
  readonly desktopHub?: DesktopHostHubApi | undefined
  readonly runtimeStore?: AgentRuntimeStoreApi | undefined
  /**
   * Optional Electron main-process hook returning the active PsionicProcessSupervisor
   * loopback endpoint (`http://127.0.0.1:<port>`, `psionicLocalModels: true`) when running.
   */
  readonly getLocalPsionicEndpoint?:
    | (() => LocalPsionicEndpointInfo | null | Promise<LocalPsionicEndpointInfo | null>)
    | undefined
  /** Optional fetch implementation used for live `/health` probes (defaults to global fetch). */
  readonly fetchFn?: typeof fetch | undefined
  /** Maximum time in ms to wait for local Psionic `/health` probe before falling back (default: 750ms). */
  readonly psionicHealthTimeoutMs?: number | undefined
  /**
   * Optional local loopback `olmicro-serve` endpoint provider for Layer-2 Olmicro sidecars (#14272).
   * Strictly shadow / `QuarantineOnly` by default until post-trained heads pass all 4 `Ch 274` gates.
   */
  readonly getLocalOlmicroEndpoint?:
    | (() => LocalOlmicroEndpointInfo | null | Promise<LocalOlmicroEndpointInfo | null>)
    | undefined
}

export interface HybridOffloadRouterApi {
  readonly getPolicy: (accountId: string) => Effect.Effect<OffloadPolicyConfig>
  readonly updatePolicy: (
    accountId: string,
    patch: OffloadPolicyPatch
  ) => Effect.Effect<OffloadPolicyConfig>
  readonly recordDesktopLocalModels: (
    accountId: string,
    desktopHostId: string,
    discovered: ReadonlyArray<LocalGpuRuntimeDiscovery>,
    opts?: {
      readonly hostOnline?: boolean | undefined
      readonly updatedAtMs?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<LocalGpuRuntimeDiscovery>>
  readonly setDesktopHostAvailability: (
    accountId: string,
    desktopHostId: string,
    online: boolean
  ) => Effect.Effect<void>
  readonly listDiscoveredLocalModels: (
    accountId: string,
    desktopHostId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<LocalGpuRuntimeDiscovery>>
  readonly registerPylonHealth: (
    endpoint: string,
    health: PylonHealthState
  ) => Effect.Effect<void>
  readonly routeSubTask: (
    accountId: string,
    input: RouteSubTaskInput
  ) => Effect.Effect<OffloadDecision>
  readonly recordPairedHostTurnOffload: (
    accountId: string,
    input: {
      readonly desktopHostId: string
      readonly modelLabel: string
      readonly estimatedTokens: number
      readonly taskKind?: SystemOneTaskKind | undefined
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<OffloadDecision>
  readonly getOffloadSavingsSummary: (
    accountId: string
  ) => Effect.Effect<OffloadSavingsSummary>
  readonly listRecentDecisions: (
    accountId: string,
    limit?: number | undefined
  ) => Effect.Effect<ReadonlyArray<OffloadDecision>>
  readonly recordShadowSidecarObservation: (
    accountId: string,
    obs: Omit<ShadowSidecarObservation, "recordedAtMs">
  ) => Effect.Effect<void>
  readonly joinShadowSidecarOutcome: (
    accountId: string,
    sessionId: string,
    outcome: NonNullable<ShadowSidecarObservation["joinedOutcome"]>
  ) => Effect.Effect<number>
  readonly listShadowSidecarObservations: (
    accountId: string,
    sessionId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<ShadowSidecarObservation>>
  readonly evaluateSidecarQuarantinePromotion: (
    accountId: string,
    input: QuarantineGateInput
  ) => Effect.Effect<QuarantineGateCertificate>
  readonly getSidecarRoleMode: (
    accountId: string,
    role: OlmicroSidecarRole
  ) => Effect.Effect<"off" | "shadow" | "active">
  readonly getSidecarQuarantineState: (
    accountId: string,
    role: OlmicroSidecarRole
  ) => Effect.Effect<LocalSidecarQuarantineState>
  readonly probeLocalOlmicroSidecar: (
    accountId: string
  ) => Effect.Effect<LocalOlmicroHealthProbeResult | null>
}

interface RecordedHostModels {
  readonly desktopHostId: string
  readonly hostOnline: boolean
  readonly runtimes: ReadonlyArray<LocalGpuRuntimeDiscovery>
  readonly updatedAtMs: number
}

interface TaskBreakdownMutable {
  offloadedCalls: number
  frontierFallbackCalls: number
  tokensOffloaded: number
  savedUsdMicros: number
}

interface AccountSavingsLedger {
  totalSubTasks: number
  offloadedCalls: number
  localOpenWeightCalls: number
  pylonGpuCalls: number
  frontierCalls: number
  frontierFallbackCalls: number
  totalTokensOffloaded: number
  totalEstimatedSavedUsdMicros: number
  updatedAtMs: number
  readonly byTaskKind: Map<SystemOneTaskKind, TaskBreakdownMutable>
  readonly recentDecisions: Array<OffloadDecision>
}

interface LocalCandidate {
  readonly runtimeId: string
  readonly runtimeKind: LocalGpuRuntimeDiscovery["runtimeKind"]
  readonly modelLabel: string
  readonly models: ReadonlyArray<string>
  readonly baseUrl: string
  readonly gpuLabel: string
  readonly available: boolean
  readonly desktopHostId: string | null
  readonly latencyMs: number | undefined
  readonly unavailableReason?: string | undefined
}

const MAX_RECENT_DECISIONS = 200
const DEFAULT_PYLON_COST_PER_1K_MICROS = 1_500

const RUNTIME_KIND_PRIORITY: Readonly<Record<LocalGpuRuntimeDiscovery["runtimeKind"], number>> = {
  inkling: 1,
  ollama: 2,
  mlx: 3,
  vllm: 4,
  llama_cpp: 5
}

const isSafePylonEndpoint = (raw: string): boolean => {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol === "https:") return true
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]")
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

const pickPreferredModel = (
  models: ReadonlyArray<string>,
  preferredRuntimeId: string | null | undefined
): string => {
  if (models.length === 0) return "local-open-weight"
  const pref = (preferredRuntimeId ?? "").trim().toLowerCase()
  if (pref.length > 0) {
    const exactOrSub = models.find((m) => {
      const lower = m.toLowerCase()
      return lower === pref || pref.endsWith(`:${lower}`) || pref.includes(lower)
    })
    if (exactOrSub) return exactOrSub
  }
  const inkling = models.find((m) => /inkling/i.test(m))
  if (inkling) return inkling
  return models[0]!
}

const matchesPreferredLocalId = (
  candidate: LocalCandidate,
  preferredId: string
): boolean => {
  const pref = preferredId.trim().toLowerCase()
  if (pref.length === 0) return true
  if (candidate.runtimeId.toLowerCase() === pref) return true
  if (candidate.runtimeKind.toLowerCase() === pref) return true
  if (candidate.desktopHostId && candidate.desktopHostId.toLowerCase() === pref) return true
  if (candidate.modelLabel.toLowerCase() === pref) return true
  for (const m of candidate.models) {
    const lower = m.toLowerCase()
    if (
      lower === pref ||
      `${candidate.runtimeKind}:${lower}` === pref ||
      `local:${candidate.runtimeKind}:${lower}` === pref
    ) {
      return true
    }
  }
  return false
}

const makeEmptyLedger = (nowMs: number): AccountSavingsLedger => ({
  totalSubTasks: 0,
  offloadedCalls: 0,
  localOpenWeightCalls: 0,
  pylonGpuCalls: 0,
  frontierCalls: 0,
  frontierFallbackCalls: 0,
  totalTokensOffloaded: 0,
  totalEstimatedSavedUsdMicros: 0,
  updatedAtMs: nowMs,
  byTaskKind: new Map(),
  recentDecisions: []
})

export const makeHybridOffloadRouter = (
  deps: HybridOffloadRouterDeps = {}
): HybridOffloadRouterApi => {
  const policiesByAccount = new Map<string, OffloadPolicyConfig>()
  const hostModelsByAccount = new Map<string, Map<string, RecordedHostModels>>()
  const sidecarRoutersByAccount = new Map<string, LocalSidecarRouter>()

  const ensureSidecarRouter = (accountId: string): LocalSidecarRouter => {
    const clean = accountId.trim() || "default"
    let sidecar = sidecarRoutersByAccount.get(clean)
    if (!sidecar) {
      sidecar = new LocalSidecarRouter({
        initialMode: "shadow",
        getLocalOlmicroEndpoint: deps.getLocalOlmicroEndpoint,
        fetchFn: deps.fetchFn,
        probeTimeoutMs: deps.psionicHealthTimeoutMs ?? 500
      })
      sidecarRoutersByAccount.set(clean, sidecar)
    }
    return sidecar
  }

  const ensureSidecarCoordinator = (accountId: string): OlmicroShadowSidecarCoordinator =>
    ensureSidecarRouter(accountId).coordinator
  const pylonHealthByEndpoint = new Map<string, PylonHealthState>()
  const ledgersByAccount = new Map<string, AccountSavingsLedger>()

  const getOrInitPolicy = (accountId: string): OffloadPolicyConfig =>
    policiesByAccount.get(accountId) ?? DEFAULT_OFFLOAD_POLICY_CONFIG

  const getOrInitLedger = (accountId: string, nowMs: number): AccountSavingsLedger => {
    let ledger = ledgersByAccount.get(accountId)
    if (!ledger) {
      ledger = makeEmptyLedger(nowMs)
      ledgersByAccount.set(accountId, ledger)
    }
    return ledger
  }

  const recordDecision = (
    accountId: string,
    decision: OffloadDecision,
    shadowContext?: {
      readonly localOlmicroHealthy?: boolean | undefined
      readonly localInklingHealthy?: boolean | undefined
    }
  ): void => {
    const ledger = getOrInitLedger(accountId, decision.decidedAtMs)
    ledger.totalSubTasks += 1
    ledger.updatedAtMs = decision.decidedAtMs

    // Record Layer-2 Role A (`router_rescue`) shadow prediction alongside every System-One decision (#14272).
    // Strictly zero control intervention while in shadow / `QuarantineOnly` mode.
    const sidecarRouter = ensureSidecarRouter(accountId)
    if (sidecarRouter.coordinator.getMode() !== "off") {
      sidecarRouter.evaluateShadowRoute({
        sessionId: `offload:${accountId.trim() || "default"}`,
        stepOrTurn: ledger.totalSubTasks,
        promptTokens: Math.max(1, decision.estimatedTokens),
        estimatedFilesToTouch: 0,
        isAuxiliarySystemOneTask: true,
        requiresMultiRepoOrDeepRefactor: false,
        offlineLocalOnlyMode: false,
        localOlmicroHealthy: shadowContext?.localOlmicroHealthy === true,
        localInklingHealthy:
          shadowContext?.localInklingHealthy ?? decision.routedTo === "local_open_weight",
        actualRoutedTier: decision.routedTo
      })
    }

    let taskRow = ledger.byTaskKind.get(decision.taskKind)
    if (!taskRow) {
      taskRow = {
        offloadedCalls: 0,
        frontierFallbackCalls: 0,
        tokensOffloaded: 0,
        savedUsdMicros: 0
      }
      ledger.byTaskKind.set(decision.taskKind, taskRow)
    }

    if (decision.routedTo === "local_open_weight") {
      ledger.offloadedCalls += 1
      ledger.localOpenWeightCalls += 1
      ledger.totalTokensOffloaded += decision.estimatedTokens
      ledger.totalEstimatedSavedUsdMicros += decision.estimatedSavedUsdMicros
      taskRow.offloadedCalls += 1
      taskRow.tokensOffloaded += decision.estimatedTokens
      taskRow.savedUsdMicros += decision.estimatedSavedUsdMicros
    } else if (decision.routedTo === "pylon_gpu") {
      ledger.offloadedCalls += 1
      ledger.pylonGpuCalls += 1
      ledger.totalTokensOffloaded += decision.estimatedTokens
      ledger.totalEstimatedSavedUsdMicros += decision.estimatedSavedUsdMicros
      taskRow.offloadedCalls += 1
      taskRow.tokensOffloaded += decision.estimatedTokens
      taskRow.savedUsdMicros += decision.estimatedSavedUsdMicros
    } else {
      ledger.frontierCalls += 1
      if (decision.fallbackUsed) {
        ledger.frontierFallbackCalls += 1
        taskRow.frontierFallbackCalls += 1
      }
    }

    ledger.recentDecisions.push(decision)
    if (ledger.recentDecisions.length > MAX_RECENT_DECISIONS) {
      ledger.recentDecisions.splice(0, ledger.recentDecisions.length - MAX_RECENT_DECISIONS)
    }
  }

  const collectLocalCandidates = (
    accountId: string,
    desktopHostId: string | undefined,
    preferredLocalRuntimeId: string | null | undefined
  ): Effect.Effect<ReadonlyArray<LocalCandidate>> =>
    Effect.gen(function*() {
      const candidates: Array<LocalCandidate> = []
      const seenKeys = new Set<string>()
      const onlineByHostId = new Map<string, boolean>()

      // 0. Check Electron's live local PsionicProcessSupervisor loopback endpoint if wired
      if (deps.getLocalPsionicEndpoint !== undefined) {
        const endpoint = yield* Effect.promise(() =>
          Promise.resolve(deps.getLocalPsionicEndpoint!())
        ).pipe(Effect.orElseSucceed(() => null))
        if (endpoint !== null && endpoint.psionicLocalModels !== false) {
          const psionicHostId = endpoint.desktopHostId?.trim() || "electron-local"
          if (!desktopHostId || desktopHostId === psionicHostId) {
            const cleanBase = normalizeLoopbackPsionicBaseUrl(endpoint.baseUrl)
            if (cleanBase !== null) {
              const key = `${psionicHostId}:inkling:${cleanBase}`
              if (!seenKeys.has(key)) {
                seenKeys.add(key)
                const health = yield* Effect.promise(() =>
                  probeLocalPsionicHealth(cleanBase, {
                    fetchFn: deps.fetchFn,
                    timeoutMs: deps.psionicHealthTimeoutMs ?? 750
                  })
                ).pipe(
                  Effect.orElseSucceed(
                    (): PsionicHealthProbeResult => ({
                      ok: false,
                      busy: false,
                      engine: null,
                      model: null,
                      ctx: null,
                      latencyMs: 0,
                      reason: `Local Psionic server at ${cleanBase} is unreachable.`
                    })
                  )
                )
                const modelLabel =
                  endpoint.modelLabel?.trim() || health.model?.trim() || "inkling-2-mini"
                const models =
                  modelLabel.toLowerCase() === "inkling-2-mini"
                    ? ["inkling-2-mini"]
                    : ["inkling-2-mini", modelLabel]
                const gpuLabel =
                  endpoint.gpuLabel?.trim() ||
                  (health.engine === "psionic-cuda" ? "Psionic CUDA" : "Psionic Metal")
                const available = health.ok && !health.busy
                const unavailableReason = !health.ok
                  ? (health.reason ??
                      `Local Psionic server at ${cleanBase} is stopped or unreachable.`)
                  : health.busy
                    ? `Local Psionic server (${modelLabel}) is currently busy.`
                    : undefined
                candidates.push({
                  runtimeId: `local:inkling:${pickPreferredModel(models, preferredLocalRuntimeId)}`,
                  runtimeKind: "inkling",
                  modelLabel,
                  models,
                  baseUrl: cleanBase,
                  gpuLabel,
                  available,
                  desktopHostId: psionicHostId,
                  latencyMs: health.latencyMs,
                  ...(unavailableReason !== undefined ? { unavailableReason } : {})
                })
              }
            }
          }
        }
      }

      // 1. Check live desktop hosts from DesktopHostHub if wired
      if (deps.desktopHub !== undefined) {
        const listed = yield* deps.desktopHub
          .listHosts(accountId)
          .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
        for (const host of listed.hosts) {
          onlineByHostId.set(host.id, host.online)
          if (desktopHostId && host.id !== desktopHostId) continue
          const parsed = parseLocalModelCapabilityTags(host.capabilities, host.id)
          for (const disc of parsed) {
            const key = `${host.id}:${disc.runtimeKind}:${disc.baseUrl}`
            if (seenKeys.has(key)) continue
            seenKeys.add(key)
            const model = pickPreferredModel(disc.models, preferredLocalRuntimeId)
            candidates.push({
              runtimeId: `local:${disc.runtimeKind}:${model}`,
              runtimeKind: disc.runtimeKind,
              modelLabel: model,
              models: [...disc.models],
              baseUrl: disc.baseUrl,
              gpuLabel: disc.gpuLabel,
              available: host.online && disc.available && disc.models.length > 0,
              desktopHostId: host.id,
              latencyMs: disc.latencyMs
            })
          }
        }
      }

      // 2. Include explicitly recorded desktop local open-weight models
      const recordedMap = hostModelsByAccount.get(accountId)
      if (recordedMap !== undefined) {
        for (const entry of recordedMap.values()) {
          if (desktopHostId && entry.desktopHostId !== desktopHostId) continue
          const hubOnline = onlineByHostId.get(entry.desktopHostId)
          const effectiveHostOnline =
            hubOnline !== undefined ? hubOnline && entry.hostOnline : entry.hostOnline
          for (const disc of entry.runtimes) {
            const key = `${entry.desktopHostId}:${disc.runtimeKind}:${disc.baseUrl}`
            if (seenKeys.has(key)) continue
            seenKeys.add(key)
            const model = pickPreferredModel(disc.models, preferredLocalRuntimeId)
            candidates.push({
              runtimeId: `local:${disc.runtimeKind}:${model}`,
              runtimeKind: disc.runtimeKind,
              modelLabel: model,
              models: [...disc.models],
              baseUrl: disc.baseUrl,
              gpuLabel: disc.gpuLabel,
              available: effectiveHostOnline && disc.available && disc.models.length > 0,
              desktopHostId: entry.desktopHostId,
              latencyMs: disc.latencyMs
            })
          }
        }
      }

      // 3. Include registered local desktop OpenAI-compat / local runtimes from AgentRuntimeStore
      if (deps.runtimeStore !== undefined) {
        const stored = yield* deps.runtimeStore
          .listRuntimes(accountId, { includeProjectedNative: false })
          .pipe(Effect.orElseSucceed(() => []))
        for (const rt of stored) {
          if (rt.hostScope !== "desktop") continue
          if (desktopHostId && rt.desktopHostId && rt.desktopHostId !== desktopHostId) continue
          if (rt.transportConfig.kind !== "openai_compat" && rt.transportConfig.kind !== "acp_stdio") {
            continue
          }
          const key = `rt:${rt.runtimeId}`
          if (seenKeys.has(key)) continue
          seenKeys.add(key)
          const model =
            rt.transportConfig.kind === "openai_compat" && rt.transportConfig.model
              ? rt.transportConfig.model
              : rt.displayName
          const baseUrl =
            rt.transportConfig.kind === "openai_compat" ? rt.transportConfig.baseUrl : "stdio://local"
          const runtimeKind: LocalGpuRuntimeDiscovery["runtimeKind"] = /inkling/i.test(
            `${rt.displayName} ${model}`
          )
            ? "inkling"
            : /mlx/i.test(rt.displayName)
              ? "mlx"
              : /vllm/i.test(rt.displayName)
                ? "vllm"
                : /llama/i.test(rt.displayName)
                  ? "llama_cpp"
                  : "ollama"
          const hostOnline =
            rt.desktopHostId !== undefined ? (onlineByHostId.get(rt.desktopHostId) ?? true) : true
          candidates.push({
            runtimeId: rt.runtimeId,
            runtimeKind,
            modelLabel: model,
            models: [model],
            baseUrl,
            gpuLabel: "Desktop GPU",
            available: hostOnline && rt.status === "connected",
            desktopHostId: rt.desktopHostId ?? null,
            latencyMs: undefined
          })
        }
      }

      candidates.sort((a, b) => {
        if (a.available !== b.available) return a.available ? -1 : 1
        return RUNTIME_KIND_PRIORITY[a.runtimeKind] - RUNTIME_KIND_PRIORITY[b.runtimeKind]
      })

      return candidates
    })

  return HybridOffloadRouter.of({
    getPolicy: (accountId) => Effect.sync(() => getOrInitPolicy(accountId.trim())),

    updatePolicy: (accountId, patch) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const current = getOrInitPolicy(cleanAcct)
        const next = normalizeOffloadPolicy(current, patch)
        policiesByAccount.set(cleanAcct, next)
        return next
      }),

    recordDesktopLocalModels: (accountId, desktopHostId, discovered, opts) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const cleanHost = desktopHostId.trim()
        const nowMs = opts?.updatedAtMs ?? Date.now()
        let hostMap = hostModelsByAccount.get(cleanAcct)
        if (!hostMap) {
          hostMap = new Map()
          hostModelsByAccount.set(cleanAcct, hostMap)
        }
        const normalized: ReadonlyArray<LocalGpuRuntimeDiscovery> = discovered.map((item) => ({
          runtimeKind: item.runtimeKind,
          baseUrl: item.baseUrl.trim(),
          models: item.models.map((m) => m.trim()).filter((m) => m.length > 0),
          gpuLabel: item.gpuLabel.trim() || "Local GPU",
          available: item.available,
          desktopHostId: cleanHost,
          ...(item.latencyMs !== undefined ? { latencyMs: item.latencyMs } : {}),
          checkedAtMs: item.checkedAtMs ?? nowMs
        }))
        hostMap.set(cleanHost, {
          desktopHostId: cleanHost,
          hostOnline: opts?.hostOnline ?? true,
          runtimes: normalized,
          updatedAtMs: nowMs
        })
        return normalized
      }),

    setDesktopHostAvailability: (accountId, desktopHostId, online) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const cleanHost = desktopHostId.trim()
        const hostMap = hostModelsByAccount.get(cleanAcct)
        if (!hostMap) return
        const existing = hostMap.get(cleanHost)
        if (!existing) return
        hostMap.set(cleanHost, {
          ...existing,
          hostOnline: online,
          updatedAtMs: Date.now()
        })
      }),

    listDiscoveredLocalModels: (accountId, desktopHostId) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const candidates = yield* collectLocalCandidates(
          cleanAcct,
          desktopHostId?.trim() || undefined,
          getOrInitPolicy(cleanAcct).preferredLocalRuntimeId
        )
        return candidates.map((c) => ({
          runtimeKind: c.runtimeKind,
          baseUrl: c.baseUrl,
          models: [...c.models],
          gpuLabel: c.gpuLabel,
          available: c.available,
          ...(c.desktopHostId !== null ? { desktopHostId: c.desktopHostId } : {}),
          ...(c.latencyMs !== undefined ? { latencyMs: c.latencyMs } : {})
        }))
      }),

    registerPylonHealth: (endpoint, health) =>
      Effect.sync(() => {
        const clean = endpoint.trim()
        if (clean.length === 0) return
        pylonHealthByEndpoint.set(clean, {
          ...health,
          updatedAtMs: health.updatedAtMs ?? Date.now()
        })
      }),

    routeSubTask: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const nowMs = input.nowMs ?? Date.now()
        const estimatedTokens = Math.max(
          0,
          Math.round(Number.isFinite(input.estimatedTokens) ? input.estimatedTokens : 0)
        )
        const primaryModelLabel =
          input.primaryModelLabel?.trim() || input.primaryRuntimeId.trim() || "frontier"
        const policy = getOrInitPolicy(cleanAcct)

        // 1. Policy gate: disabled or task kind not enabled for offload
        if (!policy.enabled) {
          const decision: OffloadDecision = {
            taskKind: input.taskKind,
            routedTo: "frontier",
            targetRuntimeId: input.primaryRuntimeId,
            modelLabel: primaryModelLabel,
            reason: "System-One hybrid offloading is disabled; routed to primary frontier runtime.",
            fallbackUsed: false,
            estimatedTokens,
            estimatedSavedUsdMicros: 0,
            decidedAtMs: nowMs
          }
          recordDecision(cleanAcct, decision)
          return decision
        }

        if (!policy.offloadTaskKinds.includes(input.taskKind)) {
          const decision: OffloadDecision = {
            taskKind: input.taskKind,
            routedTo: "frontier",
            targetRuntimeId: input.primaryRuntimeId,
            modelLabel: primaryModelLabel,
            reason: `Task "${input.taskKind}" is excluded from offload policy; routed to primary frontier runtime.`,
            fallbackUsed: false,
            estimatedTokens,
            estimatedSavedUsdMicros: 0,
            decidedAtMs: nowMs
          }
          recordDecision(cleanAcct, decision)
          return decision
        }

        // 2. Attempt local open-weight / Desktop GPU offloading
        const candidates = yield* collectLocalCandidates(
          cleanAcct,
          input.desktopHostId?.trim() || undefined,
          policy.preferredLocalRuntimeId
        )

        const preferredId = policy.preferredLocalRuntimeId?.trim() || ""
        const orderedCandidates =
          preferredId.length > 0
            ? [
                ...candidates.filter((c) => matchesPreferredLocalId(c, preferredId)),
                ...candidates.filter((c) => !matchesPreferredLocalId(c, preferredId))
              ]
            : candidates

        let fallbackReason =
          "No healthy local open-weight or Desktop GPU runtime is currently online."

        for (const candidate of orderedCandidates) {
          if (!candidate.available) {
            fallbackReason =
              candidate.unavailableReason ??
              `Local open-weight runtime "${candidate.modelLabel}" (${candidate.runtimeKind}) is offline or unavailable.`
            continue
          }
          const observedLatency = input.latencyMsOverride ?? candidate.latencyMs
          if (observedLatency !== undefined && observedLatency > policy.maxLatencyMs) {
            fallbackReason = `Local open-weight runtime "${candidate.modelLabel}" latency (${observedLatency}ms) exceeded budget (${policy.maxLatencyMs}ms).`
            continue
          }
          const savedMicros = computeEstimatedSavedUsdMicros({
            estimatedTokens,
            frontierBaselineCostPer1kMicros: policy.frontierBaselineCostPer1kMicros,
            targetCostPer1kMicros: policy.localCostPer1kMicros
          })
          const decision: OffloadDecision = {
            taskKind: input.taskKind,
            routedTo: "local_open_weight",
            targetRuntimeId: candidate.runtimeId,
            modelLabel: candidate.modelLabel,
            reason: `Offloaded ${input.taskKind} to local ${candidate.runtimeKind} (${candidate.modelLabel} on ${candidate.gpuLabel}).`,
            fallbackUsed: false,
            estimatedTokens,
            estimatedSavedUsdMicros: savedMicros,
            desktopHostId: candidate.desktopHostId,
            baseUrl: candidate.baseUrl,
            decidedAtMs: nowMs
          }
          recordDecision(cleanAcct, decision)
          return decision
        }

        // 3. Attempt Pylon GPU endpoint if configured
        const pylonEndpoint = policy.preferredPylonEndpoint?.trim() || ""
        if (pylonEndpoint.length > 0) {
          if (!isSafePylonEndpoint(pylonEndpoint)) {
            fallbackReason = `Configured Pylon endpoint "${pylonEndpoint}" failed URL safety check.`
          } else {
            const pylonHealth = pylonHealthByEndpoint.get(pylonEndpoint)
            const healthy = pylonHealth ? pylonHealth.healthy : true
            const pylonLatency = input.latencyMsOverride ?? pylonHealth?.latencyMs
            if (!healthy) {
              fallbackReason = `Pylon GPU endpoint "${pylonEndpoint}" is currently unhealthy or unreachable.`
            } else if (pylonLatency !== undefined && pylonLatency > policy.maxLatencyMs) {
              fallbackReason = `Pylon GPU endpoint latency (${pylonLatency}ms) exceeded budget (${policy.maxLatencyMs}ms).`
            } else {
              const pylonCostPer1k =
                pylonHealth?.costPer1kMicros ??
                Math.min(
                  policy.frontierBaselineCostPer1kMicros,
                  Math.max(policy.localCostPer1kMicros, DEFAULT_PYLON_COST_PER_1K_MICROS)
                )
              const savedMicros = computeEstimatedSavedUsdMicros({
                estimatedTokens,
                frontierBaselineCostPer1kMicros: policy.frontierBaselineCostPer1kMicros,
                targetCostPer1kMicros: pylonCostPer1k
              })
              const modelLabel = pylonHealth?.modelLabel || "pylon-open-weight"
              const decision: OffloadDecision = {
                taskKind: input.taskKind,
                routedTo: "pylon_gpu",
                targetRuntimeId: `pylon:${pylonEndpoint}`,
                modelLabel,
                reason: `Offloaded ${input.taskKind} to Pylon GPU (${modelLabel}).`,
                fallbackUsed: false,
                estimatedTokens,
                estimatedSavedUsdMicros: savedMicros,
                baseUrl: pylonEndpoint,
                decidedAtMs: nowMs
              }
              recordDecision(cleanAcct, decision)
              return decision
            }
          }
        }

        // 4. Transparent fallback to primary frontier runtime
        const decision: OffloadDecision = {
          taskKind: input.taskKind,
          routedTo: "frontier",
          targetRuntimeId: input.primaryRuntimeId,
          modelLabel: primaryModelLabel,
          reason: `${fallbackReason} Transparently fell back to primary frontier runtime.`,
          fallbackUsed: true,
          estimatedTokens,
          estimatedSavedUsdMicros: 0,
          decidedAtMs: nowMs
        }
        recordDecision(cleanAcct, decision)
        return decision
      }),

    recordPairedHostTurnOffload: (accountId, input) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const policy = getOrInitPolicy(cleanAcct)
        const nowMs = input.nowMs ?? Date.now()
        const estimatedTokens = Math.max(0, Math.trunc(input.estimatedTokens))
        const savedMicros = computeEstimatedSavedUsdMicros({
          estimatedTokens,
          frontierBaselineCostPer1kMicros: policy.frontierBaselineCostPer1kMicros,
          targetCostPer1kMicros: policy.localCostPer1kMicros
        })
        const taskKind: SystemOneTaskKind = input.taskKind ?? "btw_question"
        const decision: OffloadDecision = {
          taskKind,
          routedTo: "local_open_weight",
          targetRuntimeId: `desktop:${input.desktopHostId}`,
          modelLabel: input.modelLabel.trim() || "psionic/pq4a-1224",
          reason: `Routed turn to paired host ${input.desktopHostId} (${input.modelLabel}).`,
          fallbackUsed: false,
          estimatedTokens,
          estimatedSavedUsdMicros: savedMicros,
          desktopHostId: input.desktopHostId,
          decidedAtMs: nowMs
        }
        recordDecision(cleanAcct, decision)
        return decision
      }),

    getOffloadSavingsSummary: (accountId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const ledger = ledgersByAccount.get(cleanAcct)
        if (!ledger) {
          return {
            accountId: cleanAcct,
            totalSubTasks: 0,
            offloadedCalls: 0,
            localOpenWeightCalls: 0,
            pylonGpuCalls: 0,
            frontierCalls: 0,
            frontierFallbackCalls: 0,
            totalTokensOffloaded: 0,
            totalEstimatedSavedUsdMicros: 0,
            offloadRatePct: 0,
            byTaskKind: [],
            updatedAtMs: Date.now()
          }
        }
        const byTaskKind: Array<OffloadSavingsTaskBreakdown> = []
        for (const kind of SYSTEM_ONE_TASK_KINDS) {
          const row = ledger.byTaskKind.get(kind)
          if (!row) continue
          byTaskKind.push({
            taskKind: kind,
            offloadedCalls: row.offloadedCalls,
            frontierFallbackCalls: row.frontierFallbackCalls,
            tokensOffloaded: row.tokensOffloaded,
            savedUsdMicros: row.savedUsdMicros
          })
        }
        const offloadRatePct =
          ledger.totalSubTasks > 0
            ? Math.round((ledger.offloadedCalls / ledger.totalSubTasks) * 1000) / 10
            : 0
        return {
          accountId: cleanAcct,
          totalSubTasks: ledger.totalSubTasks,
          offloadedCalls: ledger.offloadedCalls,
          localOpenWeightCalls: ledger.localOpenWeightCalls,
          pylonGpuCalls: ledger.pylonGpuCalls,
          frontierCalls: ledger.frontierCalls,
          frontierFallbackCalls: ledger.frontierFallbackCalls,
          totalTokensOffloaded: ledger.totalTokensOffloaded,
          totalEstimatedSavedUsdMicros: ledger.totalEstimatedSavedUsdMicros,
          offloadRatePct,
          byTaskKind,
          updatedAtMs: ledger.updatedAtMs
        }
      }),

    listRecentDecisions: (accountId, limit = 50) =>
      Effect.sync(() => {
        const ledger = ledgersByAccount.get(accountId.trim())
        if (!ledger) return []
        const safeLimit = Math.max(1, Math.min(MAX_RECENT_DECISIONS, Math.floor(limit)))
        return ledger.recentDecisions.slice(-safeLimit)
      }),

    recordShadowSidecarObservation: (accountId, obs) =>
      Effect.sync(() => {
        ensureSidecarCoordinator(accountId).recordObservation(obs)
      }),

    joinShadowSidecarOutcome: (accountId, sessionId, outcome) =>
      Effect.sync(() => ensureSidecarCoordinator(accountId).joinSessionOutcome(sessionId, outcome)),

    listShadowSidecarObservations: (accountId, sessionId) =>
      Effect.sync(() => ensureSidecarCoordinator(accountId).listObservations(sessionId)),

    evaluateSidecarQuarantinePromotion: (accountId, input) =>
      Effect.sync(() => ensureSidecarCoordinator(accountId).tryPromoteRoleToActive(input)),

    getSidecarRoleMode: (accountId, role) =>
      Effect.sync(() => ensureSidecarCoordinator(accountId).getRoleEffectiveMode(role)),

    getSidecarQuarantineState: (accountId, role) =>
      Effect.sync(() => ensureSidecarRouter(accountId).getQuarantineState(role)),

    probeLocalOlmicroSidecar: (accountId) =>
      Effect.promise(() => ensureSidecarRouter(accountId).probeLocalRunner())
  })
}

export class HybridOffloadRouter extends Context.Service<
  HybridOffloadRouter,
  HybridOffloadRouterApi
>()("openagents/HybridOffloadRouter") {
  static readonly make = makeHybridOffloadRouter

  static readonly layerMemory: Layer.Layer<HybridOffloadRouter> = Layer.sync(
    HybridOffloadRouter,
    () => makeHybridOffloadRouter()
  )

  static readonly layerLive: Layer.Layer<HybridOffloadRouter> = Layer.effect(
    HybridOffloadRouter,
    Effect.gen(function*() {
      const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      return makeHybridOffloadRouter({
        desktopHub: Option.getOrUndefined(desktopHubOpt),
        runtimeStore: Option.getOrUndefined(runtimeStoreOpt)
      })
    })
  )
}
