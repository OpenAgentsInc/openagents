import { Schema } from "effect"

export const DEFAULT_WATCH_TTL_MS = 14 * 24 * 60 * 60 * 1000
export const MAX_WATCH_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_EVENT_COALESCE_WAIT_MS = 30_000
export const DEFAULT_EVENT_AUTOMATION_MAX_RUNS = 10
export const DEFAULT_EVENT_AUTOMATION_WINDOW_MS = 60_000

export const WatchProvider = Schema.Literals([
  "github",
  "sentry",
  "linear",
  "vercel",
  "slack"
])
export type WatchProvider = typeof WatchProvider.Type

export const SlackResourceWatch = Schema.Struct({
  watchId: Schema.String,
  teamId: Schema.String,
  conversationKey: Schema.String,
  channelId: Schema.String,
  threadTs: Schema.String,
  provider: WatchProvider,
  resourceId: Schema.String,
  events: Schema.Array(Schema.String),
  quietEvents: Schema.Array(Schema.String),
  intent: Schema.String,
  match: Schema.Record(Schema.String, Schema.Unknown),
  requesterAccountId: Schema.String,
  requesterSlackUserId: Schema.String,
  isChildAgentWatch: Schema.Boolean,
  autoCreatedFromAction: Schema.Boolean,
  active: Schema.Boolean,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.Number
})
export type SlackResourceWatch = typeof SlackResourceWatch.Type

export const AutomationTriggerKind = Schema.Literals(["schedule", "event"])
export type AutomationTriggerKind = typeof AutomationTriggerKind.Type

export const AutomationCredentialMode = Schema.Literals([
  "bot_service_account",
  "creator_delegated"
])
export type AutomationCredentialMode = typeof AutomationCredentialMode.Type

export const AutomationLifecycleStatus = Schema.Literals([
  "active",
  "paused",
  "blocked_rate_limit",
  "blocked_misconfigured",
  "completed"
])
export type AutomationLifecycleStatus = typeof AutomationLifecycleStatus.Type

export const AutomationRunOutcomeKind = Schema.Literals([
  "message",
  "no_action",
  "misconfigured"
])
export type AutomationRunOutcomeKind = typeof AutomationRunOutcomeKind.Type

export const SlackAutomationRecord = Schema.Struct({
  automationId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  triggerKind: AutomationTriggerKind,
  cronOrOnceSpec: Schema.optional(Schema.String),
  eventProvider: Schema.optional(WatchProvider),
  eventName: Schema.optional(Schema.String),
  includeFilters: Schema.Record(Schema.String, Schema.Unknown),
  excludeFilters: Schema.Record(Schema.String, Schema.Unknown),
  skillName: Schema.optional(Schema.String),
  instruction: Schema.String,
  destinationChannelId: Schema.String,
  destinationVisibility: Schema.Literals(["public", "private", "slack_connect", "dm"]),
  creatorAccountId: Schema.String,
  creatorSlackUserId: Schema.String,
  credentialMode: AutomationCredentialMode,
  status: AutomationLifecycleStatus,
  statusReason: Schema.optional(Schema.String),
  revision: Schema.Number,
  maxRunsPerWindow: Schema.Number,
  windowMs: Schema.Number,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type SlackAutomationRecord = typeof SlackAutomationRecord.Type

export const QuietTurnNoteRecord = Schema.Struct({
  noteId: Schema.String,
  conversationKey: Schema.String,
  eventType: Schema.String,
  summaryNote: Schema.String,
  postedToSlack: Schema.Boolean,
  createdAtMs: Schema.Number
})
export type QuietTurnNoteRecord = typeof QuietTurnNoteRecord.Type

export interface NormalizedProviderEvent {
  readonly provider: WatchProvider
  readonly eventName: string
  readonly resourceId?: string | undefined
  readonly scopeFields: Readonly<Record<string, unknown>>
  readonly isBotSelfAuthored?: boolean | undefined
  readonly rawSummary: string
}

const normalizeMatchScalar = (provider: WatchProvider, key: string, val: unknown): unknown => {
  if (typeof val !== "string") return val
  if (provider === "linear" && (key === "team_key" || key === "issue_identifier")) {
    return val.trim().toUpperCase()
  }
  if (provider === "vercel") {
    return val.trim()
  }
  if (provider === "github" && key === "tag") {
    return val.trim().replace(/[A-Z]/g, (c) => c.toLowerCase())
  }
  if (provider === "github" || provider === "sentry") {
    return val.trim().toLowerCase()
  }
  return val.trim()
}

const matchesSingleFilterEntry = (
  provider: WatchProvider,
  key: string,
  expected: unknown,
  actual: unknown
): boolean => {
  if (actual === undefined || actual === null) return false
  const normExpected = Array.isArray(expected)
    ? expected.map((v) => normalizeMatchScalar(provider, key, v))
    : normalizeMatchScalar(provider, key, expected)

  if (Array.isArray(actual)) {
    const normActualList = actual.map((v) => normalizeMatchScalar(provider, key, v))
    if (Array.isArray(normExpected)) {
      return normExpected.some((exp) => normActualList.includes(exp))
    }
    return normActualList.includes(normExpected)
  }

  const normActual = normalizeMatchScalar(provider, key, actual)
  if (Array.isArray(normExpected)) {
    return normExpected.includes(normActual)
  }
  return normActual === normExpected
}

/**
 * Evaluates a watch's filters in code BEFORE waking any agent/model turn (`0` tokens on miss).
 */
export const evaluateWatchPreWakeMatch = (
  watch: SlackResourceWatch,
  event: NormalizedProviderEvent,
  nowMs: number = Date.now()
): { readonly matched: boolean; readonly isQuiet: boolean } => {
  if (!watch.active || nowMs > watch.expiresAtMs) {
    return { matched: false, isQuiet: false }
  }
  if (watch.provider !== event.provider) {
    return { matched: false, isQuiet: false }
  }
  if (event.isBotSelfAuthored && event.eventName === "pull_request.synchronized") {
    return { matched: false, isQuiet: false }
  }
  const inLoud = watch.events.includes(event.eventName)
  const inQuiet = watch.quietEvents.includes(event.eventName)
  if (!inLoud && !inQuiet) {
    return { matched: false, isQuiet: false }
  }
  if (
    watch.resourceId &&
    watch.resourceId !== "*" &&
    event.resourceId &&
    normalizeMatchScalar(watch.provider, "resource", watch.resourceId) !==
      normalizeMatchScalar(watch.provider, "resource", event.resourceId)
  ) {
    // Allow repo-level watch ("owner/repo") to match PR/issue resources ("owner/repo#42")
    const watchRepo = String(normalizeMatchScalar(watch.provider, "repo", watch.resourceId))
    const eventRepo = String(
      normalizeMatchScalar(watch.provider, "repo", event.scopeFields["repo"] ?? "")
    )
    if (!eventRepo || watchRepo !== eventRepo) {
      return { matched: false, isQuiet: false }
    }
  }
  for (const [key, expected] of Object.entries(watch.match)) {
    if (expected === undefined) continue
    if (!matchesSingleFilterEntry(watch.provider, key, expected, event.scopeFields[key])) {
      return { matched: false, isQuiet: false }
    }
  }
  return { matched: true, isQuiet: inQuiet && !inLoud && !watch.isChildAgentWatch }
}

/**
 * Validates automation instructions and required event filters before saving.
 * Rejects ambiguous "this channel" / "this thread" destination references inside instructions,
 * blocks Slack Connect channel automations, and enforces required scope filters.
 */
export const validateAutomationSpec = (opts: {
  readonly triggerKind: AutomationTriggerKind
  readonly eventProvider?: WatchProvider | undefined
  readonly eventName?: string | undefined
  readonly includeFilters: Readonly<Record<string, unknown>>
  readonly instruction: string
  readonly destinationVisibility: "public" | "private" | "slack_connect" | "dm"
}): { readonly valid: boolean; readonly error?: string | undefined } => {
  if (opts.destinationVisibility === "slack_connect") {
    return {
      valid: false,
      error: "Automations are blocked in Slack Connect channels shared with external organizations."
    }
  }
  if (/\bthis\s+(?:channel|thread)\b/i.test(opts.instruction)) {
    return {
      valid: false,
      error:
        'Automation instructions must not say "this channel" or "this thread" because runs execute outside the creation thread; destination is controlled by the automation outcome.'
    }
  }
  if (opts.triggerKind === "event") {
    if (!opts.eventProvider || !opts.eventName) {
      return { valid: false, error: "Event automations require eventProvider and eventName." }
    }
    if (
      opts.eventProvider === "github" &&
      (opts.eventName.startsWith("issue.") ||
        opts.eventName.startsWith("pull_request.") ||
        opts.eventName.startsWith("release.")) &&
      !opts.includeFilters["repo"]
    ) {
      return {
        valid: false,
        error: "GitHub issue, pull_request, and release automations require a `repo` filter."
      }
    }
    if (
      opts.eventProvider === "linear" &&
      opts.eventName.startsWith("issue.") &&
      !opts.includeFilters["team_key"] &&
      !opts.includeFilters["issue_identifier"]
    ) {
      return {
        valid: false,
        error: "Linear issue automations require a `team_key` or `issue_identifier` filter."
      }
    }
  }
  return { valid: true }
}

/**
 * Evaluates event automation include + exclude filters.
 * List attributes (such as multi-project Sentry metric alerts) are excluded ONLY when
 * every entry in the event's list matches the exclude filter.
 */
export const evaluateAutomationEventMatch = (
  automation: SlackAutomationRecord,
  event: NormalizedProviderEvent
): boolean => {
  if (automation.status !== "active" || automation.triggerKind !== "event") return false
  if (automation.destinationVisibility === "slack_connect") return false
  if (automation.eventProvider !== event.provider || automation.eventName !== event.eventName) {
    return false
  }
  for (const [k, expected] of Object.entries(automation.includeFilters)) {
    if (expected === undefined) continue
    if (!matchesSingleFilterEntry(event.provider, k, expected, event.scopeFields[k])) {
      return false
    }
  }
  for (const [k, excluded] of Object.entries(automation.excludeFilters)) {
    if (excluded === undefined) continue
    const actual = event.scopeFields[k]
    if (actual === undefined || actual === null) continue
    if (Array.isArray(actual)) {
      if (
        actual.length > 0 &&
        actual.every((entry) => matchesSingleFilterEntry(event.provider, k, excluded, entry))
      ) {
        return false
      }
    } else if (matchesSingleFilterEntry(event.provider, k, excluded, actual)) {
      return false
    }
  }
  return true
}

/**
 * Automatic credential downgrade law: whenever someone other than the creator edits an
 * automation's instruction, schedule, or trigger, credentials switch to bot_service_account.
 */
export const resolveAutomationCredentialModeOnUpdate = (opts: {
  readonly currentMode: AutomationCredentialMode
  readonly creatorAccountId: string
  readonly actorAccountId: string
  readonly requestedMode?: AutomationCredentialMode | undefined
  readonly instructionOrScheduleOrTriggerChanged: boolean
}): { readonly valid: boolean; readonly nextMode: AutomationCredentialMode; readonly error?: string | undefined } => {
  const isCreator = opts.actorAccountId === opts.creatorAccountId
  if (!isCreator && opts.requestedMode === "creator_delegated") {
    return {
      valid: false,
      nextMode: "bot_service_account",
      error: "Only the automation creator can enable creator credential delegation."
    }
  }
  if (!isCreator && opts.instructionOrScheduleOrTriggerChanged) {
    return { valid: true, nextMode: "bot_service_account" }
  }
  return {
    valid: true,
    nextMode: opts.requestedMode ?? opts.currentMode
  }
}

export interface CheckSuiteSummary {
  readonly suiteId: string
  readonly appSlug: string
  readonly status: "queued" | "in_progress" | "completed"
  readonly conclusion?:
    | "success"
    | "neutral"
    | "skipped"
    | "failure"
    | "timed_out"
    | "cancelled"
    | "action_required"
    | undefined
  readonly checkRunCount: number
}

/**
 * Fires `pull_request.checks.passed` only when all meaningful suites finish green.
 * Empty `queued` suites with `checkRunCount === 0` (created by GitHub for Apps with no check runs)
 * are ignored unless the suite belongs to `github-actions`.
 */
export const evaluateAllCheckSuitesPassed = (
  suites: ReadonlyArray<CheckSuiteSummary>
): { readonly allPassed: boolean; readonly hasFailures: boolean } => {
  const relevant = suites.filter(
    (s) =>
      s.appSlug === "github-actions" ||
      !(s.status === "queued" && s.checkRunCount === 0)
  )
  if (relevant.length === 0) {
    return { allPassed: false, hasFailures: false }
  }
  let hasFailures = false
  for (const s of relevant) {
    if (s.status !== "completed") {
      return { allPassed: false, hasFailures: false }
    }
    if (
      s.conclusion !== "success" &&
      s.conclusion !== "neutral" &&
      s.conclusion !== "skipped"
    ) {
      hasFailures = true
    }
  }
  return { allPassed: !hasFailures, hasFailures }
}

/**
 * Evaluates the bounded merge-conflict anti-churn circuit breaker.
 */
export const evaluateMergeConflictWakeDecision = (opts: {
  readonly isDraft: boolean
  readonly isApproved: boolean
  readonly nowMs: number
  readonly lastHumanActivityMs: number
  readonly lastConflictWakeMs?: number | undefined
  readonly lastConflictWakeHeadSha?: string | undefined
  readonly currentHeadSha: string
  readonly consecutiveAutomatedFixesWithoutHuman: number
}): "ignore_draft" | "wake_agent" | "cooldown_wait" | "ask_keep_fixing" | "silent_stale" => {
  if (opts.isDraft) return "ignore_draft"

  const dayMs = 24 * 60 * 60 * 1000
  // If 24h passed since last conflict fix and headSha did not advance, fix failed to land -> ask requester!
  if (
    opts.lastConflictWakeMs !== undefined &&
    opts.lastConflictWakeHeadSha === opts.currentHeadSha &&
    opts.nowMs - opts.lastConflictWakeMs >= dayMs
  ) {
    return "ask_keep_fixing"
  }

  if (opts.consecutiveAutomatedFixesWithoutHuman >= 3) {
    return "ask_keep_fixing"
  }

  const withinHumanWindow = opts.nowMs - opts.lastHumanActivityMs <= 2 * dayMs
  if (!withinHumanWindow && !opts.isApproved) {
    return "silent_stale"
  }

  if (
    !opts.isApproved &&
    opts.lastConflictWakeMs !== undefined &&
    opts.nowMs - opts.lastConflictWakeMs < dayMs
  ) {
    return "cooldown_wait"
  }

  return "wake_agent"
}

/**
 * Pre-publish PR Description Quality Gate: rejects check-result dumps, boilerplate test-plan
 * sections, meta-narration about the Slack prompt, or descriptions missing clear motivation.
 */
export const checkPullRequestDescriptionQuality = (body: string): {
  readonly valid: boolean
  readonly violations: ReadonlyArray<string>
} => {
  const trimmed = body.trim()
  const violations: Array<string> = []

  if (trimmed.length < 24) {
    violations.push("Explain why this change is needed (description is too short).")
  }
  if (/^#{1,4}\s*test\s*(?:plan|coverage|results)\b/im.test(trimmed)) {
    violations.push("Remove Test Plan / check-result sections; CI tracks check results directly.")
  }
  if (/\b(?:as requested in slack|you asked me to|work log:|step 1:|✓\s+\d+\s+tests?\s+passed)\b/i.test(trimmed)) {
    violations.push("Remove work-log narration, check dumps, or meta-talk about the Slack prompt.")
  }
  return {
    valid: violations.length === 0,
    violations
  }
}
