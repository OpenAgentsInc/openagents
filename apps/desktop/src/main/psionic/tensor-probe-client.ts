// Firm reason: 6 (Electron desktop main-process loopback NDJSON client for Psionic GET /v1/telemetry/stream tensor probe sideband).
import { Option } from "effect"
import {
  decodeTensorProbeSampleOption,
  type InferenceActiveChannel,
  type TensorProbeDsparkStep,
  type TensorProbeKernelUs,
  type TensorProbeLogitCandidate,
  type TensorProbeLogitsTopK,
  type TensorProbeMoeSample,
  type TensorProbeSample
} from "../../../../../web/src/shared/inference-telemetry.ts"
import type {
  TensorProbeMemoryBudget,
  TensorProbePrefillUpdate,
  TensorProbeSourceFactory,
  TensorProbeSourceHandle
} from "./telemetry-hub.ts"

export const DEFAULT_TENSOR_PROBE_STRIDE = 4
export const DEFAULT_TENSOR_PROBE_MAX_HZ = 20
export const DEFAULT_RECONNECT_INITIAL_DELAY_MS = 250
export const DEFAULT_RECONNECT_MAX_DELAY_MS = 4_000
export const DEFAULT_CONNECT_TIMEOUT_MS = 5_000

const MAX_NDJSON_LINE_CHARS = 256 * 1024
const MAX_SLOT_NORMS = 64
const MAX_MOE_EXPERTS = 16
const MAX_DSPARK_DRAFTED = 8
const MAX_LOGIT_CANDIDATES = 16

export interface PsionicTelemetryTopology {
  readonly nPhys: number
  readonly nSlot: number
  readonly loopStart: number
  readonly loopEnd: number
  readonly loopCount: number
  readonly nExpert: number
  readonly nExpertUsed: number
  readonly swa: number
  readonly isSwa: ReadonlyArray<boolean>
}

export interface PsionicTelemetryHeaderEvent {
  readonly kind: "header"
  readonly seq: number
  readonly tsMs: number
  readonly engine: string
  readonly modelId: string
  readonly stride: number
  readonly maxHz: number
  readonly memoryBudget: TensorProbeMemoryBudget
  readonly topology: PsionicTelemetryTopology | null
}

export interface PsionicTelemetryPrefillEvent {
  readonly kind: "prefill"
  readonly seq: number
  readonly tsMs: number
  readonly prefill: TensorProbePrefillUpdate
}

export interface PsionicTelemetryStepEvent {
  readonly kind: "step"
  readonly seq: number
  readonly tsMs: number
  readonly reqSeq: number
  readonly activeChannel: InferenceActiveChannel
  readonly totalKernelUs: number
  readonly sample: TensorProbeSample
}

export type PsionicTelemetryStreamEvent =
  | PsionicTelemetryHeaderEvent
  | PsionicTelemetryPrefillEvent
  | PsionicTelemetryStepEvent

export interface PsionicTensorProbeClientOptions {
  /** GPU readback stride clamped to `[1..64]` (default: `4`). */
  readonly stride?: number | undefined
  /** Server-side max push rate in Hz clamped to `[1..60]` (default: `20`). */
  readonly maxHz?: number | undefined
  /** Initial reconnect delay in ms after disconnect/error (default: `250`). */
  readonly initialReconnectDelayMs?: number | undefined
  /** Maximum exponential backoff reconnect delay in ms (default: `4000`). */
  readonly maxReconnectDelayMs?: number | undefined
  /** Timeout for initial HTTP response headers in ms (default: `5000`). */
  readonly connectTimeoutMs?: number | undefined
  /** Optional custom `fetch` implementation (defaults to global `fetch`). */
  readonly fetchFn?: typeof fetch | undefined
  /** Optional warning logger. */
  readonly logWarn?: ((message: string) => void) | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function nonNegNumber(value: unknown, fallback: number = 0): number {
  const n = finiteNumber(value)
  return n !== null && n >= 0 ? n : fallback
}

function nonNegInt(value: unknown, fallback: number = 0): number {
  const n = finiteNumber(value)
  return n !== null && n >= 0 ? Math.trunc(n) : fallback
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, Math.round(value)))
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

function mapActiveChannel(raw: unknown): InferenceActiveChannel {
  if (typeof raw !== "string") return "none"
  switch (raw.trim().toLowerCase()) {
    case "thinking":
      return "thinking"
    case "text":
      return "text"
    case "tool_json":
    case "tool_call":
      return "tool_json"
    case "tool_text":
    case "tool_error":
      return "tool_text"
    default:
      return "none"
  }
}

/**
 * Validates that `rawBaseUrl` is a strict loopback HTTP origin (`127.0.0.1`, `localhost`, or `[::1]`)
 * with no credentials, and constructs the canonical `/v1/telemetry/stream` URL.
 * Returns `null` for any non-loopback host, non-`http:` scheme, or malformed URL.
 */
export function buildPsionicTelemetryStreamUrl(
  rawBaseUrl: string | null | undefined,
  opts?: { readonly stride?: number | undefined; readonly maxHz?: number | undefined }
): string | null {
  if (!rawBaseUrl || typeof rawBaseUrl !== "string") return null
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:") return null
    if (parsed.username !== "" || parsed.password !== "") return null
    const host = parsed.hostname.toLowerCase()
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      return null
    }
    if (parsed.port !== "") {
      const portNum = Number.parseInt(parsed.port, 10)
      if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) return null
    }
    const stride = clampInt(opts?.stride ?? DEFAULT_TENSOR_PROBE_STRIDE, 1, 64)
    const maxHz = clampInt(opts?.maxHz ?? DEFAULT_TENSOR_PROBE_MAX_HZ, 1, 60)
    return `${parsed.protocol}//${parsed.host}/v1/telemetry/stream?stride=${stride}&max_hz=${maxHz}`
  } catch {
    return null
  }
}

function parseTopology(raw: unknown): PsionicTelemetryTopology | null {
  if (!isRecord(raw)) return null
  const isSwaRaw = Array.isArray(raw["is_swa"]) ? raw["is_swa"] : []
  const isSwa: Array<boolean> = []
  for (let i = 0; i < Math.min(isSwaRaw.length, MAX_SLOT_NORMS); i += 1) {
    const item = isSwaRaw[i]
    isSwa.push(item === true || item === 1)
  }
  return {
    nPhys: nonNegInt(raw["n_phys"]),
    nSlot: nonNegInt(raw["n_slot"]),
    loopStart: nonNegInt(raw["loop_start"]),
    loopEnd: nonNegInt(raw["loop_end"]),
    loopCount: nonNegInt(raw["loop_count"]),
    nExpert: nonNegInt(raw["n_expert"]),
    nExpertUsed: nonNegInt(raw["n_expert_used"]),
    swa: nonNegInt(raw["swa"]),
    isSwa
  }
}

function parseHeaderEvent(obj: Record<string, unknown>): PsionicTelemetryHeaderEvent | null {
  const mb = obj["memory_budget"]
  if (!isRecord(mb)) return null

  const engine = typeof obj["engine"] === "string" ? obj["engine"].trim() : ""
  const modelId = typeof obj["model_id"] === "string" ? obj["model_id"].trim() : ""

  const deviceRamMb = nonNegNumber(mb["device_ram_mb"])
  const osReserveMb = nonNegNumber(mb["os_reserve_mb"])
  const weightsMb = nonNegNumber(mb["weights_mb"])
  const kvCacheMb = nonNegNumber(mb["kv_cache_mb"])
  const scratchMb = nonNegNumber(mb["scratchpad_mb"])
  const allocatedMb = nonNegNumber(mb["total_mb"])
  const headroomMb = nonNegNumber(mb["headroom_mb"])
  const maxContextLen = nonNegInt(mb["max_context_len"])
  const fullSlots = nonNegInt(mb["full_slots"])
  const swaSlots = nonNegInt(mb["swa_slots"])

  // In C `InkMemoryBudget`, `device_ram_mb` is the device's total unified RAM / VRAM pool,
  // while `total_mb` is `os_reserve_mb + weights_mb + kv_cache_mb + scratchpad_mb` and
  // `headroom_mb = max(0, device_ram_mb - total_mb)`. `InferenceHardwareTelemetry.totalMb`
  // represents the total memory pool capacity so that weights + KV + scratch + headroom <= totalMb.
  const totalMb =
    deviceRamMb > 0
      ? deviceRamMb
      : Math.max(allocatedMb, weightsMb + kvCacheMb + scratchMb + headroomMb)

  const memoryBudget: TensorProbeMemoryBudget = {
    deviceRamMb,
    osReserveMb,
    weightsMb,
    kvCacheMb,
    scratchMb,
    totalMb,
    allocatedMb,
    headroomMb,
    maxContextLen,
    fullSlots,
    swaSlots,
    ...(engine.length > 0 ? { engine } : {}),
    ...(modelId.length > 0 ? { modelId } : {})
  }

  return {
    kind: "header",
    seq: nonNegInt(obj["seq"]),
    tsMs: nonNegInt(obj["ts_ms"]),
    engine,
    modelId,
    stride: clampInt(nonNegInt(obj["stride"], DEFAULT_TENSOR_PROBE_STRIDE), 1, 64),
    maxHz: clampInt(nonNegInt(obj["max_hz"], DEFAULT_TENSOR_PROBE_MAX_HZ), 1, 60),
    memoryBudget,
    topology: parseTopology(obj["topology"])
  }
}

function parsePrefillEvent(obj: Record<string, unknown>): PsionicTelemetryPrefillEvent | null {
  const chunkStart = finiteNumber(obj["chunk_start"])
  const chunkLen = finiteNumber(obj["chunk_len"])
  const cachedTokens = finiteNumber(obj["cached_tokens"])
  const elapsedUs = finiteNumber(obj["elapsed_us"])
  if (chunkStart === null || chunkLen === null || cachedTokens === null || elapsedUs === null) {
    return null
  }
  const safeElapsedUs = Math.max(0, elapsedUs)
  return {
    kind: "prefill",
    seq: nonNegInt(obj["seq"]),
    tsMs: nonNegInt(obj["ts_ms"]),
    prefill: {
      reqSeq: nonNegInt(obj["req_seq"]),
      chunkStart: Math.max(0, Math.trunc(chunkStart)),
      chunkLen: Math.max(0, Math.trunc(chunkLen)),
      prefillBatch: nonNegInt(obj["prefill_b"]),
      cachedTokens: Math.max(0, Math.trunc(cachedTokens)),
      elapsedUs: safeElapsedUs,
      prefillMs: roundTo(safeElapsedUs / 1000, 2)
    }
  }
}

function parseMoeSample(raw: unknown): TensorProbeMoeSample | null {
  if (raw === null || raw === undefined) return null
  if (!isRecord(raw)) return null
  const slot = finiteNumber(raw["slot"])
  const pass = finiteNumber(raw["pass"])
  const idsRaw = raw["expert_ids"]
  const wtsRaw = raw["expert_weights"]
  if (slot === null || pass === null || !Array.isArray(idsRaw) || !Array.isArray(wtsRaw)) {
    return null
  }
  const count = Math.min(idsRaw.length, wtsRaw.length, MAX_MOE_EXPERTS)
  const expertIds: Array<number> = []
  const rawWeights: Array<number> = []
  let weightSum = 0

  for (let i = 0; i < count; i += 1) {
    const id = finiteNumber(idsRaw[i])
    const wt = finiteNumber(wtsRaw[i])
    if (id === null || wt === null) continue
    const clampedWt = wt > 0 ? wt : 0
    expertIds.push(Math.max(0, Math.trunc(id)))
    rawWeights.push(clampedWt)
    weightSum += clampedWt
  }
  if (expertIds.length === 0) return null

  // Preserve already-normalized weights in [0, 1] summing to ~1.0 verbatim;
  // normalize unscaled router outputs cleanly to sum ~ 1.0.
  const needsNormalize = weightSum > 0 && Math.abs(weightSum - 1) > 1e-3
  const expertWeights = needsNormalize
    ? rawWeights.map((w) => roundTo(w / weightSum, 5))
    : rawWeights

  return {
    slot: Math.max(0, Math.trunc(slot)),
    pass: Math.max(0, Math.trunc(pass)),
    expertIds,
    expertWeights
  }
}

function parseDsparkStep(raw: unknown): TensorProbeDsparkStep | null {
  if (raw === null || raw === undefined) return null
  if (!isRecord(raw)) return null
  const draftedRaw = raw["drafted_ids"]
  const acceptedCount = finiteNumber(raw["accepted_count"])
  const draftMs = finiteNumber(raw["draft_ms"])
  const verifyMs = finiteNumber(raw["verify_ms"])
  if (!Array.isArray(draftedRaw) || acceptedCount === null || draftMs === null || verifyMs === null) {
    return null
  }
  const draftedIds: Array<number> = []
  for (let i = 0; i < Math.min(draftedRaw.length, MAX_DSPARK_DRAFTED); i += 1) {
    const id = finiteNumber(draftedRaw[i])
    if (id !== null && id >= 0) {
      draftedIds.push(Math.trunc(id))
    }
  }
  return {
    draftedIds,
    acceptedCount: Math.max(0, Math.trunc(acceptedCount)),
    draftMs: Math.max(0, draftMs),
    verifyMs: Math.max(0, verifyMs)
  }
}

function parseLogitsTopK(raw: unknown): TensorProbeLogitsTopK | null {
  if (raw === null || raw === undefined) return null
  if (!isRecord(raw)) return null
  const entropyBits = finiteNumber(raw["entropy_bits"])
  const candidatesRaw = raw["candidates"]
  if (entropyBits === null || !Array.isArray(candidatesRaw)) return null

  const candidates: Array<TensorProbeLogitCandidate> = []
  for (let i = 0; i < Math.min(candidatesRaw.length, MAX_LOGIT_CANDIDATES); i += 1) {
    const item = candidatesRaw[i]
    if (!isRecord(item)) continue
    const tokenId = finiteNumber(item["token_id"])
    const piece = typeof item["piece"] === "string" ? item["piece"] : null
    const prob = finiteNumber(item["prob"])
    if (tokenId === null || piece === null || prob === null) continue
    candidates.push({
      tokenId: Math.max(0, Math.trunc(tokenId)),
      piece,
      prob: Math.max(0, Math.min(1, prob)),
      chosen: item["chosen"] === true
    })
  }
  return {
    entropyBits: Math.max(0, entropyBits),
    candidates
  }
}

function parseKernelUs(raw: unknown): { readonly kernelUs: TensorProbeKernelUs; readonly totalUs: number } | null {
  if (!isRecord(raw)) return null
  const embedUs = finiteNumber(raw["embed_us"])
  const attnUs = finiteNumber(raw["attn_us"])
  const moeRouterUs = finiteNumber(raw["moe_router_us"])
  const moeFfnUs = finiteNumber(raw["moe_ffn_us"])
  const lmHeadUs = finiteNumber(raw["lm_head_us"])
  const dsparkUs = finiteNumber(raw["dspark_us"])
  if (
    embedUs === null ||
    attnUs === null ||
    moeRouterUs === null ||
    moeFfnUs === null ||
    lmHeadUs === null ||
    dsparkUs === null
  ) {
    return null
  }
  const kernelUs: TensorProbeKernelUs = {
    embedUs: Math.max(0, embedUs),
    attnUs: Math.max(0, attnUs),
    moeRouterUs: Math.max(0, moeRouterUs),
    moeFfnUs: Math.max(0, moeFfnUs),
    lmHeadUs: Math.max(0, lmHeadUs),
    dsparkUs: Math.max(0, dsparkUs)
  }
  const sumUs =
    kernelUs.embedUs +
    kernelUs.attnUs +
    kernelUs.moeRouterUs +
    kernelUs.moeFfnUs +
    kernelUs.lmHeadUs +
    kernelUs.dsparkUs
  const rawTotalUs = finiteNumber(raw["total_us"])
  const totalUs = rawTotalUs !== null && rawTotalUs >= 0 ? rawTotalUs : sumUs
  return { kernelUs, totalUs }
}

function parseStepEvent(obj: Record<string, unknown>): PsionicTelemetryStepEvent | null {
  const stepPos = finiteNumber(obj["step_pos"])
  const tokenId = finiteNumber(obj["token_id"])
  const tokenPiece = typeof obj["token_piece"] === "string" ? obj["token_piece"] : null
  const slotCount = finiteNumber(obj["slot_count"])
  const loopCount = finiteNumber(obj["loop_count"])
  const normsRaw = obj["slot_delta_norms"]
  const parsedKernels = parseKernelUs(obj["kernel_us"])

  if (
    stepPos === null ||
    tokenId === null ||
    tokenPiece === null ||
    slotCount === null ||
    loopCount === null ||
    !Array.isArray(normsRaw) ||
    parsedKernels === null
  ) {
    return null
  }

  const slotDeltaNorms: Array<number> = []
  for (let i = 0; i < Math.min(normsRaw.length, MAX_SLOT_NORMS); i += 1) {
    const v = finiteNumber(normsRaw[i])
    slotDeltaNorms.push(v !== null && v >= 0 ? v : 0)
  }

  const moeSample = parseMoeSample(obj["moe_sample"])
  const dsparkStep = parseDsparkStep(obj["dspark_step"])
  const logitsTopK = parseLogitsTopK(obj["logits_top_k"])

  const explicitActiveSlot = finiteNumber(obj["active_slot"])
  const activeSlot =
    explicitActiveSlot !== null
      ? Math.trunc(explicitActiveSlot)
      : moeSample !== null
        ? moeSample.slot
        : -1

  const candidateSample: TensorProbeSample = {
    stepPos: Math.max(0, Math.trunc(stepPos)),
    tokenId: Math.max(0, Math.trunc(tokenId)),
    tokenPiece,
    loopCount: Math.max(0, Math.trunc(loopCount)),
    slotCount: Math.max(0, Math.trunc(slotCount)),
    activeSlot,
    slotDeltaNorms,
    moeSample,
    dsparkStep,
    logitsTopK,
    kernelUs: parsedKernels.kernelUs
  }

  const decoded = decodeTensorProbeSampleOption(candidateSample)
  if (Option.isNone(decoded)) return null

  return {
    kind: "step",
    seq: nonNegInt(obj["seq"]),
    tsMs: nonNegInt(obj["ts_ms"]),
    reqSeq: nonNegInt(obj["req_seq"]),
    activeChannel: mapActiveChannel(obj["active_channel"]),
    totalKernelUs: parsedKernels.totalUs,
    sample: decoded.value
  }
}

/**
 * Parses a single NDJSON (or SSE `data:`) line from `psionic-inkling-serve`'s
 * `GET /v1/telemetry/stream` endpoint into a validated typed telemetry event.
 * Returns `null` for blank, malformed, unsupported schema_version, or invalid payloads.
 */
export function parsePsionicTelemetryLine(line: string): PsionicTelemetryStreamEvent | null {
  if (typeof line !== "string") return null
  let trimmed = line.trim()
  if (trimmed.length === 0) return null
  if (trimmed.startsWith("data:")) {
    trimmed = trimmed.slice(5).trim()
    if (trimmed.length === 0) return null
  }
  if (!trimmed.startsWith("{")) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (parsed["schema_version"] !== 1) return null

  switch (parsed["kind"]) {
    case "header":
      return parseHeaderEvent(parsed)
    case "prefill":
      return parsePrefillEvent(parsed)
    case "step":
      return parseStepEvent(parsed)
    default:
      return null
  }
}

/**
 * Creates a `TensorProbeSourceFactory` compatible with `InferenceTelemetryHub.attachTensorProbeSource(...)`
 * that streams live NDJSON frames from Psionic's loopback `GET /v1/telemetry/stream` sideband.
 *
 * Guarantees:
 * - Strict loopback-only validation (refuses non-loopback hosts without issuing any network call).
 * - Incremental UTF-8 & NDJSON framing across arbitrary TCP/chunk boundaries.
 * - Bounded exponential backoff reconnect while subscribed; immediate abort & zero leaked timers on `stop()`.
 */
export function createPsionicTensorProbeSourceFactory(
  options: PsionicTensorProbeClientOptions = {}
): TensorProbeSourceFactory {
  const stride = clampInt(options.stride ?? DEFAULT_TENSOR_PROBE_STRIDE, 1, 64)
  const maxHz = clampInt(options.maxHz ?? DEFAULT_TENSOR_PROBE_MAX_HZ, 1, 60)
  const initialReconnectDelayMs = Math.max(
    10,
    Math.round(options.initialReconnectDelayMs ?? DEFAULT_RECONNECT_INITIAL_DELAY_MS)
  )
  const maxReconnectDelayMs = Math.max(
    initialReconnectDelayMs,
    Math.round(options.maxReconnectDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS)
  )
  const connectTimeoutMs = Math.max(
    50,
    Math.round(options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
  )
  const fetchFn = options.fetchFn ?? fetch
  const logWarn = options.logWarn

  return ({ baseUrl, onSample, onMemoryBudget, onPrefill, onError }): TensorProbeSourceHandle => {
    const streamUrl = buildPsionicTelemetryStreamUrl(baseUrl, { stride, maxHz })
    if (!streamUrl) {
      const err = new Error(`Refused non-loopback Psionic telemetry stream URL: ${baseUrl}`)
      logWarn?.(err.message)
      onError?.(err)
      return { stop: () => {} }
    }

    let stopped = false
    let activeAbort: AbortController | null = null
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
    let connectTimer: ReturnType<typeof setTimeout> | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let backoffMs = initialReconnectDelayMs

    const clearConnectTimer = (): void => {
      if (connectTimer !== null) {
        clearTimeout(connectTimer)
        connectTimer = null
      }
    }

    const clearReconnectTimer = (): void => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
    }

    const dispatchLine = (rawLine: string): boolean => {
      if (stopped) return false
      const event = parsePsionicTelemetryLine(rawLine)
      if (!event) return false
      switch (event.kind) {
        case "header":
          onMemoryBudget?.(event.memoryBudget)
          return true
        case "prefill":
          onPrefill?.(event.prefill)
          return true
        case "step":
          onSample(event.sample, {
            activeChannel: event.activeChannel,
            totalKernelUs: event.totalKernelUs,
            reqSeq: event.reqSeq,
            seq: event.seq,
            tsMs: event.tsMs
          })
          return true
      }
    }

    const scheduleReconnect = (): void => {
      if (stopped || reconnectTimer !== null) return
      const delay = backoffMs
      backoffMs = Math.min(
        maxReconnectDelayMs,
        Math.max(initialReconnectDelayMs, Math.round(backoffMs * 2))
      )
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (!stopped) {
          void connectOnce()
        }
      }, delay)
      reconnectTimer.unref?.()
    }

    const connectOnce = async (): Promise<void> => {
      if (stopped) return
      const controller = new AbortController()
      activeAbort = controller
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

      clearConnectTimer()
      connectTimer = setTimeout(() => {
        connectTimer = null
        controller.abort(new Error("Psionic telemetry stream connect timeout"))
      }, connectTimeoutMs)
      connectTimer.unref?.()

      try {
        const res = await fetchFn(streamUrl, {
          method: "GET",
          headers: {
            Accept: "application/x-ndjson, text/plain"
          },
          signal: controller.signal
        })
        clearConnectTimer()

        if (stopped || controller.signal.aborted) {
          void res.body?.cancel().catch(() => undefined)
          return
        }

        if (!res.ok) {
          void res.body?.cancel().catch(() => undefined)
          throw new Error(`Psionic telemetry stream returned HTTP ${res.status}`)
        }

        if (!res.body) {
          const text = await res.text()
          if (!stopped && text.length > 0) {
            for (const rawLine of text.split(/\r?\n/)) {
              if (stopped) break
              if (rawLine.trim().length > 0 && dispatchLine(rawLine)) {
                backoffMs = initialReconnectDelayMs
              }
            }
          }
        } else {
          reader = res.body.getReader()
          activeReader = reader
          const decoder = new TextDecoder("utf-8")
          let buffer = ""

          while (!stopped && !controller.signal.aborted) {
            const { done, value } = await reader.read()
            if (stopped || controller.signal.aborted) break

            if (value && value.byteLength > 0) {
              buffer += decoder.decode(value, { stream: true })
              let nlIdx = buffer.indexOf("\n")
              while (nlIdx !== -1 && !stopped) {
                const line = buffer.slice(0, nlIdx).replace(/\r$/, "")
                buffer = buffer.slice(nlIdx + 1)
                if (line.trim().length > 0 && dispatchLine(line)) {
                  backoffMs = initialReconnectDelayMs
                }
                nlIdx = buffer.indexOf("\n")
              }
              if (buffer.length > MAX_NDJSON_LINE_CHARS) {
                buffer = ""
              }
            }

            if (done) {
              buffer += decoder.decode()
              const trailing = buffer.trim()
              if (trailing.length > 0 && !stopped && dispatchLine(trailing)) {
                backoffMs = initialReconnectDelayMs
              }
              break
            }
          }
        }

        if (!stopped) {
          onError?.(new Error("Psionic telemetry stream closed"))
          scheduleReconnect()
        }
      } catch (err) {
        clearConnectTimer()
        if (!stopped) {
          logWarn?.(
            `Psionic telemetry stream disconnected (${err instanceof Error ? err.message : String(err)})`
          )
          onError?.(err)
          scheduleReconnect()
        }
      } finally {
        clearConnectTimer()
        if (reader) {
          try {
            reader.releaseLock()
          } catch {
            // ignore releaseLock error when already cancelled/closed
          }
          if (activeReader === reader) {
            activeReader = null
          }
        }
        if (activeAbort === controller) {
          activeAbort = null
        }
      }
    }

    void connectOnce()

    return {
      stop: () => {
        if (stopped) return
        stopped = true
        clearConnectTimer()
        clearReconnectTimer()
        const abort = activeAbort
        activeAbort = null
        if (abort) {
          try {
            abort.abort()
          } catch {
            // ignore abort errors
          }
        }
        const reader = activeReader
        activeReader = null
        if (reader) {
          void reader.cancel().catch(() => undefined)
        }
      }
    }
  }
}
