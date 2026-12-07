import { Schema } from "effect"

/**
 * Shared domain schemas and pure deterministic logic for Thread Hygiene,
 * Activity-Log Display Modes (including Zen Mode), 5-second Undo Toast,
 * and Full-Text Search parsing (`"exact phrase"` + token matching).
 */

export const AUTO_SETTLE_DEFAULT_INACTIVE_DAYS = 7
export const AUTO_SETTLE_MIN_INACTIVE_DAYS = 1
export const AUTO_SETTLE_MAX_INACTIVE_DAYS = 365
export const UNDO_TOAST_DURATION_MS = 5_000
export const DAY_MS = 24 * 60 * 60 * 1000
export const HOUR_MS = 60 * 60 * 1000

// ---- Snooze Presets & Parsing ----

export const SnoozePresetId = Schema.Literals([
  "1h",
  "3h",
  "tomorrow-9am",
  "next-monday",
  "indefinite"
])
export type SnoozePresetId = typeof SnoozePresetId.Type

export interface SnoozePresetOption {
  readonly id: SnoozePresetId
  readonly label: string
  readonly description: string
}

export const SNOOZE_PRESET_OPTIONS: ReadonlyArray<SnoozePresetOption> = [
  { id: "1h", label: "In 1 hour", description: "Wake after 1 hour" },
  { id: "3h", label: "In 3 hours", description: "Wake after 3 hours" },
  { id: "tomorrow-9am", label: "Tomorrow 9:00 AM", description: "Wake tomorrow morning" },
  { id: "next-monday", label: "Next Monday 9:00 AM", description: "Wake next week" },
  { id: "indefinite", label: "Until woken", description: "Stay snoozed until you wake it or it needs attention" }
]

/** Far-future sentinel for indefinite snooze (year 9999-01-01T00:00:00Z). */
export const SNOOZE_INDEFINITE_MS = 253_402_300_800_000

export const resolveSnoozePresetTimestamp = (
  preset: SnoozePresetId,
  nowMs = Date.now()
): number => {
  switch (preset) {
    case "1h":
      return nowMs + HOUR_MS
    case "3h":
      return nowMs + 3 * HOUR_MS
    case "tomorrow-9am": {
      const d = new Date(nowMs)
      d.setDate(d.getDate() + 1)
      d.setHours(9, 0, 0, 0)
      return d.getTime()
    }
    case "next-monday": {
      const d = new Date(nowMs)
      const day = d.getDay() // 0 = Sun, 1 = Mon, ...
      const daysUntilMonday = day === 1 ? 7 : (8 - day) % 7
      d.setDate(d.getDate() + daysUntilMonday)
      d.setHours(9, 0, 0, 0)
      return d.getTime()
    }
    case "indefinite":
      return SNOOZE_INDEFINITE_MS
  }
}

export const parseSnoozeUntilMs = (
  input: {
    readonly preset?: string | undefined
    readonly untilMs?: number | null | undefined
    readonly untilIso?: string | null | undefined
    readonly wake?: boolean | undefined
  },
  nowMs = Date.now()
): { readonly ok: true; readonly untilMs: number | null } | { readonly ok: false; readonly error: string } => {
  if (input.wake === true || input.untilMs === null || input.untilIso === null) {
    return { ok: true, untilMs: null }
  }
  if (typeof input.preset === "string" && input.preset.trim().length > 0) {
    const clean = input.preset.trim() as SnoozePresetId
    if (SNOOZE_PRESET_OPTIONS.some((p) => p.id === clean)) {
      return { ok: true, untilMs: resolveSnoozePresetTimestamp(clean, nowMs) }
    }
    return { ok: false, error: `Unknown snooze preset "${input.preset}".` }
  }
  if (typeof input.untilMs === "number") {
    if (!Number.isFinite(input.untilMs) || input.untilMs <= nowMs) {
      return { ok: false, error: "Snooze timestamp must be in the future." }
    }
    return { ok: true, untilMs: Math.floor(input.untilMs) }
  }
  if (typeof input.untilIso === "string" && input.untilIso.trim().length > 0) {
    const parsed = Date.parse(input.untilIso.trim())
    if (!Number.isFinite(parsed) || parsed <= nowMs) {
      return { ok: false, error: "Snooze ISO date must be a valid future timestamp." }
    }
    return { ok: true, untilMs: Math.floor(parsed) }
  }
  return { ok: false, error: "Provide a snooze preset, untilMs, untilIso, or wake=true." }
}

export const formatSnoozeUntilLabel = (untilMs: number, nowMs = Date.now()): string => {
  if (untilMs >= SNOOZE_INDEFINITE_MS - DAY_MS) {
    return "Until woken"
  }
  const diffMs = untilMs - nowMs
  if (diffMs <= 0) return "Waking"
  if (diffMs < 90 * 60 * 1000) {
    const mins = Math.max(1, Math.round(diffMs / 60_000))
    return `in ${mins}m`
  }
  if (diffMs < 24 * HOUR_MS) {
    const hours = Math.round(diffMs / HOUR_MS)
    return `in ${hours}h`
  }
  try {
    return new Date(untilMs).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit"
    })
  } catch {
    return "Snoozed"
  }
}

// ---- Lifecycle Classification, Auto-Wake & Auto-Settle ----

export const ThreadLifecycleFilter = Schema.Literals(["active", "snoozed", "settled", "archived"])
export type ThreadLifecycleFilter = typeof ThreadLifecycleFilter.Type

export interface ThreadLifecycleFields {
  readonly archived?: boolean | undefined
  readonly archivedAtMs?: number | undefined
  readonly settledAtMs?: number | undefined
  readonly snoozedUntilMs?: number | undefined
  readonly autoSettleOptOut?: boolean | undefined
  readonly lastReadAtMs?: number | undefined
  readonly unread?: boolean | undefined
  readonly updatedAtMs?: number | undefined
  readonly activeTurnId?: string | undefined
  readonly running?: boolean | undefined
  readonly isSideChat?: boolean | undefined
}

export const isThreadSnoozed = (conv: ThreadLifecycleFields, nowMs = Date.now()): boolean =>
  typeof conv.snoozedUntilMs === "number" &&
  Number.isFinite(conv.snoozedUntilMs) &&
  conv.snoozedUntilMs > nowMs

export const isThreadSettled = (conv: ThreadLifecycleFields): boolean =>
  typeof conv.settledAtMs === "number" &&
  Number.isFinite(conv.settledAtMs) &&
  conv.settledAtMs > 0

export const isThreadUnread = (conv: ThreadLifecycleFields): boolean => {
  if (conv.unread === true) return true
  if (conv.unread === false) return false
  if (
    typeof conv.lastReadAtMs === "number" &&
    typeof conv.updatedAtMs === "number" &&
    conv.updatedAtMs > conv.lastReadAtMs
  ) {
    return true
  }
  return false
}

export const classifyThreadLifecycle = (
  conv: ThreadLifecycleFields,
  nowMs = Date.now()
): ThreadLifecycleFilter => {
  if (conv.archived === true) return "archived"
  if (isThreadSnoozed(conv, nowMs)) return "snoozed"
  if (isThreadSettled(conv)) return "settled"
  return "active"
}

/**
 * Snoozed threads automatically wake on:
 * - Pending approval (`kind === "approval" && approvalStatus === "requested"`)
 * - Turn/tool failure (`kind === "failed"` or `failed === true`)
 * - New user message (`kind === "user_message"`)
 */
export const shouldAutoWakeThread = (event: {
  readonly kind: string
  readonly approvalStatus?: string | undefined
  readonly failed?: boolean | undefined
}): boolean => {
  if (event.kind === "user_message") return true
  if (event.kind === "failed") return true
  if (event.kind === "approval" && event.approvalStatus === "requested") return true
  if (event.failed === true && event.kind === "completed") return true
  return false
}

export const shouldAutoUnsettleThread = (event: {
  readonly kind: string
}): boolean => event.kind === "user_message"

export const evaluateAutoSettleEligibility = (
  conv: ThreadLifecycleFields & { readonly id: string },
  opts: {
    readonly nowMs?: number | undefined
    readonly inactiveDays?: number | undefined
    readonly prMerged?: boolean | undefined
    readonly hasPendingApproval?: boolean | undefined
  }
): { readonly eligible: boolean; readonly reason: string } => {
  if (conv.archived === true) {
    return { eligible: false, reason: "already_archived" }
  }
  if (isThreadSettled(conv)) {
    return { eligible: false, reason: "already_settled" }
  }
  if (conv.autoSettleOptOut === true) {
    return { eligible: false, reason: "opt_out" }
  }
  if (conv.running === true || (typeof conv.activeTurnId === "string" && conv.activeTurnId.length > 0)) {
    return { eligible: false, reason: "turn_running" }
  }
  if (opts.hasPendingApproval === true) {
    return { eligible: false, reason: "pending_approval" }
  }
  if (opts.prMerged === true) {
    return { eligible: true, reason: "pr_merged" }
  }
  const nowMs = opts.nowMs ?? Date.now()
  const inactiveDays = Math.max(
    AUTO_SETTLE_MIN_INACTIVE_DAYS,
    Math.min(AUTO_SETTLE_MAX_INACTIVE_DAYS, Math.floor(opts.inactiveDays ?? AUTO_SETTLE_DEFAULT_INACTIVE_DAYS))
  )
  const thresholdMs = inactiveDays * DAY_MS
  const lastActivityMs = conv.updatedAtMs ?? 0
  if (lastActivityMs > 0 && nowMs - lastActivityMs >= thresholdMs) {
    return { eligible: true, reason: `inactive_${inactiveDays}d` }
  }
  return { eligible: false, reason: "recently_active" }
}

// ---- 5-Second Undo Toast Model ----

export const ThreadUndoActionKind = Schema.Literals([
  "settle",
  "unsettle",
  "snooze",
  "wake",
  "archive",
  "unarchive",
  "pin",
  "unpin",
  "delete"
])
export type ThreadUndoActionKind = typeof ThreadUndoActionKind.Type

export const ThreadUndoToastState = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  title: Schema.String,
  action: ThreadUndoActionKind,
  label: Schema.String,
  previousPinned: Schema.optional(Schema.Boolean),
  previousArchived: Schema.optional(Schema.Boolean),
  previousSettledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  previousSnoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.Number
})
export type ThreadUndoToastState = typeof ThreadUndoToastState.Type

// ---- Activity-Log Display Modes (incl. Zen Mode) ----

export const ActivityLogDisplayMode = Schema.Literals([
  "show_all",
  "hide_successful",
  "hide_all",
  "zen"
])
export type ActivityLogDisplayMode = typeof ActivityLogDisplayMode.Type

export interface ActivityLogModeMeta {
  readonly mode: ActivityLogDisplayMode
  readonly label: string
  readonly shortLabel: string
  readonly description: string
}

export const ACTIVITY_LOG_MODES: ReadonlyArray<ActivityLogModeMeta> = [
  {
    mode: "show_all",
    label: "Show all",
    shortLabel: "All",
    description: "Shows all tool calls, reasoning steps, and activity summaries."
  },
  {
    mode: "hide_successful",
    label: "Hide successful",
    shortLabel: "Errors only",
    description: "Shows tools while running and keeps only failed or interrupted calls."
  },
  {
    mode: "hide_all",
    label: "Hide all",
    shortLabel: "Minimal",
    description: "Hides tool calls and shows a quiet working status while the agent runs."
  },
  {
    mode: "zen",
    label: "Zen mode",
    shortLabel: "Zen",
    description: "Collapses side panels and hides tool noise for distraction-free reading and writing."
  }
]

export const nextActivityLogMode = (current: ActivityLogDisplayMode): ActivityLogDisplayMode => {
  const idx = ACTIVITY_LOG_MODES.findIndex((m) => m.mode === current)
  const next = ACTIVITY_LOG_MODES[(idx + 1) % ACTIVITY_LOG_MODES.length]!
  return next.mode
}

export interface ActivityFilterableItem {
  readonly kind: "thought" | "said" | "command" | "view" | "subagent"
  readonly running?: boolean | undefined
  readonly interrupted?: boolean | undefined
  readonly timedOut?: boolean | undefined
  readonly exit?: number | null | undefined
  readonly found?: boolean | undefined
  readonly status?: string | undefined
}

export const isActivityItemFailed = (item: ActivityFilterableItem): boolean => {
  if (item.interrupted === true && item.running !== true) return true
  if (item.kind === "view") return item.found === false
  if (item.kind === "subagent") {
    return item.status === "failed" || item.status === "error"
  }
  if (item.kind === "command") {
    return item.timedOut === true || (item.exit !== undefined && item.exit !== null && item.exit !== 0)
  }
  return false
}

/**
 * Pure activity-log filter across all 4 display modes.
 * When `revealForFind` is true (e.g. `mod+f` find bar open), returns all items so matches stay visible.
 */
export const filterActivityItemsForMode = <T extends ActivityFilterableItem>(
  items: ReadonlyArray<T>,
  mode: ActivityLogDisplayMode,
  opts?: { readonly revealForFind?: boolean | undefined }
): ReadonlyArray<T> => {
  if (opts?.revealForFind === true || mode === "show_all") {
    return items
  }
  if (mode === "hide_successful") {
    return items.filter(
      (item) =>
        item.kind === "said" ||
        item.running === true ||
        isActivityItemFailed(item)
    )
  }
  // `hide_all` and `zen`: hide all successful/normal tool calls and thoughts,
  // but keep failed tool calls visible only in hide_all (errors are never hidden).
  if (mode === "hide_all") {
    return items.filter((item) => item.kind === "said" || isActivityItemFailed(item))
  }
  // Zen mode hides tool calls and intermediate agent commentary; failures still surface.
  return items.filter((item) => isActivityItemFailed(item))
}

// ---- Preferences Local Persistence ----

// Bump to v2 so browsers accidentally trapped in "zen" by the old Cmd+Shift+Z
// (macOS Redo) shortcut automatically recover to "show_all" on load.
const ACTIVITY_MODE_STORAGE_KEY = "openagents:activity-log-mode:v2"
const MINIMAP_STORAGE_KEY = "openagents:timeline-minimap:v1"
const ADVANCED_PROJECT_VIEW_STORAGE_KEY = "openagents:advanced-project-view:v1"
const AUTO_SETTLE_DAYS_STORAGE_KEY = "openagents:auto-settle-days:v1"
const ANNOUNCER_LEVEL_STORAGE_KEY = "openagents:sr-announcer-level:v1"

export const ScreenReaderAnnouncerLevel = Schema.Literals(["status", "messages", "everything"])
export type ScreenReaderAnnouncerLevel = typeof ScreenReaderAnnouncerLevel.Type

export const readLocalActivityLogMode = (): ActivityLogDisplayMode => {
  if (typeof window === "undefined") return "show_all"
  try {
    const raw = window.localStorage.getItem(ACTIVITY_MODE_STORAGE_KEY)
    // Focus/zen mode is intentionally session-scoped so fresh tabs/reloads never
    // silently boot with thinking traces and tool steps hidden.
    if (raw === "show_all" || raw === "hide_successful" || raw === "hide_all") {
      return raw
    }
  } catch {
    // ignore storage errors
  }
  return "show_all"
}

export const writeLocalActivityLogMode = (mode: ActivityLogDisplayMode): void => {
  if (typeof window === "undefined") return
  try {
    if (mode === "zen") return
    window.localStorage.setItem(ACTIVITY_MODE_STORAGE_KEY, mode)
  } catch {
    // ignore storage errors
  }
}

export const readLocalMinimapEnabled = (): boolean => {
  if (typeof window === "undefined") return true
  try {
    const raw = window.localStorage.getItem(MINIMAP_STORAGE_KEY)
    if (raw === "false") return false
    if (raw === "true") return true
  } catch {
    // ignore
  }
  return true
}

export const writeLocalMinimapEnabled = (enabled: boolean): void => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(MINIMAP_STORAGE_KEY, String(enabled))
  } catch {
    // ignore
  }
}

export const readLocalAdvancedProjectView = (): boolean => {
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem(ADVANCED_PROJECT_VIEW_STORAGE_KEY) === "true"
  } catch {
    return false
  }
}

export const writeLocalAdvancedProjectView = (enabled: boolean): void => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(ADVANCED_PROJECT_VIEW_STORAGE_KEY, String(enabled))
  } catch {
    // ignore
  }
}

export const readLocalAutoSettleDays = (): number => {
  if (typeof window === "undefined") return AUTO_SETTLE_DEFAULT_INACTIVE_DAYS
  try {
    const raw = Number(window.localStorage.getItem(AUTO_SETTLE_DAYS_STORAGE_KEY))
    if (Number.isFinite(raw) && raw >= AUTO_SETTLE_MIN_INACTIVE_DAYS && raw <= AUTO_SETTLE_MAX_INACTIVE_DAYS) {
      return Math.floor(raw)
    }
  } catch {
    // ignore
  }
  return AUTO_SETTLE_DEFAULT_INACTIVE_DAYS
}

export const writeLocalAutoSettleDays = (days: number): void => {
  if (typeof window === "undefined") return
  try {
    const clamped = Math.max(
      AUTO_SETTLE_MIN_INACTIVE_DAYS,
      Math.min(AUTO_SETTLE_MAX_INACTIVE_DAYS, Math.floor(days))
    )
    window.localStorage.setItem(AUTO_SETTLE_DAYS_STORAGE_KEY, String(clamped))
  } catch {
    // ignore
  }
}

export const readLocalAnnouncerLevel = (): ScreenReaderAnnouncerLevel => {
  if (typeof window === "undefined") return "status"
  try {
    const raw = window.localStorage.getItem(ANNOUNCER_LEVEL_STORAGE_KEY)
    if (raw === "status" || raw === "messages" || raw === "everything") return raw
  } catch {
    // ignore
  }
  return "status"
}

export const writeLocalAnnouncerLevel = (level: ScreenReaderAnnouncerLevel): void => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(ANNOUNCER_LEVEL_STORAGE_KEY, level)
  } catch {
    // ignore
  }
}

// ---- Full-Text Search Query Parser (`"exact phrase"` + tokens) & Snippets ----

export interface ParsedSearchQuery {
  readonly raw: string
  readonly phrases: ReadonlyArray<string>
  readonly tokens: ReadonlyArray<string>
  readonly isEmpty: boolean
}

export const parseSearchQuery = (raw: string): ParsedSearchQuery => {
  const phrases: Array<string> = []
  const tokens: Array<string> = []
  let i = 0
  const n = raw.length
  while (i < n) {
    while (i < n && /\s/.test(raw[i]!)) i += 1
    if (i >= n) break
    if (raw[i] === '"') {
      const end = raw.indexOf('"', i + 1)
      if (end > i + 1) {
        const phrase = raw.slice(i + 1, end).trim().toLowerCase()
        if (phrase.length > 0) phrases.push(phrase)
        i = end + 1
      } else {
        const tail = raw.slice(i + 1).trim().toLowerCase()
        if (tail.length > 0) phrases.push(tail)
        break
      }
    } else {
      let end = i
      while (end < n && !/\s/.test(raw[end]!) && raw[end] !== '"') end += 1
      const token = raw.slice(i, end).trim().toLowerCase()
      if (token.length > 0) tokens.push(token)
      i = end
    }
  }
  return {
    raw: raw.trim(),
    phrases,
    tokens,
    isEmpty: phrases.length === 0 && tokens.length === 0
  }
}

export const matchesParsedSearchQuery = (
  haystack: string,
  parsed: ParsedSearchQuery
): boolean => {
  if (parsed.isEmpty) return true
  const lower = haystack.toLowerCase()
  for (const phrase of parsed.phrases) {
    if (!lower.includes(phrase)) return false
  }
  for (const token of parsed.tokens) {
    if (!lower.includes(token)) return false
  }
  return true
}

export const buildSearchSnippet = (
  text: string,
  parsed: ParsedSearchQuery,
  maxChars = 140
): { readonly snippet: string; readonly matchTerm: string } => {
  const cleaned = text.replace(/\s+/g, " ").trim()
  if (cleaned.length === 0) return { snippet: "", matchTerm: "" }
  const lower = cleaned.toLowerCase()
  const terms = [...parsed.phrases, ...parsed.tokens]
  let bestIdx = -1
  let bestTerm = ""
  for (const term of terms) {
    const idx = lower.indexOf(term)
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx
      bestTerm = term
    }
  }
  if (bestIdx === -1) {
    return {
      snippet: cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars - 1)}…`,
      matchTerm: ""
    }
  }
  const lead = Math.floor(maxChars * 0.35)
  const start = Math.max(0, bestIdx - lead)
  const end = Math.min(cleaned.length, start + maxChars)
  const prefix = start > 0 ? "…" : ""
  const suffix = end < cleaned.length ? "…" : ""
  return {
    snippet: `${prefix}${cleaned.slice(start, end)}${suffix}`,
    matchTerm: bestTerm
  }
}

// ---- Global Search API Response Schema ----

export const GlobalSearchHitKind = Schema.Literals([
  "conversation",
  "project",
  "pull_request",
  "setting"
])
export type GlobalSearchHitKind = typeof GlobalSearchHitKind.Type

export const GlobalSearchHit = Schema.Struct({
  id: Schema.String,
  kind: GlobalSearchHitKind,
  title: Schema.String,
  subtitle: Schema.String,
  snippet: Schema.optional(Schema.String),
  matchTerm: Schema.optional(Schema.String),
  conversationId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  prNumber: Schema.optional(Schema.Number),
  repoSlug: Schema.optional(Schema.String),
  settingSection: Schema.optional(Schema.String),
  archived: Schema.optional(Schema.Boolean),
  settled: Schema.optional(Schema.Boolean),
  snoozed: Schema.optional(Schema.Boolean),
  updatedAtMs: Schema.optional(Schema.Number),
  score: Schema.Number
})
export type GlobalSearchHit = typeof GlobalSearchHit.Type

export const GlobalSearchResponse = Schema.Struct({
  query: Schema.String,
  phrases: Schema.Array(Schema.String),
  tokens: Schema.Array(Schema.String),
  hits: Schema.Array(GlobalSearchHit),
  counts: Schema.Struct({
    conversations: Schema.Number,
    projects: Schema.Number,
    pullRequests: Schema.Number,
    settings: Schema.Number
  })
})
export type GlobalSearchResponse = typeof GlobalSearchResponse.Type

// ---- In-Thread Find Logic (adapted for Transcript + ThreadFindBar) ----

export interface ThreadFindMatch {
  readonly id: string
  readonly messageId: string
  readonly messageIndex: number
  readonly offset: number
  readonly length: number
  readonly preview: string
}

export const findMatchesInMessages = (
  messages: ReadonlyArray<{ readonly id: string; readonly text: string; readonly thinking?: string | undefined }>,
  rawQuery: string,
  opts?: { readonly caseSensitive?: boolean | undefined }
): ReadonlyArray<ThreadFindMatch> => {
  const query = rawQuery
  if (query.trim().length === 0) return []
  const caseSensitive = opts?.caseSensitive === true
  const needle = caseSensitive ? query : query.toLowerCase()
  const matches: Array<ThreadFindMatch> = []
  const maxMatches = 500

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx += 1) {
    const msg = messages[msgIdx]!
    const body = msg.text || ""
    if (body.length === 0) continue
    const hay = caseSensitive ? body : body.toLowerCase()
    let pos = 0
    let localHit = 0
    while (pos <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, pos)
      if (idx === -1) break
      const start = Math.max(0, idx - 24)
      const end = Math.min(body.length, idx + needle.length + 36)
      matches.push({
        id: `${msg.id}:${localHit}`,
        messageId: msg.id,
        messageIndex: msgIdx,
        offset: idx,
        length: needle.length,
        preview: body.slice(start, end).replace(/\s+/g, " ").trim()
      })
      localHit += 1
      pos = idx + Math.max(1, needle.length)
      if (matches.length >= maxMatches) return matches
    }
  }
  return matches
}
