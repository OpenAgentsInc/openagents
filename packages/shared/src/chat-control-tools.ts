import { Schema } from "effect"
import { ActivityLogDisplayMode } from "./thread-hygiene.ts"

/**
 * Compact, browser-safe Chat Control Toolset schemas & inline card payload
 * contracts (#14574 — UI Simplification S2A).
 *
 * Replaces standalone Settings, Projects, Teams, Environments, and Local Model
 * admin pages with schema-validated chat tools and two lean Darklit inline
 * cards (`SettingConfirmCard` and `ActionCard`).
 *
 * Security invariants:
 * - Zero secrets, OAuth tokens, PKCE verifiers, or client secrets ever appear
 *   in tool outputs or inline card payloads (`redactChatControlSecrets`).
 * - ActionCard `href` values strictly permit same-origin relative paths (`/...`)
 *   or `https:` / loopback `http:` URLs — never `javascript:` or `data:`.
 * - OpenAgents v1.0 UI is USD-credits-only (never Bitcoin, Lightning, or sats).
 */

export const RSI_CHAT_CONTROL_TOOL_NAMES = [
  "openagents.rsi_chat.onboard",
  "openagents.rsi_chat.start",
  "openagents.rsi_chat.pause",
  "openagents.rsi_chat.resume",
  "openagents.rsi_chat.set_cap",
  "openagents.rsi_chat.status"
] as const

export type RsiChatControlToolName = (typeof RSI_CHAT_CONTROL_TOOL_NAMES)[number]

export const CHAT_CONTROL_TOOL_NAMES = [
  "openagents.settings.get",
  "openagents.settings.set",
  "openagents.project.list",
  "openagents.project.create",
  "openagents.project.update",
  "openagents.project.archive",
  "openagents.team.list",
  "openagents.team.create",
  "openagents.team.invite",
  "openagents.team.switch",
  "openagents.environment.list",
  "openagents.environment.upsert",
  "openagents.environment.select",
  "openagents.connectors.start_oauth",
  "openagents.local_model.status",
  "openagents.local_model.download",
  "openagents.local_model.select",
  "openagents.local_model.sharing",
  ...RSI_CHAT_CONTROL_TOOL_NAMES
] as const

export const ChatControlToolName = Schema.Literals(CHAT_CONTROL_TOOL_NAMES)
export type ChatControlToolName = typeof ChatControlToolName.Type

export const ChatApprovalsMode = Schema.Literals(["ask", "plan", "auto"])
export type ChatApprovalsMode = typeof ChatApprovalsMode.Type

export const ChatNotificationsPrefs = Schema.Struct({
  desktop: Schema.Boolean,
  sound: Schema.Boolean,
  push: Schema.Boolean
})
export type ChatNotificationsPrefs = typeof ChatNotificationsPrefs.Type

export const ChatVoicePrefs = Schema.Struct({
  enabled: Schema.Boolean,
  autoSpeak: Schema.Boolean,
  dictationShortcut: Schema.optional(Schema.String)
})
export type ChatVoicePrefs = typeof ChatVoicePrefs.Type

export const ChatSettingsSnapshot = Schema.Struct({
  approvals: ChatApprovalsMode,
  notifications: ChatNotificationsPrefs,
  voice: ChatVoicePrefs,
  activityLogMode: ActivityLogDisplayMode,
  defaultModel: Schema.String,
  defaultHost: Schema.String,
  activeTeamId: Schema.NullOr(Schema.String),
  activeEnvironmentId: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number
})
export type ChatSettingsSnapshot = typeof ChatSettingsSnapshot.Type

export const DEFAULT_CHAT_SETTINGS: Readonly<Omit<ChatSettingsSnapshot, "updatedAtMs">> = {
  approvals: "ask",
  notifications: {
    desktop: true,
    sound: false,
    push: true
  },
  voice: {
    enabled: true,
    autoSpeak: false
  },
  activityLogMode: "show_all",
  defaultModel: "google/gemini-4-neon",
  defaultHost: "cloud",
  activeTeamId: null,
  activeEnvironmentId: null
}

// ---------------------------------------------------------------------------
// Inline Darklit Card Payloads (`SettingConfirmCard` & `ActionCard`)
// ---------------------------------------------------------------------------

/**
 * Compact 1-row receipt payload for `SettingConfirmCard` (e.g. `Approvals` `Ask → Auto`).
 */
export const ChatSettingChange = Schema.Struct({
  id: Schema.String,
  setting: Schema.String,
  key: Schema.String,
  previousValue: Schema.String,
  nextValue: Schema.String,
  previousRaw: Schema.optional(Schema.Unknown),
  undoable: Schema.optional(Schema.Boolean),
  undone: Schema.optional(Schema.Boolean)
})
export type ChatSettingChange = typeof ChatSettingChange.Type

export const ChatActionCardKind = Schema.Literals([
  "oauth",
  "folder",
  "credits",
  "pair_device",
  "sign_in",
  "app_update",
  "custom"
])
export type ChatActionCardKind = typeof ChatActionCardKind.Type

/**
 * Compact OS/security-boundary action card payload for `ActionCard`
 * (e.g. `Connect Google Drive`, `Choose folder`, `Add credits`, `Pair device`, `Sign in`).
 */
export const ChatActionCardPayload = Schema.Struct({
  id: Schema.String,
  kind: ChatActionCardKind,
  icon: Schema.optional(Schema.String),
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  actionLabel: Schema.String,
  href: Schema.optional(Schema.String),
  external: Schema.optional(Schema.Boolean),
  actionId: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  completed: Schema.optional(Schema.Boolean),
  completedLabel: Schema.optional(Schema.String)
})
export type ChatActionCardPayload = typeof ChatActionCardPayload.Type

// ---------------------------------------------------------------------------
// Tool Input Schemas (18 Chat Control Tools)
// ---------------------------------------------------------------------------

export const SettingsGetInputSchema = Schema.Struct({
  keys: Schema.optional(Schema.Array(Schema.String))
})
export type SettingsGetInput = typeof SettingsGetInputSchema.Type

export const SettingsSetInputSchema = Schema.Struct({
  approvals: Schema.optional(ChatApprovalsMode),
  notifications: Schema.optional(
    Schema.Struct({
      desktop: Schema.optional(Schema.Boolean),
      sound: Schema.optional(Schema.Boolean),
      push: Schema.optional(Schema.Boolean)
    })
  ),
  voice: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
      autoSpeak: Schema.optional(Schema.Boolean),
      dictationShortcut: Schema.optional(Schema.String)
    })
  ),
  activityLogMode: Schema.optional(ActivityLogDisplayMode),
  defaultModel: Schema.optional(Schema.String),
  defaultHost: Schema.optional(Schema.String)
})
export type SettingsSetInput = typeof SettingsSetInputSchema.Type

export const ProjectListInputSchema = Schema.Struct({
  teamId: Schema.optional(Schema.String),
  includeArchived: Schema.optional(Schema.Boolean)
})
export type ProjectListInput = typeof ProjectListInputSchema.Type

export const ProjectCreateInputSchema = Schema.Struct({
  name: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  githubRepo: Schema.optional(Schema.String),
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String)
})
export type ProjectCreateInput = typeof ProjectCreateInputSchema.Type

export const ProjectUpdateInputSchema = Schema.Struct({
  projectId: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  githubRepo: Schema.optional(Schema.String),
  defaultModel: Schema.optional(Schema.NullOr(Schema.String)),
  defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProjectUpdateInput = typeof ProjectUpdateInputSchema.Type

export const ProjectArchiveInputSchema = Schema.Struct({
  projectId: Schema.String,
  archived: Schema.optional(Schema.Boolean)
})
export type ProjectArchiveInput = typeof ProjectArchiveInputSchema.Type

export const TeamListInputSchema = Schema.Struct({})
export type TeamListInput = typeof TeamListInputSchema.Type

export const TeamCreateInputSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String)
})
export type TeamCreateInput = typeof TeamCreateInputSchema.Type

export const TeamInviteInputSchema = Schema.Struct({
  teamId: Schema.String,
  email: Schema.String,
  role: Schema.optional(Schema.Literals(["owner", "admin", "member", "viewer"]))
})
export type TeamInviteInput = typeof TeamInviteInputSchema.Type

export const TeamSwitchInputSchema = Schema.Struct({
  teamId: Schema.NullOr(Schema.String)
})
export type TeamSwitchInput = typeof TeamSwitchInputSchema.Type

export const EnvironmentListInputSchema = Schema.Struct({
  teamId: Schema.optional(Schema.NullOr(Schema.String))
})
export type EnvironmentListInput = typeof EnvironmentListInputSchema.Type

export const EnvironmentUpsertInputSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  description: Schema.optional(Schema.String),
  image: Schema.optional(Schema.String),
  repos: Schema.optional(
    Schema.Array(
      Schema.Struct({
        slug: Schema.optional(Schema.String),
        ref: Schema.optional(Schema.String),
        dir: Schema.optional(Schema.String),
        repo: Schema.optional(Schema.String),
        branch: Schema.optional(Schema.String)
      })
    )
  ),
  setupCommand: Schema.optional(Schema.String),
  isDefault: Schema.optional(Schema.Boolean)
})
export type EnvironmentUpsertInput = typeof EnvironmentUpsertInputSchema.Type

export const EnvironmentSelectInputSchema = Schema.Struct({
  environmentId: Schema.String
})
export type EnvironmentSelectInput = typeof EnvironmentSelectInputSchema.Type

export const ConnectorsStartOAuthInputSchema = Schema.Struct({
  provider: Schema.String,
  accessMode: Schema.optional(Schema.Literals(["read_only", "read_write"])),
  accountHint: Schema.optional(Schema.String),
  returnTo: Schema.optional(Schema.String)
})
export type ConnectorsStartOAuthInput = typeof ConnectorsStartOAuthInputSchema.Type

export const LocalModelStatusInputSchema = Schema.Struct({
  hostId: Schema.optional(Schema.String)
})
export type LocalModelStatusInput = typeof LocalModelStatusInputSchema.Type

export const LocalModelDownloadInputSchema = Schema.Struct({
  modelId: Schema.String,
  hostId: Schema.optional(Schema.String)
})
export type LocalModelDownloadInput = typeof LocalModelDownloadInputSchema.Type

export const LocalModelSelectInputSchema = Schema.Struct({
  modelId: Schema.String,
  hostId: Schema.optional(Schema.String)
})
export type LocalModelSelectInput = typeof LocalModelSelectInputSchema.Type

export const LocalModelSharingInputSchema = Schema.Struct({
  enabled: Schema.Boolean,
  hostId: Schema.optional(Schema.String),
  maxConcurrent: Schema.optional(Schema.Number)
})
export type LocalModelSharingInput = typeof LocalModelSharingInputSchema.Type

// ---------------------------------------------------------------------------
// Conversational RSI Chat Control Tool Schemas (#14595)
// ---------------------------------------------------------------------------

export const RSI_CHAT_BUDGET_PRESETS_USD_MICROS = [
  10_000_000,
  25_000_000,
  50_000_000,
  200_000_000
] as const

export const RsiChatOnboardInputSchema = Schema.Struct({
  slug: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  targetTitle: Schema.optional(Schema.String),
  goalStatement: Schema.optional(Schema.String),
  template: Schema.optional(Schema.String),
  benchmarkId: Schema.optional(Schema.String),
  repoSlug: Schema.optional(Schema.String),
  goldenTestCmd: Schema.optional(Schema.String),
  benchCmd: Schema.optional(Schema.String),
  scorerCmd: Schema.optional(Schema.String),
  direction: Schema.optional(Schema.Literals(["maximize", "minimize", "higher_is_better", "lower_is_better"])),
  unitLabel: Schema.optional(Schema.String),
  workloadCount: Schema.optional(Schema.Number),
  baselineScoreBps: Schema.optional(Schema.Number),
  calibrationUsdMicros: Schema.optional(Schema.Number),
  targetKind: Schema.optional(Schema.String),
  confidentialityTier: Schema.optional(Schema.String),
  monthlyCapUsdMicros: Schema.optional(Schema.Number),
  reserveFloorUsdMicros: Schema.optional(Schema.Number),
  conversationId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String)
})
export type RsiChatOnboardInput = typeof RsiChatOnboardInputSchema.Type

export const RsiChatStartInputSchema = Schema.Struct({
  loopId: Schema.String,
  monthlyCapUsdMicros: Schema.optional(Schema.Number),
  rrule: Schema.optional(Schema.String),
  conversationId: Schema.optional(Schema.String)
})
export type RsiChatStartInput = typeof RsiChatStartInputSchema.Type

export const RsiChatPauseInputSchema = Schema.Struct({
  loopId: Schema.String
})
export type RsiChatPauseInput = typeof RsiChatPauseInputSchema.Type

export const RsiChatResumeInputSchema = Schema.Struct({
  loopId: Schema.String,
  conversationId: Schema.optional(Schema.String)
})
export type RsiChatResumeInput = typeof RsiChatResumeInputSchema.Type

export const RsiChatSetCapInputSchema = Schema.Struct({
  loopId: Schema.String,
  monthlyCapUsdMicros: Schema.Number,
  reserveFloorUsdMicros: Schema.optional(Schema.Number),
  autoResume: Schema.optional(Schema.Boolean)
})
export type RsiChatSetCapInput = typeof RsiChatSetCapInputSchema.Type

export const RsiChatStatusInputSchema = Schema.Struct({
  loopId: Schema.String
})
export type RsiChatStatusInput = typeof RsiChatStatusInputSchema.Type

// ---------------------------------------------------------------------------
// Secret Redaction & Safe URL Validation
// ---------------------------------------------------------------------------

const SECRET_KEY_RE =
  /(?:^|_|-)(?:secret|token|password|passwd|apikey|api_key|private_key|client_secret|access_token|refresh_token|id_token|code_verifier|authorization|cookie|credential|mnemonic|seed|bearer)(?:$|_|-)|(?:access|refresh|id|auth|bearer|session)Token|(?:client|api|private|shared|webhook)Secret|(?:api|private|encryption|signing)Key|codeVerifier/i

const SECRET_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:gho|ghp|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}/g,
  /\bya29\.[A-Za-z0-9._-]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\b(?:eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
  /([?&](?:access_token|refresh_token|client_secret|code_verifier|api_key|token|secret)=)([^&\s]+)/gi
]

export const redactChatControlText = (value: string): string => {
  let out = value
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0
    if (re.source.startsWith("([?&]")) {
      out = out.replace(re, "$1[REDACTED]")
    } else {
      out = out.replace(re, "[REDACTED]")
    }
  }
  return out
}

/**
 * Recursively strips secret-bearing keys and redacts credential patterns from
 * any object returned by a chat-control tool or embedded into an inline card.
 */
export const redactChatControlSecrets = <T>(value: T, depth = 0): T => {
  if (depth > 12 || value === null || value === undefined) return value
  if (typeof value === "string") {
    return redactChatControlText(value) as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactChatControlSecrets(item, depth + 1)) as T
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        continue
      }
      out[k] = redactChatControlSecrets(v, depth + 1)
    }
    return out as T
  }
  return value
}

/**
 * Validates and sanitizes an `ActionCard` href:
 * - Allows safe relative paths (`/settings`, `/api/...`, excluding `//evil.com`).
 * - Allows `https://` URLs and loopback `http://127.0.0.1` / `http://localhost` URLs.
 * - Redacts sensitive query params (`access_token`, `client_secret`, etc.).
 * - Rejects `javascript:`, `data:`, `vbscript:`, `file:`, and arbitrary `http:`.
 */
export const sanitizeActionCardHref = (raw: string | undefined): string | undefined => {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return redactChatControlText(trimmed)
  }
  try {
    const parsed = new URL(trimmed)
    const proto = parsed.protocol.toLowerCase()
    const host = parsed.hostname.toLowerCase()
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1"
    if (proto === "https:" || (proto === "http:" && isLoopback)) {
      return redactChatControlText(parsed.toString())
    }
    return undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Labels & Formatting Helpers
// ---------------------------------------------------------------------------

export const formatApprovalsLabel = (mode: ChatApprovalsMode): string =>
  mode === "ask" ? "Ask" : mode === "plan" ? "Plan" : "Auto"

export const formatActivityLogModeLabel = (
  mode: typeof ActivityLogDisplayMode.Type
): string =>
  mode === "show_all"
    ? "Full"
    : mode === "hide_successful"
      ? "Errors only"
      : mode === "hide_all"
        ? "Hidden"
        : "Zen"

export const formatBooleanToggleLabel = (value: boolean): string =>
  value ? "On" : "Off"

// ---------------------------------------------------------------------------
// Inline Fenced Block Encoding & Extraction (for Assistant Message Stream)
// ---------------------------------------------------------------------------

const FENCED_SETTING_CONFIRM_RE = /```oa-setting-confirm\s*\n([\s\S]*?)```/gi
const FENCED_ACTION_CARD_RE = /```oa-action-card\s*\n([\s\S]*?)```/gi

export const formatSettingConfirmBlock = (change: ChatSettingChange): string => {
  const safe = redactChatControlSecrets(change)
  return `\`\`\`oa-setting-confirm\n${JSON.stringify(safe)}\n\`\`\``
}

export const formatActionCardBlock = (card: ChatActionCardPayload): string => {
  const safeHref = sanitizeActionCardHref(card.href)
  const safe: ChatActionCardPayload = redactChatControlSecrets({
    ...card,
    ...(safeHref !== undefined ? { href: safeHref } : { href: undefined })
  })
  return `\`\`\`oa-action-card\n${JSON.stringify(safe)}\n\`\`\``
}

export const formatRsiCalibrationBlock = (payload: Readonly<Record<string, unknown>>): string => {
  const safe = redactChatControlSecrets({ _card: "rsi_calibration", ...payload })
  return `\`\`\`oa-rsi-calibration\n${JSON.stringify(safe)}\n\`\`\``
}

export const formatRsiPromotionBlock = (payload: Readonly<Record<string, unknown>>): string => {
  const safe = redactChatControlSecrets({ _card: "rsi_promotion", ...payload })
  return `\`\`\`oa-rsi-promotion\n${JSON.stringify(safe)}\n\`\`\``
}

const decodeSettingConfirm = Schema.decodeUnknownOption(ChatSettingChange)
const decodeActionCard = Schema.decodeUnknownOption(ChatActionCardPayload)

export interface ExtractedChatControlCards {
  readonly settingChanges: ReadonlyArray<ChatSettingChange>
  readonly actionCards: ReadonlyArray<ChatActionCardPayload>
  readonly textWithoutBlocks: string
}

const parseJsonObject = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(raw.trim())
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Extracts `oa-setting-confirm` and `oa-action-card` fenced blocks from an
 * assistant message string, returning validated, secret-redacted card payloads
 * and the cleaned prose text.
 */
export const extractChatControlCards = (text: string): ExtractedChatControlCards => {
  if (
    !text.includes("oa-setting-confirm") &&
    !text.includes("oa-action-card")
  ) {
    return {
      settingChanges: [],
      actionCards: [],
      textWithoutBlocks: text
    }
  }

  const settingChanges: Array<ChatSettingChange> = []
  const actionCards: Array<ChatActionCardPayload> = []
  const seenSettingIds = new Set<string>()
  const seenActionIds = new Set<string>()

  let cleaned = text.replace(FENCED_SETTING_CONFIRM_RE, (_full, body: string) => {
    const obj = parseJsonObject(body)
    if (!obj) return ""
    const redacted = redactChatControlSecrets(obj)
    const decoded = decodeSettingConfirm(redacted)
    if (decoded._tag === "Some" && !seenSettingIds.has(decoded.value.id)) {
      seenSettingIds.add(decoded.value.id)
      settingChanges.push(decoded.value)
    }
    return ""
  })

  cleaned = cleaned.replace(FENCED_ACTION_CARD_RE, (_full, body: string) => {
    const obj = parseJsonObject(body)
    if (!obj) return ""
    const redacted = redactChatControlSecrets(obj)
    if (typeof redacted["href"] === "string") {
      const safeHref = sanitizeActionCardHref(redacted["href"])
      if (safeHref !== undefined) {
        redacted["href"] = safeHref
      } else {
        delete redacted["href"]
      }
    }
    const decoded = decodeActionCard(redacted)
    if (decoded._tag === "Some" && !seenActionIds.has(decoded.value.id)) {
      seenActionIds.add(decoded.value.id)
      actionCards.push(decoded.value)
    }
    return ""
  })

  return {
    settingChanges,
    actionCards,
    textWithoutBlocks: cleaned.replace(/\n{3,}/g, "\n\n").trim()
  }
}

// ---------------------------------------------------------------------------
// `/settings` Slash Command Parser & Summary Formatter
// ---------------------------------------------------------------------------

export type ParsedSettingsSlashCommand =
  | { readonly kind: "summary" }
  | {
      readonly kind: "set"
      readonly patch: SettingsSetInput
    }
  | {
      readonly kind: "invalid"
      readonly message: string
    }

const parseToggle = (raw: string): boolean | null => {
  const clean = raw.trim().toLowerCase()
  if (clean === "on" || clean === "true" || clean === "enable" || clean === "enabled") return true
  if (clean === "off" || clean === "false" || clean === "disable" || clean === "disabled") return false
  return null
}

/**
 * Parses `/settings [subcommand] [value]` typed in chat.
 * Examples:
 * - `/settings` -> `{ kind: "summary" }`
 * - `/settings approvals auto` -> `{ kind: "set", patch: { approvals: "auto" } }`
 * - `/settings activity zen` -> `{ kind: "set", patch: { activityLogMode: "zen" } }`
 * - `/settings model google/gemini-4-neon` -> `{ kind: "set", patch: { defaultModel: "google/gemini-4-neon" } }`
 * - `/settings host cloud` -> `{ kind: "set", patch: { defaultHost: "cloud" } }`
 * - `/settings notifications off` -> `{ kind: "set", patch: { notifications: { desktop: false, push: false } } }`
 * - `/settings voice off` -> `{ kind: "set", patch: { voice: { enabled: false } } }`
 */
export const parseSettingsSlashCommand = (rawTask: string): ParsedSettingsSlashCommand | null => {
  const trimmed = rawTask.trim()
  const match = /^\/settings(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (!match) return null

  const rest = (match[1] ?? "").trim()
  if (rest.length === 0 || rest.toLowerCase() === "status" || rest.toLowerCase() === "show") {
    return { kind: "summary" }
  }

  const parts = rest.split(/\s+/)
  const key = (parts[0] ?? "").toLowerCase()
  const value = parts.slice(1).join(" ").trim()

  if (key === "approvals" || key === "approval" || key === "mode") {
    const normalized = value.toLowerCase()
    if (normalized === "ask" || normalized === "plan" || normalized === "auto") {
      return { kind: "set", patch: { approvals: normalized } }
    }
    return {
      kind: "invalid",
      message: "Usage: `/settings approvals ask | plan | auto`"
    }
  }

  if (key === "activity" || key === "activity_log" || key === "density") {
    const normalized = value.toLowerCase()
    const mapped: typeof ActivityLogDisplayMode.Type | null =
      normalized === "full" || normalized === "show_all" || normalized === "all"
        ? "show_all"
        : normalized === "hide_successful" || normalized === "compact" || normalized === "errors"
          ? "hide_successful"
          : normalized === "hide_all" || normalized === "hidden" || normalized === "off"
            ? "hide_all"
            : normalized === "zen"
              ? "zen"
              : null
    if (mapped !== null) {
      return { kind: "set", patch: { activityLogMode: mapped } }
    }
    return {
      kind: "invalid",
      message: "Usage: `/settings activity full | hide_successful | hide_all | zen`"
    }
  }

  if (key === "model") {
    if (value.length > 0) {
      return { kind: "set", patch: { defaultModel: value } }
    }
    return { kind: "invalid", message: "Usage: `/settings model <model-id>`" }
  }

  if (key === "host") {
    if (value.length > 0) {
      return { kind: "set", patch: { defaultHost: value } }
    }
    return { kind: "invalid", message: "Usage: `/settings host <cloud|host-id>`" }
  }

  if (key === "notifications" || key === "notify") {
    const toggle = parseToggle(value)
    if (toggle !== null) {
      return {
        kind: "set",
        patch: { notifications: { desktop: toggle, push: toggle } }
      }
    }
    return { kind: "invalid", message: "Usage: `/settings notifications on | off`" }
  }

  if (key === "voice") {
    const toggle = parseToggle(value)
    if (toggle !== null) {
      return { kind: "set", patch: { voice: { enabled: toggle } } }
    }
    return { kind: "invalid", message: "Usage: `/settings voice on | off`" }
  }

  return {
    kind: "invalid",
    message:
      "Unknown setting. Try `/settings`, `/settings approvals ask|plan|auto`, `/settings activity full|compact|zen`, `/settings notifications on|off`, `/settings voice on|off`, `/settings model <id>`, or `/settings host <name>`."
  }
}

export const formatSettingsSummaryMarkdown = (
  settings: ChatSettingsSnapshot,
  extra?: {
    readonly actionCards?: ReadonlyArray<ChatActionCardPayload> | undefined
  }
): string => {
  const lines: Array<string> = [
    "**Current settings**",
    `- **Approvals:** ${formatApprovalsLabel(settings.approvals)}`,
    `- **Activity log:** ${formatActivityLogModeLabel(settings.activityLogMode)}`,
    `- **Default model:** \`${settings.defaultModel}\``,
    `- **Default host:** \`${settings.defaultHost}\``,
    `- **Notifications:** desktop ${formatBooleanToggleLabel(settings.notifications.desktop)} · push ${formatBooleanToggleLabel(settings.notifications.push)} · sound ${formatBooleanToggleLabel(settings.notifications.sound)}`,
    `- **Voice:** ${formatBooleanToggleLabel(settings.voice.enabled)} (auto-speak ${formatBooleanToggleLabel(settings.voice.autoSpeak)})`,
    "",
    "Change any setting in chat (for example `/settings approvals auto` or `/settings activity zen`)."
  ]

  const cards = extra?.actionCards ?? []
  if (cards.length > 0) {
    lines.push("")
    for (const card of cards) {
      lines.push(formatActionCardBlock(card))
    }
  }
  return lines.join("\n")
}
