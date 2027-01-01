/**
 * Typed Psionic `/server_info`, `/props`, `/health`, and `/health_generate` probes + caches.
 */
import { execFileSync } from "node:child_process"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  clearLocalPsionicCapabilityCachesForTests,
  setCachedLocalPsionicServerCapabilities
} from "@openagentsinc/agent/psionic-engine/providers/localPsionicWireHelpers.ts"
import type { Q4c1WorkspaceProfile } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  resolveWorkspaceQ4c1Profile,
  selectWorkspaceQ4c1Cartridge,
  type InstalledQ4c1CartridgeOnDisk
} from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import {
  extractPsionicCompletionTelemetry,
  type PsionicDroppedRouteMassTelemetry
} from "../../runtime/qwen4WireNormalizer.ts"
import { extractPsionicSidecarConfinement } from "../sidecarConfinement.ts"
import { isCloudFeatureEnabled } from "../../features.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import {
  formatHeavyMetalLockBusyError,
  inspectHeavyMetalLockBusy
} from "./processHygieneAndStop.ts"
import {
  PsionicHealthGenerateJson,
  PsionicServerInfoJson,
  type PsionicHealthGenerateResult,
  type PsionicHealthGenerateState,
  type PsionicProbedServerInfo,
  type PsionicServerInfo,
  type PsionicServerProps
} from "./schemasAndCatalog.ts"

const MAX_PROBE_CACHE_ENTRIES = 64
const serverInfoCache = new Map<string, PsionicProbedServerInfo>()
const healthGenerateCache = new Map<string, PsionicHealthGenerateResult>()
const binaryServerInfoCache = new Map<string, PsionicServerInfo>()

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function getBinaryServerInfoCached(binKey: string): PsionicServerInfo | undefined {
  return binaryServerInfoCache.get(binKey)
}

export function setBinaryServerInfoCached(binKey: string, info: PsionicServerInfo): void {
  setBoundedMapEntry(binaryServerInfoCache, binKey, info, MAX_PROBE_CACHE_ENTRIES)
}

export function resolvePsionicServerRootUrl(baseUrlOrPort: string | number): string {
  if (typeof baseUrlOrPort === "number") {
    return `http://127.0.0.1:${baseUrlOrPort}`
  }
  const clean = baseUrlOrPort.trim().replace(/\/+$/, "")
  return clean.replace(/\/v1$/i, "")
}

export function normalizePsionicProbeCacheKey(baseUrlOrPort: string | number): string {
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  try {
    const parsed = new URL(root)
    const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "")
    const host =
      rawHost === "localhost" || rawHost === "::1" || rawHost === "[::1]" ? "127.0.0.1" : rawHost
    const port = parsed.port ? `:${parsed.port}` : ""
    const pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase()
    return `${parsed.protocol.toLowerCase()}//${host}${port}${pathname}`
  } catch {
    return root.toLowerCase()
  }
}

export function getCachedPsionicServerInfo(
  baseUrlOrPort: string | number
): PsionicProbedServerInfo | undefined {
  return serverInfoCache.get(normalizePsionicProbeCacheKey(baseUrlOrPort))
}

export function setCachedPsionicServerInfo(
  baseUrlOrPort: string | number,
  probed: PsionicProbedServerInfo
): void {
  const key = normalizePsionicProbeCacheKey(baseUrlOrPort)
  setBoundedMapEntry(serverInfoCache, key, probed, MAX_PROBE_CACHE_ENTRIES)
  const caps = probed.info.capabilities
  const wireVersions = probed.info.psionic_wire_versions
  if (
    caps?.strict_tools !== undefined ||
    caps?.structural_tag !== undefined ||
    wireVersions !== undefined
  ) {
    setCachedLocalPsionicServerCapabilities(key, {
      ...(caps?.strict_tools !== undefined ? { strictTools: caps.strict_tools } : {}),
      ...(caps?.structural_tag !== undefined ? { structuralTag: caps.structural_tag } : {}),
      ...(wireVersions !== undefined ? { psionicWireVersions: wireVersions } : {})
    })
  }
}

export function getCachedPsionicHealthGenerate(
  baseUrlOrPort: string | number
): PsionicHealthGenerateResult | undefined {
  return healthGenerateCache.get(normalizePsionicProbeCacheKey(baseUrlOrPort))
}

export function clearPsionicServerProbeCachesForTests(): void {
  serverInfoCache.clear()
  healthGenerateCache.clear()
  binaryServerInfoCache.clear()
  clearLocalPsionicCapabilityCachesForTests()
}

export function decodePsionicServerInfoText(text: string): PsionicServerInfo | undefined {
  const decoded = Schema.decodeUnknownOption(PsionicServerInfoJson)(text)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function extractContextWindowTokensFromProps(info: PsionicServerInfo): number | undefined {
  const rawCtx =
    info.max_ctx ??
    info.capacities?.max_ctx ??
    info.maxCtx ??
    info.max_ctx_tokens ??
    info.n_ctx ??
    info.max_seq ??
    info.context_length ??
    info.max_context_length ??
    info.default_generation_settings?.max_ctx ??
    info.default_generation_settings?.n_ctx
  return rawCtx !== undefined && Number.isFinite(rawCtx) && rawCtx >= 2_048
    ? Math.floor(rawCtx)
    : undefined
}

function extractMaxSlotsFromProps(info: PsionicServerInfo): number | undefined {
  const rawSlots = info.max_slots ?? info.capacities?.max_slots ?? info.total_slots ?? info.maxSlots
  return rawSlots !== undefined && Number.isFinite(rawSlots) && rawSlots >= 1
    ? Math.floor(rawSlots)
    : undefined
}

function buildServerPropsFromInfo(
  primary: PsionicServerInfo | undefined,
  fallbackHealth: PsionicServerInfo | undefined,
  contextWindowTokens: number | undefined,
  maxSlots: number | undefined
): PsionicServerProps | undefined {
  const merged = primary ?? fallbackHealth
  if (!merged) return undefined
  const dflashReady = (primary?.dflash_ready ?? fallbackHealth?.dflash_ready) === true
  const draftK = primary?.draft_k ?? fallbackHealth?.draft_k
  const inFlightRequests = primary?.in_flight_requests ?? fallbackHealth?.in_flight_requests
  const draining = primary?.draining ?? fallbackHealth?.draining
  const gpuResidentBytes = primary?.gpu_resident_bytes ?? fallbackHealth?.gpu_resident_bytes
  const hostAnonBytes = primary?.host_anon_bytes ?? fallbackHealth?.host_anon_bytes
  const peakFootprintBytes = primary?.peak_footprint_bytes ?? fallbackHealth?.peak_footprint_bytes
  const kernelCacheHit = primary?.kernel_cache_hit ?? fallbackHealth?.kernel_cache_hit
  const compileMs = primary?.compile_ms ?? fallbackHealth?.compile_ms
  const rawTimeoutFallbacks =
    primary?.kernel_cache_timeout_fallbacks ?? fallbackHealth?.kernel_cache_timeout_fallbacks
  const kernelCacheTimeoutFallbacks =
    typeof rawTimeoutFallbacks === "number" &&
    Number.isFinite(rawTimeoutFallbacks) &&
    rawTimeoutFallbacks >= 0
      ? Math.trunc(rawTimeoutFallbacks)
      : undefined
  const sandbox =
    extractPsionicSidecarConfinement(primary) ?? extractPsionicSidecarConfinement(fallbackHealth)
  const psionicWireVersions =
    primary?.psionic_wire_versions ?? fallbackHealth?.psionic_wire_versions
  const service = primary?.service ?? fallbackHealth?.service ?? undefined
  return {
    ...(service ? { service } : {}),
    modelId:
      primary?.model_id ??
      primary?.model ??
      fallbackHealth?.model_id ??
      fallbackHealth?.model ??
      undefined,
    activeLoraId: primary?.active_lora_id ?? fallbackHealth?.active_lora_id ?? undefined,
    activeLoraPath: primary?.active_lora_path ?? fallbackHealth?.active_lora_path ?? undefined,
    ...(primary?.active_cartridge_id || fallbackHealth?.active_cartridge_id
      ? {
          activeCartridgeId:
            primary?.active_cartridge_id ?? fallbackHealth?.active_cartridge_id ?? undefined
        }
      : {}),
    ...(primary?.active_cartridge_path || fallbackHealth?.active_cartridge_path
      ? {
          activeCartridgePath:
            primary?.active_cartridge_path ?? fallbackHealth?.active_cartridge_path ?? undefined
        }
      : {}),
    ...(primary?.active_cartridge_profile || fallbackHealth?.active_cartridge_profile
      ? {
          activeCartridgeProfile:
            primary?.active_cartridge_profile ??
            fallbackHealth?.active_cartridge_profile ??
            undefined
        }
      : {}),
    ...(primary?.cartridge_only !== undefined || fallbackHealth?.cartridge_only !== undefined
      ? { cartridgeOnly: Boolean(primary?.cartridge_only ?? fallbackHealth?.cartridge_only) }
      : {}),
    ...(primary?.cartridge_pad_ratio !== undefined ||
    fallbackHealth?.cartridge_pad_ratio !== undefined
      ? {
          cartridgePadRatio: primary?.cartridge_pad_ratio ?? fallbackHealth?.cartridge_pad_ratio
        }
      : {}),
    ...(primary?.cartridge_shard_bytes !== undefined ||
    fallbackHealth?.cartridge_shard_bytes !== undefined
      ? {
          cartridgeShardBytes:
            primary?.cartridge_shard_bytes ?? fallbackHealth?.cartridge_shard_bytes
        }
      : {}),
    ...(primary?.cartridge_last_mount_ms !== undefined ||
    fallbackHealth?.cartridge_last_mount_ms !== undefined
      ? {
          cartridgeLastMountMs:
            primary?.cartridge_last_mount_ms ?? fallbackHealth?.cartridge_last_mount_ms
        }
      : {}),
    dflashReady,
    draftK,
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    ...(maxSlots !== undefined ? { maxSlots } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {}),
    ...(kernelCacheTimeoutFallbacks !== undefined ? { kernelCacheTimeoutFallbacks } : {}),
    ...(sandbox !== undefined ? { sandbox } : {}),
    ...(psionicWireVersions !== undefined ? { psionicWireVersions } : {})
  }
}

export interface ProbePsionicServerInfoOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly apiKey?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly enforceLocalOnly?: boolean | undefined
}

function guardPsionicProbeUrl(
  rawUrl: string,
  context: string,
  enforceLocalOnly: boolean
): "allowed" | "unsupported" {
  assertLocalPsionicEndpointUrl(rawUrl, {
    context,
    enforceLocalOnly
  })
  if (isForbiddenCloudEndpointUrl(rawUrl)) {
    if (enforceLocalOnly) {
      throw new CloudEndpointBlockedError(rawUrl, "forbidden-cloud-host")
    }
    return "unsupported"
  }
  return "allowed"
}

export function makeUnsupportedPsionicHealthGenerateResult(
  guidance = "Psionic /health_generate probe is only supported on Psionic sidecar and self-hosted endpoints."
): PsionicHealthGenerateResult {
  return {
    ok: false,
    state: "unsupported",
    timedOut: false,
    supported: false,
    elapsedMs: 0,
    guidance,
    checkedAtMs: Date.now()
  }
}

export interface LocalPsionicContentionProbeResult {
  readonly reachable: boolean
  readonly contested: boolean
  readonly reason?: string | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly queuedRequests?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly engineBusy?: boolean | undefined
  readonly draining?: boolean | undefined
}

export function isLocalPsionicHealthBodyContested(
  body: unknown
): {
  readonly contested: boolean
  readonly reason?: string | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly queuedRequests?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly engineBusy?: boolean | undefined
  readonly draining?: boolean | undefined
} {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { contested: false }
  }
  const rec = body as Record<string, unknown>
  const draining = rec["draining"] === true
  const engineBusy = rec["engine_busy"] === true || rec["busy"] === true
  const svMuHeld = rec["sv_mu_held"] === true
  const maxSlotsRaw =
    typeof rec["max_slots"] === "number" && Number.isFinite(rec["max_slots"]) && rec["max_slots"] > 0
      ? Math.floor(rec["max_slots"])
      : 1
  const activeSlots =
    typeof rec["active_slots"] === "number" && Number.isFinite(rec["active_slots"])
      ? Math.max(0, Math.floor(rec["active_slots"]))
      : undefined
  const queuedRequests =
    typeof rec["queued_requests"] === "number" && Number.isFinite(rec["queued_requests"])
      ? Math.max(0, Math.floor(rec["queued_requests"]))
      : undefined
  const inFlightRequests =
    typeof rec["in_flight_requests"] === "number" && Number.isFinite(rec["in_flight_requests"])
      ? Math.max(0, Math.floor(rec["in_flight_requests"]))
      : undefined

  let reason: string | undefined
  if (draining) {
    reason = "local PQ4A server is draining"
  } else if (engineBusy) {
    reason = "local PQ4A engine is busy with another request"
  } else if (svMuHeld) {
    reason = "local PQ4A server mutex is busy"
  } else if (queuedRequests !== undefined && queuedRequests > 0) {
    reason = `local PQ4A has ${queuedRequests} queued request${queuedRequests === 1 ? "" : "s"}`
  } else if (activeSlots !== undefined && activeSlots >= maxSlotsRaw) {
    reason = `local PQ4A slots saturated (${activeSlots}/${maxSlotsRaw})`
  } else if (inFlightRequests !== undefined && inFlightRequests >= maxSlotsRaw) {
    reason = `local PQ4A in-flight slots saturated (${inFlightRequests}/${maxSlotsRaw})`
  }

  return {
    contested: reason !== undefined,
    ...(reason !== undefined ? { reason } : {}),
    ...(activeSlots !== undefined ? { activeSlots } : {}),
    maxSlots: maxSlotsRaw,
    ...(queuedRequests !== undefined ? { queuedRequests } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    engineBusy,
    draining
  }
}

export async function probeLocalPsionicPq4aContention(
  baseUrlOrPort: string | number,
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly checkHeavyLock?: boolean | undefined
  } = {}
): Promise<LocalPsionicContentionProbeResult> {
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 350
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const res = await fetchImpl(`${root}/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal
    })
    if (res.status === 503 || res.status === 429) {
      await res.body?.cancel().catch(() => {})
      return {
        reachable: true,
        contested: true,
        reason: `local PQ4A returned HTTP ${res.status}`
      }
    }
    if (res.ok) {
      const body = await res.json().catch(() => null)
      const parsed = isLocalPsionicHealthBodyContested(body)
      return {
        reachable: true,
        ...parsed
      }
    }
    await res.body?.cancel().catch(() => {})
  } catch {
    // unreachable — fall through to optional heavy Metal lock inspection
  } finally {
    clearTimeout(timer)
  }

  if (options.checkHeavyLock !== false && process.platform === "darwin") {
    try {
      const lockDiag = await inspectHeavyMetalLockBusy("heavy Metal lock busy")
      if (lockDiag && lockDiag.holder !== undefined) {
        let holderAlive = false
        try {
          process.kill(lockDiag.holder.pid, 0)
          holderAlive = true
        } catch (err) {
          holderAlive = (err as NodeJS.ErrnoException)?.code === "EPERM"
        }
        if (holderAlive) {
          const formatted = await formatHeavyMetalLockBusyError("heavy Metal lock busy")
          return {
            reachable: false,
            contested: true,
            reason: formatted?.split("\n")[0]?.trim() || "Local Metal GPU busy"
          }
        }
      }
    } catch {
      // ignore lock inspection error
    }
  }

  return { reachable: false, contested: false }
}

/**
 * Typed Psionic server discovery (`#14825` / `psionic#1272`).
 * Queries `GET /server_info` first, falling back to `GET /props` -> `GET /health`
 * for pre-`#1272` sidecars, enforcing `assertLocalPsionicEndpointUrl` on every probe.
 */
export async function probePsionicServerInfo(
  baseUrlOrPort: string | number,
  options: ProbePsionicServerInfoOptions = {}
): Promise<PsionicProbedServerInfo | undefined> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) return undefined
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic server_info probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 700
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (root.length === 0) return undefined
  if (guardPsionicProbeUrl(root, "Psionic server_info probe", enforceLocalOnly) === "unsupported") {
    return undefined
  }

  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v)
    }
  }
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }

  const fetchDecoded = async (url: string): Promise<PsionicServerInfo | undefined> => {
    if (
      guardPsionicProbeUrl(url, "Psionic server_info probe", enforceLocalOnly) === "unsupported"
    ) {
      return undefined
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal
      })
      if (!res.ok) return undefined
      const text = await res.text()
      return decodePsionicServerInfoText(text)
    } catch (err) {
      if (err instanceof CloudEndpointBlockedError) throw err
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  const serverInfoData = await fetchDecoded(`${root}/server_info`)
  if (serverInfoData) {
    const contextWindowTokens = extractContextWindowTokensFromProps(serverInfoData)
    const maxSlots = extractMaxSlotsFromProps(serverInfoData)
    const props = buildServerPropsFromInfo(serverInfoData, undefined, contextWindowTokens, maxSlots)
    if (props) {
      const result: PsionicProbedServerInfo = {
        source: "server_info",
        info: serverInfoData,
        props,
        probedAtMs: Date.now()
      }
      setCachedPsionicServerInfo(root, result)
      return result
    }
  }

  const propsData = await fetchDecoded(`${root}/props`)
  let contextWindowTokens = propsData ? extractContextWindowTokensFromProps(propsData) : undefined
  let maxSlots = propsData ? extractMaxSlotsFromProps(propsData) : undefined
  let healthData: PsionicServerInfo | undefined
  if (!propsData || contextWindowTokens === undefined || maxSlots === undefined) {
    healthData = await fetchDecoded(`${root}/health`)
    if (contextWindowTokens === undefined && healthData) {
      contextWindowTokens = extractContextWindowTokensFromProps(healthData)
    }
    if (maxSlots === undefined && healthData) {
      maxSlots = extractMaxSlotsFromProps(healthData)
    }
  }
  const mergedInfo = propsData
    ? {
        ...(healthData ?? {}),
        ...propsData,
        ...(contextWindowTokens !== undefined && propsData.max_ctx === undefined
          ? { max_ctx: contextWindowTokens }
          : {}),
        ...(maxSlots !== undefined && propsData.max_slots === undefined
          ? { max_slots: maxSlots }
          : {})
      }
    : healthData
  const props = buildServerPropsFromInfo(propsData, healthData, contextWindowTokens, maxSlots)
  if (!mergedInfo || !props) return undefined

  const result: PsionicProbedServerInfo = {
    source: propsData ? "props" : "health",
    info: mergedInfo,
    props,
    probedAtMs: Date.now()
  }
  setCachedPsionicServerInfo(root, result)
  return result
}

export async function probePsionicServerProps(
  port: number,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 700
): Promise<PsionicServerProps | undefined> {
  const probed = await probePsionicServerInfo(port, {
    fetchImpl,
    timeoutMs,
    enforceLocalOnly: true
  })
  return probed?.props
}

export async function isServerHealthy(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  const healthUrl = `http://127.0.0.1:${port}/health`
  const modelsUrl = `http://127.0.0.1:${port}/v1/models`
  assertLocalPsionicEndpointUrl(healthUrl, {
    context: "localPsionic health probe",
    enforceLocalOnly: true
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  try {
    const res = await fetchImpl(healthUrl, { signal: controller.signal })
    if (res.ok) return true
    assertLocalPsionicEndpointUrl(modelsUrl, {
      context: "localPsionic models probe",
      enforceLocalOnly: true
    })
    const models = await fetchImpl(modelsUrl, {
      signal: controller.signal
    })
    return models.ok
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    return false
  } finally {
    clearTimeout(timer)
  }
}

function clampHealthGenerateTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return 5_000
  return Math.max(100, Math.min(30_000, Math.floor(timeoutMs)))
}

export function isSingleSlotOccupiedHealthBody(body: unknown): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return false
  }
  const rec = body as Record<string, unknown>
  if (rec["draining"] === true) {
    return false
  }
  const statusOk = rec["status"] === "ok" || rec["ok"] === true
  if (!statusOk) {
    return false
  }
  const maxSlots =
    typeof rec["max_slots"] === "number" &&
    Number.isFinite(rec["max_slots"]) &&
    rec["max_slots"] > 0
      ? Math.floor(rec["max_slots"])
      : 0
  if (maxSlots !== 1) {
    return false
  }
  const activeSlots =
    typeof rec["active_slots"] === "number" && Number.isFinite(rec["active_slots"])
      ? Math.max(0, Math.floor(rec["active_slots"]))
      : 0
  const queuedRequests =
    typeof rec["queued_requests"] === "number" && Number.isFinite(rec["queued_requests"])
      ? Math.max(0, Math.floor(rec["queued_requests"]))
      : 0
  const inFlightRequests =
    typeof rec["in_flight_requests"] === "number" && Number.isFinite(rec["in_flight_requests"])
      ? Math.max(0, Math.floor(rec["in_flight_requests"]))
      : 0
  const prefillQueueToks =
    typeof rec["prefill_queue_toks"] === "number" && Number.isFinite(rec["prefill_queue_toks"])
      ? Math.max(0, Math.floor(rec["prefill_queue_toks"]))
      : 0
  const engineBusy = rec["engine_busy"] === true || rec["busy"] === true
  const svMuHeld = rec["sv_mu_held"] === true

  return (
    queuedRequests > 0 ||
    inFlightRequests > maxSlots ||
    prefillQueueToks > 0 ||
    (activeSlots >= maxSlots && (engineBusy || svMuHeld))
  )
}

async function probeSingleSlotOccupiedFallback(input: {
  readonly root: string
  readonly headers: Headers
  readonly fetchImpl: typeof fetch
  readonly enforceLocalOnly: boolean
}): Promise<boolean> {
  const healthUrl = `${input.root}/health`
  if (
    guardPsionicProbeUrl(healthUrl, "Psionic single-slot health contention probe", input.enforceLocalOnly) ===
    "unsupported"
  ) {
    return false
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 350)
  timer.unref?.()
  try {
    const res = await input.fetchImpl(healthUrl, {
      method: "GET",
      headers: input.headers,
      signal: ac.signal
    })
    if (!res.ok) return false
    const body = await res.json().catch(() => null)
    return isSingleSlotOccupiedHealthBody(body)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function buildHealthGenerateGuidance(
  state: PsionicHealthGenerateState,
  root: string,
  timeoutMs: number,
  detail?: string
): string {
  if (state === "unsupported") {
    return (
      detail ??
      "Psionic /health_generate probe is only supported on Psionic sidecar and self-hosted endpoints."
    )
  }
  const isLoopback = isStrictLoopbackUrl(root)
  if (state === "healthy") {
    return detail
      ? `GPU inference queue healthy (${detail}).`
      : "GPU inference queue verified healthy (1-token forward step succeeded)."
  }
  if (state === "busy") {
    return "GPU queue is actively advancing an in-flight turn (heartbeat unstuck); wait for completion or press Esc to cancel."
  }
  if (state === "wedged") {
    return isLoopback
      ? `GPU queue wedged (no forward-step heartbeat within ${timeoutMs}ms on ${root}). Recovery: switch/restart via '/model local/pq4a' (or stop the stalled psionic-qwen4-serve process and inspect /tmp/psionic-metal-heavy.lock).`
      : `Remote Psionic GPU queue timed out on /health_generate (${timeoutMs}ms at ${root}). Recovery: retry shortly or switch models via '/model'.`
  }
  return isLoopback
    ? `Local Psionic sidecar unhealthy${detail ? ` (${detail})` : ""} on ${root}. Recovery: run '/model local/pq4a' or 'psionic-code doctor' to relaunch.`
    : `Psionic endpoint unhealthy${detail ? ` (${detail})` : ""} at ${root}. Recovery: verify endpoint status or switch models via '/model'.`
}

function classifyHealthGenerateOutcome(input: {
  readonly root: string
  readonly httpStatus: number | undefined
  readonly bodyText: string
  readonly elapsedMs: number
  readonly timeoutMs: number
  readonly timedOut: boolean
  readonly networkError?: string | undefined
}): PsionicHealthGenerateResult {
  const checkedAtMs = Date.now()
  const safeElapsed = Math.max(0, Math.round(input.elapsedMs * 10) / 10)
  const decodedOpt =
    input.bodyText.trim().length > 0
      ? Schema.decodeUnknownOption(PsionicHealthGenerateJson)(input.bodyText)
      : Option.none()
  const wire = Option.isSome(decodedOpt) ? decodedOpt.value : undefined
  const reportedElapsed =
    wire?.elapsed_ms !== undefined && Number.isFinite(wire.elapsed_ms) && wire.elapsed_ms >= 0
      ? Math.round(wire.elapsed_ms * 10) / 10
      : safeElapsed
  const activeBackend = wire?.active_backend ?? undefined
  const generatedTokens = wire?.generated_tokens
  const queueState = wire?.queue_state ?? undefined
  const wireError = wire?.error ?? undefined

  if (input.timedOut || input.httpStatus === 504 || wire?.status === "wedged") {
    const errCode = wireError ?? (input.timedOut ? "health_generate_timeout" : "gpu_queue_timeout")
    return {
      ok: false,
      state: "wedged",
      httpStatus: input.httpStatus ?? 504,
      timedOut: true,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(generatedTokens !== undefined ? { generatedTokens } : {}),
      ...(queueState !== undefined ? { queueState } : {}),
      error: errCode,
      guidance: buildHealthGenerateGuidance("wedged", input.root, input.timeoutMs, errCode),
      checkedAtMs
    }
  }

  if (input.httpStatus === 200) {
    const isBusyHeartbeat =
      wire?.status === "busy" || (queueState === "active" && (generatedTokens ?? 0) === 0)
    const state: PsionicHealthGenerateState = isBusyHeartbeat ? "busy" : "healthy"
    return {
      ok: true,
      state,
      httpStatus: 200,
      timedOut: false,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(generatedTokens !== undefined ? { generatedTokens } : {}),
      ...(queueState !== undefined ? { queueState } : {}),
      guidance: buildHealthGenerateGuidance(state, input.root, input.timeoutMs),
      checkedAtMs
    }
  }

  if (
    input.httpStatus === 429 ||
    (input.httpStatus === 503 &&
      /busy|slot|queue_full|in_progress/i.test(`${wireError ?? ""} ${input.bodyText}`))
  ) {
    return {
      ok: false,
      state: "busy",
      httpStatus: input.httpStatus,
      timedOut: false,
      supported: true,
      ...(activeBackend !== undefined ? { activeBackend } : {}),
      elapsedMs: reportedElapsed,
      ...(queueState !== undefined ? { queueState } : {}),
      ...(wireError !== undefined ? { error: wireError } : {}),
      guidance: buildHealthGenerateGuidance("busy", input.root, input.timeoutMs),
      checkedAtMs
    }
  }

  const errSummary =
    wireError ??
    input.networkError ??
    (input.httpStatus !== undefined ? `HTTP ${input.httpStatus}` : "unreachable")
  return {
    ok: false,
    state: "unhealthy",
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    timedOut: false,
    supported: input.httpStatus !== 404,
    ...(activeBackend !== undefined ? { activeBackend } : {}),
    elapsedMs: reportedElapsed,
    ...(wireError !== undefined ? { error: wireError } : { error: errSummary }),
    guidance: buildHealthGenerateGuidance("unhealthy", input.root, input.timeoutMs, errSummary),
    checkedAtMs
  }
}

export interface ProbePsionicHealthGenerateOptions {
  readonly timeoutMs?: number | undefined
  readonly requireStep?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly apiKey?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly enforceLocalOnly?: boolean | undefined
}

/**
 * Bounded `/health_generate` forward-step watchdog (`#14825` / `psionic#1272`).
 * Distinguishes `"healthy"` (200 1-token step), `"busy"` (200 active step heartbeat / 429),
 * `"wedged"` (504 / client timeout past `timeoutMs`), and `"unhealthy"` (503 / unreachable).
 */
export async function probePsionicHealthGenerate(
  baseUrlOrPort: string | number,
  options: ProbePsionicHealthGenerateOptions = {}
): Promise<PsionicHealthGenerateResult> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic health_generate probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = clampHealthGenerateTimeoutMs(options.timeoutMs)
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (
    root.length === 0 ||
    guardPsionicProbeUrl(root, "Psionic health_generate probe", enforceLocalOnly) === "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const url = `${root}/health_generate?timeout_ms=${timeoutMs}${options.requireStep ? "&require_step=1" : ""}`
  if (
    guardPsionicProbeUrl(url, "Psionic health_generate probe", enforceLocalOnly) === "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }

  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v)
    }
  }
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }

  const startedAt = performance.now()
  const controller = new AbortController()
  const clientBudgetMs = timeoutMs + 120
  const timer = setTimeout(() => controller.abort(), clientBudgetMs)
  try {
    const res = await fetchImpl(url, { method: "GET", headers, signal: controller.signal })
    const bodyText = await res.text().catch(() => "")
    const elapsedMs = performance.now() - startedAt
    if (res.status === 404) {
      const healthUrl = `${root}/health`
      if (
        guardPsionicProbeUrl(healthUrl, "Psionic health fallback probe", enforceLocalOnly) ===
        "unsupported"
      ) {
        return makeUnsupportedPsionicHealthGenerateResult()
      }
      const healthRes = await fetchImpl(healthUrl, {
        method: "GET",
        headers,
        signal: controller.signal
      }).catch(() => undefined)
      const fallbackResult: PsionicHealthGenerateResult =
        healthRes && healthRes.ok
          ? {
              ok: true,
              state: "healthy",
              httpStatus: 200,
              timedOut: false,
              supported: false,
              elapsedMs: Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10),
              guidance:
                "HTTP /health OK (sidecar predates /health_generate 1-token GPU queue probe).",
              checkedAtMs: Date.now()
            }
          : classifyHealthGenerateOutcome({
              root,
              httpStatus: healthRes?.status ?? 404,
              bodyText,
              elapsedMs,
              timeoutMs,
              timedOut: false
            })
      setBoundedMapEntry(
        healthGenerateCache,
        normalizePsionicProbeCacheKey(root),
        fallbackResult,
        MAX_PROBE_CACHE_ENTRIES
      )
      return fallbackResult
    }

    let result = classifyHealthGenerateOutcome({
      root,
      httpStatus: res.status,
      bodyText,
      elapsedMs,
      timeoutMs,
      timedOut: false
    })
    if (
      result.state === "wedged" &&
      (await probeSingleSlotOccupiedFallback({ root, headers, fetchImpl, enforceLocalOnly }))
    ) {
      result = {
        ...result,
        ok: true,
        state: "busy",
        httpStatus: 200,
        timedOut: false,
        queueState: "single_slot_occupied",
        guidance: buildHealthGenerateGuidance("busy", root, timeoutMs)
      }
    }
    setBoundedMapEntry(
      healthGenerateCache,
      normalizePsionicProbeCacheKey(root),
      result,
      MAX_PROBE_CACHE_ENTRIES
    )
    return result
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    const elapsedMs = performance.now() - startedAt
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error &&
        (err.name === "AbortError" || /aborted|timed?\s*out/i.test(err.message)))
    let result = classifyHealthGenerateOutcome({
      root,
      httpStatus: isAbort ? 504 : undefined,
      bodyText: "",
      elapsedMs,
      timeoutMs,
      timedOut: isAbort,
      networkError: err instanceof Error ? err.message : String(err)
    })
    if (
      result.state === "wedged" &&
      (await probeSingleSlotOccupiedFallback({ root, headers, fetchImpl, enforceLocalOnly }))
    ) {
      result = {
        ...result,
        ok: true,
        state: "busy",
        httpStatus: 200,
        timedOut: false,
        queueState: "single_slot_occupied",
        guidance: buildHealthGenerateGuidance("busy", root, timeoutMs)
      }
    }
    setBoundedMapEntry(
      healthGenerateCache,
      normalizePsionicProbeCacheKey(root),
      result,
      MAX_PROBE_CACHE_ENTRIES
    )
    return result
  } finally {
    clearTimeout(timer)
  }
}

function curlGetSync(
  url: string,
  timeoutMs: number,
  apiKey?: string,
  extraHeaders?: Readonly<Record<string, string>>
): {
  readonly ok: boolean
  readonly httpStatus?: number | undefined
  readonly bodyText: string
  readonly timedOut: boolean
  readonly error?: string | undefined
} {
  const maxSec = Math.max(1, Math.ceil((timeoutMs + 250) / 1000))
  const args: Array<string> = [
    "-sS",
    "--connect-timeout",
    "1",
    "--max-time",
    String(maxSec),
    "-H",
    "Accept: application/json"
  ]
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      args.push("-H", `${k}: ${v}`)
    }
  }
  if (apiKey) {
    args.push("-H", `Authorization: Bearer ${apiKey}`)
  }
  args.push("-w", "\n__OA_HTTP_STATUS__:%{http_code}", url)
  try {
    const raw = execFileSync("curl", args, {
      encoding: "utf8",
      timeout: timeoutMs + 1_000,
      stdio: ["ignore", "pipe", "pipe"]
    })
    const markerIdx = raw.lastIndexOf("\n__OA_HTTP_STATUS__:")
    if (markerIdx === -1) {
      return { ok: true, httpStatus: 200, bodyText: raw, timedOut: false }
    }
    const bodyText = raw.slice(0, markerIdx)
    const statusStr = raw.slice(markerIdx + "\n__OA_HTTP_STATUS__:".length).trim()
    const code = Number.parseInt(statusStr, 10)
    return {
      ok: code >= 200 && code < 300,
      httpStatus: Number.isFinite(code) && code > 0 ? code : undefined,
      bodyText,
      timedOut: false
    }
  } catch (err) {
    const e = err as {
      readonly status?: number | null
      readonly signal?: string | null
      readonly stderr?: string | Buffer
      readonly message?: string
    }
    const timedOut = e.status === 28 || e.signal === "SIGTERM" || e.signal === "SIGKILL"
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr.trim()
        : e.stderr
          ? e.stderr.toString("utf8").trim()
          : ""
    return {
      ok: false,
      bodyText: "",
      timedOut,
      error: stderr || e.message || "probe failed"
    }
  }
}

export function probePsionicServerInfoSync(
  baseUrlOrPort: string | number,
  options: Omit<ProbePsionicServerInfoOptions, "fetchImpl"> = {}
): PsionicProbedServerInfo | undefined {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) return undefined
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic server_info sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
  }
  const timeoutMs = options.timeoutMs ?? 800
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (!/^https?:\/\//i.test(root)) return undefined
  if (
    guardPsionicProbeUrl(root, "Psionic server_info sync probe", enforceLocalOnly) === "unsupported"
  ) {
    return undefined
  }
  for (const [source, suffix] of [
    ["server_info", "/server_info"],
    ["props", "/props"],
    ["health", "/health"]
  ] as const) {
    const url = `${root}${suffix}`
    if (
      guardPsionicProbeUrl(url, "Psionic server_info sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return undefined
    }
    const res = curlGetSync(url, timeoutMs, options.apiKey, options.extraHeaders)
    if (!res.ok || res.httpStatus !== 200) continue
    const decoded = decodePsionicServerInfoText(res.bodyText)
    if (!decoded) continue
    const ctx = extractContextWindowTokensFromProps(decoded)
    const slots = extractMaxSlotsFromProps(decoded)
    const props = buildServerPropsFromInfo(decoded, undefined, ctx, slots)
    if (!props) continue
    const probed: PsionicProbedServerInfo = {
      source,
      info: decoded,
      props,
      probedAtMs: Date.now()
    }
    setCachedPsionicServerInfo(root, probed)
    return probed
  }
  return undefined
}

export function probePsionicHealthGenerateSync(
  baseUrlOrPort: string | number,
  options: Omit<ProbePsionicHealthGenerateOptions, "fetchImpl"> = {}
): PsionicHealthGenerateResult | undefined {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (typeof baseUrlOrPort === "string") {
    const rawTrimmed = baseUrlOrPort.trim()
    if (rawTrimmed.length === 0) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    if (
      guardPsionicProbeUrl(rawTrimmed, "Psionic health_generate sync probe", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
  }
  const timeoutMs = clampHealthGenerateTimeoutMs(options.timeoutMs)
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  if (!/^https?:\/\//i.test(root)) return undefined
  if (
    guardPsionicProbeUrl(root, "Psionic health_generate sync probe", enforceLocalOnly) ===
    "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const url = `${root}/health_generate?timeout_ms=${timeoutMs}${options.requireStep ? "&require_step=1" : ""}`
  if (
    guardPsionicProbeUrl(url, "Psionic health_generate sync probe", enforceLocalOnly) ===
    "unsupported"
  ) {
    return makeUnsupportedPsionicHealthGenerateResult()
  }
  const startedAt = performance.now()
  const res = curlGetSync(url, timeoutMs, options.apiKey, options.extraHeaders)
  const elapsedMs = performance.now() - startedAt
  if (res.httpStatus === 404) {
    const healthUrl = `${root}/health`
    if (
      guardPsionicProbeUrl(healthUrl, "Psionic health sync fallback", enforceLocalOnly) ===
      "unsupported"
    ) {
      return makeUnsupportedPsionicHealthGenerateResult()
    }
    const health = curlGetSync(
      healthUrl,
      Math.min(1_000, timeoutMs),
      options.apiKey,
      options.extraHeaders
    )
    if (health.ok && health.httpStatus === 200) {
      const okFallback: PsionicHealthGenerateResult = {
        ok: true,
        state: "healthy",
        httpStatus: 200,
        timedOut: false,
        supported: false,
        elapsedMs: Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10),
        guidance: "HTTP /health OK (sidecar predates /health_generate 1-token GPU queue probe).",
        checkedAtMs: Date.now()
      }
      setBoundedMapEntry(
        healthGenerateCache,
        normalizePsionicProbeCacheKey(root),
        okFallback,
        MAX_PROBE_CACHE_ENTRIES
      )
      return okFallback
    }
  }
  const result = classifyHealthGenerateOutcome({
    root,
    httpStatus: res.httpStatus ?? (res.timedOut ? 504 : undefined),
    bodyText: res.bodyText,
    elapsedMs,
    timeoutMs,
    timedOut: res.timedOut,
    networkError: res.error
  })
  setBoundedMapEntry(
    healthGenerateCache,
    normalizePsionicProbeCacheKey(root),
    result,
    MAX_PROBE_CACHE_ENTRIES
  )
  return result
}

export interface Q4c1EmptyShelfThresholds {
  readonly maxPrefillMean: number
  readonly maxPrefillP95: number
  readonly maxEarlyThinkMean: number
  readonly maxSingleLayer: number
}

export const DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS: Q4c1EmptyShelfThresholds = {
  maxPrefillMean: 0.28,
  maxPrefillP95: 0.55,
  maxEarlyThinkMean: 0.30,
  maxSingleLayer: 0.85
}

export interface Q4c1EmptyShelfVerdict {
  readonly shouldEscalate: boolean
  readonly trigger?: "q4c1_empty_shelf" | "q4c1_repeat_loop_abort" | undefined
  readonly reason?: string | undefined
  readonly droppedRouteMass?: PsionicDroppedRouteMassTelemetry | undefined
  readonly stopReason?: string | undefined
}

export function evaluateQ4c1EmptyShelfTelemetry(
  payload: unknown,
  options: {
    readonly activeCartridgeId?: string | undefined
    readonly thresholds?: Partial<Q4c1EmptyShelfThresholds> | undefined
  } = {}
): Q4c1EmptyShelfVerdict {
  const telemetry = extractPsionicCompletionTelemetry(payload)
  const dm = telemetry?.droppedRouteMass
  const stopReason = telemetry?.stopReason
  const isCartridgeActive =
    Boolean(options.activeCartridgeId && options.activeCartridgeId.trim().length > 0) ||
    Boolean(telemetry?.activeCartridgeId && telemetry.activeCartridgeId.trim().length > 0) ||
    dm?.active === true
  if (!isCartridgeActive) {
    return {
      shouldEscalate: false,
      ...(dm ? { droppedRouteMass: dm } : {}),
      ...(stopReason ? { stopReason } : {})
    }
  }
  if (stopReason === "repeat_loop") {
    return {
      shouldEscalate: true,
      trigger: "q4c1_repeat_loop_abort",
      reason: `Q4C1 specialist early-aborted on repeat_ngram_loop (cartridge=${options.activeCartridgeId ?? "active"})`,
      ...(dm ? { droppedRouteMass: dm } : {}),
      stopReason
    }
  }
  const t: Q4c1EmptyShelfThresholds = {
    maxPrefillMean: options.thresholds?.maxPrefillMean ?? DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS.maxPrefillMean,
    maxPrefillP95: options.thresholds?.maxPrefillP95 ?? DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS.maxPrefillP95,
    maxEarlyThinkMean:
      options.thresholds?.maxEarlyThinkMean ?? DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS.maxEarlyThinkMean,
    maxSingleLayer: options.thresholds?.maxSingleLayer ?? DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS.maxSingleLayer
  }
  if (stopReason === "empty_shelf") {
    return {
      shouldEscalate: true,
      trigger: "q4c1_empty_shelf",
      reason: `Q4C1 sidecar triggered empty_shelf stop (prefill_mean=${(dm?.prefillMean ?? 0).toFixed(3)})`,
      ...(dm ? { droppedRouteMass: dm } : {}),
      stopReason
    }
  }
  if (dm) {
    if (
      dm.prefillMean >= t.maxPrefillMean ||
      dm.prefillP95 >= t.maxPrefillP95 ||
      dm.earlyThinkMean >= t.maxEarlyThinkMean ||
      dm.maxLayer >= t.maxSingleLayer
    ) {
      return {
        shouldEscalate: true,
        trigger: "q4c1_empty_shelf",
        reason: `Q4C1 dropped_route_mass exceeded shelf threshold (prefill_mean=${dm.prefillMean.toFixed(3)}, p95=${dm.prefillP95.toFixed(3)}, early_think=${dm.earlyThinkMean.toFixed(3)}, max_layer=${dm.maxLayer.toFixed(3)})`,
        droppedRouteMass: dm,
        ...(stopReason ? { stopReason } : {})
      }
    }
  }
  return {
    shouldEscalate: false,
    ...(dm ? { droppedRouteMass: dm } : {}),
    ...(stopReason ? { stopReason } : {})
  }
}

export interface Q4c1MountReceipt {
  readonly ok: boolean
  readonly cartridgeId?: string | undefined
  readonly profile?: string | undefined
  readonly elapsedMs: number
  readonly hasSharedDownDelta?: boolean | undefined
  readonly padRatio?: number | undefined
  readonly error?: string | undefined
}

export async function mountLocalPsionicQ4c1Cartridge(
  baseUrlOrPort: string | number,
  input: {
    readonly path: string
    readonly cartridgeId?: string | undefined
  },
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly enforceLocalOnly?: boolean | undefined
  } = {}
): Promise<Q4c1MountReceipt> {
  const root = resolvePsionicServerRootUrl(baseUrlOrPort)
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  if (guardPsionicProbeUrl(root, "Psionic Q4C1 cartridge mount", enforceLocalOnly) === "unsupported") {
    return { ok: false, elapsedMs: 0, error: "Unsupported non-local endpoint for Q4C1 cartridge mount" }
  }
  if (!isStrictLoopbackUrl(root) && enforceLocalOnly) {
    return { ok: false, elapsedMs: 0, error: "Q4C1 cartridge hot-swap requires a strict loopback sidecar" }
  }
  const fetchFn = options.fetchImpl ?? fetch
  const t0 = performance.now()
  try {
    const resp = await fetchFn(`${root}/v1/qwen4/cartridge/mount`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: input.path,
        ...(input.cartridgeId ? { cartridge_id: input.cartridgeId } : {})
      }),
      signal: AbortSignal.timeout(Math.max(250, options.timeoutMs ?? 5_000))
    })
    const wallMs = Number((performance.now() - t0).toFixed(2))
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>
    if (!resp.ok || body["ok"] !== true) {
      return {
        ok: false,
        elapsedMs: wallMs,
        error: typeof body["error"] === "string" ? body["error"] : `HTTP ${resp.status}`
      }
    }
    const serverElapsed =
      typeof body["elapsed_ms"] === "number" && Number.isFinite(body["elapsed_ms"])
        ? body["elapsed_ms"]
        : wallMs
    return {
      ok: true,
      cartridgeId: typeof body["cartridge_id"] === "string" ? body["cartridge_id"] : input.cartridgeId,
      profile: typeof body["profile"] === "string" ? body["profile"] : undefined,
      elapsedMs: serverElapsed,
      hasSharedDownDelta: body["has_shared_down_delta"] === true,
      padRatio:
        typeof body["pad_ratio"] === "number" && Number.isFinite(body["pad_ratio"])
          ? body["pad_ratio"]
          : undefined
    }
  } catch (err) {
    return {
      ok: false,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function ensureWorkspaceQ4c1CartridgeMounted(input: {
  readonly baseUrlOrPort: string | number
  readonly cwd: string | undefined
  readonly installedCartridges: ReadonlyArray<InstalledQ4c1CartridgeOnDisk>
  readonly currentActiveCartridgeId?: string | undefined
  readonly profileOverride?: Q4c1WorkspaceProfile | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly enforceLocalOnly?: boolean | undefined
}): Promise<Q4c1MountReceipt | undefined> {
  const profile = input.profileOverride ?? resolveWorkspaceQ4c1Profile(input.cwd)
  const target = selectWorkspaceQ4c1Cartridge(input.installedCartridges, profile)
  if (!target) return undefined
  if (input.currentActiveCartridgeId === target.cartridgeId) {
    return {
      ok: true,
      cartridgeId: target.cartridgeId,
      profile: target.profile,
      elapsedMs: 0,
      hasSharedDownDelta: target.hasSharedDownDelta,
      padRatio: target.padRatio
    }
  }
  return mountLocalPsionicQ4c1Cartridge(
    input.baseUrlOrPort,
    { path: target.cartridgeDir, cartridgeId: target.cartridgeId },
    { fetchImpl: input.fetchImpl, enforceLocalOnly: input.enforceLocalOnly }
  )
}
