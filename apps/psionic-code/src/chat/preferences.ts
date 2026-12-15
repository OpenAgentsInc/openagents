/**
 * Layer 2 — Persisted user preferences (`~/.openagents/psionic-code/preferences.json`).
 *
 * Remembers the user's chosen model and execution mode across `psi` sessions so
 * restarting never reverts to a tiny fallback model.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const PreferenceExecutionMode = Schema.Literals(["auto", "cloud", "local"])
export type PreferenceExecutionMode = typeof PreferenceExecutionMode.Type

export const DecoderHarnessProfile = Schema.Literals(["off", "fast", "balanced", "peak", "auto"])
export type DecoderHarnessProfile = typeof DecoderHarnessProfile.Type

export const PreferenceThemeName = Schema.Literals(["dark", "light", "none"])
export type PreferenceThemeName = typeof PreferenceThemeName.Type

export const DEFAULT_DECODER_HARNESS_PROFILE: DecoderHarnessProfile = "auto"

export const ReasoningEffortProfile = Schema.Literals([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto"
])
export type ReasoningEffortProfile = typeof ReasoningEffortProfile.Type

export const DEFAULT_REASONING_EFFORT: ReasoningEffortProfile = "auto"

export const PsionicPreferences = Schema.Struct({
  mode: Schema.optionalKey(PreferenceExecutionMode),
  model: Schema.optionalKey(Schema.NonEmptyString),
  subagentModel: Schema.optionalKey(Schema.String),
  subagentEffort: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  decoderHarness: Schema.optionalKey(DecoderHarnessProfile),
  theme: Schema.optionalKey(PreferenceThemeName),
  reasoningEffort: Schema.optionalKey(ReasoningEffortProfile),
  onboardingCompleted: Schema.optionalKey(Schema.Boolean),
  swarmSeeding: Schema.optionalKey(Schema.Boolean)
})
export type PsionicPreferences = typeof PsionicPreferences.Type

const PsionicPreferencesJson = Schema.fromJsonString(PsionicPreferences)

export function resolvePreferencesFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "preferences.json")
}

export function readStoredPreferences(
  homeDir: string = os.homedir()
): PsionicPreferences | undefined {
  const filePath = resolvePreferencesFilePath(homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(PsionicPreferencesJson)(raw)
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

export function saveStoredPreferences(
  patch: PsionicPreferences,
  homeDir: string = os.homedir()
): PsionicPreferences {
  const existing = readStoredPreferences(homeDir) ?? {}
  const merged = buildMergedPreferences(existing, patch)

  const filePath = resolvePreferencesFilePath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  return merged
}

interface MutablePreferencesDraft {
  mode?: PreferenceExecutionMode
  model?: string
  subagentModel?: string
  subagentEffort?: string
  provider?: string
  baseUrl?: string
  decoderHarness?: DecoderHarnessProfile
  theme?: PreferenceThemeName
  reasoningEffort?: ReasoningEffortProfile
  onboardingCompleted?: boolean
  swarmSeeding?: boolean
}

function buildMergedPreferences(
  existing: PsionicPreferences,
  patch: PsionicPreferences
): PsionicPreferences {
  const mode = patch.mode ?? existing.mode
  const model = patch.model ?? existing.model
  const subagentModel =
    patch.subagentModel !== undefined ? patch.subagentModel.trim() : existing.subagentModel
  const subagentEffort =
    patch.subagentEffort !== undefined ? patch.subagentEffort.trim() : existing.subagentEffort
  const provider = patch.provider ?? existing.provider
  const baseUrl = patch.baseUrl ?? existing.baseUrl
  const decoderHarness = patch.decoderHarness ?? existing.decoderHarness
  const theme = patch.theme ?? existing.theme
  const reasoningEffort = patch.reasoningEffort ?? existing.reasoningEffort
  const onboardingCompleted = patch.onboardingCompleted ?? existing.onboardingCompleted
  const swarmSeeding = patch.swarmSeeding ?? existing.swarmSeeding

  const raw: MutablePreferencesDraft = {}
  if (mode !== undefined) raw.mode = mode
  if (model !== undefined) raw.model = model
  if (subagentModel !== undefined && subagentModel.length > 0) {
    raw.subagentModel = subagentModel
  }
  if (subagentEffort !== undefined && subagentEffort.length > 0) {
    raw.subagentEffort = subagentEffort
  }
  if (provider !== undefined) raw.provider = provider
  if (baseUrl !== undefined) raw.baseUrl = baseUrl
  if (decoderHarness !== undefined) raw.decoderHarness = decoderHarness
  if (theme !== undefined) raw.theme = theme
  if (reasoningEffort !== undefined) raw.reasoningEffort = reasoningEffort
  if (onboardingCompleted !== undefined) raw.onboardingCompleted = onboardingCompleted
  if (swarmSeeding !== undefined) raw.swarmSeeding = swarmSeeding
  return Schema.decodeSync(PsionicPreferences)(raw)
}
