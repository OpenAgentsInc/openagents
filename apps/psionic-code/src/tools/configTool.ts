/**
 * Layer 3 — Built-in `config` tool (`R2-32`).
 *
 * Allows reading and updating an explicit allowlist of non-sensitive local Psionic
 * preferences and session settings (theme, editorMode, tuiScreenMode, reasoningEffort,
 * decoderHarness, outputStyle, color, prefersReducedMotion, verbose, subagentEffort).
 *
 * Security invariants:
 * - Never exposes or modifies credentials, API keys, tokens, baseUrl, hooks,
 *   managedPolicy, env, sandbox disablement, or permission escalations (e.g.
 *   `bypassPermissions` / `dangerouslySkipPermissions`).
 * - Persists allowed user-level preferences atomically via `saveStoredPreferences`
 *   when `persist !== false`.
 */
import os from "node:os"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  readStoredPreferences,
  saveStoredPreferences,
  type DecoderHarnessProfile,
  type EditorMode,
  type PreferenceThemeName,
  type PreferenceTuiScreenMode,
  type PsionicPreferences,
  type ReasoningEffortProfile
} from "../chat/preferences.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const CONFIG_TOOL_NAME = "config" as const

export const ALLOWED_CONFIG_TOOL_KEYS = [
  "theme",
  "editorMode",
  "tuiScreenMode",
  "reasoningEffort",
  "decoderHarness",
  "outputStyle",
  "color",
  "prefersReducedMotion",
  "verbose",
  "subagentEffort",
  "swarmSeeding"
] as const

export type AllowedConfigToolKey = (typeof ALLOWED_CONFIG_TOOL_KEYS)[number]

export const ALLOWED_SESSION_COLORS = [
  "default",
  "cyan",
  "violet",
  "emerald",
  "amber",
  "rose",
  "blue"
] as const

export type SessionAccentColor = (typeof ALLOWED_SESSION_COLORS)[number]

const ALLOWED_THEMES: ReadonlySet<string> = new Set([
  "dark",
  "light",
  "none",
  "auto",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])

const ALLOWED_EDITOR_MODES: ReadonlySet<string> = new Set(["normal", "vim"])
const ALLOWED_SCREEN_MODES: ReadonlySet<string> = new Set(["fullscreen", "classic"])
const ALLOWED_EFFORT_LEVELS: ReadonlySet<string> = new Set([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto"
])
const ALLOWED_SUBAGENT_EFFORTS: ReadonlySet<string> = new Set([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto",
  "inherit"
])
const ALLOWED_HARNESSES: ReadonlySet<string> = new Set([
  "off",
  "fast",
  "balanced",
  "peak",
  "auto"
])
const ALLOWED_COLORS: ReadonlySet<string> = new Set(ALLOWED_SESSION_COLORS)

const BLOCKED_SENSITIVE_KEY_PATTERNS: ReadonlyArray<RegExp> = [
  /api.?key/i,
  /token/i,
  /secret/i,
  /password/i,
  /credential/i,
  /auth/i,
  /base.?url/i,
  /endpoint/i,
  /permission/i,
  /bypass/i,
  /dangerous/i,
  /hook/i,
  /managed.?policy/i,
  /sandbox/i,
  /^env$/i,
  /proxy/i,
  /cert/i
]

const ConfigToolArgsSchema = Schema.Struct({
  action: Schema.optionalKey(Schema.Literals(["get", "set", "list", "reset"])),
  setting: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Union([Schema.String, Schema.Boolean, Schema.Number])),
  persist: Schema.optionalKey(Schema.Boolean)
})
const ConfigToolArgsJson = Schema.fromJsonString(ConfigToolArgsSchema)

export interface ConfigToolSessionHooks {
  readonly homeDir?: string | undefined
  readonly getSnapshot?: (() => Partial<Record<AllowedConfigToolKey, unknown>>) | undefined
  readonly getAvailableOutputStyles?: (() => ReadonlyArray<string>) | undefined
  readonly onApplySetting?:
    | ((
        key: AllowedConfigToolKey,
        value: string | boolean
      ) =>
        | { readonly ok: true; readonly value?: string | boolean | undefined; readonly note?: string | undefined }
        | { readonly ok: false; readonly error: string })
    | undefined
}

export function isAllowedConfigToolKey(key: string): key is AllowedConfigToolKey {
  return (ALLOWED_CONFIG_TOOL_KEYS as ReadonlyArray<string>).includes(key)
}

export function isBlockedSensitiveConfigKey(key: string): boolean {
  return BLOCKED_SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key.trim()))
}

function normalizeBooleanInput(raw: string | boolean | number): boolean | undefined {
  if (typeof raw === "boolean") return raw
  if (typeof raw === "number") {
    if (raw === 1) return true
    if (raw === 0) return false
    return undefined
  }
  const lower = raw.trim().toLowerCase()
  if (lower === "true" || lower === "1" || lower === "on" || lower === "yes") return true
  if (lower === "false" || lower === "0" || lower === "off" || lower === "no") return false
  return undefined
}

export function validateConfigToolValue(
  key: AllowedConfigToolKey,
  rawValue: string | boolean | number,
  options?: { readonly availableOutputStyles?: ReadonlyArray<string> | undefined }
):
  | { readonly ok: true; readonly value: string | boolean }
  | { readonly ok: false; readonly error: string } {
  switch (key) {
    case "theme": {
      const val = String(rawValue).trim().toLowerCase()
      if (!ALLOWED_THEMES.has(val)) {
        return {
          ok: false,
          error: `Invalid theme '${val}'. Allowed: ${[...ALLOWED_THEMES].join(", ")}.`
        }
      }
      return { ok: true, value: val }
    }
    case "editorMode": {
      const val = String(rawValue).trim().toLowerCase()
      if (!ALLOWED_EDITOR_MODES.has(val)) {
        return {
          ok: false,
          error: `Invalid editorMode '${val}'. Allowed: normal, vim.`
        }
      }
      return { ok: true, value: val }
    }
    case "tuiScreenMode": {
      const raw = String(rawValue).trim().toLowerCase()
      const val =
        raw === "alternate-screen"
          ? "fullscreen"
          : raw === "inline" || raw === "split-footer"
            ? "classic"
            : raw
      if (!ALLOWED_SCREEN_MODES.has(val)) {
        return {
          ok: false,
          error: `Invalid tuiScreenMode '${raw}'. Allowed: fullscreen, classic.`
        }
      }
      return { ok: true, value: val }
    }
    case "reasoningEffort": {
      const raw = String(rawValue).trim().toLowerCase()
      const val = raw === "max" ? "xhigh" : raw
      if (!ALLOWED_EFFORT_LEVELS.has(val)) {
        return {
          ok: false,
          error: `Invalid reasoningEffort '${raw}'. Allowed: off, low, medium, high, xhigh, auto.`
        }
      }
      return { ok: true, value: val }
    }
    case "subagentEffort": {
      const raw = String(rawValue).trim().toLowerCase()
      const val = raw === "max" ? "xhigh" : raw
      if (!ALLOWED_SUBAGENT_EFFORTS.has(val)) {
        return {
          ok: false,
          error: `Invalid subagentEffort '${raw}'. Allowed: off, low, medium, high, xhigh, auto, inherit.`
        }
      }
      return { ok: true, value: val }
    }
    case "decoderHarness": {
      const val = String(rawValue).trim().toLowerCase()
      if (!ALLOWED_HARNESSES.has(val)) {
        return {
          ok: false,
          error: `Invalid decoderHarness '${val}'. Allowed: off, fast, balanced, peak, auto.`
        }
      }
      return { ok: true, value: val }
    }
    case "outputStyle": {
      const val = String(rawValue).trim()
      if (val.length === 0) {
        return { ok: false, error: "outputStyle cannot be empty." }
      }
      const allowed = options?.availableOutputStyles
      if (allowed && allowed.length > 0) {
        const match = allowed.find((item) => item.toLowerCase() === val.toLowerCase())
        if (!match) {
          return {
            ok: false,
            error: `Unknown outputStyle '${val}'. Available: ${allowed.join(", ")}.`
          }
        }
        return { ok: true, value: match }
      }
      return { ok: true, value: val }
    }
    case "color": {
      const val = String(rawValue).trim().toLowerCase()
      if (!ALLOWED_COLORS.has(val)) {
        return {
          ok: false,
          error: `Invalid color '${val}'. Allowed: ${ALLOWED_SESSION_COLORS.join(", ")}.`
        }
      }
      return { ok: true, value: val }
    }
    case "prefersReducedMotion":
    case "verbose":
    case "swarmSeeding": {
      const boolVal = normalizeBooleanInput(rawValue)
      if (boolVal === undefined) {
        return {
          ok: false,
          error: `Invalid boolean value '${String(rawValue)}' for '${key}'. Expected true or false.`
        }
      }
      return { ok: true, value: boolVal }
    }
  }
}

const DEFAULT_VALUES: Readonly<Record<AllowedConfigToolKey, string | boolean>> = {
  theme: "auto",
  editorMode: "normal",
  tuiScreenMode: "fullscreen",
  reasoningEffort: "auto",
  decoderHarness: "auto",
  outputStyle: "default",
  color: "default",
  prefersReducedMotion: false,
  verbose: false,
  subagentEffort: "inherit",
  swarmSeeding: false
}

function readEffectiveConfigSnapshot(
  options: ConfigToolSessionHooks
): Record<AllowedConfigToolKey, string | boolean> {
  const homeDir = options.homeDir ?? os.homedir()
  const stored = readStoredPreferences(homeDir)
  const live = options.getSnapshot?.() ?? {}
  return {
    theme: String(live.theme ?? stored?.theme ?? DEFAULT_VALUES.theme),
    editorMode: String(live.editorMode ?? stored?.editorMode ?? DEFAULT_VALUES.editorMode),
    tuiScreenMode: String(
      live.tuiScreenMode ?? stored?.tuiScreenMode ?? DEFAULT_VALUES.tuiScreenMode
    ),
    reasoningEffort: String(
      live.reasoningEffort ?? stored?.reasoningEffort ?? DEFAULT_VALUES.reasoningEffort
    ),
    decoderHarness: String(
      live.decoderHarness ?? stored?.decoderHarness ?? DEFAULT_VALUES.decoderHarness
    ),
    outputStyle: String(live.outputStyle ?? DEFAULT_VALUES.outputStyle),
    color: String(live.color ?? DEFAULT_VALUES.color),
    prefersReducedMotion: Boolean(
      live.prefersReducedMotion ?? DEFAULT_VALUES.prefersReducedMotion
    ),
    verbose: Boolean(live.verbose ?? DEFAULT_VALUES.verbose),
    subagentEffort: String(
      live.subagentEffort ?? stored?.subagentEffort ?? DEFAULT_VALUES.subagentEffort
    ),
    swarmSeeding: Boolean(live.swarmSeeding ?? stored?.swarmSeeding ?? DEFAULT_VALUES.swarmSeeding)
  }
}

function buildPreferencesPatch(
  key: AllowedConfigToolKey,
  value: string | boolean
): PsionicPreferences | undefined {
  switch (key) {
    case "theme":
      return { theme: value as PreferenceThemeName }
    case "editorMode":
      return { editorMode: value as EditorMode }
    case "tuiScreenMode":
      return { tuiScreenMode: value as PreferenceTuiScreenMode }
    case "reasoningEffort":
      return { reasoningEffort: value as ReasoningEffortProfile }
    case "decoderHarness":
      return { decoderHarness: value as DecoderHarnessProfile }
    case "subagentEffort":
      return { subagentEffort: String(value) }
    case "swarmSeeding":
      return { swarmSeeding: Boolean(value) }
    case "outputStyle":
    case "color":
    case "prefersReducedMotion":
    case "verbose":
      return undefined
  }
}

export function createConfigTool(options: ConfigToolSessionHooks = {}): WorkspaceTool {
  const homeDir = options.homeDir ?? os.homedir()
  return {
    name: CONFIG_TOOL_NAME,
    description:
      "Read or update safe, non-sensitive local Psionic Code preferences and session display settings " +
      `(${ALLOWED_CONFIG_TOOL_KEYS.join(", ")}). Cannot read or modify credentials, URLs, hooks, sandbox rules, or permission escalations.`,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["get", "set", "list", "reset"],
          description: "Operation to perform (defaults to 'get' if setting is provided, else 'list')."
        },
        setting: {
          type: "string",
          description: `Allowlisted setting key: ${ALLOWED_CONFIG_TOOL_KEYS.join(", ")}.`
        },
        key: {
          type: "string",
          description: "Alias for 'setting'."
        },
        value: {
          type: "string",
          description: "New value when action is 'set' (booleans accepted as true/false)."
        },
        persist: {
          type: "boolean",
          description: "Persist user-level preference changes to preferences.json (default true)."
        }
      },
      required: []
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (rawArgs: string): string => {
      const parsedOpt = Schema.decodeOption(ConfigToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(parsedOpt)) return ""
      const a = parsedOpt.value
      const k = (a.setting ?? a.key)?.trim()
      const act = a.action ?? (a.value !== undefined ? "set" : k ? "get" : "list")
      if (act === "set" && k) return `set ${k}=${String(a.value ?? "")}`
      return k ? `${act} ${k}` : act
    },
    executeRaw: (argsJson: string): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const parsedOpt = Schema.decodeOption(ConfigToolArgsJson)(argsJson.trim() || "{}")
        if (Option.isNone(parsedOpt)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: JSON.stringify({
              ok: false,
              error: "Invalid JSON arguments for config tool."
            })
          }
        }

        const args = parsedOpt.value
        const rawKey = (args.setting ?? args.key)?.trim()
        const action =
          args.action ?? (args.value !== undefined ? "set" : rawKey ? "get" : "list")

        if (action === "list") {
          const snapshot = readEffectiveConfigSnapshot(options)
          return {
            ok: true,
            preview: `listed ${ALLOWED_CONFIG_TOOL_KEYS.length} settings`,
            content: JSON.stringify(
              {
                ok: true,
                action: "list",
                allowedKeys: ALLOWED_CONFIG_TOOL_KEYS,
                settings: snapshot
              },
              null,
              2
            )
          }
        }

        if (!rawKey) {
          return {
            ok: false,
            preview: "missing setting key",
            content: JSON.stringify({
              ok: false,
              error: `Missing 'setting' key for action '${action}'. Allowed keys: ${ALLOWED_CONFIG_TOOL_KEYS.join(", ")}.`
            })
          }
        }

        if (isBlockedSensitiveConfigKey(rawKey)) {
          return {
            ok: false,
            preview: `blocked sensitive key '${rawKey}'`,
            content: JSON.stringify({
              ok: false,
              error: `Refused to access sensitive or security-critical setting '${rawKey}'.`
            })
          }
        }

        if (!isAllowedConfigToolKey(rawKey)) {
          return {
            ok: false,
            preview: `unsupported key '${rawKey}'`,
            content: JSON.stringify({
              ok: false,
              error: `Unsupported setting '${rawKey}'. Allowed keys: ${ALLOWED_CONFIG_TOOL_KEYS.join(", ")}.`
            })
          }
        }

        if (action === "get") {
          const snapshot = readEffectiveConfigSnapshot(options)
          return {
            ok: true,
            preview: `${rawKey}=${String(snapshot[rawKey])}`,
            content: JSON.stringify(
              {
                ok: true,
                action: "get",
                setting: rawKey,
                value: snapshot[rawKey]
              },
              null,
              2
            )
          }
        }

        const nextRawValue = action === "reset" ? DEFAULT_VALUES[rawKey] : args.value
        if (nextRawValue === undefined) {
          return {
            ok: false,
            preview: "missing value",
            content: JSON.stringify({
              ok: false,
              error: `Missing 'value' for config set on '${rawKey}'.`
            })
          }
        }

        const validated = validateConfigToolValue(rawKey, nextRawValue, {
          availableOutputStyles: options.getAvailableOutputStyles?.()
        })
        if (!validated.ok) {
          return {
            ok: false,
            preview: validated.error.slice(0, 80),
            content: JSON.stringify({
              ok: false,
              error: validated.error
            })
          }
        }

        let appliedValue: string | boolean = validated.value
        let note: string | undefined
        if (options.onApplySetting) {
          const applied = options.onApplySetting(rawKey, validated.value)
          if (!applied.ok) {
            return {
              ok: false,
              preview: applied.error.slice(0, 80),
              content: JSON.stringify({
                ok: false,
                error: applied.error
              })
            }
          }
          if (applied.value !== undefined) {
            appliedValue = applied.value
          }
          note = applied.note
        }

        let persisted = false
        if (args.persist !== false) {
          const patch = buildPreferencesPatch(rawKey, appliedValue)
          if (patch) {
            saveStoredPreferences(patch, homeDir)
            persisted = true
          }
        }

        return {
          ok: true,
          mutated: persisted,
          preview: `${action} ${rawKey}=${String(appliedValue)}`,
          content: JSON.stringify(
            {
              ok: true,
              action,
              setting: rawKey,
              value: appliedValue,
              persisted,
              ...(note ? { note } : {})
            },
            null,
            2
          )
        }
      })
  }
}
