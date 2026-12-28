/**
 * Layer 2 — Persisted user preferences (`~/.openagents/psionic-code/preferences.json`).
 *
 * Remembers the user's chosen model and execution mode across `psi` sessions so
 * restarting never reverts to a tiny fallback model. Guarded by atomic `O_EXCL`
 * lockfiles, `.bak` backup rotation, and structured corrupt-JSON warnings.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  atomicWriteFileWithBackup,
  withFileLock,
  withFileLockSync,
  type FileLockOptions
} from "../runtime/trust.ts"

export const PreferenceExecutionMode = Schema.Literals(["auto", "cloud", "local"])
export type PreferenceExecutionMode = typeof PreferenceExecutionMode.Type

export const PreferenceThemeName = Schema.Literals([
  "dark",
  "light",
  "none",
  "auto",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])
export type PreferenceThemeName = typeof PreferenceThemeName.Type

/**
 * @deprecated Legacy screen-mode key (`alternate-screen` | `inline`).
 * Canonical key is `tuiScreenMode` (`fullscreen` | `classic`).
 * Preserved for backward read/write compatibility with older configs.
 */
export const ScreenModePreference = Schema.Literals(["alternate-screen", "inline"])
export type ScreenModePreference = typeof ScreenModePreference.Type

export const PreferenceTuiScreenMode = Schema.Literals(["fullscreen", "classic"])
export type PreferenceTuiScreenMode = typeof PreferenceTuiScreenMode.Type

export const PreferenceTodoOverlayMode = Schema.Literals(["auto", "compact", "hidden"])
export type PreferenceTodoOverlayMode = typeof PreferenceTodoOverlayMode.Type

export function legacyScreenModeToTuiScreenMode(
  mode: ScreenModePreference
): PreferenceTuiScreenMode {
  return mode === "inline" ? "classic" : "fullscreen"
}

export function tuiScreenModeToLegacyScreenMode(
  mode: PreferenceTuiScreenMode
): ScreenModePreference {
  return mode === "classic" ? "inline" : "alternate-screen"
}

/**
 * Resolve the canonical `tuiScreenMode` preference, falling back seamlessly
 * to legacy `screenMode` when reading older `preferences.json` files.
 */
export function resolvePreferenceTuiScreenMode(
  prefs?: Pick<PsionicPreferences, "tuiScreenMode" | "screenMode"> | undefined
): PreferenceTuiScreenMode | undefined {
  if (!prefs) return undefined
  if (prefs.tuiScreenMode !== undefined) return prefs.tuiScreenMode
  if (prefs.screenMode !== undefined) {
    return legacyScreenModeToTuiScreenMode(prefs.screenMode)
  }
  return undefined
}

import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile
} from "@openagentsinc/agent/psionic-engine/providers/index.ts"
export { DEFAULT_REASONING_EFFORT, ReasoningEffortProfile }

export const CURRENT_MODEL_DEFAULT_EPOCH = 3 as const

export const PsionicPreferences = Schema.Struct({
  mode: Schema.optionalKey(PreferenceExecutionMode),
  model: Schema.optionalKey(Schema.NonEmptyString),
  modelDefaultEpoch: Schema.optionalKey(Schema.Number),
  subagentModel: Schema.optionalKey(Schema.String),
  subagentEffort: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  theme: Schema.optionalKey(PreferenceThemeName),
  screenMode: Schema.optionalKey(ScreenModePreference),
  tuiScreenMode: Schema.optionalKey(PreferenceTuiScreenMode),
  todoOverlayMode: Schema.optionalKey(PreferenceTodoOverlayMode),
  reasoningEffort: Schema.optionalKey(ReasoningEffortProfile),
  onboardingCompleted: Schema.optionalKey(Schema.Boolean),
  firstRunSkipped: Schema.optionalKey(Schema.Boolean),
  hybridOffload: Schema.optionalKey(Schema.Boolean),
  swarmSeeding: Schema.optionalKey(Schema.Boolean),
  strictTools: Schema.optionalKey(Schema.Boolean),
  ignoredModelUpgradeId: Schema.optionalKey(Schema.String)
})
export type PsionicPreferences = typeof PsionicPreferences.Type

const PsionicPreferencesJson = Schema.fromJsonString(PsionicPreferences)

export interface PreferencesWarning {
  readonly code: "malformed_json" | "read_error"
  readonly filePath: string
  readonly message: string
  readonly backupPath?: string | undefined
}

export interface ReadPreferencesResult {
  readonly preferences: PsionicPreferences | undefined
  readonly warning?: PreferencesWarning | undefined
}

export interface SavePreferencesResult {
  readonly preferences: PsionicPreferences
  readonly backupPath?: string | undefined
  readonly warning?: PreferencesWarning | undefined
}

export function resolvePreferencesFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "preferences.json")
}

function preserveCorruptPreferencesBackup(filePath: string): string | undefined {
  const backupPath = `${filePath}.bak`
  try {
    if (fs.existsSync(filePath) && !fs.existsSync(backupPath)) {
      fs.copyFileSync(filePath, backupPath)
      try {
        fs.chmodSync(backupPath, 0o600)
      } catch {
        // Best-effort chmod
      }
    }
    return fs.existsSync(backupPath) ? backupPath : undefined
  } catch {
    return undefined
  }
}

const STALE_CLOUD_SUBAGENT_MODEL_TOKENS = new Set([
  "helium",
  "neon",
  "carbon",
  "gemini-helium",
  "gemini-4-neon",
  "gemini-neon",
  "gemini-4-carbon",
  "gemini-carbon",
  "google/gemini-helium",
  "google/gemini-4-neon",
  "google/gemini-4-carbon",
  "openagents/helium",
  "openagents/neon",
  "openagents/carbon",
  "openagents/pq4a"
])

function isStaleCloudModelId(model: string | undefined): boolean {
  if (!model) return false
  const lower = model.trim().toLowerCase()
  if (lower.length === 0) return false
  if (STALE_CLOUD_SUBAGENT_MODEL_TOKENS.has(lower)) return true
  if (
    lower.startsWith("openagents/") ||
    lower.startsWith("anthropic/") ||
    lower.startsWith("openai/") ||
    lower.startsWith("openrouter/") ||
    lower.startsWith("fireworks/") ||
    lower.startsWith("opencode/") ||
    lower.startsWith("google/")
  ) {
    return true
  }
  return false
}

function isLocalPsionicProviderToken(provider: string | undefined): boolean {
  if (!provider) return false
  const lower = provider.trim().toLowerCase()
  return lower === "local" || lower === "psionic" || lower.startsWith("psionic-")
}

/**
 * Coerce stale v0.1.x cloud preferences (`mode: "cloud"|"auto"`, cloud `subagentModel`,
 * non-Psionic `provider`, or remote `baseUrl`) safely to local-Psionic defaults.
 */
export function sanitizePreferencesForLocalProfile(prefs: PsionicPreferences): PsionicPreferences {
  const next: MutablePreferencesDraft = { ...prefs }
  if (next.mode === "cloud" || next.mode === "auto") {
    next.mode = "local"
  }
  if (next.baseUrl !== undefined && !isStrictLoopbackUrl(next.baseUrl)) {
    delete next.baseUrl
  }
  if (next.provider !== undefined && !isLocalPsionicProviderToken(next.provider)) {
    delete next.provider
  }
  if (isStaleCloudModelId(next.model)) {
    delete next.model
  }
  if (isStaleCloudModelId(next.subagentModel)) {
    next.subagentModel = "inherit"
  }
  return Schema.decodeSync(PsionicPreferences)(next)
}

function normalizeReadPreferences(prefs: PsionicPreferences): PsionicPreferences {
  if (prefs.tuiScreenMode === undefined && prefs.screenMode !== undefined) {
    return Schema.decodeSync(PsionicPreferences)({
      ...prefs,
      tuiScreenMode: legacyScreenModeToTuiScreenMode(prefs.screenMode)
    })
  }
  return prefs
}

export function readStoredPreferencesResult(homeDir: string = os.homedir()): ReadPreferencesResult {
  const filePath = resolvePreferencesFilePath(homeDir)
  if (!fs.existsSync(filePath)) {
    return { preferences: undefined }
  }
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      preferences: undefined,
      warning: {
        code: "read_error",
        filePath,
        message: `Failed to read preferences file '${filePath}': ${detail}`
      }
    }
  }

  let normalizedRaw = raw
  try {
    const parsedRaw: unknown = JSON.parse(raw)
    if (typeof parsedRaw === "object" && parsedRaw !== null && !Array.isArray(parsedRaw)) {
      const rec = parsedRaw as Record<string, unknown>
      if (rec["mode"] === "hybrid") {
        normalizedRaw = JSON.stringify({
          ...rec,
          mode: "auto",
          hybridOffload: rec["hybridOffload"] ?? true
        })
      } else if (rec["mode"] === "byok") {
        normalizedRaw = JSON.stringify({
          ...rec,
          mode: "cloud"
        })
      }
    }
  } catch {
    normalizedRaw = raw
  }

  const decoded = Schema.decodeOption(PsionicPreferencesJson)(normalizedRaw)
  if (Option.isSome(decoded)) {
    const normalized = normalizeReadPreferences(decoded.value)
    const prefs = cloudCapabilities.cloudEnabled
      ? normalized
      : sanitizePreferencesForLocalProfile(normalized)
    return { preferences: prefs }
  }

  const backupPath = preserveCorruptPreferencesBackup(filePath)
  return {
    preferences: undefined,
    warning: {
      code: "malformed_json",
      filePath,
      ...(backupPath !== undefined ? { backupPath } : {}),
      message: `Malformed JSON in preferences file '${filePath}'; preserved backup${backupPath ? ` at '${backupPath}'` : ""} instead of silently wiping state.`
    }
  }
}

export function readStoredPreferences(
  homeDir: string = os.homedir(),
  onWarning?: (warning: PreferencesWarning) => void
): PsionicPreferences | undefined {
  const res = readStoredPreferencesResult(homeDir)
  if (res.warning) {
    onWarning?.(res.warning)
  }
  return res.preferences
}

export function saveStoredPreferencesResult(
  patch: PsionicPreferences,
  homeDir: string = os.homedir(),
  lockOptions?: FileLockOptions
): SavePreferencesResult {
  const filePath = resolvePreferencesFilePath(homeDir)
  return withFileLockSync(
    filePath,
    () => {
      const existingRes = readStoredPreferencesResult(homeDir)
      const merged = buildMergedPreferences(existingRes.preferences ?? {}, patch)
      const serialized = `${JSON.stringify(merged, null, 2)}\n`
      const writeRes = atomicWriteFileWithBackup(filePath, serialized)
      return {
        preferences: merged,
        ...(writeRes.backupPath !== undefined ? { backupPath: writeRes.backupPath } : {}),
        ...(existingRes.warning !== undefined ? { warning: existingRes.warning } : {})
      }
    },
    lockOptions
  )
}

export function saveStoredPreferences(
  patch: PsionicPreferences,
  homeDir: string = os.homedir(),
  onWarning?: (warning: PreferencesWarning) => void
): PsionicPreferences {
  const res = saveStoredPreferencesResult(patch, homeDir)
  if (res.warning) {
    onWarning?.(res.warning)
  }
  return res.preferences
}

export function saveStoredPreferencesAsync(
  patch: PsionicPreferences,
  homeDir: string = os.homedir(),
  lockOptions?: FileLockOptions
): Promise<SavePreferencesResult> {
  const filePath = resolvePreferencesFilePath(homeDir)
  return withFileLock(
    filePath,
    () => {
      const existingRes = readStoredPreferencesResult(homeDir)
      const merged = buildMergedPreferences(existingRes.preferences ?? {}, patch)
      const serialized = `${JSON.stringify(merged, null, 2)}\n`
      const writeRes = atomicWriteFileWithBackup(filePath, serialized)
      return {
        preferences: merged,
        ...(writeRes.backupPath !== undefined ? { backupPath: writeRes.backupPath } : {}),
        ...(existingRes.warning !== undefined ? { warning: existingRes.warning } : {})
      }
    },
    lockOptions
  )
}

export function resolveEffectiveStoredModelPreference(prefs: PsionicPreferences | undefined): string | undefined {
  const raw = prefs?.model?.trim()
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  if (lower === "psionic/zeratul" || lower === "zeratul" || lower === "agent/zeratul") return raw
  return (prefs?.modelDefaultEpoch ?? 0) < CURRENT_MODEL_DEFAULT_EPOCH ? undefined : raw
}

interface MutablePreferencesDraft {
  mode?: PreferenceExecutionMode
  model?: string
  modelDefaultEpoch?: number
  subagentModel?: string
  subagentEffort?: string
  provider?: string
  baseUrl?: string
  theme?: PreferenceThemeName
  screenMode?: ScreenModePreference
  tuiScreenMode?: PreferenceTuiScreenMode
  todoOverlayMode?: PreferenceTodoOverlayMode
  reasoningEffort?: ReasoningEffortProfile
  onboardingCompleted?: boolean
  firstRunSkipped?: boolean
  hybridOffload?: boolean
  swarmSeeding?: boolean
  strictTools?: boolean
  ignoredModelUpgradeId?: string
}

function buildMergedPreferences(
  existing: PsionicPreferences,
  patch: PsionicPreferences
): PsionicPreferences {
  const mode = patch.mode ?? existing.mode
  const model = patch.model ?? existing.model
  const modelDefaultEpoch =
    patch.modelDefaultEpoch ??
    (patch.model !== undefined ? CURRENT_MODEL_DEFAULT_EPOCH : existing.modelDefaultEpoch)
  const subagentModel =
    patch.subagentModel !== undefined ? patch.subagentModel.trim() : existing.subagentModel
  const subagentEffort =
    patch.subagentEffort !== undefined ? patch.subagentEffort.trim() : existing.subagentEffort
  const provider = patch.provider ?? existing.provider
  const baseUrl = patch.baseUrl ?? existing.baseUrl
  const theme = patch.theme ?? existing.theme
  // Consolidate legacy `screenMode` onto canonical `tuiScreenMode`:
  // - Canonical `patch.tuiScreenMode` wins and clears stale legacy `screenMode` unless explicitly provided.
  // - Legacy `patch.screenMode` updates canonical `tuiScreenMode` too so `/config` and launch stay in sync.
  let tuiScreenMode: PreferenceTuiScreenMode | undefined
  let screenMode: ScreenModePreference | undefined
  if (patch.tuiScreenMode !== undefined) {
    tuiScreenMode = patch.tuiScreenMode
    screenMode = patch.screenMode
  } else if (patch.screenMode !== undefined) {
    screenMode = patch.screenMode
    tuiScreenMode = legacyScreenModeToTuiScreenMode(patch.screenMode)
  } else {
    tuiScreenMode =
      existing.tuiScreenMode ??
      (existing.screenMode !== undefined
        ? legacyScreenModeToTuiScreenMode(existing.screenMode)
        : undefined)
    screenMode = existing.screenMode
  }
  const reasoningEffort = patch.reasoningEffort ?? existing.reasoningEffort
  const todoOverlayMode = patch.todoOverlayMode ?? existing.todoOverlayMode
  const onboardingCompleted = patch.onboardingCompleted ?? existing.onboardingCompleted
  const firstRunSkipped = patch.firstRunSkipped ?? existing.firstRunSkipped
  const hybridOffload = patch.hybridOffload ?? existing.hybridOffload
  const swarmSeeding = patch.swarmSeeding ?? existing.swarmSeeding
  const strictTools = patch.strictTools ?? existing.strictTools
  const ignoredModelUpgradeId =
    patch.ignoredModelUpgradeId !== undefined
      ? patch.ignoredModelUpgradeId.trim()
      : existing.ignoredModelUpgradeId

  const raw: MutablePreferencesDraft = {}
  if (mode !== undefined) raw.mode = mode
  if (model !== undefined) raw.model = model
  if (modelDefaultEpoch !== undefined) raw.modelDefaultEpoch = modelDefaultEpoch
  if (subagentModel !== undefined && subagentModel.length > 0) {
    raw.subagentModel = subagentModel
  }
  if (subagentEffort !== undefined && subagentEffort.length > 0) {
    raw.subagentEffort = subagentEffort
  }
  if (provider !== undefined) raw.provider = provider
  if (baseUrl !== undefined) raw.baseUrl = baseUrl
  if (theme !== undefined) raw.theme = theme
  if (screenMode !== undefined) raw.screenMode = screenMode
  if (tuiScreenMode !== undefined) raw.tuiScreenMode = tuiScreenMode
  if (todoOverlayMode !== undefined) raw.todoOverlayMode = todoOverlayMode
  if (reasoningEffort !== undefined) raw.reasoningEffort = reasoningEffort
  if (onboardingCompleted !== undefined) raw.onboardingCompleted = onboardingCompleted
  if (firstRunSkipped !== undefined) raw.firstRunSkipped = firstRunSkipped
  if (hybridOffload !== undefined) raw.hybridOffload = hybridOffload
  if (swarmSeeding !== undefined) raw.swarmSeeding = swarmSeeding
  if (strictTools !== undefined) raw.strictTools = strictTools
  if (ignoredModelUpgradeId !== undefined && ignoredModelUpgradeId.length > 0) {
    raw.ignoredModelUpgradeId = ignoredModelUpgradeId
  }
  return Schema.decodeSync(PsionicPreferences)(raw)
}
