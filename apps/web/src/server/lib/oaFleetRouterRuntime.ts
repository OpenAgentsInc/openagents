/**
 * Runtime state, health polling, lease tracking, and error-message formatting helpers
 * for `OaFleetRouter` (`apps/web/src/server/lib/oaFleetRouter.ts`).
 */
import type { FleetBackendRuntimeState } from "./oaFleetRouterPolicy.ts"
import {
  parsePsionicHealthPayload,
  type FleetBackendConfig,
  type FleetModelFamily,
  type InflightTurnLease,
  type ParsedBackendHealthSnapshot
} from "./inferenceUpstreamDispatch.ts"

export const makeFreshFleetBackendState = (maxSlots: number): FleetBackendRuntimeState => ({
  healthy: true,
  unhealthySinceMs: null,
  consecutiveFailures: 0,
  reportedActiveSlots: 0,
  reportedMaxSlots: Math.max(1, maxSlots),
  reportedQueueDepth: 0,
  reportedP95TtftMs: 0,
  wakingFromBackfill: false,
  asiaServeReady: true,
  warmLoras: new Set<string>(),
  inflightPrefillTokens: 0,
  inflightDecodeSlots: 0,
  lastHealthCheckMs: 0
})

export const registerBackendWarmLora = (
  backends: ReadonlyArray<FleetBackendConfig>,
  states: ReadonlyMap<string, FleetBackendRuntimeState>,
  adapterSha256: string,
  modelFamily?: string | undefined
): ReadonlyArray<string> => {
  const cleanSha = adapterSha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(cleanSha) || cleanSha === "0".repeat(64)) {
    return []
  }
  const famLower = modelFamily?.toLowerCase()
  const wantDeepSeek =
    famLower !== undefined && (famLower.includes("deepseek") || famLower.includes("dq4a"))
  const wantGlimmer =
    famLower !== undefined && (famLower.includes("glimmer") || famLower.includes("pg15"))
  const updatedBackendIds: Array<string> = []
  for (const b of backends) {
    const st = states.get(b.id)
    if (!st) continue
    const supportsLora = (st.supportsDynamicLora ?? b.supportsDynamicLora) !== false
    if (!supportsLora) continue
    const backendFamily = (st.modelFamily ?? b.modelFamily ?? "").toLowerCase()
    const familyMatches =
      modelFamily === undefined ||
      backendFamily.length === 0 ||
      (wantDeepSeek
        ? backendFamily.includes("deepseek") || backendFamily.includes("dq4a")
        : wantGlimmer
          ? backendFamily.includes("glimmer") || backendFamily.includes("pg15")
          : backendFamily.includes("qwen4") || backendFamily.includes("pq4a"))
    if (!familyMatches) continue
    st.warmLoras.add(cleanSha)
    updatedBackendIds.push(b.id)
  }
  return updatedBackendIds
}

export const applyFleetBackendHealthSnapshot = (
  st: FleetBackendRuntimeState,
  cfg: FleetBackendConfig,
  snapshot: ParsedBackendHealthSnapshot,
  checkedAtMs: number
): void => {
  st.lastHealthCheckMs = checkedAtMs
  if (snapshot.healthy) {
    st.healthy = true
    st.unhealthySinceMs = null
    st.consecutiveFailures = 0
  } else {
    st.consecutiveFailures += 1
    if (st.consecutiveFailures >= 2 || cfg.tier === "tee_gpu") {
      st.healthy = false
      if (st.unhealthySinceMs === null) st.unhealthySinceMs = st.lastHealthCheckMs
    }
  }
  if (snapshot.activeSlots !== undefined) st.reportedActiveSlots = snapshot.activeSlots
  if (snapshot.maxSlots !== undefined) st.reportedMaxSlots = snapshot.maxSlots
  if (snapshot.queueDepth !== undefined) st.reportedQueueDepth = snapshot.queueDepth
  if (snapshot.p95TtftMs !== undefined) st.reportedP95TtftMs = snapshot.p95TtftMs
  if (snapshot.wakingFromBackfill !== undefined) st.wakingFromBackfill = snapshot.wakingFromBackfill
  if (snapshot.asiaServeReady !== undefined) st.asiaServeReady = snapshot.asiaServeReady
  if (snapshot.warmLoras !== undefined) st.warmLoras = new Set(snapshot.warmLoras)
  if (snapshot.modelFamily !== undefined) st.modelFamily = snapshot.modelFamily
  if (snapshot.supportsCompletions !== undefined) {
    st.supportsCompletions = snapshot.supportsCompletions
  }
  if (snapshot.supportsVision !== undefined) st.supportsVision = snapshot.supportsVision
  if (snapshot.supportsDynamicLora !== undefined) {
    st.supportsDynamicLora = snapshot.supportsDynamicLora
  }
}

export const createFleetInflightTurnLease = (
  backendId: string,
  st: FleetBackendRuntimeState | undefined,
  estimatedPromptTokens: number,
  onRelease: (ok: boolean, status: number) => void
): InflightTurnLease => {
  const safePromptTok = Math.max(0, Math.trunc(estimatedPromptTokens))
  if (st) st.inflightPrefillTokens += safePromptTok
  let transitionedToDecode = false
  let released = false
  return {
    backendId,
    markFirstToken: () => {
      if (released || transitionedToDecode || !st) return
      transitionedToDecode = true
      st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
      st.inflightDecodeSlots += 1
    },
    release: (outcome) => {
      if (released) return
      released = true
      if (st) {
        if (!transitionedToDecode) {
          st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
        } else {
          st.inflightDecodeSlots = Math.max(0, st.inflightDecodeSlots - 1)
        }
      }
      onRelease(outcome.ok, outcome.status)
    }
  }
}

export const recordFleetBackendTurnOutcome = (
  st: FleetBackendRuntimeState,
  ok: boolean,
  status: number,
  nowMs: () => number
): boolean => {
  if (ok && status >= 200 && status < 500 && status !== 429) {
    st.healthy = true
    st.unhealthySinceMs = null
    st.consecutiveFailures = 0
    return false
  }
  if (!ok || status === 502 || status === 503 || status === 504 || status === 0) {
    st.consecutiveFailures += 1
    if (st.consecutiveFailures >= 2 || status === 0 || status === 502) {
      st.healthy = false
      if (st.unhealthySinceMs === null) st.unhealthySinceMs = nowMs()
    }
    return true
  }
  return false
}

export const pollFleetBackendsHealthOnce = async (
  backends: ReadonlyArray<FleetBackendConfig>,
  fetchImpl: typeof fetch,
  onSnapshot: (backendId: string, snapshot: ParsedBackendHealthSnapshot) => void
): Promise<void> => {
  await Promise.all(
    backends.map(async (b) => {
      const headers: Record<string, string> =
        b.token.length > 0 ? { authorization: `Bearer ${b.token}` } : {}
      try {
        const res = await fetchImpl(b.healthUrl, { method: "GET", headers })
        const body = await res.text()
        onSnapshot(b.id, parsePsionicHealthPayload(res.status, body))
      } catch {
        onSnapshot(b.id, { healthy: false })
      }
    })
  )
}

export const formatStrictTierFailureMessage = (
  modelFamily: FleetModelFamily | undefined,
  hasNonQualifyingPeers: boolean
): string => {
  const familyLabel =
    modelFamily === "inkling2_mini_base"
      ? "Inkling 2 Mini Base"
      : modelFamily === "inkling2_mini"
        ? "Inkling 2 Mini"
        : modelFamily === "deepseek_v41_maya"
          ? "Confidential Psionic DeepSeek V4.1 Maya-S"
          : modelFamily === "deepseek_v41_uncensored"
            ? "Psionic DeepSeek V4.1 Flash Uncensored"
            : modelFamily === "deepseek_v41"
              ? "Psionic DeepSeek V4.1 Flash"
              : modelFamily === "muse_glimmer"
                ? "Confidential Muse Glimmer 1.5"
                : modelFamily && modelFamily !== "qwen4"
                  ? `Psionic "${modelFamily}"`
                  : "Confidential Cloud Psionic Qwen 4 Abliterated"
  if (hasNonQualifyingPeers) {
    return modelFamily === "deepseek_v41" || modelFamily === "deepseek_v41_uncensored"
      ? `${familyLabel} runs on Plane 2 Cloud TPU (non-TEE) and cannot satisfy --zdr or @tier:tee.`
      : `${familyLabel} or AtLevel=4 TEE Pylon is required.`
  }
  if (modelFamily === "inkling2_mini_base") {
    return `${familyLabel} backend is not configured (set PSIONIC_INKLING_BASE_URL or OA_INKLING_BASE_URL to a running psionic-inkling-serve --base-model endpoint).`
  }
  if (modelFamily === "inkling2_mini") {
    return `${familyLabel} backend is not configured (set PSIONIC_INKLING_URL / OA_INKLING_URL or PSIONIC_INKLING_MINI_URL / OA_INKLING_MINI_URL to a running psionic-inkling-serve endpoint).`
  }
  if (modelFamily === "deepseek_v41_maya") {
    return `${familyLabel} backend is not configured (set OA_CONFIDENTIAL_DEEPSEEK_MAYA_URL or OA_CONFIDENTIAL_DEEPSEEK_MAYA_URLS to a running Confidential GPU psionic-deepseek-serve --confidential-maya --zdr endpoint).`
  }
  if (modelFamily === "deepseek_v41_uncensored") {
    return `${familyLabel} confidential backend is not configured (set OA_CONFIDENTIAL_DEEPSEEK_UNCENSORED_URL(S) or use Plane 2 Cloud TPU without --zdr / @tier:tee).`
  }
  if (modelFamily === "deepseek_v41") {
    return `${familyLabel} confidential backend is not configured (set OA_CONFIDENTIAL_DEEPSEEK_URL or OA_CONFIDENTIAL_DEEPSEEK_URLS to a running PP=4 Confidential GPU psionic-deepseek-serve --zdr endpoint).`
  }
  if (modelFamily === "muse_glimmer") {
    return `${familyLabel} backend is not configured (set OA_CONFIDENTIAL_GLIMMER_URL or OA_CONFIDENTIAL_GLIMMER_URLS to a running Confidential GPU psionic-glimmer-serve --zdr endpoint).`
  }
  return `${familyLabel} or AtLevel=4 TEE Pylon is required.`
}

export const formatOpenPlaneMissingBackendMessage = (
  modelFamily: FleetModelFamily | undefined
): string =>
  modelFamily === "deepseek_v41_maya"
    ? "Confidential Psionic DeepSeek V4.1 Maya-S backend is not configured (set OA_CONFIDENTIAL_DEEPSEEK_MAYA_URL or OA_CONFIDENTIAL_DEEPSEEK_MAYA_URLS)."
    : modelFamily === "deepseek_v41_uncensored"
      ? "Psionic DeepSeek V4.1 Flash Uncensored backend is not configured (set OA_TPU_DEEPSEEK_UNCENSORED_URL(S) or OA_CONFIDENTIAL_DEEPSEEK_UNCENSORED_URL(S))."
      : modelFamily === "deepseek_v41"
        ? "Psionic DeepSeek V4.1 Flash backend is not configured (set OA_CONFIDENTIAL_DEEPSEEK_URL(S) or OA_TPU_DEEPSEEK_URL(S))."
        : modelFamily === "muse_glimmer"
          ? "Confidential Muse Glimmer 1.5 backend is not configured (set OA_CONFIDENTIAL_GLIMMER_URL or OA_CONFIDENTIAL_GLIMMER_URLS)."
          : modelFamily && modelFamily !== "qwen4"
            ? `No Psionic fleet upstreams are configured for model family "${modelFamily}".`
            : "Psionic fleet upstreams are not configured on this control plane."
