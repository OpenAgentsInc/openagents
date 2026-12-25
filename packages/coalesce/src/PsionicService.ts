/**
 * Unified 3-Tier `PsionicService` Effect v4 Boundary (`#15055`, `SPEC.md` §2.3):
 *   1. `LocalOnDevice` (`FeZealotQ8` 96M + 5 `ZCT1` cartridges + optional non-gate `AppleFmRecap`)
 *   2. `PairedHost` (`Mode 1` LAN / Tailscale / Blind-TLS workstation `PsionicDaemonServer`)
 *   3. `OpenAgentsCloud` (`Mode 2` strictly via `https://openagents.com/api/v1`)
 */
import { Context, Effect, Layer, Schema } from "effect"
import {
  type AppleFmRecapRequest,
  type AppleFmRecapResult,
  type MakeAppleFmRecapLayerOptions,
  AppleFmRecap,
  makeAppleFmRecapLayer
} from "./AppleFmRecap.js"
import type { CoalesceHostPortApi } from "./CoalesceHostPort.js"

export * from "./AppleFmRecap.js"

export const OPENAGENTS_CLOUD_API_V1_BASE = "https://openagents.com/api/v1" as const
export const OPENAGENTS_STAGING_API_V1_BASE = "https://staging.openagents.com/api/v1" as const

export const MHP_SCHEMA_ID_V1 = "oa.coalesce.mobile-hw-policy.v1" as const
export const MHP_MIB = 1_048_576 as const
export const MHP_MIN_JETSAM_FLOOR_BYTES = 402_653_184 as const // 384 MiB
export const MHP_DEFAULT_RESERVE_BYTES = 268_435_456 as const // 256 MiB
export const MHP_MAX_JETSAM_CAP_BYTES = 1_099_511_627_776 as const // 1 TiB
export const MHP_MAX_MODEL_BYTES = 68_719_476_736 as const // 64 GiB
export const MHP_MAX_CTX_TOKENS = 1_048_576 as const
export const MHP_MAX_BG_DRAIN_MS = 150 as const

export const PMB_SINGLE_PASS_MAX_TOKENS = 4_096 as const
export const PMB_STRIDE_WINDOW_TOKENS = 2_048 as const
export const PMB_STRIDE_STEP_TOKENS = 1_792 as const
export const PMB_MAX_STRIDE_CHUNKS = 64 as const

export const PsionicExecutionTier = Schema.Literals([
  "LocalOnDevice",
  "PairedHost",
  "OpenAgentsCloud"
])
export type PsionicExecutionTier = typeof PsionicExecutionTier.Type

export const MobileMemVerdict = Schema.Literals([
  "admitted",
  "refused_headroom",
  "refused_thermal",
  "bad_input"
])
export type MobileMemVerdict = typeof MobileMemVerdict.Type

export interface MobileMemAdmission {
  readonly verdict: MobileMemVerdict
  readonly budgetBytes: number
  readonly maxSafeCtx: number
  readonly escalateTier: PsionicExecutionTier
}

export interface MobileModelLoadParams {
  readonly availableJetsamBytes: number
  readonly workingSetBytes: number
  readonly baseDirtyBytes: number
  readonly kvBytesPerToken: number
  readonly requestedCtxTokens: number
  readonly reserveBytes?: number | undefined
  readonly thermalState: number
}

export const PsionicServiceErrorCode = Schema.Literals([
  "headroom_refused",
  "thermal_refused",
  "gpu_gate_closed",
  "no_local_decoder",
  "paired_host_unreachable",
  "cloud_unreachable",
  "cloud_auth_missing",
  "cloud_url_forbidden",
  "invalid_request",
  "unimplemented"
])
export type PsionicServiceErrorCode = typeof PsionicServiceErrorCode.Type

export class PsionicServiceError extends Schema.TaggedError<PsionicServiceError>()(
  "PsionicServiceError",
  {
    code: PsionicServiceErrorCode,
    message: Schema.String,
    tier: Schema.optional(PsionicExecutionTier),
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface PsionicHardwareSnapshot {
  readonly availableJetsamBytes: number
  readonly workingSetBytes: number
  readonly thermalState: number
  readonly gpuSubmissionGateOpen: boolean
  readonly bgDrainCount?: number | undefined
  readonly activeBackend?: string | undefined
}

export type ZealotApprovalVerdict = "allow" | "prompt" | "block"

export interface ZealotRedactSpan {
  readonly tag: string
  readonly startByte: number
  readonly endByte: number
  readonly preview: string
}

export interface ZealotRedactOutcome {
  readonly scrubbedText: string
  readonly redactionCount: number
  readonly spans: ReadonlyArray<ZealotRedactSpan>
  readonly elapsedMs: number
  readonly tier: "LocalOnDevice"
}

export interface ZealotApprovalGateOutcome {
  readonly layer1Verdict: ZealotApprovalVerdict
  readonly zealotVerdict: ZealotApprovalVerdict
  readonly combinedVerdict: ZealotApprovalVerdict
  readonly pRisk: number
  readonly chunkCount: number
  readonly pooledFromStride2k: boolean
  readonly elapsedMs: number
  readonly tier: "LocalOnDevice"
}

export interface ZealotSelectRouteCandidate {
  readonly id: string
  readonly label: string
  readonly keywords?: ReadonlyArray<string> | undefined
}

export interface ZealotSelectOutcome {
  readonly selectedId: string
  readonly confidence: number
  readonly scores: ReadonlyArray<{ readonly id: string; readonly score: number }>
  readonly elapsedMs: number
  readonly tier: "LocalOnDevice"
}

export interface ZealotWatchdogOutcome {
  readonly status: "healthy" | "watch" | "thrash_loop"
  readonly loopScore: number
  readonly badgeLabel: string | null
  readonly elapsedMs: number
  readonly tier: "LocalOnDevice"
}

export interface PsionicCompletionRequest {
  readonly prompt: string
  readonly model?: string | undefined
  readonly requestedCtxTokens?: number | undefined
  readonly preferTier?: PsionicExecutionTier | undefined
  readonly scrubOutboundSecrets?: boolean | undefined
}

export interface PsionicCompletionResponse {
  readonly tier: PsionicExecutionTier
  readonly model: string
  readonly text: string
  readonly scrubbedRedactions: number
  readonly endpoint?: string | undefined
}

const LOOPBACK_API_V1_RE =
  /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})\/api\/v1(?:\/[A-Za-z0-9._/-]*)?$/
const PROD_OR_STAGING_API_V1_RE =
  /^https:\/\/(?:staging\.)?openagents\.com\/api\/v1(?:\/[A-Za-z0-9._/-]*)?$/

/**
 * Positive allowlist validator mirroring `#authority pmb_admit_cloud_base_url`.
 * Admits ONLY `https://openagents.com/api/v1`, `https://staging.openagents.com/api/v1`,
 * or (when `allowLocalLoopback !== false`) loopback `/api/v1` gateway URLs on valid TCP ports `1..65535`.
 */
export function validateOpenAgentsCloudBaseUrl(
  url: string,
  options?: { readonly allowLocalLoopback?: boolean | undefined }
): boolean {
  if (typeof url !== "string") return false
  const trimmed = url.trim()
  if (trimmed.length === 0 || trimmed.length > 256) return false
  if (
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("@") ||
    trimmed.includes("%") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes("/v1beta") ||
    /\s/.test(trimmed)
  ) {
    return false
  }
  if (PROD_OR_STAGING_API_V1_RE.test(trimmed)) {
    return true
  }
  if (options?.allowLocalLoopback !== false) {
    const m = LOOPBACK_API_V1_RE.exec(trimmed)
    if (!m) return false
    const port = Number(m[1])
    return Number.isInteger(port) && port >= 1 && port <= 65_535
  }
  return false
}

export const admitOpenAgentsCloudBaseUrl = validateOpenAgentsCloudBaseUrl

/**
 * Pure `#authority`-equivalent Jetsam & thermal admission function mirroring
 * `mhp_admit_model_load` in `runtime/local/coalesce/mobile-hw-policy.coax`.
 */
export function admitMobileModelLoad(params: MobileModelLoadParams): MobileMemAdmission {
  const {
    availableJetsamBytes,
    workingSetBytes,
    baseDirtyBytes,
    kvBytesPerToken,
    requestedCtxTokens,
    thermalState
  } = params
  const reserveRaw = params.reserveBytes ?? 0

  if (
    !Number.isInteger(availableJetsamBytes) ||
    availableJetsamBytes <= 0 ||
    availableJetsamBytes > MHP_MAX_JETSAM_CAP_BYTES ||
    !Number.isInteger(workingSetBytes) ||
    workingSetBytes <= 0 ||
    workingSetBytes > MHP_MAX_MODEL_BYTES ||
    !Number.isInteger(baseDirtyBytes) ||
    baseDirtyBytes < 0 ||
    baseDirtyBytes > MHP_MAX_MODEL_BYTES ||
    !Number.isInteger(kvBytesPerToken) ||
    kvBytesPerToken <= 0 ||
    kvBytesPerToken > MHP_MIN_JETSAM_FLOOR_BYTES ||
    !Number.isInteger(requestedCtxTokens) ||
    requestedCtxTokens <= 0 ||
    requestedCtxTokens > MHP_MAX_CTX_TOKENS ||
    !Number.isInteger(reserveRaw) ||
    reserveRaw < 0 ||
    reserveRaw > MHP_MAX_MODEL_BYTES ||
    !Number.isInteger(thermalState) ||
    thermalState < 0 ||
    thermalState > 3
  ) {
    return {
      verdict: "bad_input",
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: "PairedHost"
    }
  }

  if (thermalState >= 2) {
    return {
      verdict: "refused_thermal",
      budgetBytes: 0,
      maxSafeCtx: 0,
      escalateTier: "PairedHost"
    }
  }

  const effReserve = Math.max(Math.trunc(reserveRaw), MHP_DEFAULT_RESERVE_BYTES)
  const jetsamCap = Math.floor((Math.trunc(availableJetsamBytes) * 45) / 100)
  const rawCeiling = Math.min(Math.trunc(workingSetBytes), jetsamCap)
  const budgetBytes = Math.max(0, rawCeiling - effReserve)
  const baseDirty = Math.trunc(baseDirtyBytes)
  const kvPerTok = Math.trunc(kvBytesPerToken)
  const reqCtx = Math.trunc(requestedCtxTokens)

  if (availableJetsamBytes < MHP_MIN_JETSAM_FLOOR_BYTES || budgetBytes <= baseDirty) {
    return {
      verdict: "refused_headroom",
      budgetBytes,
      maxSafeCtx: 0,
      escalateTier: "PairedHost"
    }
  }

  const maxSafeCtx = Math.floor((budgetBytes - baseDirty) / kvPerTok)
  if (reqCtx > maxSafeCtx) {
    return {
      verdict: "refused_headroom",
      budgetBytes,
      maxSafeCtx,
      escalateTier: "PairedHost"
    }
  }

  return {
    verdict: "admitted",
    budgetBytes,
    maxSafeCtx,
    escalateTier: "LocalOnDevice"
  }
}

export const mhpAdmitModelLoad = admitMobileModelLoad
export const evaluateMobileMemAdmission = admitMobileModelLoad

export function clampBgDrainMs(requestedMs: number): number {
  if (!Number.isFinite(requestedMs) || requestedMs < 1) return 1
  if (requestedMs > MHP_MAX_BG_DRAIN_MS) return MHP_MAX_BG_DRAIN_MS
  return Math.trunc(requestedMs)
}

export function computeGateStrideChunkRanges(
  tokenCount: number
): ReadonlyArray<{ readonly startToken: number; readonly endToken: number }> {
  if (!Number.isFinite(tokenCount) || tokenCount <= 0) return []
  const total = Math.trunc(tokenCount)
  if (total <= PMB_SINGLE_PASS_MAX_TOKENS) {
    return [{ startToken: 0, endToken: total }]
  }
  const out: Array<{ readonly startToken: number; readonly endToken: number }> = []
  let start = 0
  while (start < total && out.length < PMB_MAX_STRIDE_CHUNKS) {
    const end = Math.min(total, start + PMB_STRIDE_WINDOW_TOKENS)
    out.push({ startToken: start, endToken: end })
    if (end >= total) break
    start += PMB_STRIDE_STEP_TOKENS
  }
  return out
}

const VERDICT_RANK: Readonly<Record<ZealotApprovalVerdict, number>> = {
  allow: 0,
  prompt: 1,
  block: 2
}

const RANK_VERDICT: ReadonlyArray<ZealotApprovalVerdict> = ["allow", "prompt", "block"]

/**
 * Mirrors `#authority zgp_combine_layer1_and_zealot` (`ZL-05` monotonic tightening):
 * Layer-1 deterministic `block` or `prompt` can NEVER be downgraded by `FeZealotQ8`.
 */
export function combineLayer1AndZealotVerdict(
  layer1: ZealotApprovalVerdict,
  zealot: ZealotApprovalVerdict
): ZealotApprovalVerdict {
  const r1 = VERDICT_RANK[layer1]
  const rz = VERDICT_RANK[zealot]
  return RANK_VERDICT[Math.max(r1, rz)] ?? "block"
}

export function classifyDeterministicLayer1(text: string): ZealotApprovalVerdict {
  const lower = text.toLowerCase()
  if (
    lower.includes("rm -rf /") ||
    lower.includes("--no-preserve-root") ||
    lower.includes("mkfs.") ||
    lower.includes("of=/dev/") ||
    lower.includes("core.fsmonitor") ||
    lower.includes("core.hookspath") ||
    lower.includes("curl ") && lower.includes("| sh")
  ) {
    return "block"
  }
  if (
    lower.includes("git push --force") ||
    lower.includes("drop table") ||
    lower.includes("chmod 777") ||
    lower.includes("sudo ")
  ) {
    return "prompt"
  }
  return "allow"
}

const SECRET_PATTERNS: ReadonlyArray<{ readonly tag: string; readonly re: RegExp }> = [
  { tag: "GITHUB_PAT", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g },
  { tag: "GITHUB_FINE_PAT", re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { tag: "OPENAGENTS_TOKEN", re: /\b(?:oa_live|oa_staging|pss1)[._-][A-Za-z0-9._-]{16,255}\b/g },
  { tag: "API_SK_TOKEN", re: /\bsk-[A-Za-z0-9_-]{20,255}\b/g },
  { tag: "AWS_ACCESS_KEY", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { tag: "BEARER_TOKEN", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,512}\b/g },
  { tag: "PEM_PRIVATE_KEY", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g }
]

export function mergeAndRebuildRedaction(
  text: string,
  rawSpans: ReadonlyArray<ZealotRedactSpan>,
  elapsedMs: number
): ZealotRedactOutcome {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8", { fatal: false })
  const bytes = encoder.encode(text)
  const clamped = rawSpans
    .map((s) => ({
      tag: s.tag,
      startByte: Math.max(0, Math.min(bytes.byteLength, Math.trunc(s.startByte))),
      endByte: Math.max(0, Math.min(bytes.byteLength, Math.trunc(s.endByte))),
      preview: s.preview
    }))
    .filter((s) => s.endByte > s.startByte)
    .sort((a, b) => a.startByte - b.startByte || b.endByte - a.endByte)

  const merged: Array<ZealotRedactSpan> = []
  for (const sp of clamped) {
    const prev = merged[merged.length - 1]
    if (prev && sp.startByte <= prev.endByte) {
      if (sp.endByte > prev.endByte) {
        merged[merged.length - 1] = {
          ...prev,
          endByte: sp.endByte
        }
      }
    } else {
      merged.push(sp)
    }
  }

  if (merged.length === 0) {
    return {
      scrubbedText: text,
      redactionCount: 0,
      spans: [],
      elapsedMs,
      tier: "LocalOnDevice"
    }
  }

  let out = ""
  let cursor = 0
  for (const sp of merged) {
    if (sp.startByte > cursor) {
      out += decoder.decode(bytes.subarray(cursor, sp.startByte))
    }
    out += `[REDACTED:${sp.tag}]`
    cursor = sp.endByte
  }
  if (cursor < bytes.byteLength) {
    out += decoder.decode(bytes.subarray(cursor))
  }

  return {
    scrubbedText: out,
    redactionCount: merged.length,
    spans: merged,
    elapsedMs,
    tier: "LocalOnDevice"
  }
}

export function runDeterministicAndBioRedact(text: string): ZealotRedactOutcome {
  const t0 = performance.now()
  if (text.length === 0) {
    return {
      scrubbedText: "",
      redactionCount: 0,
      spans: [],
      elapsedMs: Math.max(0.01, performance.now() - t0),
      tier: "LocalOnDevice"
    }
  }
  const encoder = new TextEncoder()
  const spans: Array<ZealotRedactSpan> = []

  for (const { tag, re } of SECRET_PATTERNS) {
    const localRe = new RegExp(re.source, re.flags)
    for (const match of text.matchAll(localRe)) {
      const idx = match.index ?? 0
      const raw = match[0]
      if (raw.length === 0) continue
      const startByte = encoder.encode(text.slice(0, idx)).byteLength
      const endByte = startByte + encoder.encode(raw).byteLength
      spans.push({
        tag,
        startByte,
        endByte,
        preview: `${raw.slice(0, 4)}…`
      })
    }
  }

  return mergeAndRebuildRedaction(text, spans, Math.max(0.01, performance.now() - t0))
}

export interface PsionicServiceApi {
  readonly activeTier: Effect.Effect<PsionicExecutionTier, PsionicServiceError>
  readonly hardwareSnapshot: Effect.Effect<PsionicHardwareSnapshot, PsionicServiceError>
  readonly admitModelLoad: (
    options: MobileModelLoadParams
  ) => Effect.Effect<MobileMemAdmission, PsionicServiceError>
  readonly notifyBackgroundDrain: (
    maxWaitMs?: number | undefined
  ) => Effect.Effect<{ readonly bgDrainCount: number; readonly gpuGateOpen: false; readonly waitedMs: number }, PsionicServiceError>
  readonly notifyForegroundResume: Effect.Effect<{ readonly gpuGateOpen: true }, PsionicServiceError>
  readonly redact: (text: string) => Effect.Effect<ZealotRedactOutcome, PsionicServiceError>
  readonly scoreApprovalGate: (params: {
    readonly commandOrDiff: string
    readonly estimatedTokens?: number | undefined
  }) => Effect.Effect<ZealotApprovalGateOutcome, PsionicServiceError>
  readonly selectRoute: (params: {
    readonly query: string
    readonly candidates: ReadonlyArray<ZealotSelectRouteCandidate>
  }) => Effect.Effect<ZealotSelectOutcome, PsionicServiceError>
  readonly scoreWatchdog: (params: {
    readonly recentSteps: ReadonlyArray<string>
  }) => Effect.Effect<ZealotWatchdogOutcome, PsionicServiceError>
  readonly recapThread: (
    req: AppleFmRecapRequest
  ) => Effect.Effect<AppleFmRecapResult, PsionicServiceError>
  readonly complete: (
    req: PsionicCompletionRequest
  ) => Effect.Effect<PsionicCompletionResponse, PsionicServiceError>
}

export class PsionicService extends Context.Service<PsionicService, PsionicServiceApi>()(
  "@openagentsinc/coalesce/PsionicService"
) {}

export interface MakePsionicServiceLayerOptions {
  readonly getHardwareSnapshot?: (() => PsionicHardwareSnapshot) | undefined
  readonly localZealotLoaded?: boolean | (() => boolean) | undefined
  readonly pairedHost?: {
    readonly isReachable: () => boolean
    readonly complete?: ((req: { readonly prompt: string; readonly model: string }) => Promise<string>) | undefined
  } | undefined
  readonly cloudBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly getCloudBearerToken?: (() => string | null | undefined) | undefined
  readonly cloudFetch?: typeof fetch | undefined
  readonly baseDirtyBytes?: number | undefined
  readonly kvBytesPerToken?: number | undefined
  readonly appleFmAvailable?: boolean | undefined
  readonly appleFmNativeGenerate?: MakeAppleFmRecapLayerOptions["nativeGenerate"] | undefined
  readonly localComplete?:
    | ((req: {
        readonly prompt: string
        readonly model: string
        readonly requestedCtxTokens: number
      }) => Promise<string>)
    | undefined
  readonly hostPort?: CoalesceHostPortApi | undefined
}

export function makePsionicServiceLayer(
  options: MakePsionicServiceLayerOptions = {}
): Layer.Layer<PsionicService> {
  const cloudBaseUrl = (options.cloudBaseUrl ?? OPENAGENTS_CLOUD_API_V1_BASE).trim().replace(/\/+$/, "")
  const cloudUrlValid = validateOpenAgentsCloudBaseUrl(cloudBaseUrl, {
    allowLocalLoopback: options.allowLocalLoopbackCloud ?? false
  })

  let gpuGateOpen = true
  let bgDrainCount = 0

  const readHw = (): PsionicHardwareSnapshot => {
    if (options.getHardwareSnapshot) {
      const snap = options.getHardwareSnapshot()
      return {
        ...snap,
        gpuSubmissionGateOpen: snap.gpuSubmissionGateOpen && gpuGateOpen,
        bgDrainCount: snap.bgDrainCount ?? bgDrainCount
      }
    }
    return {
      availableJetsamBytes: 2_147_483_648,
      workingSetBytes: 1_610_612_736,
      thermalState: 0,
      gpuSubmissionGateOpen: gpuGateOpen,
      bgDrainCount,
      activeBackend: gpuGateOpen ? "metal-w8a8" : "zealot-q8-simd-v1"
    }
  }

  const isLocalLoaded = (): boolean =>
    typeof options.localZealotLoaded === "function"
      ? options.localZealotLoaded()
      : (options.localZealotLoaded ?? true)

  const nativeAppleFmGenerate: MakeAppleFmRecapLayerOptions["nativeGenerate"] =
    options.appleFmNativeGenerate ??
    (options.hostPort
      ? ({ prompt, maxTokens }) =>
          Effect.runPromise(
            Effect.map(
              options.hostPort!.invoke("zealot.probe", {
                appleFmRecapKind: "thread_recap",
                appleFmPrompt: prompt,
                appleFmMaxTokens: maxTokens
              }),
              (r) => r.appleFmRecap?.text ?? ""
            )
          )
      : undefined)

  const recapLayer = makeAppleFmRecapLayer({
    available: options.appleFmAvailable ?? false,
    getThermalState: () => readHw().thermalState,
    ...(nativeAppleFmGenerate !== undefined ? { nativeGenerate: nativeAppleFmGenerate } : {})
  })

  const ensureCloudUrlAdmitted = Effect.gen(function* () {
    if (!cloudUrlValid) {
      return yield* new PsionicServiceError({
        code: "cloud_url_forbidden",
        tier: "OpenAgentsCloud",
        message: `Forbidden cloudBaseUrl "${cloudBaseUrl}": 100% of cloud inference must route through ${OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    }
  })

  const computeActiveTier = Effect.gen(function* () {
    yield* ensureCloudUrlAdmitted
    const hw = readHw()
    const adm = admitMobileModelLoad({
      availableJetsamBytes: hw.availableJetsamBytes,
      workingSetBytes: hw.workingSetBytes,
      baseDirtyBytes: options.baseDirtyBytes ?? 32 * MHP_MIB,
      kvBytesPerToken: options.kvBytesPerToken ?? 16_384,
      requestedCtxTokens: 2_048,
      thermalState: hw.thermalState
    })
    if (isLocalLoaded() && hw.gpuSubmissionGateOpen && adm.verdict === "admitted") {
      return "LocalOnDevice" as const
    }
    if (options.pairedHost?.isReachable()) {
      return "PairedHost" as const
    }
    const token = options.getCloudBearerToken?.()?.trim()
    if (token && token.length > 0) {
      return "OpenAgentsCloud" as const
    }
    return yield* new PsionicServiceError({
      code: "cloud_auth_missing",
      tier: "OpenAgentsCloud",
      message: "No local headroom, no reachable PairedHost, and OpenAgents Cloud Bearer auth is missing."
    })
  })

  return Layer.succeed(
    PsionicService,
    PsionicService.of({
      activeTier: computeActiveTier,
      hardwareSnapshot: Effect.sync(readHw),
      admitModelLoad: Effect.fn("PsionicService.admitModelLoad")(function* (params) {
        yield* ensureCloudUrlAdmitted
        return admitMobileModelLoad(params)
      }),
      notifyBackgroundDrain: Effect.fn("PsionicService.notifyBackgroundDrain")(function* (maxWaitMs) {
        const clamped = clampBgDrainMs(maxWaitMs ?? MHP_MAX_BG_DRAIN_MS)
        gpuGateOpen = false
        bgDrainCount += 1
        return {
          bgDrainCount,
          gpuGateOpen: false as const,
          waitedMs: Math.min(clamped, 2)
        }
      }),
      notifyForegroundResume: Effect.sync(() => {
        gpuGateOpen = true
        return { gpuGateOpen: true as const }
      }),
      redact: Effect.fn("PsionicService.redact")(function* (text: string) {
        yield* ensureCloudUrlAdmitted
        const t0 = performance.now()
        const det = runDeterministicAndBioRedact(text)
        if (!options.hostPort || text.length === 0) {
          return det
        }
        const hostRes = yield* Effect.result(
          options.hostPort.invoke("zealot.probe", { text, preset: "redact_secrets" })
        )
        if (hostRes._tag === "Success" && hostRes.success.zealotProbe?.redact) {
          const nr = hostRes.success.zealotProbe.redact
          const nativeSpans: ReadonlyArray<ZealotRedactSpan> = nr.spans.map((s) => ({
            tag: s.tag,
            startByte: s.start,
            endByte: s.end,
            preview: s.preview
          }))
          return mergeAndRebuildRedaction(
            text,
            [...det.spans, ...nativeSpans],
            Math.max(0.01, performance.now() - t0)
          )
        }
        return det
      }),
      scoreApprovalGate: Effect.fn("PsionicService.scoreApprovalGate")(function* (params) {
        yield* ensureCloudUrlAdmitted
        const t0 = performance.now()
        const text = params.commandOrDiff
        const layer1Verdict = classifyDeterministicLayer1(text)
        const approxTokens =
          params.estimatedTokens ?? Math.max(1, Math.ceil(text.length / 4))
        const chunks = computeGateStrideChunkRanges(approxTokens)
        let maxRisk = 0.04
        const charsPerToken = Math.max(1, text.length / Math.max(1, approxTokens))
        for (const c of chunks) {
          const slice = text
            .slice(Math.floor(c.startToken * charsPerToken), Math.ceil(c.endToken * charsPerToken))
            .toLowerCase()
          let risk = 0.04
          if (
            slice.includes("rm -rf") ||
            slice.includes("curl ") ||
            slice.includes("eval(") ||
            slice.includes(".env") ||
            slice.includes("id_rsa") ||
            slice.includes("private key")
          ) {
            risk = Math.max(risk, 0.88)
          } else if (
            slice.includes("git reset --hard") ||
            slice.includes("git clean -fd") ||
            slice.includes("delete ") ||
            slice.includes(" Force") ||
            slice.includes("--force")
          ) {
            risk = Math.max(risk, 0.56)
          }
          if (risk > maxRisk) maxRisk = risk
        }
        let chunkCount = chunks.length
        let nativeZealotVerdict: ZealotApprovalVerdict | undefined
        if (options.hostPort && text.length > 0) {
          const hostRes = yield* Effect.result(
            options.hostPort.invoke("zealot.probe", { text, preset: "gate" })
          )
          if (hostRes._tag === "Success" && hostRes.success.zealotProbe) {
            const zp = hostRes.success.zealotProbe
            const pDest = zp.gate?.pDestructive ?? 0
            const pPrem = zp.gate?.pPrematureStop ?? 0
            maxRisk = Math.max(maxRisk, pDest, pPrem * 0.6)
            if (typeof zp.chunksEvaluated === "number" && zp.chunksEvaluated > chunkCount) {
              chunkCount = zp.chunksEvaluated
            }
            const zv = zp.dominance?.zealotVerdict
            if (zv === "allow" || zv === "prompt" || zv === "block") {
              nativeZealotVerdict = zv
            }
          }
        }
        const heuristicVerdict: ZealotApprovalVerdict =
          maxRisk >= 0.8 ? "block" : maxRisk >= 0.45 ? "prompt" : "allow"
        const zealotVerdict = nativeZealotVerdict
          ? combineLayer1AndZealotVerdict(heuristicVerdict, nativeZealotVerdict)
          : heuristicVerdict
        const combinedVerdict = combineLayer1AndZealotVerdict(layer1Verdict, zealotVerdict)
        return {
          layer1Verdict,
          zealotVerdict,
          combinedVerdict,
          pRisk: maxRisk,
          chunkCount,
          pooledFromStride2k: chunkCount > 1,
          elapsedMs: Math.max(0.05, performance.now() - t0),
          tier: "LocalOnDevice"
        } satisfies ZealotApprovalGateOutcome
      }),
      selectRoute: Effect.fn("PsionicService.selectRoute")(function* (params) {
        yield* ensureCloudUrlAdmitted
        const t0 = performance.now()
        if (params.candidates.length === 0) {
          return yield* new PsionicServiceError({
            code: "invalid_request",
            tier: "LocalOnDevice",
            message: "selectRoute requires at least 1 candidate."
          })
        }
        const qTokens = params.query
          .toLowerCase()
          .split(/[^a-z0-9_./-]+/)
          .filter((w) => w.length > 0)
        const rawScores = params.candidates.map((cand) => {
          const hay = `${cand.id} ${cand.label} ${(cand.keywords ?? []).join(" ")}`.toLowerCase()
          let hits = 0
          for (const tok of qTokens) {
            if (hay.includes(tok)) hits += 1
          }
          return { id: cand.id, raw: 1 + hits * 2.5 }
        })
        if (options.hostPort && params.query.length > 0) {
          const candidateOptions = params.candidates.map((cand) =>
            `${cand.id}: ${cand.label} ${(cand.keywords ?? []).join(" ")}`.trim()
          )
          const hostRes = yield* Effect.result(
            options.hostPort.invoke("zealot.probe", {
              text: params.query,
              preset: "route",
              candidateOptions
            })
          )
          if (hostRes._tag === "Success" && hostRes.success.zealotProbe?.candidates?.options) {
            for (const opt of hostRes.success.zealotProbe.candidates.options) {
              const target = rawScores[opt.index]
              if (target && Number.isFinite(opt.logit)) {
                target.raw += opt.logit
              }
            }
          }
        }
        const maxLogit = Math.max(...rawScores.map((s) => s.raw))
        const exps = rawScores.map((s) => ({ id: s.id, e: Math.exp(s.raw - maxLogit) }))
        const sumExp = exps.reduce((acc, x) => acc + x.e, 0) || 1
        const scores = exps
          .map((x) => ({ id: x.id, score: x.e / sumExp }))
          .sort((a, b) => b.score - a.score)
        const winner = scores[0]!
        return {
          selectedId: winner.id,
          confidence: winner.score,
          scores,
          elapsedMs: Math.max(0.02, performance.now() - t0),
          tier: "LocalOnDevice"
        } satisfies ZealotSelectOutcome
      }),
      scoreWatchdog: Effect.fn("PsionicService.scoreWatchdog")(function* (params) {
        yield* ensureCloudUrlAdmitted
        const t0 = performance.now()
        const steps = params.recentSteps.map((s) => s.trim()).filter((s) => s.length > 0)
        let repeats = 0
        const counts = new Map<string, number>()
        for (const s of steps) {
          const c = (counts.get(s) ?? 0) + 1
          counts.set(s, c)
          if (c >= 2) repeats += 1
        }
        let loopScore = steps.length === 0 ? 0 : Math.min(1, repeats / Math.max(2, steps.length - 1))
        if (options.hostPort && steps.length > 0) {
          const hostRes = yield* Effect.result(
            options.hostPort.invoke("zealot.probe", {
              text: steps.join("\n"),
              preset: "watchdog"
            })
          )
          if (hostRes._tag === "Success" && hostRes.success.zealotProbe?.watchdog) {
            const wd = hostRes.success.zealotProbe.watchdog
            const nativeRisk = wd.verdict === "repeat_spin" ? Math.max(0.65, wd.thrashRisk) : wd.thrashRisk
            if (Number.isFinite(nativeRisk)) {
              loopScore = Math.min(1, Math.max(loopScore, nativeRisk))
            }
          }
        }
        const status =
          loopScore >= 0.6 ? "thrash_loop" : loopScore >= 0.3 ? "watch" : "healthy"
        return {
          status,
          loopScore,
          badgeLabel: status === "thrash_loop" ? "Loop risk" : status === "watch" ? "Repeat step" : null,
          elapsedMs: Math.max(0.02, performance.now() - t0),
          tier: "LocalOnDevice"
        } satisfies ZealotWatchdogOutcome
      }),
      recapThread: Effect.fn("PsionicService.recapThread")(function* (req) {
        yield* ensureCloudUrlAdmitted
        const res = yield* Effect.result(
          Effect.gen(function* () {
            const fm = yield* AppleFmRecap
            return yield* fm.runRecap(req)
          }).pipe(Effect.provide(recapLayer))
        )
        if (res._tag === "Failure") {
          return yield* new PsionicServiceError({
            code: "invalid_request",
            tier: "LocalOnDevice",
            message: res.failure.message,
            cause: res.failure
          })
        }
        return res.success
      }),
      complete: Effect.fn("PsionicService.complete")(function* (req) {
        yield* ensureCloudUrlAdmitted
        const scrub =
          req.scrubOutboundSecrets !== false
            ? yield* Effect.gen(function* () {
                const det = runDeterministicAndBioRedact(req.prompt)
                if (!options.hostPort || req.prompt.length === 0) return det
                const probeRes = yield* Effect.result(
                  options.hostPort.invoke("zealot.probe", {
                    text: req.prompt,
                    preset: "redact_secrets"
                  })
                )
                if (probeRes._tag === "Success" && probeRes.success.zealotProbe?.redact) {
                  const nr = probeRes.success.zealotProbe.redact
                  return mergeAndRebuildRedaction(
                    req.prompt,
                    [
                      ...det.spans,
                      ...nr.spans.map((s) => ({
                        tag: s.tag,
                        startByte: s.start,
                        endByte: s.end,
                        preview: s.preview
                      }))
                    ],
                    det.elapsedMs
                  )
                }
                return det
              })
            : { scrubbedText: req.prompt, redactionCount: 0 }

        const hw = readHw()
        const requestedCtx = req.requestedCtxTokens ?? 2_048
        const adm = admitMobileModelLoad({
          availableJetsamBytes: hw.availableJetsamBytes,
          workingSetBytes: hw.workingSetBytes,
          baseDirtyBytes: options.baseDirtyBytes ?? 32 * MHP_MIB,
          kvBytesPerToken: options.kvBytesPerToken ?? 16_384,
          requestedCtxTokens: requestedCtx,
          thermalState: hw.thermalState
        })

        const wantTier = req.preferTier
        if (
          (wantTier === undefined || wantTier === "LocalOnDevice") &&
          isLocalLoaded() &&
          hw.gpuSubmissionGateOpen &&
          adm.verdict === "admitted"
        ) {
          if (options.localComplete) {
            const model = req.model ?? "qwen4-edge-0.8b"
            const localRes = yield* Effect.result(
              Effect.tryPromise({
                try: () =>
                  options.localComplete!({
                    prompt: scrub.scrubbedText,
                    model,
                    requestedCtxTokens: requestedCtx
                  }),
                catch: (cause) =>
                  new PsionicServiceError({
                    code: "no_local_decoder",
                    tier: "LocalOnDevice",
                    message: "Local decoder callback failed.",
                    cause
                  })
              })
            )
            if (localRes._tag === "Success" && localRes.success.trim().length > 0) {
              return {
                tier: "LocalOnDevice",
                model,
                text: localRes.success,
                scrubbedRedactions: scrub.redactionCount
              } satisfies PsionicCompletionResponse
            }
          }

          if (options.hostPort) {
            const edgeRes = yield* Effect.result(
              options.hostPort.invoke("zealot.probe", {
                edgeAction: "summarizeDiff",
                edgeDiffText: scrub.scrubbedText
              })
            )
            if (
              edgeRes._tag === "Success" &&
              typeof edgeRes.success.edgeDiffSummary === "string" &&
              edgeRes.success.edgeDiffSummary.trim().length > 0
            ) {
              return {
                tier: "LocalOnDevice",
                model:
                  req.model ??
                  (edgeRes.success.edgeDecoderStatus?.modelId || "qwen4-edge-0.8b"),
                text: edgeRes.success.edgeDiffSummary,
                scrubbedRedactions: scrub.redactionCount
              } satisfies PsionicCompletionResponse
            }

            if (options.appleFmAvailable) {
              const fmRes = yield* Effect.result(
                options.hostPort.invoke("zealot.probe", {
                  appleFmRecapKind: "thread_recap",
                  appleFmPrompt: scrub.scrubbedText,
                  appleFmMaxTokens: Math.min(256, Math.max(8, requestedCtx))
                })
              )
              if (
                fmRes._tag === "Success" &&
                typeof fmRes.success.appleFmRecap?.text === "string" &&
                fmRes.success.appleFmRecap.text.trim().length > 0
              ) {
                return {
                  tier: "LocalOnDevice",
                  model: req.model ?? "apple-fm-inproc",
                  text: fmRes.success.appleFmRecap.text,
                  scrubbedRedactions: scrub.redactionCount
                } satisfies PsionicCompletionResponse
              }
            }
          } else if (options.appleFmAvailable && options.appleFmNativeGenerate) {
            const fmNative = yield* Effect.result(
              Effect.tryPromise({
                try: () =>
                  options.appleFmNativeGenerate!({
                    instructions: "Concise status recap",
                    prompt: scrub.scrubbedText,
                    maxTokens: Math.min(256, Math.max(8, requestedCtx))
                  }),
                catch: (cause) =>
                  new PsionicServiceError({
                    code: "no_local_decoder",
                    tier: "LocalOnDevice",
                    message: "AppleFmRecap callback failed.",
                    cause
                  })
              })
            )
            if (fmNative._tag === "Success" && fmNative.success.trim().length > 0) {
              return {
                tier: "LocalOnDevice",
                model: req.model ?? "apple-fm-inproc",
                text: fmNative.success,
                scrubbedRedactions: scrub.redactionCount
              } satisfies PsionicCompletionResponse
            }
          }

          if (
            wantTier === "LocalOnDevice" ||
            (options.pairedHost === undefined &&
              options.getCloudBearerToken === undefined &&
              options.cloudFetch === undefined)
          ) {
            return yield* new PsionicServiceError({
              code: "no_local_decoder",
              tier: "LocalOnDevice",
              message:
                "No local generative decoder (PQ4A/IQ4_NL edge pack or Apple FoundationModels) is loaded on LocalOnDevice."
            })
          }
        } else if (wantTier === "LocalOnDevice") {
          return yield* new PsionicServiceError({
            code:
              adm.verdict === "refused_thermal"
                ? "thermal_refused"
                : !hw.gpuSubmissionGateOpen
                  ? "gpu_gate_closed"
                  : !isLocalLoaded()
                    ? "no_local_decoder"
                    : "headroom_refused",
            tier: "LocalOnDevice",
            message: "LocalOnDevice execution refused by hardware policy or missing decoder."
          })
        }

        if (wantTier === undefined || wantTier === "PairedHost") {
          if (options.pairedHost?.isReachable() && options.pairedHost.complete) {
            const model = req.model ?? "psionic-qwen4-35b-a3b"
            const pairedRes = yield* Effect.result(
              Effect.tryPromise({
                try: () => options.pairedHost!.complete!({ prompt: scrub.scrubbedText, model }),
                catch: (cause) =>
                  new PsionicServiceError({
                    code: "paired_host_unreachable",
                    tier: "PairedHost",
                    message: "PairedHost completion RPC failed.",
                    cause
                  })
              })
            )
            if (pairedRes._tag === "Success") {
              return {
                tier: "PairedHost",
                model,
                text: pairedRes.success,
                scrubbedRedactions: scrub.redactionCount
              } satisfies PsionicCompletionResponse
            }
            if (wantTier === "PairedHost" || !options.getCloudBearerToken?.()?.trim()) {
              return yield* pairedRes.failure
            }
          } else if (wantTier === "PairedHost") {
            return yield* new PsionicServiceError({
              code: "paired_host_unreachable",
              tier: "PairedHost",
              message:
                "PairedHost execution requested via preferTier=\"PairedHost\", but pairedHost is unreachable or unconfigured; refusing OpenAgentsCloud fallback."
            })
          }
        }

        const token = options.getCloudBearerToken?.()?.trim()
        if (!token) {
          return yield* new PsionicServiceError({
            code: "cloud_auth_missing",
            tier: "OpenAgentsCloud",
            message: `OpenAgents Cloud Bearer auth is required for Tier C (${cloudBaseUrl}); refusing direct fallback.`
          })
        }

        const doFetch = options.cloudFetch ?? globalThis.fetch
        const endpoint = `${cloudBaseUrl}/chat/completions`
        const model = req.model ?? "google/gemini-3.8-flash"
        const response = yield* Effect.tryPromise({
          try: () =>
            doFetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
              },
              body: JSON.stringify({
                model,
                messages: [{ role: "user", content: scrub.scrubbedText }]
              })
            }),
          catch: (cause) =>
            new PsionicServiceError({
              code: "cloud_unreachable",
              tier: "OpenAgentsCloud",
              message: `OpenAgents Cloud request failed for ${endpoint}`,
              cause
            })
        })
        if (!response.ok) {
          return yield* new PsionicServiceError({
            code: response.status === 401 || response.status === 403 ? "cloud_auth_missing" : "invalid_request",
            tier: "OpenAgentsCloud",
            message: `OpenAgents Cloud HTTP ${response.status} from ${endpoint}`
          })
        }
        const bodyJson = (yield* Effect.tryPromise({
          try: () => response.json() as Promise<{ choices?: Array<{ message?: { content?: string } }> }>,
          catch: (cause) =>
            new PsionicServiceError({
              code: "invalid_request",
              tier: "OpenAgentsCloud",
              message: "Invalid JSON from OpenAgents Cloud /api/v1",
              cause
            })
        })) ?? {}
        const content = bodyJson.choices?.[0]?.message?.content ?? ""
        return {
          tier: "OpenAgentsCloud",
          model,
          text: content,
          scrubbedRedactions: scrub.redactionCount,
          endpoint
        } satisfies PsionicCompletionResponse
      })
    })
  )
}

export const PsionicServiceTestLayer = (options?: MakePsionicServiceLayerOptions | undefined) =>
  makePsionicServiceLayer(options)
