// Firm reason: 6 (Electron main desktop controller wiring WorkOS Auth, OpenCode v2 Effect SDK, Psionic local inference, SQLite store, multi-window, and full IDE panels).
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  DEFAULT_ERGO_CONTEXT_TOKENS,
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
  OpenAgentsEngine,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  SUBQ_CONTEXT_TOKENS,
  SUBQ_OUTPUT_TOKENS,
  SUBQ_PROVIDER_ID,
  isFireworksModelId,
  isPsionicErgoModelId,
  isSubqModelId,
  parseModelRef,
  resolveFireworksModelsUrl,
  resolvePsionicErgoHealthUrl,
  resolveSubqBaseUrl,
  resolveSubqModelsUrl,
  type EngineImageAttachment,
  type PsionicTurnTelemetry
} from "@openagentsinc/agent"
import type { LocalPsionicEndpointInfo } from "@openagentsinc/shared/hybrid-offload.ts"
import {
  OA_IPC,
  type DesktopIdeInvokeRequest,
  type DesktopInitialState,
  type DesktopModelOption,
  type ErgoEndpointStatus,
  type FireworksApiKeySource,
  type FireworksEndpointStatus,
  type LocalModelDownloadSnapshot,
  type LocalModelHardwareSnapshot,
  type LocalModelReasoningEffort,
  type LocalModelSnapshot,
  type LocalModelTelemetrySnapshot,
  type LocalModelVariantSnapshot,
  type SubqEndpointStatus
} from "../shared/ipc.ts"
import { BareAuthManager, type BareAuthSession } from "./auth.ts"
import { detectInstalledExternalApps, openPathInExternalApp } from "./files/apps.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "./ide/files.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitFileDiff,
  getGitReviewSnapshot,
  initGitRepository,
  listGitWorktreesAndBranches,
  stageAllGitFiles,
  stageGitFile,
  switchGitBranch,
  unstageAllGitFiles,
  unstageGitFile,
  type GitReviewSnapshot
} from "./ide/git.ts"
import { DesktopTerminalManager } from "./ide/terminal.ts"
import { getDesktopLogger } from "./logging.ts"
import { installApplicationMenu } from "./menu.ts"
import {
  VOICE_GEMINI_API_KEY_SECRET_NAME,
  getDesktopVoiceConfig,
  mintDesktopVoiceSessionToken
} from "./voice.ts"
import {
  exportDiagnosticsBundle,
  revealInFileManager,
  showBackgroundNotification
} from "./native.ts"
import {
  INKLING_2_MINI_CUSTOM,
  PsionicLocalModelManager,
  evaluateHardwarePolicy,
  getVariantById,
  psionicExeName,
  readLogTail,
  resolvePsionicBinary,
  selectDefaultVariant,
  type PsionicDownloadProgress,
  type PsionicHardwareProbeResult,
  type PsionicHardwareReport
} from "./psionic/index.ts"
import { resolveLoginShellEnv } from "./shell-env.ts"
import {
  canonicalExistingDirectory,
  loadPersistedCwdState,
  savePersistedCwdState
} from "./state.ts"
import {
  createDesktopSecretStorage,
  getSharedDesktopStore,
  type DesktopPanelTab,
  type DesktopPrefs
} from "./storage.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getBuildIdentity,
  getDisplayAppVersion,
  getUpdateSnapshot,
  initAutoUpdater,
  isDesktopDevBuild
} from "./updater.ts"
import { requestWindowAttention, setDesktopBadgeCount } from "./windows/attention.ts"
import {
  applyColorThemeToAllWindows,
  currentDesktopOs,
  isValidDesktopColorTheme
} from "./windows/defaults.ts"
import {
  createAdditionalWindow,
  createEarlyWindow,
  getEarlyWindow
} from "./windows/early.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"
import { isTrustedIpcSender, type IpcSenderEventLike } from "./windows/scheme.ts"

export const LOCAL_MODEL_OPTION_ID = `${PSIONIC_PROVIDER_ID}/${DEFAULT_PSIONIC_MODEL_ID}`
export const ERGO_MODEL_OPTION_ID = `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`
export const SUBQ_MODEL_OPTION_ID = `${SUBQ_PROVIDER_ID}/${DEFAULT_SUBQ_MODEL_ID}`
export const FIREWORKS_MODEL_OPTION_ID = `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`
const ERGO_API_KEY_SECRET_NAME = "psionic.ergo.apiKey"
export const SUBQ_API_KEY_SECRET_NAME = "subq.apiKey"
export const FIREWORKS_API_KEY_SECRET_NAME = "fireworks.apiKey"

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

function sanitizeImageAttachments(raw: unknown): ReadonlyArray<EngineImageAttachment> {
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

export function isLocalModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === PSIONIC_PROVIDER_ID && !isPsionicErgoModelId(String(ref.id))
}

export function isFireworksModelSelection(modelId: string): boolean {
  const ref = parseModelRef(modelId)
  return ref.providerID === FIREWORKS_PROVIDER_ID || isFireworksModelId(modelId)
}

export function isTextOnlyModelSelection(modelId: string): boolean {
  return isLocalModelSelection(modelId) || isErgoModelSelection(modelId)
}

export function shouldBypassCloudAuthForSubmit(selectedModel: string): boolean {
  return (
    isLocalModelSelection(selectedModel) ||
    isErgoModelSelection(selectedModel) ||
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
  fireworksStatus?: FireworksEndpointStatus | null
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

export interface LocalModelControllerDeps {
  readonly psionic: PsionicLocalModelManager
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly isTurnActive: () => boolean
  readonly broadcastLocalModel: (snapshot: LocalModelSnapshot) => void
  readonly broadcastPrefs?: ((prefs: DesktopPrefs) => void) | undefined
  readonly pickGgufFile: () => Promise<string | null>
  readonly revealDir: (dirPath: string) => boolean
  readonly openLog: (logPath: string) => Promise<boolean>
  readonly throttleMs?: number | undefined
  readonly logInfo?: ((message: string) => void) | undefined
  readonly logWarn?: ((message: string) => void) | undefined
}

export interface LocalModelController {
  readonly resolveActiveVariantId: () => string
  readonly getEffectiveContextTokens: () => number
  readonly getModelDisplayName: () => string
  readonly isDsparkActive: () => boolean
  readonly hasAnyInstalledVariant: () => boolean
  readonly recordTelemetry: (telemetry: LocalModelTelemetrySnapshot | PsionicTurnTelemetry) => void
  readonly getLastTelemetry: () => LocalModelTelemetrySnapshot | null
  readonly getLocalPsionicEndpoint: () => LocalPsionicEndpointInfo | null
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServerBaseUrl: () => Promise<string>
  readonly ensureProbed: () => Promise<PsionicHardwareProbeResult | null>
  readonly buildSnapshot: () => LocalModelSnapshot
  readonly getSnapshotAsync: () => Promise<LocalModelSnapshot>
  readonly broadcastNow: () => void
  readonly probeAndPrewarmIfConfigured: () => Promise<void>
  readonly prewarmIfConfigured: () => void
  readonly handlePrefsChanged: (prev: DesktopPrefs, next: DesktopPrefs) => void
  readonly handleInvoke: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<Record<string, unknown> | null>
  readonly getDiagnostics: () => Promise<Record<string, unknown>>
  readonly dispose: () => Promise<void>
}

export function createLocalModelController(deps: LocalModelControllerDeps): LocalModelController {
  const { psionic } = deps
  const throttleMs = deps.throttleMs ?? 250

  let lastProbe: PsionicHardwareProbeResult | null = null
  let probeInFlight: Promise<PsionicHardwareProbeResult | null> | null = null
  let lastProgress: PsionicDownloadProgress | null = null
  let lastTelemetry: LocalModelTelemetrySnapshot | null = null
  let hfTokenConfigured = false
  let lastBroadcastAt = 0
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const resolveActiveVariantId = (): string => {
    const configured = deps.getPrefs().localModelVariantId.trim()
    if (configured.length > 0 && getVariantById(configured, psionic.getCatalog())) {
      return configured
    }
    if (lastProbe && getVariantById(lastProbe.recommendedVariant.id, psionic.getCatalog())) {
      return lastProbe.recommendedVariant.id
    }
    return psionic.getActiveVariantId()
  }

  const getEffectiveContextTokens = (): number => {
    const activeId = resolveActiveVariantId()
    const override = deps.getPrefs().localModelContextTokens
    if (Number.isFinite(override) && override > 0) {
      return Math.max(4096, Math.min(65536, Math.round(override)))
    }
    const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
    if (hw) {
      const variant = getVariantById(activeId, psionic.getCatalog())
      return evaluateHardwarePolicy(hw, variant).recommendedCtx
    }
    return 32768
  }

  const getModelDisplayName = (): string => {
    const activeId = resolveActiveVariantId()
    const variant = getVariantById(activeId, psionic.getCatalog())
    if (!variant) return "Inkling 2 Mini (Local)"
    return `Inkling 2 Mini (Local · ${variant.quantization})`
  }

  const buildHardwareSnapshot = (): LocalModelHardwareSnapshot => {
    const report = lastProbe?.report ?? psionic.getLastHardwareReport()
    if (!report) {
      return {
        probed: false,
        supported: false,
        verdict: "LM_HW_NO_GPU",
        reason: "Checking local GPU and memory capabilities…",
        backend: "none",
        deviceName: "",
        unifiedMemory: false,
        systemRamGB: 0,
        gpuVramTotalGB: 0,
        appleFamily: 0,
        smMajor: 0,
        smMinor: 0,
        recommendedCtx: 32768,
        recommendedVariantId: psionic.getActiveVariantId(),
        freeDiskBytes: 0,
        binaryAvailable: false,
        probeError: null
      }
    }
    const policy = evaluateHardwarePolicy(report)
    const recommended =
      lastProbe?.recommendedVariant ??
      selectDefaultVariant({
        platform: report.platform,
        ramGB: report.systemRamGB,
        cudaVramGB: report.gpuVramTotalGB
      })
    return {
      probed: true,
      supported: policy.supported,
      verdict: policy.verdict,
      reason: policy.reason,
      backend: report.backend,
      deviceName: report.deviceName,
      unifiedMemory: report.unifiedMemory,
      systemRamGB: report.systemRamGB,
      gpuVramTotalGB: report.gpuVramTotalGB,
      appleFamily: report.appleFamily,
      smMajor: report.smMajor,
      smMinor: report.smMinor,
      recommendedCtx: policy.recommendedCtx,
      recommendedVariantId: recommended.id,
      freeDiskBytes: report.freeDiskBytes,
      binaryAvailable: report.binaryPath !== null,
      probeError: report.probeError
    }
  }

  const buildSnapshot = (): LocalModelSnapshot => {
    const currentPrefs = deps.getPrefs()
    const activeVariantId = resolveActiveVariantId()
    const hardware = buildHardwareSnapshot()
    const hwReport = lastProbe?.report ?? psionic.getLastHardwareReport()

    const variants: Array<LocalModelVariantSnapshot> = psionic.getCatalog().map((variant) => {
      const status = psionic.getStatus(variant.id)
      const variantPolicy = hwReport ? evaluateHardwarePolicy(hwReport, variant) : null
      return {
        id: variant.id,
        name: variant.name,
        shortLabel: variant.shortLabel,
        quantization: variant.quantization,
        fileName: variant.fileName,
        expectedBytes: variant.expectedBytes,
        minRamGB: variant.minRamGB,
        minVramGB: variant.minVramGB,
        isCustom: variant.isCustom,
        baseVariantId: variant.baseVariantId,
        requiresHFToken: variant.requiresHFToken,
        overlayKind: variant.overlayKind,
        state: status.state,
        installed: status.installed,
        supportedOnHardware: variantPolicy ? variantPolicy.supported : false,
        hardwareReason: variantPolicy ? variantPolicy.reason : hardware.reason,
        downloadedBytes: status.downloadedBytes,
        totalBytes: status.totalBytes,
        verifyPct: status.verifyPct,
        error: status.error
      }
    })

    const activeDownloading = variants.find(
      (v) => v.state === "downloading" || v.state === "verifying"
    )
    const activePaused = variants.find((v) => v.state === "paused")
    const activeVariantSnap = variants.find((v) => v.id === activeVariantId) ?? variants[0] ?? null
    const dsparkStatus = psionic.getDsparkStatus()
    const dsparkDownloading =
      dsparkStatus.state === "downloading" || dsparkStatus.state === "verifying"
    const dsparkPaused = dsparkStatus.state === "paused"

    let download: LocalModelDownloadSnapshot
    if (activeDownloading) {
      const prog =
        lastProgress && lastProgress.variantId === activeDownloading.id ? lastProgress : null
      const downloadedBytes = prog ? prog.downloadedBytes : activeDownloading.downloadedBytes
      const totalBytes = prog ? prog.totalBytes : activeDownloading.totalBytes
      const pct =
        activeDownloading.state === "verifying"
          ? prog?.verifyPct ?? activeDownloading.verifyPct
          : totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0
      download = {
        active: true,
        variantId: activeDownloading.id,
        phase: activeDownloading.state === "verifying" ? "verifying" : "downloading",
        downloadedBytes,
        totalBytes,
        pct,
        bytesPerSec: prog?.bytesPerSec ?? 0,
        etaSeconds: prog?.etaSeconds ?? null,
        verifyPct: prog?.verifyPct ?? activeDownloading.verifyPct
      }
    } else if (dsparkDownloading) {
      const prog = lastProgress && lastProgress.variantId === dsparkStatus.id ? lastProgress : null
      const downloadedBytes = prog ? prog.downloadedBytes : dsparkStatus.downloadedBytes
      const totalBytes = prog ? prog.totalBytes : dsparkStatus.expectedBytes
      const pct =
        dsparkStatus.state === "verifying"
          ? prog?.verifyPct ?? dsparkStatus.verifyPct
          : totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0
      download = {
        active: true,
        variantId: dsparkStatus.id,
        phase: dsparkStatus.state === "verifying" ? "verifying" : "downloading",
        downloadedBytes,
        totalBytes,
        pct,
        bytesPerSec: prog?.bytesPerSec ?? 0,
        etaSeconds: prog?.etaSeconds ?? null,
        verifyPct: prog?.verifyPct ?? dsparkStatus.verifyPct
      }
    } else if (activePaused) {
      const pct =
        activePaused.totalBytes > 0
          ? Math.min(100, Math.round((activePaused.downloadedBytes / activePaused.totalBytes) * 100))
          : 0
      download = {
        active: false,
        variantId: activePaused.id,
        phase: "paused",
        downloadedBytes: activePaused.downloadedBytes,
        totalBytes: activePaused.totalBytes,
        pct,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: activePaused.verifyPct
      }
    } else if (dsparkPaused) {
      const pct =
        dsparkStatus.expectedBytes > 0
          ? Math.min(
              100,
              Math.round((dsparkStatus.downloadedBytes / dsparkStatus.expectedBytes) * 100)
            )
          : 0
      download = {
        active: false,
        variantId: dsparkStatus.id,
        phase: "paused",
        downloadedBytes: dsparkStatus.downloadedBytes,
        totalBytes: dsparkStatus.expectedBytes,
        pct,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: dsparkStatus.verifyPct
      }
    } else {
      download = {
        active: false,
        variantId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: activeVariantSnap?.verifyPct ?? 0
      }
    }

    const sup = psionic.getSupervisorSnapshot()
    const dsparkActive = sup.state === "ready" && sup.dsparkActive && dsparkStatus.installed
    return {
      hardware,
      activeVariantId,
      selectedVariantId: currentPrefs.localModelVariantId,
      contextTokens: currentPrefs.localModelContextTokens,
      effectiveContextTokens: getEffectiveContextTokens(),
      reasoningEffort: currentPrefs.localModelReasoningEffort,
      prewarm: currentPrefs.localModelPrewarm,
      variants,
      download,
      verifyPct: download.verifyPct,
      dspark: {
        enabled: currentPrefs.localModelDsparkEnabled,
        installed: dsparkStatus.installed,
        active: dsparkActive,
        state: dsparkStatus.state,
        fileName: dsparkStatus.fileName,
        expectedBytes: dsparkStatus.expectedBytes,
        downloadedBytes: dsparkStatus.downloadedBytes,
        verifyPct: dsparkStatus.verifyPct,
        sha256: dsparkStatus.sha256,
        description: dsparkStatus.description,
        error: dsparkStatus.error
      },
      server: {
        state: sup.state,
        port: sup.port,
        baseUrl: sup.baseUrl,
        engine: sup.engine,
        ctx: sup.ctx,
        modelId: sup.modelId,
        modelFile: sup.modelFile,
        loraFile: sup.loraFile,
        dsparkActive,
        error: sup.error
      },
      telemetry: lastTelemetry,
      logPath: psionic.supervisor.logFilePath,
      modelsRootDir: psionic.store.rootDir,
      hfTokenConfigured
    }
  }

  const broadcastNow = (): void => {
    if (disposed) return
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    lastBroadcastAt = Date.now()
    deps.broadcastLocalModel(buildSnapshot())
  }

  const broadcastThrottled = (): void => {
    if (disposed) return
    const elapsed = Date.now() - lastBroadcastAt
    if (elapsed >= throttleMs) {
      broadcastNow()
      return
    }
    if (throttleTimer === null) {
      throttleTimer = setTimeout(() => {
        throttleTimer = null
        if (!disposed) {
          lastBroadcastAt = Date.now()
          deps.broadcastLocalModel(buildSnapshot())
        }
      }, Math.max(10, throttleMs - elapsed))
    }
  }

  const onProgress = (progress: PsionicDownloadProgress): void => {
    lastProgress = progress
    broadcastThrottled()
  }

  const onStatusChange = (): void => {
    if (!psionic.store.isBusy()) {
      lastProgress = null
    }
    broadcastNow()
  }

  const onSupervisorState = (): void => {
    broadcastNow()
  }

  psionic.on("download-progress", onProgress)
  psionic.on("status-change", onStatusChange)
  psionic.on("companion-change", onStatusChange)
  psionic.on("supervisor-state", onSupervisorState)

  const isDsparkActive = (): boolean => {
    const sup = psionic.getSupervisorSnapshot()
    return sup.state === "ready" && sup.dsparkActive && psionic.store.hasCompanionFile()
  }

  const hasAnyInstalledVariant = (): boolean =>
    psionic.getCatalog().some((variant) => psionic.store.isInstalled(variant.id))

  const recordTelemetry = (telemetry: LocalModelTelemetrySnapshot | PsionicTurnTelemetry): void => {
    lastTelemetry = {
      decodeTokPerSec: telemetry.decodeTokPerSec,
      promptTokens: telemetry.promptTokens,
      cachedTokens: telemetry.cachedTokens,
      cacheHitRate: telemetry.cacheHitRate,
      completionTokens: telemetry.completionTokens,
      reasoningTokens: telemetry.reasoningTokens,
      prefillMs: telemetry.prefillMs,
      decodeMs: telemetry.decodeMs,
      elapsedMs: telemetry.elapsedMs,
      dsparkActive: telemetry.dsparkActive,
      costUsd: 0,
      atMs: telemetry.atMs
    }
    broadcastNow()
  }

  const getLastTelemetry = (): LocalModelTelemetrySnapshot | null => lastTelemetry

  const getLocalPsionicEndpoint = (): LocalPsionicEndpointInfo | null => {
    const sup = psionic.getSupervisorSnapshot()
    if (sup.state !== "ready" || !sup.baseUrl) return null
    const hw = buildHardwareSnapshot()
    return {
      baseUrl: sup.baseUrl,
      modelLabel: getModelDisplayName(),
      gpuLabel:
        hw.deviceName || (sup.engine === "psionic-cuda" ? "Psionic CUDA" : "Psionic Metal"),
      psionicLocalModels: true,
      desktopHostId: "electron-local"
    }
  }

  const ensureProbed = async (): Promise<PsionicHardwareProbeResult | null> => {
    if (lastProbe) return lastProbe
    if (probeInFlight) return probeInFlight
    probeInFlight = (async () => {
      try {
        const result = await psionic.probeHardware()
        lastProbe = result
        hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
        const configured = deps.getPrefs().localModelVariantId.trim()
        if (!configured) {
          try {
            psionic.setActiveVariantId(result.recommendedVariant.id)
          } catch {
            // ignore if catalog overridden in tests
          }
        } else if (getVariantById(configured, psionic.getCatalog())) {
          psionic.setActiveVariantId(configured)
        }
        broadcastNow()
        return result
      } catch (err) {
        deps.logWarn?.(
          `Hardware probe failed: ${err instanceof Error ? err.message : String(err)}`
        )
        return null
      } finally {
        probeInFlight = null
      }
    })()
    return probeInFlight
  }

  const getSnapshotAsync = async (): Promise<LocalModelSnapshot> => {
    await ensureProbed()
    hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
    return buildSnapshot()
  }

  const prewarmIfConfigured = (): void => {
    const current = deps.getPrefs()
    if (!isLocalModelSelection(current.selectedModel) || !current.localModelPrewarm) {
      return
    }
    const activeId = resolveActiveVariantId()
    if (!psionic.store.isInstalled(activeId)) {
      return
    }
    const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
    const variant = getVariantById(activeId, psionic.getCatalog())
    if (hw && variant && !evaluateHardwarePolicy(hw, variant).supported) {
      return
    }
    deps.logInfo?.(`Prewarming Psionic local server for ${activeId}`)
    void psionic.prewarm(activeId)
  }

  const probeAndPrewarmIfConfigured = async (): Promise<void> => {
    await ensureProbed()
    prewarmIfConfigured()
  }

  const ensureServerBaseUrl = async (): Promise<string> => {
    await ensureProbed()
    const activeId = resolveActiveVariantId()
    const snap = await psionic.ensureServerReady(activeId)
    if (!snap.baseUrl) {
      throw new Error(snap.error ?? "Psionic local server failed to start.")
    }
    return `${snap.baseUrl}/v1`
  }

  const restartServerBaseUrl = async (): Promise<string> => {
    await ensureProbed()
    const activeId = resolveActiveVariantId()
    const snap = await psionic.restartForVariant(activeId)
    if (!snap.baseUrl) {
      throw new Error(snap.error ?? "Psionic local server failed to restart.")
    }
    return `${snap.baseUrl}/v1`
  }

  const handlePrefsChanged = (prev: DesktopPrefs, next: DesktopPrefs): void => {
    const localPrefsChanged =
      prev.localModelVariantId !== next.localModelVariantId ||
      prev.localModelContextTokens !== next.localModelContextTokens ||
      prev.localModelReasoningEffort !== next.localModelReasoningEffort ||
      prev.localModelPrewarm !== next.localModelPrewarm ||
      prev.localModelDsparkEnabled !== next.localModelDsparkEnabled

    if (prev.localModelVariantId !== next.localModelVariantId) {
      const resolved = resolveActiveVariantId()
      if (getVariantById(resolved, psionic.getCatalog())) {
        psionic.setActiveVariantId(resolved)
      }
    }

    const restartRunningServerForActive = () => {
      const sup = psionic.getSupervisorSnapshot()
      if (sup.state === "ready" || sup.state === "starting") {
        const activeId = resolveActiveVariantId()
        if (psionic.store.isInstalled(activeId)) {
          void psionic.restartForVariant(activeId).catch((err: unknown) => {
            deps.logWarn?.(
              `Restart after local model setting change failed: ${err instanceof Error ? err.message : String(err)}`
            )
          })
        }
      }
    }

    if (
      prev.localModelContextTokens !== next.localModelContextTokens ||
      prev.localModelDsparkEnabled !== next.localModelDsparkEnabled
    ) {
      restartRunningServerForActive()
    }

    const switchedToLocal =
      !isLocalModelSelection(prev.selectedModel) && isLocalModelSelection(next.selectedModel)
    const enabledPrewarmOnLocal =
      isLocalModelSelection(next.selectedModel) && !prev.localModelPrewarm && next.localModelPrewarm

    if (switchedToLocal || enabledPrewarmOnLocal) {
      prewarmIfConfigured()
    }

    if (localPrefsChanged) {
      broadcastNow()
    }
  }

  const handleInvoke = async (
    method: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> => {
    switch (method) {
      case "localModelGetState": {
        const snapshot = await getSnapshotAsync()
        return { ok: true, snapshot, ...snapshot }
      }

      case "localModelSelectVariant": {
        await ensureProbed()
        const rawVariantId = typeof params["variantId"] === "string" ? params["variantId"].trim() : ""
        let targetId: string
        if (rawVariantId.length === 0) {
          targetId = lastProbe?.recommendedVariant.id ?? psionic.getActiveVariantId()
        } else {
          const found = getVariantById(rawVariantId, psionic.getCatalog())
          if (!found) {
            return {
              ok: false,
              error: `Unknown local model variant: ${rawVariantId}`,
              snapshot: buildSnapshot()
            }
          }
          targetId = found.id
        }

        const prevActive = resolveActiveVariantId()
        psionic.setActiveVariantId(targetId)
        const nextPrefs = deps.savePrefs({ localModelVariantId: rawVariantId })
        deps.broadcastPrefs?.(nextPrefs)

        const sup = psionic.getSupervisorSnapshot()
        if (prevActive !== targetId && (sup.state === "ready" || sup.state === "starting")) {
          if (psionic.store.isInstalled(targetId)) {
            await psionic.restartForVariant(targetId).catch((err: unknown) => {
              deps.logWarn?.(
                `Failed to restart local server for ${targetId}: ${err instanceof Error ? err.message : String(err)}`
              )
            })
          } else {
            await psionic.stopServer().catch(() => undefined)
          }
        }

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      case "localModelStartDownload": {
        await ensureProbed()
        if (typeof params["includeDspark"] === "boolean") {
          const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: params["includeDspark"] })
          deps.broadcastPrefs?.(nextPrefs)
        }
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        const variant = getVariantById(requestedId, psionic.getCatalog())
        if (!variant) {
          return {
            ok: false,
            error: `Unknown local model variant: ${requestedId}`,
            snapshot: buildSnapshot()
          }
        }
        if (variant.isCustom || !variant.downloadURL) {
          return {
            ok: false,
            error: "Custom GGUF variants must be imported from a local file.",
            snapshot: buildSnapshot()
          }
        }
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildSnapshot()
          }
        }
        const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
        if (hw) {
          const policy = evaluateHardwarePolicy(hw, variant)
          if (!policy.supported) {
            return { ok: false, error: policy.reason, snapshot: buildSnapshot() }
          }
        }
        if (variant.requiresHFToken) {
          const hasToken = await psionic.hasHFToken()
          hfTokenConfigured = hasToken
          if (!hasToken) {
            return {
              ok: false,
              error: `${variant.name} requires a Hugging Face token. Save a token in Advanced settings first.`,
              snapshot: buildSnapshot()
            }
          }
        }

        psionic.setActiveVariantId(variant.id)
        if (deps.getPrefs().localModelVariantId !== variant.id) {
          const nextPrefs = deps.savePrefs({ localModelVariantId: variant.id })
          deps.broadcastPrefs?.(nextPrefs)
        }

        void psionic
          .download(variant.id)
          .then(() => {
            deps.logInfo?.(`Downloaded and verified local model ${variant.id}`)
            broadcastNow()
            prewarmIfConfigured()
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/paused|canceled/i.test(msg)) {
              deps.logWarn?.(`Download failed for ${variant.id}: ${msg}`)
            }
            broadcastNow()
          })

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, started: true, variantId: variant.id, snapshot }
      }

      case "localModelPauseDownload": {
        psionic.pauseDownload()
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelCancelDownload": {
        await psionic.cancelDownload()
        lastProgress = null
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelVerify": {
        await ensureProbed()
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        try {
          const manifest = await psionic.verify(requestedId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelImportGguf": {
        await ensureProbed()
        const filePath = await deps.pickGgufFile()
        if (!filePath) {
          return { ok: false, canceled: true, snapshot: buildSnapshot() }
        }
        try {
          const manifest = await psionic.importCustomModel(filePath)
          psionic.setActiveVariantId(INKLING_2_MINI_CUSTOM.id)
          const nextPrefs = deps.savePrefs({ localModelVariantId: INKLING_2_MINI_CUSTOM.id })
          deps.broadcastPrefs?.(nextPrefs)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot, prefs: nextPrefs }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelDelete": {
        const requestedId =
          typeof params["variantId"] === "string" && params["variantId"].trim().length > 0
            ? params["variantId"].trim()
            : resolveActiveVariantId()
        try {
          await psionic.deleteVariant(requestedId, {
            isTurnActive: deps.isTurnActive
          })
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelSetHfToken": {
        const token = typeof params["token"] === "string" ? params["token"] : ""
        try {
          await psionic.setHFToken(token)
          hfTokenConfigured = await psionic.hasHFToken()
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot: buildSnapshot()
          }
        }
      }

      case "localModelClearHfToken": {
        await psionic.clearHFToken()
        hfTokenConfigured = await psionic.hasHFToken().catch(() => false)
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelServerStart": {
        await ensureProbed()
        const activeId = resolveActiveVariantId()
        try {
          await psionic.ensureServerReady(activeId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelServerStop": {
        await psionic.stopServer()
        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot }
      }

      case "localModelServerRestart": {
        await ensureProbed()
        const activeId = resolveActiveVariantId()
        try {
          await psionic.restartForVariant(activeId)
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelRevealDir": {
        const dir = psionic.store.rootDir
        try {
          fs.mkdirSync(dir, { recursive: true })
        } catch {
          // ignore mkdir errors
        }
        const ok = deps.revealDir(dir)
        return { ok, path: dir }
      }

      case "localModelOpenLog": {
        const logPath = psionic.supervisor.logFilePath
        const ok = await deps.openLog(logPath)
        return {
          ok,
          path: logPath,
          ...(ok ? {} : { error: "Psionic server log file has not been created yet." })
        }
      }

      case "localModelToggleDspark": {
        await ensureProbed()
        const enabled = params["enabled"] === true
        const autoDownload = params["autoDownload"] !== false
        const prevPrefs = deps.getPrefs()
        const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: enabled })
        deps.broadcastPrefs?.(nextPrefs)

        const sup = psionic.getSupervisorSnapshot()
        const activeId = resolveActiveVariantId()

        if (enabled && !psionic.store.hasCompanionFile() && autoDownload) {
          const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
          if (hw && !evaluateHardwarePolicy(hw).supported) {
            const snapshot = buildSnapshot()
            broadcastNow()
            return {
              ok: false,
              error: evaluateHardwarePolicy(hw).reason,
              snapshot,
              prefs: nextPrefs
            }
          }
          if (!psionic.store.isBusy()) {
            void psionic
              .downloadDspark()
              .then(() => {
                deps.logInfo?.("Downloaded and verified DSpark mtp.safetensors")
                broadcastNow()
                const curSup = psionic.getSupervisorSnapshot()
                if (
                  (curSup.state === "ready" || curSup.state === "starting") &&
                  psionic.store.isInstalled(activeId)
                ) {
                  void psionic.restartForVariant(activeId).catch((err: unknown) => {
                    deps.logWarn?.(
                      `Failed to restart local server after DSpark download: ${err instanceof Error ? err.message : String(err)}`
                    )
                  })
                }
              })
              .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err)
                if (!/paused|canceled/i.test(msg)) {
                  deps.logWarn?.(`DSpark download failed: ${msg}`)
                }
                broadcastNow()
              })
          }
        } else if (
          prevPrefs.localModelDsparkEnabled !== enabled &&
          (sup.state === "ready" || sup.state === "starting") &&
          psionic.store.isInstalled(activeId)
        ) {
          await psionic.restartForVariant(activeId).catch((err: unknown) => {
            deps.logWarn?.(
              `Failed to restart local server after DSpark toggle: ${err instanceof Error ? err.message : String(err)}`
            )
          })
        }

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, snapshot, prefs: nextPrefs }
      }

      case "localModelDownloadDspark": {
        await ensureProbed()
        const hw = lastProbe?.report ?? psionic.getLastHardwareReport()
        if (hw && !evaluateHardwarePolicy(hw).supported) {
          return {
            ok: false,
            error: evaluateHardwarePolicy(hw).reason,
            snapshot: buildSnapshot()
          }
        }
        if (psionic.store.isBusy()) {
          return {
            ok: false,
            error: "A local model download or verification is already in progress.",
            snapshot: buildSnapshot()
          }
        }
        const nextPrefs = deps.savePrefs({ localModelDsparkEnabled: true })
        deps.broadcastPrefs?.(nextPrefs)
        const activeId = resolveActiveVariantId()

        void psionic
          .downloadDspark()
          .then(() => {
            deps.logInfo?.("Downloaded and verified DSpark mtp.safetensors")
            broadcastNow()
            const sup = psionic.getSupervisorSnapshot()
            if (
              (sup.state === "ready" || sup.state === "starting") &&
              psionic.store.isInstalled(activeId)
            ) {
              void psionic.restartForVariant(activeId).catch((err: unknown) => {
                deps.logWarn?.(
                  `Failed to restart local server after DSpark download: ${err instanceof Error ? err.message : String(err)}`
                )
              })
            }
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/paused|canceled/i.test(msg)) {
              deps.logWarn?.(`DSpark download failed: ${msg}`)
            }
            broadcastNow()
          })

        const snapshot = buildSnapshot()
        broadcastNow()
        return { ok: true, started: true, snapshot, prefs: nextPrefs }
      }

      case "localModelVerifyDspark": {
        try {
          const manifest = await psionic.verifyDspark()
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, manifest, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      case "localModelDeleteDspark": {
        try {
          await psionic.deleteDspark({ isTurnActive: deps.isTurnActive })
          const snapshot = buildSnapshot()
          broadcastNow()
          return { ok: true, snapshot }
        } catch (err) {
          const snapshot = buildSnapshot()
          broadcastNow()
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            snapshot
          }
        }
      }

      default:
        return null
    }
  }

  const getDiagnostics = async (): Promise<Record<string, unknown>> => {
    const snapshot = await getSnapshotAsync()
    const logTail = await readLogTail(psionic.supervisor.logFilePath, 40)
    return {
      snapshot,
      telemetry: lastTelemetry,
      localPsionicEndpoint: getLocalPsionicEndpoint(),
      logPath: psionic.supervisor.logFilePath,
      logTail
    }
  }

  const dispose = async (): Promise<void> => {
    disposed = true
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    psionic.off("download-progress", onProgress)
    psionic.off("status-change", onStatusChange)
    psionic.off("companion-change", onStatusChange)
    psionic.off("supervisor-state", onSupervisorState)
    await psionic.dispose()
  }

  return {
    resolveActiveVariantId,
    getEffectiveContextTokens,
    getModelDisplayName,
    isDsparkActive,
    hasAnyInstalledVariant,
    recordTelemetry,
    getLastTelemetry,
    getLocalPsionicEndpoint,
    ensureServerBaseUrl,
    restartServerBaseUrl,
    ensureProbed,
    buildSnapshot,
    getSnapshotAsync,
    broadcastNow,
    probeAndPrewarmIfConfigured,
    prewarmIfConfigured,
    handlePrefsChanged,
    handleInvoke,
    getDiagnostics,
    dispose
  }
}

function resolveDevRepoRoot(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    let cur = here
    for (let i = 0; i < 6; i += 1) {
      if (fs.existsSync(path.join(cur, "psionic"))) {
        return cur
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  } catch {
    // fall back to cwd
  }
  return process.cwd()
}

export interface TrustedIpcHandlerDeps {
  readonly getInitialState: () => DesktopInitialState
  readonly handleIdeInvoke: (
    payload: DesktopIdeInvokeRequest
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly handleMessage: (payload: unknown) => void
  readonly onUntrustedSender?: (channel: string, senderUrl: string | null | undefined) => void
}

export function createTrustedIpcHandlers(deps: TrustedIpcHandlerDeps) {
  return {
    getInitialState: (event: IpcSenderEventLike): DesktopInitialState => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.GET_INITIAL_STATE, event?.senderFrame?.url)
        throw new Error("Untrusted sender.")
      }
      return deps.getInitialState()
    },
    ideInvoke: async (
      event: IpcSenderEventLike,
      payload: DesktopIdeInvokeRequest
    ): Promise<Record<string, unknown>> => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.IDE_INVOKE, event?.senderFrame?.url)
        return { ok: false, error: "Untrusted sender." }
      }
      return await deps.handleIdeInvoke(payload)
    },
    message: (event: IpcSenderEventLike, payload: unknown): void => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.MESSAGE, event?.senderFrame?.url)
        return
      }
      deps.handleMessage(payload)
    }
  }
}

export type WorkingDirectorySwitchResult =
  | { readonly ok: true; readonly prompted: boolean; readonly cwd: string }
  | { readonly ok: false; readonly reason: "invalid" | "canceled" | "busy" | "apply_failed" }

export interface WorkingDirectorySwitcher {
  readonly requestSwitch: (rawPath: string) => Promise<WorkingDirectorySwitchResult>
}

export interface WorkingDirectorySwitchDeps {
  readonly getActiveCwd: () => string
  readonly getRecentCwds: () => ReadonlyArray<string>
  readonly trustedCwds: Set<string>
  readonly confirmNewDirectory: (canonicalPath: string) => Promise<boolean>
  readonly applyDirectory: (canonicalPath: string) => boolean | void
  readonly onRejected?: (
    pathOrRaw: string,
    reason: "invalid" | "canceled" | "busy" | "apply_failed"
  ) => void
}

function isCanonicalDirectoryTrusted(
  canonical: string,
  activeCwd: string,
  recentCwds: ReadonlyArray<string>,
  trustedCwds: ReadonlySet<string>
): boolean {
  if (trustedCwds.has(canonical)) return true
  if (activeCwd === canonical || canonicalExistingDirectory(activeCwd) === canonical) return true
  for (const recent of recentCwds) {
    if (recent === canonical || canonicalExistingDirectory(recent) === canonical) return true
  }
  return false
}

export function createWorkingDirectorySwitcher(
  deps: WorkingDirectorySwitchDeps
): WorkingDirectorySwitcher {
  let confirmInFlight = false

  return {
    requestSwitch: async (rawPath: string): Promise<WorkingDirectorySwitchResult> => {
      const canonical = canonicalExistingDirectory(rawPath)
      if (!canonical) {
        deps.onRejected?.(rawPath, "invalid")
        return { ok: false, reason: "invalid" }
      }

      if (
        isCanonicalDirectoryTrusted(
          canonical,
          deps.getActiveCwd(),
          deps.getRecentCwds(),
          deps.trustedCwds
        )
      ) {
        deps.trustedCwds.add(canonical)
        const applied = deps.applyDirectory(canonical)
        if (applied === false) {
          deps.onRejected?.(canonical, "apply_failed")
          return { ok: false, reason: "apply_failed" }
        }
        return { ok: true, prompted: false, cwd: canonical }
      }

      if (confirmInFlight) {
        deps.onRejected?.(canonical, "busy")
        return { ok: false, reason: "busy" }
      }

      let approved = false
      confirmInFlight = true
      try {
        approved = await deps.confirmNewDirectory(canonical)
      } finally {
        confirmInFlight = false
      }

      if (!approved) {
        deps.onRejected?.(canonical, "canceled")
        return { ok: false, reason: "canceled" }
      }

      const applied = deps.applyDirectory(canonical)
      if (applied === false) {
        deps.onRejected?.(canonical, "apply_failed")
        return { ok: false, reason: "apply_failed" }
      }
      deps.trustedCwds.add(canonical)
      return { ok: true, prompted: true, cwd: canonical }
    }
  }
}

interface DesktopRuntime {
  readonly logger: ReturnType<typeof getDesktopLogger>
  readonly store: ReturnType<typeof getSharedDesktopStore>
  readonly windows: DesktopWindowRegistry
  readonly authManager: BareAuthManager
  readonly terminalManager: DesktopTerminalManager
  readonly psionic: PsionicLocalModelManager
  readonly localModels: LocalModelController
  readonly engine: OpenAgentsEngine
  prefs: DesktopPrefs
  ergoStatus: ErgoEndpointStatus
  subqStatus: SubqEndpointStatus
  fireworksStatus: FireworksEndpointStatus
  authVerified: boolean
  localOnlyMode: boolean
  authCheckInFlight: boolean
  activeCwd: string
  recentCwds: ReadonlyArray<string>
  readonly trustedCwds: Set<string>
  readonly cwdSwitcher: WorkingDirectorySwitcher
  lastGitSnapshot: GitReviewSnapshot | null
  gitRefreshInFlight: Promise<GitReviewSnapshot> | null
  lastGitRefreshAt: number
  readonly replyPreviewByConv: Map<string, string>
  readonly pendingApprovalIds: Set<string>
}

let runtime: DesktopRuntime | null = null

/**
 * Returns the live loopback Psionic server endpoint (`http://127.0.0.1:<port>`) when
 * Electron's `PsionicProcessSupervisor` is ready, for `HybridOffloadRouter` System-One offloading.
 */
export function getLocalPsionicEndpoint(): LocalPsionicEndpointInfo | null {
  return runtime ? runtime.localModels.getLocalPsionicEndpoint() : null
}

function ensureRuntime(): DesktopRuntime {
  if (runtime) return runtime

  const logger = getDesktopLogger()
  const store = getSharedDesktopStore()
  const windows = new DesktopWindowRegistry()
  const initialPrefs = store.getPrefs()
  const authManager = new BareAuthManager()
  const persistedCwd = loadPersistedCwdState()
  const repoRoot = resolveDevRepoRoot()

  const primaryWindow = (): BrowserWindow | null => windows.getPrimary() ?? getEarlyWindow()

  const sendToAllRenderers = (channel: string, payload?: unknown): void => {
    const all = windows.all()
    if (all.length > 0) {
      windows.broadcast(channel, payload)
      return
    }
    const fallback = getEarlyWindow()
    if (fallback && !fallback.isDestroyed()) {
      fallback.webContents.send(channel, payload)
    }
  }

  const pushEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.EVENT, event)
  }

  const pushIdeEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.IDE_EVENT, event)
  }

  const hfSecretStorage = createDesktopSecretStorage(store, "psionic.hf_token", safeStorage)

  let rt: DesktopRuntime | null = null
  let engineRef: OpenAgentsEngine | null = null

  const getCurrentPrefs = (): DesktopPrefs => (rt ? rt.prefs : initialPrefs)

  const psionic = new PsionicLocalModelManager({
    ...(initialPrefs.localModelVariantId ? { defaultVariantId: initialPrefs.localModelVariantId } : {}),
    store: {
      secretStorage: hfSecretStorage
    },
    hardware: {
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot
    },
    supervisor: {
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot
    },
    getContextOverride: () => getCurrentPrefs().localModelContextTokens,
    getDsparkEnabled: () => getCurrentPrefs().localModelDsparkEnabled
  })

  const localModels = createLocalModelController({
    psionic,
    getPrefs: () => getCurrentPrefs(),
    savePrefs: (patch) => {
      const next = store.savePrefs(patch)
      if (rt) rt.prefs = next
      return next
    },
    isTurnActive: () => engineRef?.isTurnActive() ?? false,
    broadcastLocalModel: (snapshot) => {
      pushIdeEventToWeb({ kind: "local_model", snapshot })
    },
    broadcastPrefs: (nextPrefs) => {
      pushIdeEventToWeb({ kind: "prefs", prefs: nextPrefs })
    },
    pickGgufFile: async () => {
      const win = primaryWindow()
      const opts: Electron.OpenDialogOptions = {
        title: "Import Inkling 2 Mini GGUF Checkpoint",
        filters: [{ name: "GGUF Models", extensions: ["gguf"] }],
        properties: ["openFile"]
      }
      const res = win
        ? await dialog.showOpenDialog(win, opts)
        : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths[0]) return null
      return res.filePaths[0]
    },
    revealDir: (dirPath) => revealInFileManager(dirPath),
    openLog: async (logPath) => {
      if (!fs.existsSync(logPath)) return false
      const errMsg = await shell.openPath(logPath)
      return errMsg.length === 0
    },
    logInfo: (msg) => logger.info("psionic", msg),
    logWarn: (msg) => logger.warn("psionic", msg)
  })

  const terminalManager = new DesktopTerminalManager(
    persistedCwd.cwd,
    {
      onData: (chunk, tabId) => {
        pushIdeEventToWeb({ kind: "term_data", tabId, chunk })
      },
      onStatus: (status) => {
        pushIdeEventToWeb({ kind: "term_status", status })
      }
    },
    {
      getSessionId: () => rt?.engine.getDiagnostics().activeSessionId ?? null
    }
  )

  const refreshGitStatusAndPush = (opts?: { readonly minIntervalMs?: number }): Promise<GitReviewSnapshot> => {
    const curRt = rt!
    if (curRt.gitRefreshInFlight) return curRt.gitRefreshInFlight
    const minIntervalMs = opts?.minIntervalMs ?? 0
    if (
      minIntervalMs > 0 &&
      curRt.lastGitSnapshot &&
      Date.now() - curRt.lastGitRefreshAt < minIntervalMs
    ) {
      return Promise.resolve(curRt.lastGitSnapshot)
    }
    const cwd = curRt.activeCwd
    const pending = getGitReviewSnapshot(cwd)
      .then((snapshot) => {
        curRt.lastGitSnapshot = snapshot
        curRt.lastGitRefreshAt = Date.now()
        pushIdeEventToWeb({ kind: "git", snapshot })
        return snapshot
      })
      .finally(() => {
        if (curRt.gitRefreshInFlight === pending) {
          curRt.gitRefreshInFlight = null
        }
      })
    curRt.gitRefreshInFlight = pending
    return pending
  }

  const engine = new OpenAgentsEngine({
    cwd: persistedCwd.cwd,
    apiOrigin: authManager.apiOrigin,
    requireAuth: true,
    initialAuthHeader: null,
    refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
    psionic: {
      ensureServerBaseUrl: () => localModels.ensureServerBaseUrl(),
      restartServer: () => localModels.restartServerBaseUrl(),
      getContextLimit: () => localModels.getEffectiveContextTokens(),
      getReasoningEffort: () => getCurrentPrefs().localModelReasoningEffort,
      getModelDisplayName: () => localModels.getModelDisplayName(),
      isDsparkActive: () => localModels.isDsparkActive(),
      resolveErgoServerBaseUrl: () => resolveEffectiveErgoEndpointUrl(getCurrentPrefs()),
      getErgoApiKey: () =>
        store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null,
      getErgoContextLimit: () => rt?.ergoStatus.maxCtx ?? DEFAULT_ERGO_CONTEXT_TOKENS,
      onTelemetry: (telemetry) => {
        localModels.recordTelemetry(telemetry)
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    subq: {
      getApiKey: () =>
        store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"]?.trim() ??
        null,
      getBaseUrl: () => process.env["SUBQ_BASE_URL"]?.trim() || DEFAULT_SUBQ_BASE_URL,
      onTelemetry: () => {
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    fireworks: {
      getApiKey: () => resolveFireworksApiKey(store, safeStorage).apiKey,
      getBaseUrl: () => FIREWORKS_DEFAULT_BASE_URL,
      onTelemetry: () => {
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
    },
    onEvent: (event) => {
      if (event.kind === "ready") {
        logger.info("engine", "OpenCode v2 Effect SDK engine ready")
        return
      }
      const curRt = rt!
      if (event.kind === "turn_started") {
        curRt.replyPreviewByConv.delete(event.conversationId || "__default__")
        curRt.terminalManager.syncAllMirrors(event.sessionId)
        pushEventToWeb(event as unknown as Record<string, unknown>)
        return
      }
      if (event.kind === "session_wakeups_sync") {
        if (event.notify === true && event.wakeups.length > 0) {
          const latest = event.wakeups[event.wakeups.length - 1]
          const preview = (latest?.text || latest?.errorText || "Subagent update ready.").slice(0, 240)
          showBackgroundNotification(
            primaryWindow(),
            curRt.prefs.notificationsEnabled,
            "OpenAgents finished",
            preview
          )
        }
        pushEventToWeb(event as unknown as Record<string, unknown>)
        return
      }
      if (event.kind === "reply") {
        const previewKey = event.conversationId || "__default__"
        curRt.replyPreviewByConv.set(
          previewKey,
          ((curRt.replyPreviewByConv.get(previewKey) ?? "") + event.text).slice(0, 240)
        )
      }
      if (event.kind === "permission_asked") {
        curRt.pendingApprovalIds.add(event.id)
        setDesktopBadgeCount(curRt.pendingApprovalIds.size)
        requestWindowAttention(primaryWindow())
        pushIdeEventToWeb({ kind: "permission_asked", request: event })
        showBackgroundNotification(
          primaryWindow(),
          curRt.prefs.notificationsEnabled,
          "OpenAgents needs approval",
          event.message || `${event.action}: ${event.resources.join(", ")}`
        )
        logger.info("permission", `Asked ${event.action} (${event.id})`)
        return
      }
      if (event.kind === "permission_replied") {
        curRt.pendingApprovalIds.delete(event.id)
        setDesktopBadgeCount(curRt.pendingApprovalIds.size)
        pushIdeEventToWeb({ kind: "permission_replied", id: event.id, reply: event.reply })
        logger.info("permission", `Replied ${event.reply} (${event.id})`)
        return
      }
      if (event.kind === "usage") {
        pushIdeEventToWeb({ kind: "usage", usage: event })
        return
      }
      if (event.kind === "fire_loop_halted") {
        logger.warn("engine", `FireLoop halted (${event.triggerKind}): ${event.reason}`)
      }
      if (event.kind === "ended") {
        const previewKey = event.conversationId || "__default__"
        const finishedPreview = curRt.replyPreviewByConv.get(previewKey) ?? ""
        curRt.replyPreviewByConv.delete(previewKey)
        if (!engine.isTurnActive()) {
          curRt.pendingApprovalIds.clear()
          setDesktopBadgeCount(0)
        }
        if (event.ending === "finished") {
          showBackgroundNotification(
            primaryWindow(),
            curRt.prefs.notificationsEnabled,
            "OpenAgents finished",
            finishedPreview.trim() || "Turn completed."
          )
        }
        logger.info("engine", `Turn ended (${event.ending})`)
        void refreshGitStatusAndPush().catch(() => undefined)
        pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
      pushEventToWeb(event as unknown as Record<string, unknown>)
    }
  })
  engineRef = engine
  authManager.onSessionChange((session) => {
    engine.setAccessToken(session?.accessToken ?? null)
  })

  const trustedCwds = new Set<string>()
  const initCanonical = canonicalExistingDirectory(persistedCwd.cwd)
  if (initCanonical) trustedCwds.add(initCanonical)
  for (const recent of persistedCwd.recentCwds) {
    const canonicalRecent = canonicalExistingDirectory(recent)
    if (canonicalRecent) trustedCwds.add(canonicalRecent)
  }

  const cwdSwitcher = createWorkingDirectorySwitcher({
    getActiveCwd: () => ensureRuntime().activeCwd,
    getRecentCwds: () => ensureRuntime().recentCwds,
    trustedCwds,
    confirmNewDirectory: async (canonicalPath) => confirmWorkingDirectorySwitchDialog(canonicalPath),
    applyDirectory: (canonicalPath) => applyWorkingDirectory(canonicalPath),
    onRejected: (pathOrRaw, reason) => {
      if (reason === "canceled") {
        logger.warn("security", `User declined workspace re-root to ${pathOrRaw}`)
      } else if (reason === "busy") {
        logger.warn("security", `Ignored concurrent workspace re-root request to ${pathOrRaw}`)
      }
      pushCwdStateToWeb()
    }
  })

  rt = {
    logger,
    store,
    windows,
    authManager,
    terminalManager,
    psionic,
    localModels,
    engine,
    prefs: initialPrefs,
    ergoStatus: makeDefaultErgoEndpointStatus(
      resolveEffectiveErgoEndpointUrl(initialPrefs),
      store.hasSecret(ERGO_API_KEY_SECRET_NAME) ||
        Boolean(process.env["OA_PSIONIC_ERGO_API_KEY"]?.trim())
    ),
    subqStatus: makeDefaultSubqEndpointStatus(
      store.hasSecret(SUBQ_API_KEY_SECRET_NAME) ||
        Boolean(process.env["SUBQ_API_KEY"]?.trim()),
      process.env["SUBQ_BASE_URL"]?.trim() || DEFAULT_SUBQ_BASE_URL
    ),
    fireworksStatus: (() => {
      const resolved = resolveFireworksApiKey(store, safeStorage)
      return makeDefaultFireworksEndpointStatus(Boolean(resolved.apiKey), resolved.source)
    })(),
    authVerified: false,
    localOnlyMode: initialPrefs.localOnlyMode,
    authCheckInFlight: false,
    activeCwd: persistedCwd.cwd,
    recentCwds: persistedCwd.recentCwds,
    trustedCwds,
    cwdSwitcher,
    lastGitSnapshot: null,
    gitRefreshInFlight: null,
    lastGitRefreshAt: 0,
    replyPreviewByConv: new Map<string, string>(),
    pendingApprovalIds: new Set<string>()
  }

  engine.setModel(rt.prefs.selectedModel)
  runtime = rt
  return rt
}

function primaryWindow(): BrowserWindow | null {
  const rt = ensureRuntime()
  return rt.windows.getPrimary() ?? getEarlyWindow()
}

function sendToAllRenderers(channel: string, payload?: unknown): void {
  const rt = ensureRuntime()
  const all = rt.windows.all()
  if (all.length > 0) {
    rt.windows.broadcast(channel, payload)
    return
  }
  const fallback = getEarlyWindow()
  if (fallback && !fallback.isDestroyed()) {
    fallback.webContents.send(channel, payload)
  }
}

function sendToFocusedRenderer(channel: string, payload?: unknown): void {
  const win = primaryWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

function pushEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.EVENT, event)
}

function pushIdeEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.IDE_EVENT, event)
}

function pushRpcReplyToWeb(id: string, result: Record<string, unknown>): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.RPC, { id, result })
}

function pushSubmitAckToWeb(id: string, accepted: boolean): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.ACK, { id, accepted })
}

function focusWebInput(): void {
  sendToFocusedRenderer(OA_IPC.FOCUS)
  if (
    runtime &&
    runtime.authVerified &&
    !runtime.localOnlyMode &&
    process.env["OA_SMOKE_EXIT"] !== "1"
  ) {
    void runtime.engine.prewarmInferenceConnection().catch(() => undefined)
  }
}

function pushAuthLocalOnlyToWeb(): void {
  pushEventToWeb({
    kind: "auth",
    state: "local_only",
    accountId: "",
    email: "",
    label: "Local Mode"
  })
}

function pushAuthStateToWeb(session: BareAuthSession | null): void {
  if (session) {
    pushEventToWeb({
      kind: "auth",
      state: "signed_in",
      accountId: session.accountId,
      email: session.email,
      label: session.label
    })
  } else {
    pushEventToWeb({
      kind: "auth",
      state: "signed_out",
      accountId: "",
      email: "",
      label: ""
    })
  }
}

function pushCwdStateToWeb(): void {
  const rt = ensureRuntime()
  pushEventToWeb({
    kind: "cwd",
    cwd: rt.activeCwd,
    recentCwds: rt.recentCwds
  })
  pushIdeEventToWeb({
    kind: "cwd",
    cwd: rt.activeCwd,
    recentCwds: rt.recentCwds
  })
}

async function refreshGitStatusAndPush(opts?: {
  readonly minIntervalMs?: number
}): Promise<GitReviewSnapshot> {
  const rt = ensureRuntime()
  if (rt.gitRefreshInFlight) return rt.gitRefreshInFlight
  const minIntervalMs = opts?.minIntervalMs ?? 0
  if (minIntervalMs > 0 && rt.lastGitSnapshot && Date.now() - rt.lastGitRefreshAt < minIntervalMs) {
    return rt.lastGitSnapshot
  }
  const cwd = rt.activeCwd
  const pending = getGitReviewSnapshot(cwd)
    .then((snapshot) => {
      rt.lastGitSnapshot = snapshot
      rt.lastGitRefreshAt = Date.now()
      pushIdeEventToWeb({ kind: "git", snapshot })
      return snapshot
    })
    .finally(() => {
      if (rt.gitRefreshInFlight === pending) {
        rt.gitRefreshInFlight = null
      }
    })
  rt.gitRefreshInFlight = pending
  return pending
}

async function verifyAuthStateAsync(): Promise<void> {
  const rt = ensureRuntime()
  if (rt.authCheckInFlight) return
  rt.authCheckInFlight = true
  try {
    const { session: verified, offline } = await rt.authManager.verifyOrRefreshSessionWithStatus()
    if (verified) {
      rt.authVerified = true
      rt.localOnlyMode = false
      if (rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      rt.engine.setAccessToken(verified.accessToken)
      pushAuthStateToWeb(verified)
      rt.logger.info("auth", `Session verified (${verified.email || verified.accountId})`)
      void rt.engine
        .start()
        .then(() => rt.engine.hydrateJobsForConversation())
        .catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
    } else if (rt.localOnlyMode) {
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      if (!shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        const prevPrefs = rt.prefs
        rt.prefs = rt.store.savePrefs({ selectedModel: LOCAL_MODEL_OPTION_ID })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      pushAuthLocalOnlyToWeb()
      void rt.engine
        .start()
        .then(() => rt.engine.hydrateJobsForConversation())
        .catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
      void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
    } else if (offline) {
      await rt.localModels.ensureProbed().catch(() => null)
      const useLocalOffline = shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: rt.prefs.selectedModel,
        hasInstalledLocalWeights: rt.localModels.hasAnyInstalledVariant()
      })
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      if (useLocalOffline) {
        rt.localOnlyMode = true
        if (!shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
          const prevPrefs = rt.prefs
          rt.prefs = rt.store.savePrefs({ selectedModel: LOCAL_MODEL_OPTION_ID })
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
          pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        }
        pushAuthLocalOnlyToWeb()
        rt.logger.info(
          "auth",
          "Offline (WorkOS unreachable) — keeping local Inkling 2 Mini usable in local_only mode"
        )
        void rt.engine.start().catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Offline local warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
        rt.localModels.prewarmIfConfigured()
      } else {
        pushAuthStateToWeb(null)
      }
    } else {
      rt.authVerified = false
      rt.engine.setAccessToken(null)
      pushAuthStateToWeb(null)
    }
    focusWebInput()
  } finally {
    rt.authCheckInFlight = false
  }
}

export function buildWorkingDirectoryConfirmDialogOptions(
  canonicalPath: string
): Electron.MessageBoxOptions {
  return {
    type: "warning",
    title: "Change Working Directory",
    message: "Allow OpenAgents to switch to a new workspace folder?",
    detail: `OpenAgents was asked to change the active working directory to:\n\n${canonicalPath}\n\nOnly allow this if you recognize this folder.`,
    buttons: ["Cancel", "Switch Folder"],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
}

async function confirmWorkingDirectorySwitchDialog(canonicalPath: string): Promise<boolean> {
  const win = primaryWindow()
  const options = buildWorkingDirectoryConfirmDialogOptions(canonicalPath)
  const result =
    win && !win.isDestroyed()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options)
  return result.response === 1
}

function applyWorkingDirectory(rawPath: string): boolean {
  const rt = ensureRuntime()
  const canonical = canonicalExistingDirectory(rawPath)
  if (!canonical) {
    pushCwdStateToWeb()
    return false
  }
  if (!rt.engine.setCwd(canonical)) {
    pushCwdStateToWeb()
    return false
  }
  rt.trustedCwds.add(canonical)
  rt.activeCwd = canonical
  const updated = [canonical, ...rt.recentCwds.filter((p) => p !== canonical)].slice(0, 8)
  rt.recentCwds = savePersistedCwdState(canonical, updated)
  rt.logger.info("workspace", `Switched cwd to ${canonical}`)
  pushCwdStateToWeb()
  void refreshGitStatusAndPush().catch(() => undefined)
  if (rt.terminalManager.isRunning()) {
    void rt.terminalManager.restart(canonical).catch(() => undefined)
  }
  focusWebInput()
  return true
}

async function pickWorkingDirectory(): Promise<void> {
  const rt = ensureRuntime()
  const win = primaryWindow()
  const result = win
    ? await dialog.showOpenDialog(win, {
        title: "Choose a working directory for OpenAgents",
        defaultPath: rt.activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
    : await dialog.showOpenDialog({
        title: "Choose a working directory for OpenAgents",
        defaultPath: rt.activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
  if (!result.canceled && result.filePaths[0]) {
    applyWorkingDirectory(result.filePaths[0])
  } else {
    focusWebInput()
  }
}

async function performLogout(): Promise<void> {
  const rt = ensureRuntime()
  rt.authVerified = false
  rt.localOnlyMode = false
  if (rt.prefs.localOnlyMode) {
    rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
    pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
  }
  rt.engine.setAccessToken(null)
  await rt.engine.interruptAll()
  rt.replyPreviewByConv.clear()
  pushAuthStateToWeb(null)
  await rt.authManager.logout()
  pushAuthStateToWeb(null)
  rt.logger.info("auth", "Signed out")
  focusWebInput()
}

async function handleExportDiagnostics(
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ensureRuntime()
  const [git, psionicDiag] = await Promise.all([
    rt.lastGitSnapshot
      ? Promise.resolve(rt.lastGitSnapshot)
      : getGitReviewSnapshot(rt.activeCwd).catch(() => null),
    rt.localModels.getDiagnostics().catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err)
    }))
  ])
  const outputPath =
    typeof params?.["outputPath"] === "string" && params["outputPath"].trim().length > 0
      ? params["outputPath"].trim()
      : undefined
  const result = await exportDiagnosticsBundle(
    primaryWindow(),
    () => ({
      workspace: {
        cwd: rt.activeCwd,
        recentCount: rt.recentCwds.length,
        gitBranch: git?.branch ?? "",
        gitChangedFiles: git?.files.length ?? 0
      },
      prefs: rt.prefs,
      engine: rt.engine.getDiagnostics(),
      psionic: psionicDiag,
      updater: getUpdateSnapshot(),
      terminalTabs: rt.terminalManager.listTabs().map((t) => ({
        id: t.id,
        name: t.name,
        running: t.running,
        cwd: t.cwd,
        shell: t.shell
      })),
      logs: rt.logger.getRecentEntries()
    }),
    outputPath ? { outputPath, reveal: false } : undefined
  )
  return result as unknown as Record<string, unknown>
}

export async function handleIdeInvoke(req: DesktopIdeInvokeRequest): Promise<Record<string, unknown>> {
  const rt = ensureRuntime()
  const method = typeof req?.method === "string" ? req.method : ""
  const params = req?.params ?? {}

  const localResult = await rt.localModels.handleInvoke(method, params)
  if (localResult !== null) {
    return localResult
  }

  switch (method) {
    case "ideGetState": {
      const ergoUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const [git, worktreeInfo, localModel, ergoStatus, subqStatus, fireworksStatus] =
        await Promise.all([
          refreshGitStatusAndPush(),
          listGitWorktreesAndBranches(rt.activeCwd),
          rt.localModels.getSnapshotAsync(),
          ergoUrl.length > 0
            ? probeErgoEndpoint(ergoUrl, {
                apiKey: ergoKey,
                hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
              })
            : Promise.resolve(
                makeDefaultErgoEndpointStatus(
                  "",
                  Boolean(ergoKey && ergoKey.trim().length > 0)
                )
              ),
          subqKey && subqKey.trim().length > 0
            ? probeSubqEndpoint(subqKey)
            : Promise.resolve(makeDefaultSubqEndpointStatus(false)),
          fwKey.apiKey
            ? probeFireworksEndpoint({
                apiKey: fwKey.apiKey,
                keySource: fwKey.source
              })
            : Promise.resolve(makeDefaultFireworksEndpointStatus(false, "none"))
        ])
      rt.ergoStatus = ergoStatus
      rt.subqStatus = subqStatus
      rt.fireworksStatus = fireworksStatus
      return {
        platform: "electron",
        cwd: rt.activeCwd,
        recentCwds: rt.recentCwds,
        prefs: rt.prefs,
        ergoStatus,
        subqStatus,
        fireworksStatus,
        models: buildDesktopModelsList(localModel, ergoStatus, subqStatus, fireworksStatus),
        localModel,
        git,
        worktrees: worktreeInfo.worktrees,
        branches: worktreeInfo.branches,
        externalApps: detectInstalledExternalApps(),
        diagnostics: rt.engine.getDiagnostics(),
        terminalTabs: rt.terminalManager.listTabs(),
        activeTerminalId: rt.terminalManager.getActiveTabId(),
        terminalStatus: rt.terminalManager.getStatus(),
        terminalScrollback: rt.terminalManager.getScrollback(),
        updater: getUpdateSnapshot(),
        version: getBuildIdentity().version,
        channel: getBuildIdentity().channel,
        commit: getBuildIdentity().commit,
        isDevBuild: isDesktopDevBuild(),
        appVersionLabel: getDisplayAppVersion(),
        os: currentDesktopOs(),
        versions: {
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome
        },
        windowCount: rt.windows.all().length
      }
    }

    case "ergoGetStatus": {
      const ergoUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(ergoUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      pushIdeEventToWeb({
        kind: "ergo_status",
        ergoStatus: status,
        models: buildDesktopModelsList(
          rt.localModels.buildSnapshot(),
          status,
          rt.subqStatus,
          rt.fireworksStatus
        )
      })
      return { ok: true, ergoStatus: status }
    }

    case "ergoSetEndpoint": {
      const nextUrl = typeof params["url"] === "string" ? params["url"].trim() : rt.prefs.ergoEndpointUrl
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(ERGO_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(ERGO_API_KEY_SECRET_NAME)
        }
      }
      rt.prefs = rt.store.savePrefs({ ergoEndpointUrl: nextUrl })
      const effectiveUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(effectiveUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        status,
        rt.subqStatus,
        rt.fireworksStatus
      )
      pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      pushIdeEventToWeb({ kind: "ergo_status", ergoStatus: status, models })
      return {
        ok: true,
        prefs: rt.prefs,
        ergoStatus: status,
        models
      }
    }

    case "fireworksGetStatus": {
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "fireworksSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(FIREWORKS_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      }
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "fireworksClearApiKey": {
      rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
      const status = fwKey.apiKey
        ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
        : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
      rt.fireworksStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        rt.subqStatus,
        status
      )
      pushIdeEventToWeb({
        kind: "fireworks_status",
        fireworksStatus: status,
        models
      })
      return { ok: true, fireworksStatus: status, models }
    }

    case "voiceGetConfig": {
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceMintSessionToken": {
      const requestMicPermission = params["requestMicPermission"] !== false
      return await mintDesktopVoiceSessionToken(rt.store, { requestMicPermission })
    }

    case "voiceSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(VOICE_GEMINI_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      }
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceClearApiKey": {
      rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "subqGetStatus": {
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      pushIdeEventToWeb({
        kind: "subq_status",
        subqStatus: status,
        models
      })
      return { ok: true, subqStatus: status, models }
    }

    case "subqSetConfig": {
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(SUBQ_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(SUBQ_API_KEY_SECRET_NAME)
        }
      }
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      pushIdeEventToWeb({ kind: "subq_status", subqStatus: status, models })
      return {
        ok: true,
        subqStatus: status,
        models
      }
    }

    case "idePreviewTheme": {
      if (isValidDesktopColorTheme(params["colorTheme"])) {
        applyColorThemeToAllWindows(params["colorTheme"])
      }
      return { ok: true }
    }

    case "ideSetPrefs":
    case "ideSetPreferences": {
      const prevPrefs = rt.prefs
      const effort = params["localModelReasoningEffort"]
      const patch: Partial<DesktopPrefs> = {
        ...(typeof params["selectedModel"] === "string"
          ? { selectedModel: params["selectedModel"] }
          : {}),
        ...(isValidDesktopColorTheme(params["colorTheme"])
          ? { colorTheme: params["colorTheme"] }
          : {}),
        ...(typeof params["ergoEndpointUrl"] === "string"
          ? { ergoEndpointUrl: params["ergoEndpointUrl"] }
          : {}),
        ...(typeof params["panelOpen"] === "boolean"
          ? { panelOpen: params["panelOpen"] }
          : {}),
        ...(params["activePanelTab"] === "files" ||
        params["activePanelTab"] === "review" ||
        params["activePanelTab"] === "terminal" ||
        params["activePanelTab"] === "context"
          ? { activePanelTab: params["activePanelTab"] as DesktopPanelTab }
          : {}),
        ...(typeof params["panelWidth"] === "number"
          ? { panelWidth: params["panelWidth"] }
          : {}),
        ...(typeof params["notificationsEnabled"] === "boolean"
          ? { notificationsEnabled: params["notificationsEnabled"] }
          : {}),
        ...(typeof params["preferredEditor"] === "string"
          ? { preferredEditor: params["preferredEditor"] }
          : {}),
        ...(typeof params["fontSize"] === "number"
          ? { fontSize: params["fontSize"] }
          : {}),
        ...(typeof params["localModelVariantId"] === "string"
          ? { localModelVariantId: params["localModelVariantId"] }
          : {}),
        ...(typeof params["localModelContextTokens"] === "number"
          ? { localModelContextTokens: params["localModelContextTokens"] }
          : {}),
        ...(effort === "low" || effort === "medium" || effort === "high"
          ? { localModelReasoningEffort: effort as LocalModelReasoningEffort }
          : {}),
        ...(typeof params["localModelPrewarm"] === "boolean"
          ? { localModelPrewarm: params["localModelPrewarm"] }
          : {}),
        ...(typeof params["localModelDsparkEnabled"] === "boolean"
          ? { localModelDsparkEnabled: params["localModelDsparkEnabled"] }
          : {})
      }
      rt.prefs = rt.store.savePrefs(patch)
      if (prevPrefs.colorTheme !== rt.prefs.colorTheme) {
        applyColorThemeToAllWindows(rt.prefs.colorTheme)
      }
      rt.engine.setModel(rt.prefs.selectedModel)
      rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
      pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      return {
        ok: true,
        prefs: rt.prefs,
        localModel: rt.localModels.buildSnapshot()
      }
    }

    case "ideListDir": {
      const relDir = typeof params["relDir"] === "string" ? params["relDir"] : ""
      return listWorkspaceDirectory(rt.activeCwd, relDir)
    }

    case "ideSearchFiles": {
      const query = typeof params["query"] === "string" ? params["query"] : ""
      const limit =
        typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 60
      return { ok: true, files: searchWorkspaceFiles(rt.activeCwd, query, limit) }
    }

    case "ideReadFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      return readWorkspaceFile(rt.activeCwd, relPath) as unknown as Record<string, unknown>
    }

    case "ideWriteFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const content = typeof params["content"] === "string" ? params["content"] : ""
      const res = writeWorkspaceFile(rt.activeCwd, relPath, content)
      if (res.ok) {
        void refreshGitStatusAndPush().catch(() => undefined)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
    }

    case "ideDetectApps": {
      return { ok: true, apps: detectInstalledExternalApps() }
    }

    case "ideOpenInApp": {
      const appId =
        typeof params["appId"] === "string" ? params["appId"] : rt.prefs.preferredEditor
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      if (!abs) return { ok: false, error: "Path not found in workspace." }
      return openPathInExternalApp(appId, abs)
    }

    case "ideGitStatus": {
      const git = await refreshGitStatusAndPush()
      return { ok: true, git }
    }

    case "ideGitDiff": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const mode = params["mode"] === "staged" ? "staged" : "working"
      return getGitFileDiff(rt.activeCwd, filePath, mode)
    }

    case "ideGitStage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await stageGitFile(rt.activeCwd, filePath)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await unstageGitFile(rt.activeCwd, filePath)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitStageAll": {
      const res = await stageAllGitFiles(rt.activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstageAll": {
      const res = await unstageAllGitFiles(rt.activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitDiscard": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const status = typeof params["status"] === "string" ? params["status"] : "modified"
      const res = await discardGitFile(rt.activeCwd, filePath, status)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitCommit": {
      const message = typeof params["message"] === "string" ? params["message"] : ""
      const res = await commitGitChanges(rt.activeCwd, message)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitInit": {
      const res = await initGitRepository(rt.activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitWorktrees": {
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ok: true, ...info }
    }

    case "ideGitSwitchBranch": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await switchGitBranch(rt.activeCwd, branch)
      const git = await refreshGitStatusAndPush()
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, git, ...info }
    }

    case "ideGitCreateWorktree": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await createGitWorktree(rt.activeCwd, branch)
      if (res.ok && res.path) {
        applyWorkingDirectory(res.path)
      }
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, ...info }
    }

    case "ideTermList": {
      return {
        ok: true,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }
    }

    case "ideTermCreate": {
      const name = typeof params["name"] === "string" ? params["name"] : undefined
      const tab = await rt.terminalManager.createTab(rt.activeCwd, name)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermClose": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const ok = rt.terminalManager.closeTab(tabId)
      return {
        ok,
        tabs: rt.terminalManager.listTabs(),
        activeTabId: rt.terminalManager.getActiveTabId()
      }
    }

    case "ideTermRename": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const ok = rt.terminalManager.renameTab(tabId, name)
      return { ok, tabs: rt.terminalManager.listTabs() }
    }

    case "ideTermStart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.ensureStarted(rt.activeCwd, tabId)
      return {
        ok: true,
        tab,
        tabs: rt.terminalManager.listTabs(),
        status: rt.terminalManager.getStatus(tab.id),
        scrollback: tab.scrollback
      }
    }

    case "ideTermWrite": {
      const data = typeof params["data"] === "string" ? params["data"] : ""
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      if (data.length > 0) {
        await rt.terminalManager.write(data, tabId)
      }
      return { ok: true }
    }

    case "ideTermInterrupt": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.interrupt(tabId)
      return { ok: true }
    }

    case "ideTermClear": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      rt.terminalManager.clear(tabId)
      return { ok: true }
    }

    case "ideTermRestart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await rt.terminalManager.restart(rt.activeCwd, tabId)
      return { ok: true, tab, tabs: rt.terminalManager.listTabs() }
    }

    case "ideReplyPermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId =
        typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const decision =
        params["decision"] === "always" || params["decision"] === "reject"
          ? params["decision"]
          : "once"
      const ok = await rt.engine.replyPermission(id, decision, sessionId)
      if (ok) {
        rt.pendingApprovalIds.delete(id)
        setDesktopBadgeCount(rt.pendingApprovalIds.size)
      }
      return { ok }
    }

    case "ideSavedPermissions": {
      const permissions = await rt.engine.listSavedPermissions()
      return { ok: true, permissions }
    }

    case "ideRemovePermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const ok = await rt.engine.removeSavedPermission(id)
      const permissions = await rt.engine.listSavedPermissions()
      return { ok, permissions }
    }

    case "ideMcpStatus": {
      const servers = await rt.engine.listMcpServers()
      return { ok: true, servers, configPath: rt.engine.getConfigFilePath() }
    }

    case "ideMcpToggle": {
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const connect = params["connect"] === true
      const res = await rt.engine.toggleMcpServer(name, connect)
      const servers = await rt.engine.listMcpServers()
      return { ...res, servers }
    }

    case "ideOpenConfig": {
      const configPath = rt.engine.getConfigFilePath()
      await shell.openPath(configPath)
      return { ok: true, path: configPath }
    }

    case "ideCompactSession": {
      return rt.engine.compactSession()
    }

    case "ideForkSession": {
      return rt.engine.forkSession()
    }

    case "ideRevertSession": {
      const includeFiles = params["files"] !== false
      const res = await rt.engine.revertLastTurn(includeFiles)
      if (res.ok) {
        void refreshGitStatusAndPush().catch(() => undefined)
      }
      return res
    }

    case "ideExportTranscript": {
      const res = await rt.engine.exportSessionMarkdown()
      if (res.ok && res.markdown) {
        clipboard.writeText(res.markdown)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideAskBtw": {
      const question = typeof params["question"] === "string" ? params["question"] : ""
      return rt.engine.askSideQuestion(question)
    }

    case "ideNewWindow": {
      const extra = createAdditionalWindow()
      attachWindowListeners(extra)
      rt.logger.info("window", `Opened additional window (total: ${rt.windows.all().length})`)
      return { ok: true, windowCount: rt.windows.all().length }
    }

    case "idePickFolder": {
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        await pickWorkingDirectory()
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideSwitchFolder": {
      const target = typeof params["path"] === "string" ? params["path"] : ""
      if (!target) {
        return { ok: false, error: "Folder path is required.", cwd: rt.activeCwd }
      }
      if (!(rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel))) {
        return { ok: false, error: "Authentication required.", cwd: rt.activeCwd }
      }
      const res = await rt.cwdSwitcher.requestSwitch(target)
      if (!res.ok) {
        return {
          ok: false,
          canceled: res.reason === "canceled",
          error:
            res.reason === "invalid"
              ? "Folder does not exist."
              : res.reason === "canceled"
                ? "Workspace switch canceled."
                : "Could not switch workspace folder.",
          cwd: rt.activeCwd
        }
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideCheckUpdate": {
      checkForUpdatesNow()
      return { ok: true }
    }

    case "ideExportDiagnostics": {
      return handleExportDiagnostics(params)
    }

    case "ideLogs": {
      return { ok: true, logPath: rt.logger.getLogFilePath(), entries: rt.logger.getRecentEntries() }
    }

    default:
      return { ok: false, error: `Unknown IDE method: ${method}` }
  }
}

function handleDesktopMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return
  const rt = ensureRuntime()
  const body = raw as Record<string, unknown>
  const method = typeof body["method"] === "string" ? body["method"] : ""
  const id = typeof body["id"] === "string" ? body["id"] : ""

  switch (method) {
    case "drag":
      return

    case "getAuth":
      if (rt.authVerified && rt.authManager.currentSession) {
        pushAuthStateToWeb(rt.authManager.currentSession)
        void rt.engine.hydrateJobsForConversation().catch(() => undefined)
      } else if (rt.localOnlyMode) {
        pushAuthLocalOnlyToWeb()
        void rt.engine.hydrateJobsForConversation().catch(() => undefined)
      } else {
        void verifyAuthStateAsync()
      }
      return

    case "enterLocalOnly": {
      rt.localOnlyMode = true
      const prevPrefs = rt.prefs
      const needsModel = !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (needsModel || !rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({
          localOnlyMode: true,
          ...(needsModel ? { selectedModel: LOCAL_MODEL_OPTION_ID } : {})
        })
        if (needsModel) {
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        }
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      void rt.engine.start().catch((err: unknown) => {
        rt.logger.warn(
          "engine",
          `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
        )
      })
      void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
      pushAuthLocalOnlyToWeb()
      if (id) pushRpcReplyToWeb(id, { ok: true, selectedModel: rt.prefs.selectedModel })
      return
    }

    case "exitLocalOnly": {
      rt.localOnlyMode = false
      if (rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      if (!rt.authVerified) {
        pushAuthStateToWeb(null)
      }
      if (id) pushRpcReplyToWeb(id, { ok: true })
      return
    }

    case "authMagicStart": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      void rt.authManager.startMagicAuth(email).then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "authMagicVerify": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      const code = typeof body["code"] === "string" ? body["code"] : ""
      void rt.authManager.verifyMagicAuth(email, code).then(({ ack, session }) => {
        if (session) {
          rt.authVerified = true
          rt.localOnlyMode = false
          if (rt.prefs.localOnlyMode) {
            rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
            pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
          }
          rt.engine.setAccessToken(session.accessToken)
          pushAuthStateToWeb(session)
          void rt.engine.start().catch(() => undefined)
        }
        pushRpcReplyToWeb(id, ack)
      })
      return
    }

    case "authOAuth": {
      const provider = typeof body["provider"] === "string" ? body["provider"] : "GoogleOAuth"
      const emailHint = typeof body["emailHint"] === "string" ? body["emailHint"] : undefined
      void rt.authManager.startOAuth(provider, emailHint).then(({ ack, session }) => {
        if (session) {
          rt.authVerified = true
          rt.localOnlyMode = false
          if (rt.prefs.localOnlyMode) {
            rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
            pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
          }
          rt.engine.setAccessToken(session.accessToken)
          pushAuthStateToWeb(session)
          void rt.engine.start().catch(() => undefined)
        }
        primaryWindow()?.focus()
        pushRpcReplyToWeb(id, ack)
      })
      return
    }

    case "authSyncToken": {
      const forceRefresh = body["forceRefresh"] === true
      if (!rt.authVerified) {
        pushRpcReplyToWeb(id, { ok: false, message: "Not signed in." })
        return
      }
      void rt.authManager.getSyncToken(forceRefresh).then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "authLogout":
      void performLogout().then(() => {
        if (id) pushRpcReplyToWeb(id, { ok: true })
      })
      return

    case "creditsStatus":
      if (!rt.authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      void rt.authManager.getCreditsStatus().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "creditsClaim":
      if (!rt.authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      void rt.authManager.claimStarterCredits().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "connectGitHub":
      if (!rt.authVerified) {
        pushRpcReplyToWeb(id, { ok: false, message: "Not signed in." })
        return
      }
      void rt.authManager.startGitHubConnect().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "cloudApi": {
      if (!rt.authVerified) {
        pushRpcReplyToWeb(id, { ok: false, status: 401, error: "Not signed in." })
        return
      }
      const reqMethod = typeof body["httpMethod"] === "string" ? body["httpMethod"] : "GET"
      const reqPath = typeof body["path"] === "string" ? body["path"] : ""
      const rawPayload = body["payload"]
      const reqBody =
        typeof rawPayload === "object" && rawPayload !== null && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : undefined
      void rt.authManager
        .cloudApiRequest(reqMethod, reqPath, reqBody)
        .then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "getUpdateState":
      pushEventToWeb(getUpdateSnapshot() as unknown as Record<string, unknown>)
      return

    case "checkForUpdate":
      checkForUpdatesNow()
      return

    case "applyUpdate":
      if (!rt.engine.isTurnActive()) {
        applyDownloadedUpdateNow()
      }
      return

    case "getCwd":
      pushCwdStateToWeb()
      return

    case "pickCwd":
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        void pickWorkingDirectory()
      }
      return

    case "setCwd":
      if (
        (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) &&
        typeof body["path"] === "string"
      ) {
        void rt.cwdSwitcher.requestSwitch(body["path"])
      }
      return

    case "setConversation":
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : ""
        const knownChildIds = Array.isArray(body["knownChildIds"])
          ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : undefined
        rt.engine.setConversation(conversationId)
        if (rt.authVerified && !rt.localOnlyMode && process.env["OA_SMOKE_EXIT"] !== "1") {
          void rt.engine.prewarmInferenceConnection().catch(() => undefined)
        }
        if (conversationId.trim().length > 0 || (knownChildIds && knownChildIds.length > 0)) {
          void rt.engine.hydrateSubagentsForConversation(conversationId, knownChildIds).catch(() => undefined)
        }
        void rt.engine.hydrateJobsForConversation(conversationId || undefined).catch(() => undefined)
      }
      return

    case "prewarmInference":
      if (rt.authVerified && !rt.localOnlyMode && process.env["OA_SMOKE_EXIT"] !== "1") {
        void rt.engine.prewarmInferenceConnection().catch(() => undefined)
      }
      return

    case "setModel": {
      const nextModel = typeof body["model"] === "string" ? body["model"].trim() : ""
      if (nextModel.length > 0) {
        const prevPrefs = rt.prefs
        rt.prefs = rt.store.savePrefs({ selectedModel: nextModel })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      if (id) pushRpcReplyToWeb(id, { ok: true, selectedModel: rt.prefs.selectedModel })
      return
    }

    case "getSubagents": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, subagents: [] })
        return
      }
      const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      const knownChildIds = Array.isArray(body["knownChildIds"])
        ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : undefined
      void rt.engine
        .hydrateSubagentsForConversation(conversationId, knownChildIds)
        .then((subagents) => pushRpcReplyToWeb(id, { ok: true, subagents }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, subagents: [] }))
      return
    }

    case "getSubagentDetail": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, subagent: null })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void rt.engine
        .getSubagentDetail(subagentId)
        .then((subagent) => pushRpcReplyToWeb(id, { ok: subagent !== null, subagent }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, subagent: null }))
      return
    }

    case "stopSubagent": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void rt.engine
        .stopSubagent(subagentId)
        .then((res) => pushRpcReplyToWeb(id, res))
        .catch((err: unknown) =>
          pushRpcReplyToWeb(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "sendSubagentMessage": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      const text = typeof body["text"] === "string" ? body["text"] : ""
      void rt.engine
        .sendSubagentMessage(subagentId, text)
        .then((res) => pushRpcReplyToWeb(id, res))
        .catch((err: unknown) =>
          pushRpcReplyToWeb(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "getJobs": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, jobs: [] })
        return
      }
      const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      void rt.engine
        .hydrateJobsForConversation(conversationId)
        .then((jobs) => pushRpcReplyToWeb(id, { ok: true, jobs }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, jobs: [] }))
      return
    }

    case "getJobDetail": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, job: null })
        return
      }
      const jobId = typeof body["jobId"] === "string" ? body["jobId"] : ""
      void rt.engine
        .getJobDetail(jobId)
        .then((job) => pushRpcReplyToWeb(id, { ok: job !== null, job }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, job: null }))
      return
    }

    case "stopJob": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      const jobId = typeof body["jobId"] === "string" ? body["jobId"] : ""
      void rt.engine
        .stopJob(jobId)
        .then((res) => pushRpcReplyToWeb(id, res))
        .catch((err: unknown) =>
          pushRpcReplyToWeb(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "interrupt":
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        const conversationId =
          typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
        void rt.engine.interrupt(conversationId || undefined)
      }
      return

    case "submit": {
      const bypassCloudAuth = shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (!bypassCloudAuth && (!rt.authVerified || !rt.authManager.isAuthenticated)) {
        if (rt.localOnlyMode) {
          pushEventToWeb({
            kind: "error",
            message:
              "Sign in to run OpenAgents Cloud models, or switch to Inkling 2 Mini (Local · $0), Fireworks AI, or SubQ Savant."
          })
        } else {
          pushAuthStateToWeb(null)
        }
        pushSubmitAckToWeb(id, false)
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const rawText = typeof body["text"] === "string" ? body["text"] : ""
      const attachments = isTextOnlyModelSelection(rt.prefs.selectedModel)
        ? []
        : sanitizeImageAttachments(body["attachments"])
      const trimmed = rawText.trim()
      const candidateText =
        trimmed.length === 0 && attachments.length > 0
          ? attachments.length === 1
            ? "Analyze the attached image."
            : "Analyze the attached images."
          : trimmed
      if (candidateText.length === 0) {
        pushSubmitAckToWeb(id, false)
        return
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      pushSubmitAckToWeb(id, true)
      void rt.engine.sendPrompt(candidateText, {
        ...(conversationId.length > 0 ? { conversationId } : {}),
        attachments,
        model: rt.prefs.selectedModel
      })
      return
    }

    default:
      return
  }
}

function attachWindowListeners(win: BrowserWindow): void {
  const rt = ensureRuntime()
  rt.windows.register(win)
  win.on("focus", () => {
    focusWebInput()
    void refreshGitStatusAndPush({ minIntervalMs: 3_000 }).catch(() => undefined)
  })
  win.on("enter-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.setAttribute("data-desktop-fullscreen", "true");`
    )
  })
  win.on("leave-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.removeAttribute("data-desktop-fullscreen");`
    )
  })
  win.webContents.on("did-finish-load", () => {
    pushCwdStateToWeb()
    if (rt.authVerified && rt.authManager.currentSession) {
      pushAuthStateToWeb(rt.authManager.currentSession)
    } else if (rt.localOnlyMode) {
      pushAuthLocalOnlyToWeb()
    } else {
      void verifyAuthStateAsync()
    }
    focusWebInput()
  })
}

export function handleIncomingDeepLink(url: string): void {
  const rt = ensureRuntime()
  rt.authManager.handleDeepLink(url)
  const win = primaryWindow()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
}

export function bootstrapDesktop(pendingDeepLinks: ReadonlyArray<string>): void {
  const rt = ensureRuntime()
  const buildIdentity = getBuildIdentity()
  const isDevBuild = isDesktopDevBuild()
  const appVersionLabel = getDisplayAppVersion()
  rt.logger.info("boot", `OpenAgents Desktop ${appVersionLabel} starting`)
  void resolveLoginShellEnv().catch(() => undefined)

  const ipcHandlers = createTrustedIpcHandlers({
    getInitialState: () => ({
      os: currentDesktopOs(),
      cwd: rt.activeCwd,
      recentCwds: rt.recentCwds,
      version: buildIdentity.version,
      channel: buildIdentity.channel,
      commit: buildIdentity.commit,
      isDevBuild,
      appVersionLabel,
      colorTheme: rt.prefs.colorTheme
    }),
    handleIdeInvoke,
    handleMessage: handleDesktopMessage,
    onUntrustedSender: (channel, senderUrl) => {
      rt.logger.warn(
        "security",
        `Rejected IPC ${channel} from untrusted sender: ${senderUrl ?? "(none)"}`
      )
    }
  })

  ipcMain.removeHandler(OA_IPC.GET_INITIAL_STATE)
  ipcMain.handle(OA_IPC.GET_INITIAL_STATE, (event) => ipcHandlers.getInitialState(event))

  ipcMain.removeHandler(OA_IPC.IDE_INVOKE)
  ipcMain.handle(OA_IPC.IDE_INVOKE, (event, payload: DesktopIdeInvokeRequest) =>
    ipcHandlers.ideInvoke(event, payload)
  )

  ipcMain.on(OA_IPC.MESSAGE, (event, payload: unknown) => {
    ipcHandlers.message(event, payload)
  })

  installApplicationMenu({
    newChat: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "new-chat"),
    newWindow: () => {
      const extra = createAdditionalWindow()
      attachWindowListeners(extra)
    },
    chooseModel: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "choose-model"),
    openSettings: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-settings"),
    openBtw: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-btw"),
    toggleSidebar: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    togglePanel: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-panel"),
    openPanelTab: (tab) => sendToFocusedRenderer(OA_IPC.SHORTCUT, `panel-${tab}`),
    openCommandPalette: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "command-palette"),
    pickFolder: () => {
      if (rt.authVerified || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        void pickWorkingDirectory()
      }
    },
    revealFolder: () => {
      revealInFileManager(rt.activeCwd)
    },
    exportDiagnostics: () => {
      void handleExportDiagnostics()
    },
    checkForUpdates: () => checkForUpdatesNow(),
    logout: () => {
      void performLogout()
    }
  })

  rt.authManager.setGitHubCallbackHandler(() => {
    pushEventToWeb({ kind: "creditsRefresh", autoClaim: true })
  })

  const win = getEarlyWindow() ?? createEarlyWindow()
  attachWindowListeners(win)

  for (const link of pendingDeepLinks) {
    handleIncomingDeepLink(link)
  }

  if (!win.webContents.isLoadingMainFrame()) {
    pushCwdStateToWeb()
    void verifyAuthStateAsync()
    focusWebInput()
  }

  // Non-blocking hardware probe and optional local-model prewarm strictly after renderer assets served.
  // Skip background prewarm during OA_SMOKE_EXIT=1 so smoke verification probes cleanly and exits with zero spawned servers.
  if (process.env["OA_SMOKE_EXIT"] !== "1") {
    setTimeout(() => {
      void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
    }, 0)
  }

  app.on("activate", () => {
    const existing = primaryWindow()
    if (existing) {
      existing.show()
      existing.focus()
      focusWebInput()
    } else {
      const recreated = createEarlyWindow()
      attachWindowListeners(recreated)
    }
  })

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit()
    }
  })

  let quitCleanupDone = false
  let quitCleanupInFlight = false
  app.on("before-quit", (event) => {
    if (quitCleanupDone) return
    event.preventDefault()
    if (quitCleanupInFlight) return
    quitCleanupInFlight = true
    setDesktopBadgeCount(0)
    rt.terminalManager.kill()
    void Promise.allSettled([rt.localModels.dispose(), rt.engine.close()]).finally(() => {
      rt.store.close()
      quitCleanupDone = true
      app.quit()
    })
  })

  initAutoUpdater((snapshot) => {
    pushEventToWeb(snapshot as unknown as Record<string, unknown>)
  })

  if (process.env["OA_SMOKE_EXIT"] === "1") {
    void runPackagedSmokeCheck(win)
  }
}

export interface PsionicSmokeEvaluationInput {
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly resourcesPath: string | undefined
  readonly skipPsionic: boolean
  readonly localModelPresent: boolean
  readonly localModelInModels: boolean
  readonly localModelHardware: LocalModelHardwareSnapshot | null
  readonly hardwareReport: PsionicHardwareReport | null
  readonly resolvedBinaryPath: string | null
  readonly isNonEmptyFile?: ((filePath: string) => boolean) | undefined
}

export interface PsionicSmokeEvaluationResult {
  readonly ok: boolean
  readonly requiredSidecar: boolean
  readonly psionicSidecarPresent: boolean
  readonly psionicProbeOk: boolean
  readonly bundledBinaryPath: string | null
  readonly bundledKernelsPath: string | null
  readonly resolvedBinaryPath: string | null
}

function isNonEmptyFileSync(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

export function evaluatePackagedPsionicSmoke(
  input: PsionicSmokeEvaluationInput
): PsionicSmokeEvaluationResult {
  const checkFile = input.isNonEmptyFile ?? isNonEmptyFileSync
  const bundledPsionicDir =
    typeof input.resourcesPath === "string" && input.resourcesPath.length > 0
      ? path.join(input.resourcesPath, "psionic")
      : null

  const bundledBinaryCandidate = bundledPsionicDir
    ? path.join(bundledPsionicDir, psionicExeName(input.platform))
    : null
  const bundledBinaryPresent =
    bundledBinaryCandidate !== null && checkFile(bundledBinaryCandidate)

  let bundledKernelsCandidate: string | null = null
  if (bundledPsionicDir) {
    if (input.platform === "darwin") {
      bundledKernelsCandidate = path.join(bundledPsionicDir, "inkling-kernels.metal")
    } else {
      const ptxb = path.join(bundledPsionicDir, "inkling-kernels-cuda.ptxb")
      const cu = path.join(bundledPsionicDir, "inkling-kernels-cuda.cu")
      bundledKernelsCandidate = checkFile(ptxb) ? ptxb : cu
    }
  }
  const bundledKernelsPresent =
    bundledKernelsCandidate !== null && checkFile(bundledKernelsCandidate)
  const psionicSidecarPresent = bundledBinaryPresent && bundledKernelsPresent

  const requiredSidecar =
    input.isPackaged &&
    input.platform === "darwin" &&
    input.arch === "arm64" &&
    !input.skipPsionic

  const hw = input.hardwareReport
  const snapHw = input.localModelHardware
  const baseProbeOk = Boolean(
    hw &&
      hw.ok === true &&
      hw.probeError === null &&
      hw.binaryPath !== null &&
      hw.deviceName.length > 0 &&
      snapHw &&
      snapHw.probed === true &&
      snapHw.binaryAvailable === true &&
      snapHw.probeError === null
  )

  const psionicProbeOk = requiredSidecar
    ? Boolean(
        baseProbeOk &&
          hw?.backend === "metal" &&
          snapHw?.backend === "metal" &&
          bundledBinaryCandidate !== null &&
          input.resolvedBinaryPath === bundledBinaryCandidate &&
          hw?.binaryPath === bundledBinaryCandidate
      )
    : baseProbeOk

  const ok =
    input.localModelPresent &&
    input.localModelInModels &&
    (!requiredSidecar || (psionicSidecarPresent && psionicProbeOk))

  return {
    ok,
    requiredSidecar,
    psionicSidecarPresent,
    psionicProbeOk,
    bundledBinaryPath: bundledBinaryPresent ? bundledBinaryCandidate : null,
    bundledKernelsPath: bundledKernelsPresent ? bundledKernelsCandidate : null,
    resolvedBinaryPath: input.resolvedBinaryPath
  }
}

async function runPackagedSmokeCheck(win: BrowserWindow): Promise<void> {
  const rt = ensureRuntime()
  try {
    if (win.webContents.isLoadingMainFrame()) {
      await new Promise<void>((resolve) => {
        win.webContents.once("did-finish-load", () => resolve())
      })
    }

    const oc = await rt.engine.start()
    const clientReady = Boolean(oc)

    const domCheck = (await win.webContents.executeJavaScript(
      `(async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const appEl = document.getElementById("app");
          if (appEl && appEl.children.length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const hostAttr = document.documentElement.getAttribute("data-desktop-host") || "";
        const osAttr = document.documentElement.getAttribute("data-desktop-os") || "";
        const hasBridge =
          typeof window.__oaDesktopPostMessage === "function" &&
          typeof window.electron?.postMessage === "function" &&
          typeof window.electron?.invokeIde === "function";
        const initialState = window.electron?.initialState ? await window.electron.initialState : null;
        const ideState = window.electron?.invokeIde ? await window.electron.invokeIde("ideGetState") : null;
        const dirListing = window.electron?.invokeIde ? await window.electron.invokeIde("ideListDir", { relDir: "" }) : null;
        const appsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideDetectApps") : null;
        const permsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideSavedPermissions") : null;
        const mcpRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideMcpStatus") : null;
        const wtRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideGitWorktrees") : null;
        const voiceRes = window.electron?.invokeIde ? await window.electron.invokeIde("voiceGetConfig") : null;
        const subqRes = window.electron?.invokeIde ? await window.electron.invokeIde("subqGetStatus") : null;
        let subqE2E = null;
        if (${JSON.stringify(process.env["OA_SMOKE_SUBQ"] === "1")}) {
          const waitFor = async (predicate, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const val = predicate();
              if (val) return val;
              await new Promise((r) => setTimeout(r, 80));
            }
            return null;
          };
          // Ensure interactive auth (signed_in or click local_only if signed out)
          let trigger = await waitFor(() => document.querySelector('[data-testid="bare-model-trigger"]'), 6000);
          if (!trigger) {
            const localBtn = document.querySelector('[data-testid="bare-login-local-only-btn"]');
            if (localBtn) localBtn.click();
            trigger = await waitFor(() => document.querySelector('[data-testid="bare-model-trigger"]'), 6000);
          }
          let pickerRowFound = false;
          let pickerRowText = null;
          let selectedSubq = false;
          let replyText = null;
          let errorText = null;
          if (trigger) {
            trigger.click();
            const row = await waitFor(() => document.querySelector('[data-testid="model-picker-row-subq/subq-savant-latest"]'), 5000);
            if (row) {
              pickerRowFound = true;
              pickerRowText = row.textContent?.trim() || null;
              row.click();
              selectedSubq = true;
            }
            if (selectedSubq) {
              const input = await waitFor(() => document.querySelector('[data-testid="bare-input"]'), 4000);
              if (input) {
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
                if (setter) setter.call(input, "Reply with exactly: DESKTOP-SUBQ-VERIFIED");
                else input.value = "Reply with exactly: DESKTOP-SUBQ-VERIFIED";
                input.dispatchEvent(new Event("input", { bubbles: true }));
                const submitBtn = await waitFor(() => {
                  const btn = document.querySelector('[data-testid="bare-submit"]');
                  return btn && !btn.disabled ? btn : null;
                }, 4000);
                if (submitBtn) {
                  submitBtn.click();
                  const msg = await waitFor(() => {
                    const els = Array.from(document.querySelectorAll('[data-testid="bare-assistant-msg"]'));
                    const last = els.at(-1);
                    const txt = last?.textContent?.trim() || "";
                    if (txt.includes("DESKTOP-SUBQ-VERIFIED")) return last;
                    return null;
                  }, 35000);
                  replyText = msg?.textContent?.trim() || null;
                } else {
                  errorText = "submit button stayed disabled";
                }
              } else {
                errorText = "bare-input not found";
              }
            }
          } else {
            errorText = "bare-model-trigger not visible";
          }
          subqE2E = {
            pickerRowFound,
            pickerRowText,
            selectedSubq,
            replyText,
            errorText
          };
        }
        const fwRes = window.electron?.invokeIde ? await window.electron.invokeIde("fireworksGetStatus") : null;
        let fireworksE2E = null;
        if (${JSON.stringify(process.env["OA_SMOKE_FIREWORKS"] === "1")}) {
          const waitForSelector = async (selector, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const el = document.querySelector(selector);
              if (el) return el;
              await new Promise((r) => setTimeout(r, 80));
            }
            return null;
          };
          let trigger = await waitForSelector('[data-testid="bare-model-trigger"]', 5000);
          if (!trigger) {
            const localBtn = document.querySelector('[data-testid="bare-login-local-only-btn"]');
            if (localBtn) localBtn.click();
            trigger = await waitForSelector('[data-testid="bare-model-trigger"]', 5000);
          }
          if (trigger) {
            trigger.click();
            const fwRow = await waitForSelector('[data-testid="model-picker-row-fireworks/deepseek-v4p1-flash-1017-ultrafast"]', 5000);
            if (fwRow) {
              const rowText = fwRow.textContent?.trim() || "";
              fwRow.click();
              await new Promise((r) => setTimeout(r, 250));
              const triggerTextAfter = document.querySelector('[data-testid="bare-model-trigger"]')?.textContent?.trim() || "";
              const textarea = await waitForSelector('[data-testid="bare-input"]', 3000);
              let replyText = null;
              let footerText = null;
              if (textarea) {
                const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
                if (setter) setter.call(textarea, "Reply with exactly: FIREWORKS_DESKTOP_OK");
                else textarea.value = "Reply with exactly: FIREWORKS_DESKTOP_OK";
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
                await new Promise((r) => setTimeout(r, 150));
                const submitBtn = document.querySelector('[data-testid="bare-submit"]');
                if (submitBtn && !submitBtn.disabled) submitBtn.click();
                else textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
                const until = Date.now() + 25000;
                while (Date.now() < until) {
                  const replies = Array.from(document.querySelectorAll('[data-testid="bare-reply"]'));
                  const metrics = Array.from(document.querySelectorAll('[data-testid="bare-msg-metrics"]'));
                  const errs = Array.from(document.querySelectorAll('[data-testid="bare-error"]'));
                  const lastReply = replies[replies.length - 1]?.textContent?.trim() || "";
                  const lastMetrics = metrics[metrics.length - 1]?.textContent?.trim() || "";
                  const lastErr = errs[errs.length - 1]?.textContent?.trim() || "";
                  if (lastErr.length > 0) {
                    replyText = "ERROR: " + lastErr;
                    break;
                  }
                  if (lastReply.length > 0 && lastMetrics.length > 0) {
                    replyText = lastReply.slice(0, 240);
                    footerText = lastMetrics;
                    break;
                  }
                  await new Promise((r) => setTimeout(r, 150));
                }
              }
              fireworksE2E = {
                pickerFound: true,
                rowFound: true,
                rowText: rowText.slice(0, 140),
                triggerTextAfter,
                replyText,
                footerText
              };
            } else {
              fireworksE2E = { pickerFound: true, rowFound: false, rowText: null, triggerTextAfter: null, replyText: null, footerText: null };
            }
          } else {
            fireworksE2E = { pickerFound: false, rowFound: false, rowText: null, triggerTextAfter: null, replyText: null, footerText: null };
          }
        }
        let voiceE2E = null;
        if (${JSON.stringify(process.env["OA_SMOKE_VOICE"] === "1")}) {
          const waitFor = async (selector, timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              const el = document.querySelector(selector);
              if (el) return el;
              await new Promise((r) => setTimeout(r, 80));
            }
            return null;
          };
          // If signed out on login gate, click local_only button if present or wait for header voice button
          let voiceBtn = await waitFor('[data-testid="bare-header-voice-btn"]', 4000);
          if (!voiceBtn) {
            const localBtn = document.querySelector('[data-testid="bare-login-local-only-btn"]');
            if (localBtn) localBtn.click();
            voiceBtn = await waitFor('[data-testid="bare-header-voice-btn"]', 4000);
          }
          if (voiceBtn) {
            voiceBtn.click();
            const connected = await waitFor('[data-testid="bare-voice-screen"][data-voice-status="connected"]', 15000);
            let replyText = null;
            let ttfaText = null;
            let codingFlow = null;
            if (connected) {
              if (${JSON.stringify(process.env["OA_SMOKE_VOICE_CODING"] === "1")}) {
                const prevSelectedModel =
                  typeof ideState?.prefs?.selectedModel === "string"
                    ? ideState.prefs.selectedModel
                    : null;
                if (
                  window.electron?.invokeIde &&
                  prevSelectedModel !== "google/gemini-4-neon"
                ) {
                  await window.electron.invokeIde("ideSetPrefs", {
                    selectedModel: "google/gemini-4-neon"
                  });
                }
                const input = await waitFor('[data-testid="bare-voice-prompt-input"]', 3000);
                const sendBtn = await waitFor('[data-testid="bare-voice-prompt-send"]', 3000);
                if (input && sendBtn) {
                  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
                  proto?.set?.call(
                    input,
                    "Call start_coding_chat right now with openOnScreen=false and the exact prompt: Reply with the single word VOICE_E2E_OK and do not run any tools. Then call open_view to open that coding chat on screen."
                  );
                  input.dispatchEvent(new Event("input", { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 120));
                  sendBtn.click();
                  const miniPill = await waitFor('[data-testid="bare-voice-mini-pill"]', 25000);
                  let userMsgText = null;
                  let assistantMsgText = null;
                  let lastRawAssistantText = null;
                  let bareErrorText = null;
                  let msgCount = 0;
                  if (miniPill) {
                    const replyDeadline = Date.now() + 25000;
                    while (Date.now() < replyDeadline) {
                      const userEl = document.querySelector('[data-testid="bare-user-msg"]');
                      const asstEls = Array.from(
                        document.querySelectorAll('.oa-bare-msg[data-role="assistant"]')
                      );
                      msgCount = document.querySelectorAll('.oa-bare-msg').length;
                      userMsgText = userEl?.textContent?.trim() || null;
                      const lastAsst = asstEls[asstEls.length - 1];
                      const asstText = lastAsst?.textContent?.trim() || "";
                      lastRawAssistantText = asstText || null;
                      bareErrorText =
                        document.querySelector('[data-testid="bare-error"]')?.textContent?.trim() ||
                        null;
                      if (asstText.includes("VOICE_E2E_OK")) {
                        assistantMsgText = asstText;
                        break;
                      }
                      if (bareErrorText) break;
                      await new Promise((r) => setTimeout(r, 200));
                    }
                  }
                  codingFlow = {
                    prevSelectedModel,
                    miniPillVisible: Boolean(miniPill),
                    msgCount,
                    userMsgText,
                    assistantMsgText,
                    lastRawAssistantText,
                    bareErrorText
                  };
                  const miniEnd = document.querySelector('[data-testid="bare-voice-mini-end"]');
                  if (miniEnd) miniEnd.click();
                  if (
                    window.electron?.invokeIde &&
                    prevSelectedModel &&
                    prevSelectedModel !== "google/gemini-4-neon"
                  ) {
                    await window.electron.invokeIde("ideSetPrefs", {
                      selectedModel: prevSelectedModel
                    });
                  }
                }
              } else {
                const chip = await waitFor('[data-testid="bare-voice-demo-chip-0"]', 3000);
                if (chip) {
                  chip.click();
                  const assistantTurn = await waitFor('[data-testid="bare-voice-transcript"] [data-role="assistant"][data-final="true"]', 15000);
                  replyText = assistantTurn?.textContent?.trim() || null;
                  ttfaText = document.querySelector('[data-testid="bare-voice-ttfa-badge"]')?.textContent?.trim() || null;
                }
                const endBtn = document.querySelector('[data-testid="bare-voice-disconnect-btn"]');
                if (endBtn) endBtn.click();
              }
            }
            const errText = document.querySelector('[data-testid="bare-voice-screen"] .oa-alert')?.textContent?.trim() || null;
            voiceE2E = {
              buttonFound: true,
              connected: Boolean(connected),
              replyText,
              ttfaText,
              codingFlow,
              errText
            };
          } else {
            voiceE2E = { buttonFound: false, connected: false, replyText: null, ttfaText: null, errText: "voice button not visible" };
          }
        }
        const appChildren = document.getElementById("app")?.children.length ?? 0;
        const models = Array.isArray(ideState?.models) ? ideState.models : [];
        const localModel = ideState?.localModel ?? null;
        return {
          url: window.location.href,
          hostAttr,
          osAttr,
          hasBridge,
          appChildren,
          initialState,
          ideOk: Boolean(ideState && models.length > 0),
          dirOk: Boolean(dirListing && dirListing.ok === true),
          appsCount: Array.isArray(appsRes?.apps) ? appsRes.apps.length : 0,
          permsOk: Boolean(permsRes && permsRes.ok === true),
          mcpOk: Boolean(mcpRes && mcpRes.ok === true),
          wtOk: Boolean(wtRes && wtRes.ok === true),
          voiceOk: Boolean(voiceRes && voiceRes.ok === true),
          voiceE2E,
          subqOk: Boolean(subqRes && subqRes.ok === true),
          subqStatus: subqRes?.subqStatus ?? ideState?.subqStatus ?? null,
          subqInModels: models.some((m) => m && m.id === ${JSON.stringify(SUBQ_MODEL_OPTION_ID)}),
          subqE2E,
          fireworksOk: Boolean(fwRes && fwRes.ok === true),
          fireworksReachable: Boolean(fwRes?.fireworksStatus?.reachable === true),
          fireworksModelInModels: models.some((m) => m && m.id === ${JSON.stringify(FIREWORKS_MODEL_OPTION_ID)}),
          fireworksE2E,
          modelCount: models.length,
          localModelPresent: Boolean(localModel && localModel.hardware && Array.isArray(localModel.variants)),
          localModelInModels: models.some((m) => m && m.id === ${JSON.stringify(LOCAL_MODEL_OPTION_ID)}),
          localModelActiveVariantId: typeof localModel?.activeVariantId === "string" ? localModel.activeVariantId : null,
          localModelHardware: localModel?.hardware ?? null
        };
      })()`
    )) as {
      readonly url: string
      readonly hostAttr: string
      readonly osAttr: string
      readonly hasBridge: boolean
      readonly appChildren: number
      readonly initialState: DesktopInitialState | null
      readonly ideOk: boolean
      readonly dirOk: boolean
      readonly appsCount: number
      readonly permsOk: boolean
      readonly mcpOk: boolean
      readonly wtOk: boolean
      readonly voiceOk: boolean
      readonly voiceE2E: Record<string, unknown> | null
      readonly subqOk: boolean
      readonly subqStatus: SubqEndpointStatus | null
      readonly subqInModels: boolean
      readonly subqE2E: Record<string, unknown> | null
      readonly fireworksOk: boolean
      readonly fireworksReachable: boolean
      readonly fireworksModelInModels: boolean
      readonly fireworksE2E: Record<string, unknown> | null
      readonly modelCount: number
      readonly localModelPresent: boolean
      readonly localModelInModels: boolean
      readonly localModelActiveVariantId: string | null
      readonly localModelHardware: LocalModelHardwareSnapshot | null
    }

    await rt.localModels.ensureProbed()
    const hwReport = rt.psionic.getLastHardwareReport()
    const resolvedBinaryPath = resolvePsionicBinary({
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      repoRoot: resolveDevRepoRoot(),
      env: process.env
    })

    const psionicSmoke = evaluatePackagedPsionicSmoke({
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
      resourcesPath: process.resourcesPath,
      skipPsionic: process.env["OA_SKIP_PSIONIC"] === "1",
      localModelPresent: domCheck.localModelPresent,
      localModelInModels: domCheck.localModelInModels,
      localModelHardware: domCheck.localModelHardware,
      hardwareReport: hwReport,
      resolvedBinaryPath
    })

    const ok =
      domCheck.hostAttr === "electron" &&
      domCheck.hasBridge &&
      domCheck.appChildren > 0 &&
      domCheck.initialState !== null &&
      domCheck.ideOk &&
      domCheck.dirOk &&
      domCheck.permsOk &&
      domCheck.mcpOk &&
      domCheck.wtOk &&
      domCheck.voiceOk &&
      domCheck.subqOk &&
      domCheck.subqInModels &&
      domCheck.fireworksOk &&
      domCheck.fireworksModelInModels &&
      psionicSmoke.ok &&
      clientReady

    console.log(
      `OA_SMOKE_RESULT ${JSON.stringify({
        ok,
        isPackaged: app.isPackaged,
        url: domCheck.url,
        hostAttr: domCheck.hostAttr,
        osAttr: domCheck.osAttr,
        hasBridge: domCheck.hasBridge,
        appChildren: domCheck.appChildren,
        os: domCheck.initialState?.os ?? null,
        channel: domCheck.initialState?.channel ?? null,
        version: domCheck.initialState?.version ?? null,
        appVersionLabel: domCheck.initialState?.appVersionLabel ?? null,
        ideOk: domCheck.ideOk,
        dirOk: domCheck.dirOk,
        appsCount: domCheck.appsCount,
        permsOk: domCheck.permsOk,
        mcpOk: domCheck.mcpOk,
        wtOk: domCheck.wtOk,
        voiceOk: domCheck.voiceOk,
        voiceE2E: domCheck.voiceE2E,
        subqOk: domCheck.subqOk,
        subqInModels: domCheck.subqInModels,
        subqStatus: domCheck.subqStatus,
        subqE2E: domCheck.subqE2E,
        fireworksOk: domCheck.fireworksOk,
        fireworksReachable: domCheck.fireworksReachable,
        fireworksModelInModels: domCheck.fireworksModelInModels,
        fireworksE2E: domCheck.fireworksE2E,
        modelCount: domCheck.modelCount,
        localModelPresent: domCheck.localModelPresent,
        localModelInModels: domCheck.localModelInModels,
        psionicSidecarPresent: psionicSmoke.psionicSidecarPresent,
        psionicProbeOk: psionicSmoke.psionicProbeOk,
        psionicBinaryPath: psionicSmoke.resolvedBinaryPath,
        psionicKernelsPath: psionicSmoke.bundledKernelsPath,
        localModel: domCheck.localModelHardware
          ? {
              activeVariantId: domCheck.localModelActiveVariantId,
              hardware: {
                ok: Boolean(hwReport?.ok === true && hwReport.probeError === null),
                probed: domCheck.localModelHardware.probed,
                supported: domCheck.localModelHardware.supported,
                backend: domCheck.localModelHardware.backend,
                deviceName: domCheck.localModelHardware.deviceName,
                systemRamGB: domCheck.localModelHardware.systemRamGB,
                binaryAvailable: domCheck.localModelHardware.binaryAvailable,
                probeError: domCheck.localModelHardware.probeError
              }
            }
          : null,
        clientReady
      })}`
    )
    rt.terminalManager.kill()
    await rt.localModels.dispose().catch(() => undefined)
    await rt.engine.close()
    rt.store.close()
    app.exit(ok ? 0 : 1)
  } catch (err) {
    console.error("OA_SMOKE_ERROR", err instanceof Error ? err.stack ?? err.message : String(err))
    rt.terminalManager.kill()
    await rt.localModels.dispose().catch(() => undefined)
    await rt.engine.close().catch(() => undefined)
    rt.store.close()
    app.exit(1)
  }
}
