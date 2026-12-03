import { formatTurnInfoText } from "@openagentsinc/ui/ai"
import { type ModelPickerOption } from "@openagentsinc/ui/ai"
import {
  type BareConversationItem,
  type BareErgoEndpointStatus,
  type BareFireworksEndpointStatus,
  type BareLocalModelHardware,
  type BareLocalModelSnapshot,
  type BareLocalModelVariant,
  type BareMessage,
  type BareModel,
  type BareModelOption,
  type BareSubqEndpointStatus,
  type BareTurnStats,
  DEFAULT_BARE_MODELS,
  FIREWORKS_DEEPSEEK_WIRE_MODEL,
  parseBareTurnStats
} from "./schemas.ts"
import { ActivityItem, ImageAttachment } from "@openagentsinc/shared/wire.ts"
export { FIREWORKS_DEEPSEEK_WIRE_MODEL }

export const LOCAL_MODEL_TEXT_ONLY_TOOLTIP =
  "Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images."
export const ERGO_MODEL_TEXT_ONLY_TOOLTIP =
  "Amazon Ergo 1.1T is text-only. Switch to Gemini 4 Neon to attach images."
export const ERGO_LOCAL_MODEL_TEXT_ONLY_TOOLTIP =
  "Ergo E32 Maya-S is text-only. Switch to Gemini 4 Neon to attach images."
export const ERGO_MODEL_ID = "psionic/ergo-1.1t"
export const SUBQ_MODEL_ID = "subq/subq-savant-latest"
export const DEFAULT_ERGO_URL_PLACEHOLDER = "http://127.0.0.1:8091/v1"
export const FIREWORKS_DEEPSEEK_MODEL_ID = "fireworks/deepseek-v4p1-flash-1017-ultrafast"
export const BARE_MSG_STATS_STORAGE_KEY = "oa.bare.msgStats.v1"

export const isSubqModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower === "subq" ||
    lower === "savant" ||
    lower === "oa:savant" ||
    lower === "subq-savant" ||
    lower === "subq-savant-latest" ||
    lower === "subq-savant-1.4" ||
    lower.startsWith("subq/") ||
    lower.startsWith("subq-savant-")
  )
}

export const isFireworksModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower === FIREWORKS_DEEPSEEK_MODEL_ID ||
    lower === "deepseek-v4p1-flash-1017-ultrafast" ||
    lower === FIREWORKS_DEEPSEEK_WIRE_MODEL ||
    lower.startsWith("fireworks/") ||
    lower.startsWith("accounts/fireworks/")
  )
}

export const isPsionicErgoLocalModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  const stripped = lower.startsWith("psionic/") ? lower.slice(8) : lower
  return (
    stripped === "ergo-e32-maya-s" ||
    stripped === "ergo-32l-e48-maya-s" ||
    stripped === "ergo-e48-maya-s" ||
    stripped === "ergo-small" ||
    stripped === "ergo-local" ||
    stripped.startsWith("ergo-e32") ||
    stripped.startsWith("ergo-32l") ||
    stripped.startsWith("ergo-e48")
  )
}

export const isPsionicErgoModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  if (isPsionicErgoLocalModel(lower)) return false
  return (
    lower === "ergo-1.1t" ||
    lower === "psionic/ergo-1.1t" ||
    lower === "ergo" ||
    lower === "oa:ergo" ||
    lower === "amazon-fmr/ergo"
  )
}

export const isLocalPsionicModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  if (isPsionicErgoModel(lower) || isPsionicErgoLocalModel(lower)) return false
  return (
    lower === "local" ||
    lower === "oa:local" ||
    lower === "inkling" ||
    lower === "inkling-2-mini" ||
    lower.startsWith("inkling-2-mini-") ||
    lower.startsWith("psionic/")
  )
}

export const isAnyPsionicModel = (modelId: string): boolean =>
  isLocalPsionicModel(modelId) || isPsionicErgoModel(modelId) || isPsionicErgoLocalModel(modelId)

export const psionicTextOnlyTooltip = (modelId: string): string =>
  isPsionicErgoLocalModel(modelId)
    ? ERGO_LOCAL_MODEL_TEXT_ONLY_TOOLTIP
    : isPsionicErgoModel(modelId)
      ? ERGO_MODEL_TEXT_ONLY_TOOLTIP
      : LOCAL_MODEL_TEXT_ONLY_TOOLTIP

export const isCloudAuthBypassModel = (modelId: string): boolean =>
  isAnyPsionicModel(modelId) || isSubqModel(modelId) || isFireworksModel(modelId)

export const formatBareModelDisplayName = (rawModel: string | undefined): string | undefined => {
  const clean = rawModel?.trim() ?? ""
  if (clean.length === 0) return undefined
  if (isSubqModel(clean)) return "SubQ Savant"
  if (isFireworksModel(clean)) {
    const lowerFw = clean.toLowerCase()
    if (lowerFw.includes("deepseek-v4p1-flash")) return "DeepSeek V4.1 Flash Ultra-fast"
    const slashFw = clean.lastIndexOf("/")
    return slashFw >= 0 ? clean.slice(slashFw + 1) : clean
  }
  if (isPsionicErgoLocalModel(clean)) return "Ergo E32 Maya-S"
  if (isPsionicErgoModel(clean)) return "Ergo 1.1T"
  if (isLocalPsionicModel(clean)) return "Inkling 2 Mini"
  const lower = clean.toLowerCase()
  if (lower.endsWith("gemini-4-neon")) return "Gemini 4 Neon"
  if (lower.endsWith("gemini-4-carbon")) return "Gemini 4 Carbon"
  if (lower.endsWith("gemini-4-hydrogen")) return "Gemini 4 Hydrogen"
  if (lower.endsWith("gemini-4-argon")) return "Gemini 4 Argon"
  if (lower.endsWith("gemini-3.8-flash")) return "Gemini 3.8 Flash"
  const slash = clean.lastIndexOf("/")
  return slash >= 0 ? clean.slice(slash + 1) : clean
}

export const bareMsgStatsCacheKey = (conversationId: string, text: string): string => {
  const norm = text.trim().slice(0, 120)
  return `${conversationId.trim()}|${norm.length}|${norm}`
}

export const readCachedBareMsgStats = (
  conversationId: string,
  text: string
): BareTurnStats | undefined => {
  if (typeof window === "undefined" || conversationId.trim().length === 0 || text.trim().length === 0) {
    return undefined
  }
  try {
    const raw = window.localStorage.getItem(BARE_MSG_STATS_STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const key = bareMsgStatsCacheKey(conversationId, text)
    return parseBareTurnStats(parsed[key])
  } catch {
    return undefined
  }
}

export const writeCachedBareMsgStats = (
  conversationId: string,
  text: string,
  stats: BareTurnStats | undefined
): void => {
  if (
    !stats ||
    typeof window === "undefined" ||
    conversationId.trim().length === 0 ||
    text.trim().length === 0
  ) {
    return
  }
  try {
    const raw = window.localStorage.getItem(BARE_MSG_STATS_STORAGE_KEY)
    const parsed: Record<string, BareTurnStats> =
      raw && raw.trim().startsWith("{") ? (JSON.parse(raw) as Record<string, BareTurnStats>) : {}
    const key = bareMsgStatsCacheKey(conversationId, text)
    parsed[key] = stats
    const keys = Object.keys(parsed)
    if (keys.length > 200) {
      for (const oldKey of keys.slice(0, keys.length - 200)) {
        delete parsed[oldKey]
      }
    }
    window.localStorage.setItem(BARE_MSG_STATS_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore localStorage quota errors.
  }
}

export const formatBareMessageMetricsText = (msg: BareMessage): string | undefined => {
  const stats = msg.stats
  const rawModel = stats?.model || msg.model
  const modelLabel = formatBareModelDisplayName(rawModel)
  const providerLabel =
    rawModel && isSubqModel(rawModel)
      ? "SubQ"
      : rawModel && isFireworksModel(rawModel)
        ? "Fireworks"
        : rawModel && isPsionicErgoLocalModel(rawModel)
          ? "Psionic Local"
          : rawModel && isPsionicErgoModel(rawModel)
            ? "Psionic"
            : rawModel && isLocalPsionicModel(rawModel)
              ? "Psionic Local"
              : undefined

  if (!stats) return undefined

  // Reuse formatTurnInfoText from src/ui/ai/Message.ts; ensure tok/s uses exact measured rate
  // when available (e.g. (N-1)/decodeSec or server-measured decodeTokPerSec).
  const syntheticDecodeMs =
    stats.tokPerSec > 0 && stats.outputTokens > 0
      ? Math.max(1, Math.round((stats.outputTokens / stats.tokPerSec) * 1000))
      : stats.decodeMs
  const base = formatTurnInfoText({
    ...(providerLabel ? { providerLabel } : {}),
    ...(modelLabel ? { modelLabel } : {}),
    stats: {
      ttftMs: stats.ttftMs,
      decodeMs: syntheticDecodeMs,
      outputTokens: stats.outputTokens > 0 ? stats.outputTokens : stats.tokPerSec > 0 ? 1 : 0
    }
  })
  if (!base) return undefined
  if (stats.dsparkActive) {
    return `${base} · DSpark`
  }
  return base
}

export const formatBareMessageMetricsTooltip = (msg: BareMessage): string | undefined => {
  const stats = msg.stats
  if (!stats) return undefined
  const parts: Array<string> = []
  if (stats.model) parts.push(`Model: ${stats.model}`)
  if (stats.tokPerSec > 0) parts.push(`Decode: ${stats.tokPerSec.toFixed(1)} tok/s`)
  if (stats.ttftMs > 0) parts.push(`TTFT: ${stats.ttftMs} ms`)
  if (stats.outputTokens > 0) parts.push(`Output: ${stats.outputTokens} tok`)
  if (stats.reasoningTokens && stats.reasoningTokens > 0) {
    parts.push(`Reasoning: ${stats.reasoningTokens} tok`)
  }
  if (stats.promptTokens && stats.promptTokens > 0) {
    parts.push(`Prompt: ${stats.promptTokens} tok`)
  }
  if (stats.cachedTokens && stats.cachedTokens > 0) {
    parts.push(`Cached: ${stats.cachedTokens} tok`)
  }
  if (stats.dsparkActive) {
    parts.push(
      stats.avgAccept !== undefined
        ? `DSpark avg accept: ${stats.avgAccept.toFixed(2)}`
        : "DSpark speculative decode"
    )
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

export const parseLocalModelSnapshot = (raw: unknown): BareLocalModelSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const outer = raw as Record<string, unknown>
  const src =
    typeof outer["snapshot"] === "object" &&
    outer["snapshot"] !== null &&
    !Array.isArray(outer["snapshot"])
      ? (outer["snapshot"] as Record<string, unknown>)
      : outer
  if (
    typeof src["hardware"] !== "object" ||
    src["hardware"] === null ||
    !Array.isArray(src["variants"])
  ) {
    return null
  }
  const hw = src["hardware"] as Record<string, unknown>
  const rawBackend = String(hw["backend"] ?? "none")
  const backend: "metal" | "cuda" | "none" =
    rawBackend === "metal" || rawBackend === "cuda" ? rawBackend : "none"
  const variants: Array<BareLocalModelVariant> = src["variants"]
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => {
      const rawState = String(v["state"] ?? "not_installed")
      const state: BareLocalModelVariant["state"] =
        rawState === "downloading" ||
        rawState === "paused" ||
        rawState === "verifying" ||
        rawState === "ready" ||
        rawState === "error"
          ? rawState
          : "not_installed"
      const rawOverlay = v["overlayKind"]
      const overlayKind: "lora" | "maple" | null =
        rawOverlay === "lora" || rawOverlay === "maple" ? rawOverlay : null
      return {
        id: String(v["id"] ?? ""),
        name: String(v["name"] ?? ""),
        shortLabel: String(v["shortLabel"] ?? v["name"] ?? ""),
        quantization: String(v["quantization"] ?? ""),
        fileName: String(v["fileName"] ?? ""),
        expectedBytes: Number(v["expectedBytes"] ?? 0) || 0,
        minRamGB: Number(v["minRamGB"] ?? 12) || 12,
        minVramGB: Number(v["minVramGB"] ?? 8) || 8,
        isCustom: v["isCustom"] === true,
        baseVariantId: typeof v["baseVariantId"] === "string" ? v["baseVariantId"] : null,
        requiresHFToken: v["requiresHFToken"] === true,
        overlayKind,
        state,
        installed: v["installed"] === true,
        supportedOnHardware: v["supportedOnHardware"] !== false,
        hardwareReason: String(v["hardwareReason"] ?? ""),
        downloadedBytes: Number(v["downloadedBytes"] ?? 0) || 0,
        totalBytes: Number(v["totalBytes"] ?? 0) || 0,
        verifyPct: Number(v["verifyPct"] ?? 0) || 0,
        error: typeof v["error"] === "string" && v["error"].length > 0 ? v["error"] : null
      }
    })
    .filter((v) => v.id.length > 0)

  const dl = (typeof src["download"] === "object" && src["download"] !== null
    ? src["download"]
    : {}) as Record<string, unknown>
  const rawPhase = String(dl["phase"] ?? "idle")
  const phase: "idle" | "downloading" | "verifying" | "paused" =
    rawPhase === "downloading" || rawPhase === "verifying" || rawPhase === "paused"
      ? rawPhase
      : "idle"

  const dspark = (typeof src["dspark"] === "object" && src["dspark"] !== null
    ? src["dspark"]
    : {}) as Record<string, unknown>
  const srv = (typeof src["server"] === "object" && src["server"] !== null
    ? src["server"]
    : {}) as Record<string, unknown>
  const rawSrvState = String(srv["state"] ?? "idle")
  const srvState: "idle" | "starting" | "ready" | "failed" =
    rawSrvState === "starting" || rawSrvState === "ready" || rawSrvState === "failed"
      ? rawSrvState
      : "idle"
  const rawEffort = String(src["reasoningEffort"] ?? "medium")
  const reasoningEffort: "low" | "medium" | "high" =
    rawEffort === "low" || rawEffort === "high" ? rawEffort : "medium"
  const rawDsparkState = String(dspark["state"] ?? (dspark["installed"] === true ? "ready" : "not_installed"))
  const dsparkState: BareLocalModelVariant["state"] =
    rawDsparkState === "downloading" ||
    rawDsparkState === "paused" ||
    rawDsparkState === "verifying" ||
    rawDsparkState === "ready" ||
    rawDsparkState === "error"
      ? rawDsparkState
      : "not_installed"
  const rawTel =
    typeof src["telemetry"] === "object" && src["telemetry"] !== null && !Array.isArray(src["telemetry"])
      ? (src["telemetry"] as Record<string, unknown>)
      : null
  const telemetry =
    rawTel !== null && typeof rawTel["decodeTokPerSec"] === "number"
      ? {
          decodeTokPerSec: Number(rawTel["decodeTokPerSec"]) || 0,
          promptTokens: Number(rawTel["promptTokens"] ?? 0) || 0,
          cachedTokens: Number(rawTel["cachedTokens"] ?? 0) || 0,
          cacheHitRate: Math.max(0, Math.min(1, Number(rawTel["cacheHitRate"] ?? 0) || 0)),
          completionTokens: Number(rawTel["completionTokens"] ?? 0) || 0,
          reasoningTokens: Number(rawTel["reasoningTokens"] ?? 0) || 0,
          prefillMs: Number(rawTel["prefillMs"] ?? 0) || 0,
          decodeMs: Number(rawTel["decodeMs"] ?? 0) || 0,
          elapsedMs: Number(rawTel["elapsedMs"] ?? 0) || 0,
          dsparkActive: rawTel["dsparkActive"] === true,
          costUsd: 0,
          atMs: Number(rawTel["atMs"] ?? 0) || 0
        }
      : null

  return {
    hardware: {
      probed: hw["probed"] !== false,
      supported: hw["supported"] === true || hw["ok"] === true,
      verdict: String(hw["verdict"] ?? "LM_HW_NO_GPU"),
      reason: String(hw["reason"] ?? ""),
      backend,
      deviceName: String(hw["deviceName"] ?? ""),
      unifiedMemory: hw["unifiedMemory"] === true,
      systemRamGB: Number(hw["systemRamGB"] ?? 0) || 0,
      gpuVramTotalGB: Number(hw["gpuVramTotalGB"] ?? 0) || 0,
      appleFamily: Number(hw["appleFamily"] ?? 0) || 0,
      smMajor: Number(hw["smMajor"] ?? 0) || 0,
      smMinor: Number(hw["smMinor"] ?? 0) || 0,
      recommendedCtx: Number(hw["recommendedCtx"] ?? 32768) || 32768,
      recommendedVariantId: String(hw["recommendedVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
      freeDiskBytes: Number(hw["freeDiskBytes"] ?? 0) || 0,
      binaryAvailable: hw["binaryAvailable"] !== false,
      probeError:
        typeof hw["probeError"] === "string" && hw["probeError"].length > 0
          ? hw["probeError"]
          : null
    },
    activeVariantId: String(src["activeVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
    selectedVariantId: String(src["selectedVariantId"] ?? ""),
    contextTokens: Number(src["contextTokens"] ?? 0) || 0,
    effectiveContextTokens: Number(src["effectiveContextTokens"] ?? 32768) || 32768,
    reasoningEffort,
    prewarm: src["prewarm"] !== false,
    variants,
    download: {
      active: dl["active"] === true,
      variantId: typeof dl["variantId"] === "string" ? dl["variantId"] : null,
      phase,
      downloadedBytes: Number(dl["downloadedBytes"] ?? 0) || 0,
      totalBytes: Number(dl["totalBytes"] ?? 0) || 0,
      pct: Math.max(0, Math.min(100, Number(dl["pct"] ?? 0) || 0)),
      bytesPerSec: Number(dl["bytesPerSec"] ?? 0) || 0,
      etaSeconds:
        typeof dl["etaSeconds"] === "number" && Number.isFinite(dl["etaSeconds"])
          ? Math.max(0, Math.round(dl["etaSeconds"]))
          : null,
      verifyPct: Math.max(0, Math.min(100, Number(dl["verifyPct"] ?? 0) || 0))
    },
    verifyPct: Math.max(0, Math.min(100, Number(src["verifyPct"] ?? dl["verifyPct"] ?? 0) || 0)),
    dspark: {
      enabled: dspark["enabled"] !== false,
      installed: dspark["installed"] === true,
      active: dspark["active"] === true,
      state: dsparkState,
      fileName: String(dspark["fileName"] ?? "mtp.safetensors"),
      expectedBytes: Number(dspark["expectedBytes"] ?? 635_801_416) || 635_801_416,
      downloadedBytes: Number(dspark["downloadedBytes"] ?? 0) || 0,
      verifyPct: Math.max(0, Math.min(100, Number(dspark["verifyPct"] ?? 0) || 0)),
      sha256: String(dspark["sha256"] ?? ""),
      description: String(
        dspark["description"] ?? "Optional DSpark MTP speculative draft head for Inkling 2 Mini"
      ),
      error: typeof dspark["error"] === "string" && dspark["error"].length > 0 ? dspark["error"] : null
    },
    server: {
      state: srvState,
      port: typeof srv["port"] === "number" && Number.isFinite(srv["port"]) ? srv["port"] : null,
      baseUrl: typeof srv["baseUrl"] === "string" ? srv["baseUrl"] : null,
      engine: typeof srv["engine"] === "string" ? srv["engine"] : null,
      ctx: typeof srv["ctx"] === "number" && Number.isFinite(srv["ctx"]) ? srv["ctx"] : null,
      modelId: typeof srv["modelId"] === "string" ? srv["modelId"] : null,
      modelFile: typeof srv["modelFile"] === "string" ? srv["modelFile"] : null,
      loraFile: String(srv["loraFile"] ?? ""),
      dsparkActive: srv["dsparkActive"] === true,
      error: typeof srv["error"] === "string" && srv["error"].length > 0 ? srv["error"] : null
    },
    telemetry,
    logPath: String(src["logPath"] ?? ""),
    modelsRootDir: String(src["modelsRootDir"] ?? ""),
    hfTokenConfigured: src["hfTokenConfigured"] === true
  }
}

export const formatLocalBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`
  return `${Math.round(bytes)} B`
}

export const formatLocalSpeed = (bytesPerSec: number): string => {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 MB/s"
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(1)} MB/s`
  return `${Math.round(bytesPerSec / 1_000)} KB/s`
}

export const formatLocalEta = (etaSeconds: number | null): string => {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds <= 0) return ""
  const total = Math.ceil(etaSeconds)
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

export const formatLocalHardwareSummary = (hw: BareLocalModelHardware): string => {
  if (hw.backend === "metal") {
    const dev = hw.deviceName || "Apple Silicon"
    const mem = hw.systemRamGB > 0 ? `${hw.systemRamGB} GB unified` : "Unified memory"
    return `${dev} · ${mem} · Psionic Metal`
  }
  if (hw.backend === "cuda") {
    const dev = hw.deviceName || "NVIDIA GPU"
    const vram = hw.gpuVramTotalGB > 0 ? `${hw.gpuVramTotalGB} GB VRAM` : "CUDA GPU"
    return `${dev} · ${vram} · Psionic CUDA`
  }
  return hw.reason || "No supported local GPU detected."
}

export const formatServerEngineLabel = (engine: string | null, backend: string): string => {
  if (engine === "psionic-metal" || backend === "metal") return "Psionic Metal"
  if (engine === "psionic-cuda" || backend === "cuda") return "Psionic CUDA"
  return "Psionic"
}

export const formatContextK = (ctx: number | null): string => {
  if (!ctx || !Number.isFinite(ctx) || ctx <= 0) return ""
  return `${Math.round(ctx / 1024)}K ctx`
}

export const syncAvailableModelsWithLocalSnapshot = (
  models: ReadonlyArray<BareModelOption>,
  lm: BareLocalModelSnapshot | null,
  ergoStatus?: BareErgoEndpointStatus | null,
  subqStatus?: BareSubqEndpointStatus | null,
  fireworksStatus?: BareFireworksEndpointStatus | null
): Array<BareModelOption> => {
  const base = models.length > 0 ? [...models] : [...DEFAULT_BARE_MODELS]
  if (fireworksStatus !== undefined && fireworksStatus !== null) {
    const fwCtx =
      fireworksStatus.maxCtx && fireworksStatus.maxCtx >= 4096
        ? fireworksStatus.maxCtx
        : 1_048_576
    const fwEntry: BareModelOption = {
      id: FIREWORKS_DEEPSEEK_MODEL_ID,
      name: "DeepSeek V4.1 Flash Ultra-fast (Fireworks)",
      contextLimit: fwCtx,
      outputLimit: 16_000,
      local: false,
      ready: Boolean(
        fireworksStatus.reachable ||
          (fireworksStatus.hasApiKey && fireworksStatus.checkedAtMs === 0)
      )
    }
    const existingFwIdx = base.findIndex((m) => isFireworksModel(m.id))
    if (existingFwIdx >= 0) {
      base[existingFwIdx] = { ...base[existingFwIdx]!, ...fwEntry }
    } else {
      base.push(fwEntry)
    }
  }
  if (lm !== null) {
    const activeVariant = lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
    const ready = Boolean(
      lm.hardware.supported && activeVariant && activeVariant.installed && activeVariant.supportedOnHardware
    )
    const ctx = Math.max(4096, lm.effectiveContextTokens || 32768)
    const out = Math.min(8192, Math.floor(ctx / 4))
    const localEntry: BareModelOption = {
      id: "psionic/inkling-2-mini",
      name: "Inkling 2 Mini (Local · $0)",
      contextLimit: ctx,
      outputLimit: out,
      local: true,
      ready
    }
    const existingIdx = base.findIndex((m) => isLocalPsionicModel(m.id))
    if (existingIdx >= 0) {
      base[existingIdx] = { ...base[existingIdx]!, ...localEntry }
    } else {
      base.push(localEntry)
    }
  }
  if (ergoStatus !== undefined && ergoStatus !== null) {
    const ergoCtx = ergoStatus.maxCtx && ergoStatus.maxCtx >= 4096 ? ergoStatus.maxCtx : 131_072
    const ergoEntry: BareModelOption = {
      id: ERGO_MODEL_ID,
      name: "Amazon Ergo 1.1T (Psionic)",
      contextLimit: ergoCtx,
      outputLimit: Math.min(16_384, Math.floor(ergoCtx / 2)),
      local: false,
      ready: ergoStatus.reachable
    }
    const existingErgoIdx = base.findIndex((m) => isPsionicErgoModel(m.id))
    if (existingErgoIdx >= 0) {
      base[existingErgoIdx] = { ...base[existingErgoIdx]!, ...ergoEntry }
    } else {
      base.push(ergoEntry)
    }
  }
  if (subqStatus !== undefined && subqStatus !== null) {
    const subqEntry: BareModelOption = {
      id: SUBQ_MODEL_ID,
      name: "SubQ Savant",
      contextLimit: 4_000_000,
      outputLimit: 128_000,
      local: false,
      ready: subqStatus.configured
    }
    const existingSubqIdx = base.findIndex((m) => isSubqModel(m.id))
    if (existingSubqIdx >= 0) {
      base[existingSubqIdx] = { ...base[existingSubqIdx]!, ...subqEntry }
    } else {
      base.push(subqEntry)
    }
  }
  return base
}

export const buildBareModelPickerOptions = (model: BareModel): Array<ModelPickerOption> => {
  const source = syncAvailableModelsWithLocalSnapshot(
    model.availableModels.length > 0 ? model.availableModels : DEFAULT_BARE_MODELS,
    model.localModel,
    model.ergoStatus,
    model.subqStatus,
    model.fireworksStatus
  )
  const lm = model.localModel
  const ergo = model.ergoStatus
  const subq = model.subqStatus
  const fw = model.fireworksStatus
  const activeVariant = lm
    ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
    : null

  return source.map((m): ModelPickerOption => {
    if (isSubqModel(m.id)) {
      const configured = Boolean(subq?.configured ?? m.ready)
      const reachable = Boolean(subq?.reachable)
      const statusBadge = reachable
        ? "Connected"
        : configured
          ? "API Key Set"
          : "Add API Key"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "info"
          : "warning"
      return {
        id: m.id,
        name: m.name || "SubQ Savant",
        providerId: "subq",
        providerName: "SubQ",
        contextLimit: m.contextLimit ?? 4_000_000,
        outputLimit: m.outputLimit ?? 128_000,
        local: false,
        ready: configured,
        supported: true,
        costBadge: "BYOK",
        statusBadge,
        statusTone,
        detailNote: "4M context · SubQ API (BYOK)",
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: ["subq", "savant", "4m", "byok", "openai-compatible"]
      }
    }
    if (isFireworksModel(m.id)) {
      const reachable = Boolean(fw?.reachable ?? m.ready)
      const configured = Boolean(fw?.hasApiKey || fw?.configured)
      const statusBadge = reachable
        ? "Connected"
        : configured
          ? fw?.error
            ? "Auth error"
            : "Checking"
          : "Add API key"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "warning"
          : "info"
      const detailParts = ["DeepSeek V4.1 Flash Ultra-fast"]
      if (configured) detailParts.push("Fireworks API · BYOK")
      else detailParts.push("Add Fireworks API key in Settings")
      return {
        id: m.id,
        name: m.name,
        providerId: "fireworks",
        providerName: "Fireworks AI",
        contextLimit: m.contextLimit ?? fw?.maxCtx ?? 1_048_576,
        outputLimit: m.outputLimit ?? 16_000,
        local: false,
        ready: reachable,
        supported: true,
        costBadge: "BYOK",
        statusBadge,
        statusTone,
        detailNote: detailParts.join(" · "),
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: [
          "fireworks",
          "deepseek",
          "v4.1",
          "v4p1",
          "flash",
          "1017",
          "ultrafast",
          "ultra-fast",
          "byok",
          "fast"
        ]
      }
    }
    if (isPsionicErgoLocalModel(m.id)) {
      const ready = Boolean(m.ready)
      return {
        id: m.id,
        name: m.name,
        providerId: "psionic",
        providerName: "Local · Psionic",
        contextLimit: m.contextLimit ?? 32_768,
        outputLimit: m.outputLimit ?? 8_192,
        local: true,
        ready,
        supported: true,
        costBadge: "$0",
        statusBadge: ready ? "Metal 4 · DSpark" : "Not Installed",
        statusTone: ready ? "success" : "neutral",
        detailNote: ready
          ? "155B-A36B Sub-MoE · Zero-copy QPack + DSpark · Offline"
          : "Place Ergo-E32-Maya-S in ~/.openagents/models/ergo-e32-maya-s",
        supportsImages: false,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: [
          "ergo",
          "e32",
          "maya",
          "small",
          "local",
          "offline",
          "metal",
          "psionic",
          "dspark",
          "qpack"
        ]
      }
    }
    if (isPsionicErgoModel(m.id)) {
      const reachable = Boolean(ergo?.reachable ?? m.ready)
      const configured = Boolean(ergo?.configured)
      const gpusLabel = ergo?.gpus ? `${ergo.gpus}× GPU` : "Psionic"
      const statusBadge = reachable
        ? `Connected · ${gpusLabel}`
        : configured
          ? "Offline"
          : "Configure URL"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "warning"
          : "info"
      const detailParts = ["1.1T MoE · DSpark"]
      if (ergo?.url) detailParts.push(ergo.url)
      else detailParts.push("Connect Psionic Ergo server in Settings")
      return {
        id: m.id,
        name: m.name,
        providerId: "psionic",
        providerName: "Psionic · Ergo 1.1T",
        contextLimit: m.contextLimit ?? ergo?.maxCtx ?? 131_072,
        outputLimit: m.outputLimit ?? 16_384,
        local: false,
        ready: reachable,
        supported: true,
        costBadge: "$0",
        statusBadge,
        statusTone,
        detailNote: detailParts.join(" · "),
        supportsImages: false,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: ["ergo", "amazon", "1.1t", "psionic", "dspark", "moe", "a100", "tpu"]
      }
    }

    const isLocal = m.local === true || isLocalPsionicModel(m.id)
    if (!isLocal) {
      return {
        id: m.id,
        name: m.name,
        providerId: "google",
        providerName: "OpenAgents Cloud",
        contextLimit: m.contextLimit ?? 1_000_000,
        outputLimit: m.outputLimit ?? 65_536,
        local: false,
        ready: true,
        supported: true,
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        detailNote: "OpenAgents Cloud · USD credits"
      }
    }

    const hwSupported = lm ? lm.hardware.supported : true
    const dl = lm?.download ?? null
    const isDownloading = dl?.phase === "downloading"
    const isVerifying = dl?.phase === "verifying"
    const isPaused = dl?.phase === "paused"
    const isRunning = lm?.server.state === "ready"
    const isStarting = lm?.server.state === "starting"
    const installed = Boolean(activeVariant?.installed ?? m.ready)

    let statusBadge: string | undefined
    let statusTone: ModelPickerOption["statusTone"] = "neutral"
    if (lm && !hwSupported) {
      statusBadge = "Unsupported"
      statusTone = "warning"
    } else if (isDownloading && dl) {
      statusBadge = `Downloading ${Math.round(dl.pct)}%`
      statusTone = "info"
    } else if (isVerifying && dl) {
      statusBadge = `Verifying ${Math.round(dl.verifyPct)}%`
      statusTone = "info"
    } else if (isPaused) {
      statusBadge = "Paused"
      statusTone = "warning"
    } else if (isStarting) {
      statusBadge = "Starting…"
      statusTone = "info"
    } else if (isRunning) {
      statusBadge = "Running"
      statusTone = "success"
    } else if (installed) {
      statusBadge = "Ready"
      statusTone = "success"
    } else if (lm !== null) {
      statusBadge = "Download"
      statusTone = "info"
    }

    const variantDetail = activeVariant
      ? `${activeVariant.name}${activeVariant.expectedBytes > 0 ? ` (${formatLocalBytes(activeVariant.expectedBytes)})` : ""}`
      : "Local weights"
    const hardwareSummary = lm && lm.hardware.probed ? formatLocalHardwareSummary(lm.hardware) : undefined

    return {
      id: m.id,
      name: m.name,
      providerId: "psionic",
      providerName: "Local · Psionic",
      contextLimit: m.contextLimit ?? lm?.effectiveContextTokens ?? 32_768,
      outputLimit: m.outputLimit ?? 8_192,
      local: true,
      ready: installed && hwSupported,
      supported: hwSupported,
      costBadge: "$0",
      ...(statusBadge !== undefined ? { statusBadge, statusTone } : {}),
      ...(hardwareSummary !== undefined ? { hardwareSummary } : {}),
      detailNote: `${variantDetail} · Text-only`,
      supportsImages: false,
      supportsTools: true,
      supportsReasoning: true,
      searchTokens: [
        "inkling",
        "psionic",
        "local",
        "offline",
        "free",
        "$0",
        ...(activeVariant ? [activeVariant.id, activeVariant.name] : [])
      ]
    }
  })
}

export const defaultSidebarOpen = (): boolean => {
  if (typeof document !== "undefined") {
    const mobileOs = document.documentElement?.getAttribute("data-mobile-os")
    if (mobileOs === "ios" || mobileOs === "android") return false
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth >= 768
  }
  return true
}

export const isNarrowViewport = (): boolean => {
  if (typeof document !== "undefined") {
    const mobileOs = document.documentElement?.getAttribute("data-mobile-os")
    if (mobileOs === "ios" || mobileOs === "android") return true
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth < 768
  }
  return false
}

export const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const OPAQUE_ID_SEG_RE = /^(?:cnv|conv|ses|sess|trn|s)[_-][a-z0-9_-]{6,}$/i
export const HEX_HASH_SEG_RE = /^[0-9a-f]{16,}$/i

export const meaningfulWorkspaceLabel = (workspace: string, convId: string): string => {
  const cleaned = workspace.trim().replace(/[\\/]+$/, "")
  if (cleaned.length === 0) return ""
  const parts = cleaned.split(/[\\/]/).filter((part) => part.length > 0)
  const leaf = parts[parts.length - 1] ?? ""
  const lower = leaf.toLowerCase()
  if (
    leaf.length === 0 ||
    leaf === convId ||
    lower === "workspace" ||
    lower === "tmp" ||
    lower === "cloud" ||
    UUID_SEG_RE.test(leaf) ||
    OPAQUE_ID_SEG_RE.test(leaf) ||
    HEX_HASH_SEG_RE.test(leaf)
  ) {
    return ""
  }
  return leaf
}

export const formatRelativeAge = (updatedMs: number): string => {
  if (updatedMs < 1_700_000_000_000) return ""
  const minuteBucketNow = Math.floor(Date.now() / 60_000) * 60_000
  const diffMs = Math.max(0, minuteBucketNow - updatedMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return `${months}mo`
}

export const formatBareConversationTitle = (conv: BareConversationItem): string => {
  const trimmed = conv.title.trim()
  if (trimmed.length > 0) return trimmed
  return "New chat"
}

export const formatBareConversationMeta = (conv: BareConversationItem): string => {
  const parts: Array<string> = []
  const age = formatRelativeAge(conv.updatedMs)
  if (age.length > 0) parts.push(age)
  const ws = meaningfulWorkspaceLabel(conv.workspace, conv.id)
  if (ws.length > 0) parts.push(ws)
  return parts.join(" · ")
}

export const upsertConversationChronological = (
  list: ReadonlyArray<BareConversationItem>,
  item: BareConversationItem
): ReadonlyArray<BareConversationItem> => {
  const rest = list.filter((c) => c.id !== item.id)
  return [item, ...rest].sort((a, b) => b.updatedMs - a.updatedMs)
}

export const mergeConversationsChronological = (
  remote: ReadonlyArray<BareConversationItem>,
  local: ReadonlyArray<BareConversationItem>
): ReadonlyArray<BareConversationItem> => {
  const byId = new Map<string, BareConversationItem>()
  for (const item of remote) {
    byId.set(item.id, item)
  }
  for (const item of local) {
    const existing = byId.get(item.id)
    if (!existing || item.updatedMs > existing.updatedMs) {
      byId.set(item.id, item)
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedMs - a.updatedMs)
}

export const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
}


export const toBareMessages = (
  saved: ReadonlyArray<{
    readonly id: string
    readonly role: "user" | "assistant"
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly activity: ReadonlyArray<ActivityItem>
    readonly errorText: string
    readonly createdMs: number
    readonly streaming?: boolean | undefined
  }>,
  conversationId = ""
): ReadonlyArray<BareMessage> =>
  saved.map((m) => {
    const cachedStats =
      m.role === "assistant" && conversationId.length > 0
        ? readCachedBareMsgStats(conversationId, m.text)
        : undefined
    return {
      id: m.id,
      role: m.role,
      text: m.text,
      rawText: m.text,
      ...(m.attachments && m.attachments.length > 0 ? { attachments: [...m.attachments] } : {}),
      activity: [...m.activity],
      errorText: m.errorText,
      startedAtMs: m.createdMs,
      durationMs: null,
      ...(cachedStats?.model ? { model: cachedStats.model } : {}),
      ...(cachedStats !== undefined ? { stats: cachedStats } : {}),
      streaming: m.streaming === true,
      fadeActive: false
    }
  })

export const mergeBareMessageClientMetadata = (
  existing: ReadonlyArray<BareMessage>,
  incoming: ReadonlyArray<BareMessage>,
  conversationId: string
): ReadonlyArray<BareMessage> => {
  const byId = new Map<string, BareMessage>()
  const assistantByNormText = new Map<string, Array<BareMessage>>()
  for (const msg of existing) {
    byId.set(msg.id, msg)
    if (msg.role === "assistant" && (msg.stats !== undefined || msg.model !== undefined)) {
      const norm = msg.text.trim()
      if (norm.length > 0) {
        const bucket = assistantByNormText.get(norm)
        if (bucket) bucket.push(msg)
        else assistantByNormText.set(norm, [msg])
      }
    }
  }
  const usedExisting = new Set<BareMessage>()
  return incoming.map((msg, idx) => {
    if (msg.role !== "assistant") return msg
    const idMatch = byId.get(msg.id)
    const idxCandidate = existing[idx]
    const norm = msg.text.trim()
    let prev: BareMessage | undefined
    if (idMatch && idMatch.role === "assistant" && !usedExisting.has(idMatch)) {
      prev = idMatch
    } else if (
      idxCandidate &&
      idxCandidate.role === "assistant" &&
      !usedExisting.has(idxCandidate) &&
      (idxCandidate.stats !== undefined || idxCandidate.model !== undefined) &&
      (norm.length === 0 || idxCandidate.text.trim() === norm)
    ) {
      prev = idxCandidate
    } else if (norm.length > 0) {
      const bucket = assistantByNormText.get(norm)
      prev = bucket?.find((candidate) => !usedExisting.has(candidate))
    }
    if (prev) usedExisting.add(prev)

    const stats =
      msg.stats ??
      prev?.stats ??
      (conversationId.length > 0 ? readCachedBareMsgStats(conversationId, msg.text) : undefined)
    if (msg.stats === undefined && prev?.stats !== undefined && conversationId.length > 0) {
      writeCachedBareMsgStats(conversationId, msg.text, prev.stats)
    }
    const model = msg.model ?? prev?.model ?? stats?.model
    const durationMs = msg.durationMs ?? prev?.durationMs ?? null
    const firstTokenAtMs = msg.firstTokenAtMs ?? prev?.firstTokenAtMs
    if (
      stats === msg.stats &&
      model === msg.model &&
      durationMs === msg.durationMs &&
      firstTokenAtMs === msg.firstTokenAtMs
    ) {
      return msg
    }
    return {
      ...msg,
      durationMs,
      ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(stats !== undefined ? { stats } : {})
    }
  })
}

