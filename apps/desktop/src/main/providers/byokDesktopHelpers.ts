// Firm reason: 6 (Electron main BYOK/local provider selection helpers, API key resolution, endpoint probes, and model list builder).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
  DEFAULT_ERGO_OUTPUT_TOKENS,
  DEFAULT_FIREWORKS_CONTEXT_TOKENS,
  DEFAULT_FIREWORKS_OUTPUT_TOKENS,
  DEFAULT_PSIONIC_MODEL_ID,
  DEFAULT_SUBQ_BASE_URL,
  DEFAULT_SUBQ_MODEL_ID,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
  FIREWORKS_DEFAULT_BASE_URL,
  FIREWORKS_PROVIDER_ID,
  OPENAGENTS_NEON_MODELS,
  PSIONIC_ERGO_LOCAL_MODEL_ID,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  SUBQ_CONTEXT_TOKENS,
  SUBQ_OUTPUT_TOKENS,
  SUBQ_PROVIDER_ID,
  isFireworksModelId,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  isSubqModelId,
  parseModelRef,
  resolveFireworksModelsUrl,
  resolvePsionicErgoHealthUrl,
  resolveSubqBaseUrl,
  resolveSubqModelsUrl,
  type EngineImageAttachment
} from "@openagentsinc/agent"
import type {
  DesktopModelOption,
  ErgoEndpointStatus,
  FireworksApiKeySource,
  FireworksEndpointStatus,
  LocalModelSnapshot,
  SubqEndpointStatus
} from "../../shared/ipc.ts"
import { resolveErgoLocalPaths } from "../psionic/ergo-local.ts"
import type { DesktopPrefs, getSharedDesktopStore } from "../storage.ts"
import { resolveDevRepoRoot } from "../workspace/workingDirSwitcher.ts"

export const LOCAL_MODEL_OPTION_ID = `${PSIONIC_PROVIDER_ID}/${DEFAULT_PSIONIC_MODEL_ID}`
export const ERGO_MODEL_OPTION_ID = `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`
export const ERGO_LOCAL_MODEL_OPTION_ID = `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_LOCAL_MODEL_ID}`
export const SUBQ_MODEL_OPTION_ID = `${SUBQ_PROVIDER_ID}/${DEFAULT_SUBQ_MODEL_ID}`
export const FIREWORKS_MODEL_OPTION_ID = `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`
export const ERGO_API_KEY_SECRET_NAME = "psionic.ergo.apiKey"
export const SUBQ_API_KEY_SECRET_NAME = "subq.apiKey"
export const FIREWORKS_API_KEY_SECRET_NAME = "fireworks.apiKey"

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

export function sanitizeImageAttachments(raw: unknown): ReadonlyArray<EngineImageAttachment> {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const out: Array<EngineImageAttachment> = []
  for (const item of raw) {
    if (out.length >= 4) break
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const rawMime = String(rec["mimeType"] ?? rec["mime_type"] ?? "").trim().toLowerCase()
    const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) continue
    let data = String(rec["data"] ?? "").trim()
    if (data.startsWith("data:")) {
      const comma = data.indexOf(",")
      if (comma >= 0) data = data.slice(comma + 1)
    }
    if (!data || Buffer.byteLength(data, "utf8") > 524_288) continue
    const rawName = String(rec["name"] ?? "").trim()
    out.push({
      mimeType,
      data,
      ...(rawName.length > 0 ? { name: rawName.slice(0, 128) } : {})
    })
  }
  return out
}

export function isSubqModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === SUBQ_PROVIDER_ID || isSubqModelId(modelId)
}

export function isErgoModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === PSIONIC_PROVIDER_ID && isPsionicErgoModelId(String(ref.id))
}

export function isErgoLocalModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === PSIONIC_PROVIDER_ID && isPsionicErgoLocalModelId(String(ref.id))
}

export function isLocalModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return (
    ref.providerID === PSIONIC_PROVIDER_ID &&
    !isPsionicErgoModelId(String(ref.id)) &&
    !isPsionicErgoLocalModelId(String(ref.id))
  )
}

export function isFireworksModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === FIREWORKS_PROVIDER_ID || isFireworksModelId(modelId)
}

export function isTextOnlyModelSelection(modelId: string): boolean {
  return (
    isLocalModelSelection(modelId) ||
    isErgoModelSelection(modelId) ||
    isErgoLocalModelSelection(modelId)
  )
}

export function shouldBypassCloudAuthForSubmit(selectedModel: string): boolean {
  return (
    isLocalModelSelection(selectedModel) ||
    isErgoModelSelection(selectedModel) ||
    isErgoLocalModelSelection(selectedModel) ||
    isSubqModelSelection(selectedModel) ||
    isFireworksModelSelection(selectedModel)
  )
}

function readOpenCodeFireworksApiKey(
  env: Record<string, string | undefined> = process.env
): string | null {
  const candidates: Array<string> = []
  const xdgData = env["XDG_DATA_HOME"]?.trim()
  if (xdgData) {
    candidates.push(path.join(xdgData, "opencode", "auth.json"))
  }
  candidates.push(path.join(os.homedir(), ".local", "share", "opencode", "auth.json"))
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
      const fw = parsed["fireworks"]
      if (fw && typeof fw === "object" && !Array.isArray(fw)) {
        const key = (fw as Record<string, unknown>)["key"]
        if (typeof key === "string" && key.trim().length > 0) {
          return key.trim()
        }
      }
    } catch {
      // ignore unreadable auth files
    }
  }
  return null
}

export function resolveFireworksApiKey(
  store: Pick<ReturnType<typeof getSharedDesktopStore>, "getSecret">,
  cipher?: {
    readonly isEncryptionAvailable: () => boolean
    readonly encryptString: (plainText: string) => Buffer
    readonly decryptString: (encrypted: Buffer) => string
  },
  env: Record<string, string | undefined> = process.env
): { readonly apiKey: string | null; readonly source: FireworksApiKeySource } {
  const stored = store.getSecret(FIREWORKS_API_KEY_SECRET_NAME, cipher)?.trim()
  if (stored && stored.length > 0) {
    return { apiKey: stored, source: "desktop_secret" }
  }
  const envKey = (env["FIREWORKS_API_KEY"] ?? "").trim()
  if (envKey.length > 0) {
    return { apiKey: envKey, source: "env" }
  }
  const openCodeKey = readOpenCodeFireworksApiKey(env)
  if (openCodeKey && openCodeKey.length > 0) {
    return { apiKey: openCodeKey, source: "opencode_auth" }
  }
  return { apiKey: null, source: "none" }
}

export function makeDefaultFireworksEndpointStatus(
  hasApiKey: boolean,
  keySource: FireworksApiKeySource = hasApiKey ? "desktop_secret" : "none",
  baseUrl: string = FIREWORKS_DEFAULT_BASE_URL
): FireworksEndpointStatus {
  const trimmedBase = baseUrl.trim() || FIREWORKS_DEFAULT_BASE_URL
  return {
    baseUrl: trimmedBase,
    configured: hasApiKey,
    reachable: false,
    model: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
    wireModel: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
    maxCtx: DEFAULT_FIREWORKS_CONTEXT_TOKENS,
    latencyMs: null,
    error: null,
    hasApiKey,
    keySource,
    checkedAtMs: 0
  }
}

export async function probeFireworksEndpoint(opts?: {
  readonly baseUrl?: string | null | undefined
  readonly apiKey?: string | null | undefined
  readonly keySource?: FireworksApiKeySource | undefined
}): Promise<FireworksEndpointStatus> {
  const baseUrl = (opts?.baseUrl?.trim() || FIREWORKS_DEFAULT_BASE_URL).replace(/\/+$/, "")
  const key = opts?.apiKey?.trim() ?? ""
  const hasApiKey = key.length > 0
  const keySource: FireworksApiKeySource = opts?.keySource ?? (hasApiKey ? "desktop_secret" : "none")
  const checkedAtMs = Date.now()
  if (!hasApiKey) {
    return {
      ...makeDefaultFireworksEndpointStatus(false, "none", baseUrl),
      checkedAtMs
    }
  }
  let modelsUrl: string
  try {
    modelsUrl = resolveFireworksModelsUrl(baseUrl)
  } catch (err) {
    return {
      ...makeDefaultFireworksEndpointStatus(true, keySource, baseUrl),
      error: err instanceof Error ? err.message : String(err),
      checkedAtMs
    }
  }
  const t0 = performance.now()
  try {
    const resp = await fetch(modelsUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: key.toLowerCase().startsWith("bearer ") ? key : `Bearer ${key}`
      },
      signal: AbortSignal.timeout(4000)
    })
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    if (!resp.ok) {
      const errorMsg =
        resp.status === 401 || resp.status === 403
          ? "Invalid Fireworks API key (HTTP " + resp.status + ")."
          : `HTTP ${resp.status} from ${modelsUrl}`
      return {
        baseUrl,
        configured: true,
        reachable: false,
        model: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
        wireModel: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
        maxCtx: DEFAULT_FIREWORKS_CONTEXT_TOKENS,
        latencyMs,
        error: errorMsg,
        hasApiKey: true,
        keySource,
        checkedAtMs
      }
    }
    let maxCtx = DEFAULT_FIREWORKS_CONTEXT_TOKENS
    try {
      const parsed = (await resp.json()) as { readonly data?: unknown }
      if (Array.isArray(parsed?.data)) {
        for (const entry of parsed.data) {
          if (typeof entry !== "object" || entry === null) continue
          const rec = entry as Record<string, unknown>
          const id = String(rec["id"] ?? "").toLowerCase()
          if (id.includes("deepseek-v4p1-flash")) {
            const ctx = Number(rec["context_length"])
            if (Number.isFinite(ctx) && ctx >= 4096) {
              maxCtx = Math.floor(ctx)
              break
            }
          }
        }
      }
    } catch {
      // Non-JSON or unexpected payload still means the key authenticated cleanly.
    }
    return {
      baseUrl,
      configured: true,
      reachable: true,
      model: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
      wireModel: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
      maxCtx,
      latencyMs,
      error: null,
      hasApiKey: true,
      keySource,
      checkedAtMs
    }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    return {
      baseUrl,
      configured: true,
      reachable: false,
      model: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
      wireModel: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
      maxCtx: DEFAULT_FIREWORKS_CONTEXT_TOKENS,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
      hasApiKey: true,
      keySource,
      checkedAtMs
    }
  }
}

export function shouldEnterOfflineLocalOnlyMode(input: {
  readonly offline: boolean
  readonly selectedModel: string
  readonly hasInstalledLocalWeights: boolean
}): boolean {
  if (!input.offline) return false
  return (
    input.hasInstalledLocalWeights ||
    isLocalModelSelection(input.selectedModel) ||
    isErgoModelSelection(input.selectedModel) ||
    isErgoLocalModelSelection(input.selectedModel) ||
    isSubqModelSelection(input.selectedModel) ||
    isFireworksModelSelection(input.selectedModel)
  )
}

export function resolveEffectiveErgoEndpointUrl(prefs: DesktopPrefs): string {
  return prefs.ergoEndpointUrl.trim() || process.env["OA_PSIONIC_ERGO_URL"]?.trim() || ""
}

export function makeDefaultErgoEndpointStatus(
  url: string,
  hasApiKey: boolean
): ErgoEndpointStatus {
  const trimmed = url.trim()
  return {
    url: trimmed,
    configured: trimmed.length > 0,
    reachable: false,
    model: null,
    backend: null,
    gpus: null,
    specK: null,
    maxCtx: null,
    latencyMs: null,
    error: null,
    hasApiKey,
    checkedAtMs: 0
  }
}

export async function probeErgoEndpoint(
  rawUrl: string,
  opts?: { readonly apiKey?: string | null | undefined; readonly hasApiKey?: boolean | undefined }
): Promise<ErgoEndpointStatus> {
  const trimmed = rawUrl.trim()
  const hasApiKey = Boolean(opts?.hasApiKey ?? (opts?.apiKey && opts.apiKey.trim().length > 0))
  const checkedAtMs = Date.now()
  if (trimmed.length === 0) {
    return makeDefaultErgoEndpointStatus("", hasApiKey)
  }
  let healthUrl: string
  try {
    healthUrl = resolvePsionicErgoHealthUrl(trimmed)
  } catch (err) {
    return {
      url: trimmed,
      configured: true,
      reachable: false,
      model: null,
      backend: null,
      gpus: null,
      specK: null,
      maxCtx: null,
      latencyMs: null,
      error: err instanceof Error ? err.message : String(err),
      hasApiKey,
      checkedAtMs
    }
  }
  const t0 = performance.now()
  try {
    const headers: Record<string, string> = { accept: "application/json" }
    const key = opts?.apiKey?.trim() ?? ""
    if (key.length > 0) {
      headers["authorization"] = key.toLowerCase().startsWith("bearer ") ? key : `Bearer ${key}`
    }
    const resp = await fetch(healthUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(2500)
    })
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    if (!resp.ok) {
      return {
        url: trimmed,
        configured: true,
        reachable: false,
        model: null,
        backend: null,
        gpus: null,
        specK: null,
        maxCtx: null,
        latencyMs,
        error: `HTTP ${resp.status} from ${healthUrl}`,
        hasApiKey,
        checkedAtMs
      }
    }
    let body: Record<string, unknown> = {}
    try {
      const parsed = (await resp.json()) as unknown
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>
      }
    } catch {
      // Allow non-JSON 200 OK health responses.
    }
    const numOrNull = (v: unknown): number | null =>
      typeof v === "number" && Number.isFinite(v) ? v : null
    const strOrNull = (v: unknown): string | null =>
      typeof v === "string" && v.trim().length > 0 ? v.trim() : null
    return {
      url: trimmed,
      configured: true,
      reachable: body["ok"] !== false,
      model: strOrNull(body["model"]) ?? PSIONIC_ERGO_MODEL_ID,
      backend: strOrNull(body["backend"]),
      gpus: numOrNull(body["gpus"]),
      specK: numOrNull(body["spec_k"] ?? body["specK"]),
      maxCtx: numOrNull(body["max_ctx"] ?? body["maxCtx"]),
      latencyMs,
      error: null,
      hasApiKey,
      checkedAtMs
    }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    return {
      url: trimmed,
      configured: true,
      reachable: false,
      model: null,
      backend: null,
      gpus: null,
      specK: null,
      maxCtx: null,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
      hasApiKey,
      checkedAtMs
    }
  }
}

export function makeDefaultSubqEndpointStatus(
  configured: boolean,
  baseUrl: string = DEFAULT_SUBQ_BASE_URL
): SubqEndpointStatus {
  return {
    baseUrl: resolveSubqBaseUrl(baseUrl),
    configured,
    reachable: false,
    model: DEFAULT_SUBQ_MODEL_ID,
    latencyMs: null,
    error: null,
    checkedAtMs: 0
  }
}

export async function probeSubqEndpoint(
  rawApiKey: string | null | undefined,
  rawBaseUrl?: string | null | undefined
): Promise<SubqEndpointStatus> {
  const baseUrl = resolveSubqBaseUrl(rawBaseUrl ?? process.env["SUBQ_BASE_URL"])
  const key = rawApiKey?.trim() ?? ""
  const checkedAtMs = Date.now()
  if (key.length === 0) {
    return {
      baseUrl,
      configured: false,
      reachable: false,
      model: DEFAULT_SUBQ_MODEL_ID,
      latencyMs: null,
      error: null,
      checkedAtMs
    }
  }
  const modelsUrl = resolveSubqModelsUrl(baseUrl)
  const t0 = performance.now()
  try {
    const resp = await fetch(modelsUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: key.toLowerCase().startsWith("bearer ") ? key : `Bearer ${key}`
      },
      signal: AbortSignal.timeout(4000)
    })
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    if (!resp.ok) {
      return {
        baseUrl,
        configured: true,
        reachable: false,
        model: DEFAULT_SUBQ_MODEL_ID,
        latencyMs,
        error: resp.status === 401 || resp.status === 403
          ? `SubQ rejected the API key (HTTP ${resp.status}).`
          : `HTTP ${resp.status} from ${modelsUrl}`,
        checkedAtMs
      }
    }
    let resolvedModel = DEFAULT_SUBQ_MODEL_ID
    try {
      const parsed = (await resp.json()) as unknown
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const data = (parsed as Record<string, unknown>)["data"]
        if (Array.isArray(data)) {
          const ids = data
            .map((item) =>
              typeof item === "object" && item !== null && typeof (item as Record<string, unknown>)["id"] === "string"
                ? String((item as Record<string, unknown>)["id"])
                : ""
            )
            .filter(Boolean)
          if (ids.includes(DEFAULT_SUBQ_MODEL_ID)) {
            resolvedModel = DEFAULT_SUBQ_MODEL_ID
          } else {
            const firstSavant = ids.find((id) => id.startsWith("subq-savant"))
            if (firstSavant) resolvedModel = firstSavant
          }
        }
      }
    } catch {
      // Allow non-JSON 200 OK models responses.
    }
    return {
      baseUrl,
      configured: true,
      reachable: true,
      model: resolvedModel,
      latencyMs,
      error: null,
      checkedAtMs
    }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - t0))
    return {
      baseUrl,
      configured: true,
      reachable: false,
      model: DEFAULT_SUBQ_MODEL_ID,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
      checkedAtMs
    }
  }
}

const HIDDEN_DESKTOP_PICKER_MODEL_IDS = new Set([
  "google/gemini-4-argon",
  "google/gemini-3.8-flash"
])

export function buildDesktopModelsList(
  localSnapshot: LocalModelSnapshot | null,
  ergoStatus?: ErgoEndpointStatus | null,
  subqStatus?: SubqEndpointStatus | null,
  fireworksStatus?: FireworksEndpointStatus | null,
  ergoLocalReady?: boolean
): ReadonlyArray<DesktopModelOption> {
  const cloud: Array<DesktopModelOption> = OPENAGENTS_NEON_MODELS.filter(
    (m) => !HIDDEN_DESKTOP_PICKER_MODEL_IDS.has(m.id)
  ).map((m) => ({
    id: m.id,
    name: m.name,
    contextLimit: m.contextLimit,
    outputLimit: m.outputLimit
  }))
  const fwCtx =
    fireworksStatus?.maxCtx && fireworksStatus.maxCtx >= 4096
      ? fireworksStatus.maxCtx
      : DEFAULT_FIREWORKS_CONTEXT_TOKENS
  const fwReady = Boolean(
    fireworksStatus?.reachable ||
      (fireworksStatus?.hasApiKey && fireworksStatus.checkedAtMs === 0)
  )
  cloud.push({
    id: FIREWORKS_MODEL_OPTION_ID,
    name: "DeepSeek V4.1 Flash Ultra-fast (Fireworks)",
    contextLimit: fwCtx,
    outputLimit: DEFAULT_FIREWORKS_OUTPUT_TOKENS,
    local: false,
    ready: fwReady
  })
  const activeCtx = Math.max(4096, localSnapshot?.effectiveContextTokens ?? 32768)
  const activeVariant = localSnapshot
    ? localSnapshot.variants.find((v) => v.id === localSnapshot.activeVariantId) ?? null
    : null
  const ready = Boolean(
    localSnapshot &&
      localSnapshot.hardware.supported &&
      activeVariant &&
      activeVariant.installed &&
      activeVariant.supportedOnHardware
  )
  cloud.push({
    id: LOCAL_MODEL_OPTION_ID,
    name: "Inkling 2 Mini (Local · $0)",
    contextLimit: activeCtx,
    outputLimit: Math.min(8192, Math.floor(activeCtx / 4)),
    local: true,
    ready
  })
  const resolvedErgoLocalReady =
    ergoLocalReady !== undefined
      ? ergoLocalReady
      : resolveErgoLocalPaths({
          resourcesPath: typeof process.resourcesPath === "string" ? process.resourcesPath : undefined,
          isPackaged: Boolean(typeof process.resourcesPath === "string" && !process.defaultApp),
          repoRoot: resolveDevRepoRoot()
        }).installed
  if ((process.platform === "darwin" && process.arch === "arm64") || ergoLocalReady !== undefined) {
    cloud.push({
      id: ERGO_LOCAL_MODEL_OPTION_ID,
      name: "Ergo E32 Maya-S (Local · $0)",
      contextLimit: DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
      outputLimit: DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
      local: true,
      ready: resolvedErgoLocalReady
    })
  }
  const ergoCtx =
    ergoStatus?.maxCtx && ergoStatus.maxCtx >= 4096
      ? ergoStatus.maxCtx
      : DEFAULT_ERGO_CONTEXT_TOKENS
  cloud.push({
    id: ERGO_MODEL_OPTION_ID,
    name: "Amazon Ergo 1.1T (Psionic)",
    contextLimit: ergoCtx,
    outputLimit: Math.min(DEFAULT_ERGO_OUTPUT_TOKENS, Math.floor(ergoCtx / 2)),
    local: false,
    ready: Boolean(ergoStatus?.reachable)
  })
  cloud.push({
    id: SUBQ_MODEL_OPTION_ID,
    name: "SubQ Savant",
    contextLimit: SUBQ_CONTEXT_TOKENS,
    outputLimit: SUBQ_OUTPUT_TOKENS,
    local: false,
    ready: Boolean(subqStatus?.configured)
  })
  return cloud
}

