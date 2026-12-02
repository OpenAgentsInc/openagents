import { Schema } from "effect"

/**
 * Shared Consumer OAuth Connectors & Conversational Email Triage / Draft-for-Approval
 * schemas and pure policy helpers (#51 / ADE-3).
 *
 * Security invariants:
 *  - ZERO OAuth access tokens, refresh tokens, PKCE verifiers, or ciphertext fields
 *    ever exist on public DTOs (`ConsumerAppConnectionRecord`, `EmailDraftRecord`).
 *  - Every external write action (sending email, creating calendar events, appending notes)
 *    is approval-gated with a single-use confirmation token bound to `(accountId, targetId)`.
 */

export const ConsumerOAuthProviderKind = Schema.Literals([
  "google_workspace",
  "slack",
  "notion"
])
export type ConsumerOAuthProviderKind = typeof ConsumerOAuthProviderKind.Type

export const CONSUMER_OAUTH_PROVIDER_KINDS: ReadonlyArray<ConsumerOAuthProviderKind> = [
  "google_workspace",
  "slack",
  "notion"
]

export const ConsumerAppConnectionStatus = Schema.Literals([
  "connected",
  "pending",
  "revoked",
  "error"
])
export type ConsumerAppConnectionStatus = typeof ConsumerAppConnectionStatus.Type

export const ConsumerOAuthProviderDescriptor = Schema.Struct({
  provider: ConsumerOAuthProviderKind,
  displayName: Schema.String,
  shortLabel: Schema.String,
  capabilitiesLabel: Schema.String,
  authorizeEndpoint: Schema.String,
  tokenEndpoint: Schema.String,
  revokeEndpoint: Schema.String,
  defaultScopes: Schema.Array(Schema.String),
  supportsPkceS256: Schema.Boolean
})
export type ConsumerOAuthProviderDescriptor = typeof ConsumerOAuthProviderDescriptor.Type

/**
 * Built-in least-privilege consumer OAuth 2.1 provider descriptors.
 * All endpoints are strictly `https://` and use PKCE `S256`.
 */
export const CONSUMER_OAUTH_PROVIDERS: Readonly<
  Record<ConsumerOAuthProviderKind, ConsumerOAuthProviderDescriptor>
> = {
  google_workspace: {
    provider: "google_workspace",
    displayName: "Google Workspace (Gmail · Calendar · Drive)",
    shortLabel: "Google Workspace",
    capabilitiesLabel: "Gmail · Calendar · Drive",
    authorizeEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    revokeEndpoint: "https://oauth2.googleapis.com/revoke",
    defaultScopes: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/drive.readonly"
    ],
    supportsPkceS256: true
  },
  slack: {
    provider: "slack",
    displayName: "Slack",
    shortLabel: "Slack",
    capabilitiesLabel: "Channels · Messages",
    authorizeEndpoint: "https://slack.com/oauth/v2/authorize",
    tokenEndpoint: "https://slack.com/api/oauth.v2.access",
    revokeEndpoint: "https://slack.com/api/auth.revoke",
    defaultScopes: ["channels:read", "channels:history", "im:read", "users:read"],
    supportsPkceS256: true
  },
  notion: {
    provider: "notion",
    displayName: "Notion",
    shortLabel: "Notion",
    capabilitiesLabel: "Pages · Databases",
    authorizeEndpoint: "https://api.notion.com/v1/oauth/authorize",
    tokenEndpoint: "https://api.notion.com/v1/oauth/token",
    revokeEndpoint: "https://api.notion.com/v1/oauth/revoke",
    defaultScopes: ["read_content", "update_content", "insert_content"],
    supportsPkceS256: true
  }
}

export const isConsumerOAuthProviderKind = (value: string): value is ConsumerOAuthProviderKind =>
  value === "google_workspace" || value === "slack" || value === "notion"

/**
 * Strictly non-secret metadata for a user's connected consumer OAuth app.
 * NEVER contains `accessToken`, `refreshToken`, `idToken`, or encrypted ciphertext.
 */
export const ConsumerAppConnectionRecord = Schema.Struct({
  connectionId: Schema.String,
  accountId: Schema.String,
  provider: ConsumerOAuthProviderKind,
  displayName: Schema.String,
  accountLabel: Schema.String,
  grantedScopes: Schema.Array(Schema.String),
  status: ConsumerAppConnectionStatus,
  connectedAtMs: Schema.Number,
  expiresAtMs: Schema.NullOr(Schema.Number)
})
export type ConsumerAppConnectionRecord = typeof ConsumerAppConnectionRecord.Type

export const EmailPriority = Schema.Literals(["vip", "actionable", "fyi"])
export type EmailPriority = typeof EmailPriority.Type

export const EmailDraftStatus = Schema.Literals([
  "pending_approval",
  "approved_sent",
  "snoozed",
  "archived",
  "rejected"
])
export type EmailDraftStatus = typeof EmailDraftStatus.Type

export const EmailMessageSummary = Schema.Struct({
  messageId: Schema.String,
  threadId: Schema.String,
  from: Schema.String,
  fromName: Schema.optional(Schema.String),
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  snippet: Schema.String,
  receivedAtMs: Schema.Number,
  unread: Schema.Boolean,
  labels: Schema.Array(Schema.String),
  priority: Schema.optional(EmailPriority),
  isNewsletter: Schema.optional(Schema.Boolean)
})
export type EmailMessageSummary = typeof EmailMessageSummary.Type

export const EmailThreadMessage = Schema.Struct({
  messageId: Schema.String,
  from: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.optional(Schema.Array(Schema.String)),
  subject: Schema.String,
  body: Schema.String,
  sentAtMs: Schema.Number
})
export type EmailThreadMessage = typeof EmailThreadMessage.Type

export const EmailThreadDetail = Schema.Struct({
  threadId: Schema.String,
  subject: Schema.String,
  participants: Schema.Array(Schema.String),
  messages: Schema.Array(EmailThreadMessage),
  updatedAtMs: Schema.Number
})
export type EmailThreadDetail = typeof EmailThreadDetail.Type

/**
 * Email draft awaiting explicit user approval via `DraftApprovalCard`.
 * Carries `approvalTokenHash` (SHA-256 hex) only — NEVER the raw single-use approval token.
 */
export const EmailDraftRecord = Schema.Struct({
  draftId: Schema.String,
  accountId: Schema.String,
  connectionId: Schema.String,
  to: Schema.String,
  cc: Schema.optional(Schema.String),
  subject: Schema.String,
  body: Schema.String,
  inReplyToThreadId: Schema.optional(Schema.String),
  priority: EmailPriority,
  status: EmailDraftStatus,
  approvalTokenHash: Schema.String,
  snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAtMs: Schema.Number,
  sentAtMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type EmailDraftRecord = typeof EmailDraftRecord.Type

export const CalendarEventStatus = Schema.Literals(["confirmed", "tentative", "cancelled"])
export type CalendarEventStatus = typeof CalendarEventStatus.Type

export const CalendarEventSummary = Schema.Struct({
  eventId: Schema.String,
  calendarId: Schema.String,
  title: Schema.String,
  description: Schema.optional(Schema.String),
  location: Schema.optional(Schema.String),
  startIso: Schema.String,
  endIso: Schema.String,
  attendees: Schema.Array(Schema.String),
  htmlLink: Schema.optional(Schema.String),
  status: CalendarEventStatus
})
export type CalendarEventSummary = typeof CalendarEventSummary.Type

export const WorkspaceNoteSummary = Schema.Struct({
  noteId: Schema.String,
  provider: ConsumerOAuthProviderKind,
  title: Schema.String,
  snippet: Schema.String,
  url: Schema.optional(Schema.String),
  updatedAtMs: Schema.Number
})
export type WorkspaceNoteSummary = typeof WorkspaceNoteSummary.Type

export const WorkspaceNoteDetail = Schema.Struct({
  noteId: Schema.String,
  provider: ConsumerOAuthProviderKind,
  title: Schema.String,
  content: Schema.String,
  url: Schema.optional(Schema.String),
  updatedAtMs: Schema.Number
})
export type WorkspaceNoteDetail = typeof WorkspaceNoteDetail.Type

// ---- HTTP API & Client Query Schemas ----

export const ConsumerAppsListResponseSchema = Schema.Struct({
  connections: Schema.Array(ConsumerAppConnectionRecord),
  providers: Schema.Array(ConsumerOAuthProviderDescriptor),
  checkedAtMs: Schema.Number
})
export type ConsumerAppsListResponse = typeof ConsumerAppsListResponseSchema.Type

export const EMPTY_CONSUMER_APPS_LIST_RESPONSE: ConsumerAppsListResponse = {
  connections: [],
  providers: [
    CONSUMER_OAUTH_PROVIDERS.google_workspace,
    CONSUMER_OAUTH_PROVIDERS.slack,
    CONSUMER_OAUTH_PROVIDERS.notion
  ],
  checkedAtMs: 0
}

export const StartConsumerOAuthRequestSchema = Schema.Struct({
  scopes: Schema.optional(Schema.Array(Schema.String)),
  redirectUri: Schema.optional(Schema.String),
  publicOrigin: Schema.optional(Schema.String),
  accountHint: Schema.optional(Schema.String),
  returnTo: Schema.optional(Schema.String)
})
export type StartConsumerOAuthRequest = typeof StartConsumerOAuthRequestSchema.Type

export const CompleteConsumerOAuthRequestSchema = Schema.Struct({
  state: Schema.String,
  code: Schema.String
})
export type CompleteConsumerOAuthRequest = typeof CompleteConsumerOAuthRequestSchema.Type

export const EmailDraftDecisionKind = Schema.Literals([
  "approve_send",
  "edit",
  "snooze",
  "archive",
  "reject"
])
export type EmailDraftDecisionKind = typeof EmailDraftDecisionKind.Type

export const EmailDraftDecisionRequestSchema = Schema.Struct({
  decision: EmailDraftDecisionKind,
  body: Schema.optional(Schema.String),
  approvalToken: Schema.optional(Schema.String),
  snoozedUntilMs: Schema.optional(Schema.Number)
})
export type EmailDraftDecisionRequest = typeof EmailDraftDecisionRequestSchema.Type

export const RunEmailTriageRequestSchema = Schema.Struct({
  vipSenders: Schema.optional(Schema.Array(Schema.String)),
  priorityKeywords: Schema.optional(Schema.Array(Schema.String)),
  maxMessages: Schema.optional(Schema.Number),
  conversationId: Schema.optional(Schema.String),
  includeActionableDrafts: Schema.optional(Schema.Boolean)
})
export type RunEmailTriageRequest = typeof RunEmailTriageRequestSchema.Type

export const EmailDraftsListResponseSchema = Schema.Struct({
  drafts: Schema.Array(EmailDraftRecord),
  checkedAtMs: Schema.Number
})
export type EmailDraftsListResponse = typeof EmailDraftsListResponseSchema.Type

export const TriagedEmailItemSchema = Schema.Struct({
  message: EmailMessageSummary,
  priority: EmailPriority,
  filteredAsSlop: Schema.Boolean,
  reason: Schema.String,
  draftId: Schema.optional(Schema.String)
})
export type TriagedEmailItem = typeof TriagedEmailItemSchema.Type

export const EmailTriagePushDispatchSchema = Schema.Struct({
  draftId: Schema.String,
  action: Schema.Literals(["queued", "coalesced", "deduped", "no_devices", "skipped"]),
  dispatchId: Schema.NullOr(Schema.String)
})
export type EmailTriagePushDispatch = typeof EmailTriagePushDispatchSchema.Type

export const EmailTriageResultSchema = Schema.Struct({
  scannedCount: Schema.Number,
  filteredSlopCount: Schema.Number,
  vipCount: Schema.Number,
  actionableCount: Schema.Number,
  fyiCount: Schema.Number,
  triagedMessages: Schema.Array(TriagedEmailItemSchema),
  drafts: Schema.Array(EmailDraftRecord),
  pushDispatches: Schema.Array(EmailTriagePushDispatchSchema)
})
export type EmailTriageResult = typeof EmailTriageResultSchema.Type

// ---- Pure Email Triage Classification Helpers ----

const SLOP_SENDER_RE =
  /(?:^|[<.\s_-])(no[-_]?reply|noreply|newsletter|marketing|promo|promotions|digest|notifications?|mailer-daemon|updates?|deals|offers?)[@.]/i

const SLOP_LABEL_SET = new Set([
  "category_promotions",
  "category_social",
  "category_updates",
  "promotions",
  "newsletter",
  "bulk",
  "spam"
])

const SLOP_CONTENT_RE =
  /\b(unsubscribe|view in browser|weekly digest|daily digest|limited[- ]time offer|flash sale|black friday|promo code|manage your preferences|email preferences)\b/i

const DEFAULT_PRIORITY_KEYWORDS: ReadonlyArray<string> = [
  "urgent",
  "asap",
  "action required",
  "contract",
  "invoice",
  "deadline",
  "board",
  "investor",
  "production",
  "outage",
  "incident",
  "please review",
  "can you",
  "could you",
  "let me know",
  "sign off"
]

export const normalizeEmailAddress = (raw: string): string => {
  const angle = /<([^>]+)>/.exec(raw)
  const candidate = angle ? angle[1]! : raw
  return candidate.trim().toLowerCase()
}

export const matchesVipSender = (
  from: string,
  vipSenders: ReadonlyArray<string>
): boolean => {
  if (vipSenders.length === 0) return false
  const normalizedFrom = normalizeEmailAddress(from)
  if (normalizedFrom.length === 0) return false
  for (const rawVip of vipSenders) {
    const vip = rawVip.trim().toLowerCase()
    if (vip.length === 0) continue
    if (vip.startsWith("@")) {
      if (normalizedFrom.endsWith(vip)) return true
    } else if (normalizedFrom === vip || from.toLowerCase().includes(vip)) {
      return true
    }
  }
  return false
}

export const isNewsletterOrSlopEmail = (
  message: EmailMessageSummary,
  vipSenders: ReadonlyArray<string> = []
): boolean => {
  // Never filter out an explicit VIP sender as slop.
  if (matchesVipSender(message.from, vipSenders)) return false
  if (message.isNewsletter === true) return true
  for (const label of message.labels) {
    if (SLOP_LABEL_SET.has(label.trim().toLowerCase())) return true
  }
  if (SLOP_SENDER_RE.test(message.from)) return true
  const combined = `${message.subject}\n${message.snippet}`
  if (SLOP_CONTENT_RE.test(combined)) return true
  return false
}

export const classifyEmailForTriage = (
  message: EmailMessageSummary,
  opts?: {
    readonly vipSenders?: ReadonlyArray<string> | undefined
    readonly priorityKeywords?: ReadonlyArray<string> | undefined
  }
): {
  readonly priority: EmailPriority
  readonly filteredAsSlop: boolean
  readonly reason: string
} => {
  const vips = opts?.vipSenders ?? []
  if (matchesVipSender(message.from, vips) || message.priority === "vip") {
    return {
      priority: "vip",
      filteredAsSlop: false,
      reason: `Matched VIP sender ${normalizeEmailAddress(message.from)}`
    }
  }

  if (isNewsletterOrSlopEmail(message, vips)) {
    return {
      priority: "fyi",
      filteredAsSlop: true,
      reason: "Filtered automated newsletter or promotional mail"
    }
  }

  const keywords = [
    ...DEFAULT_PRIORITY_KEYWORDS,
    ...(opts?.priorityKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  ]
  const text = `${message.subject} ${message.snippet}`.toLowerCase()
  const matchedKeyword = keywords.find((kw) => text.includes(kw))
  if (
    message.priority === "actionable" ||
    matchedKeyword !== undefined ||
    message.subject.includes("?") ||
    message.snippet.includes("?")
  ) {
    return {
      priority: "actionable",
      filteredAsSlop: false,
      reason: matchedKeyword
        ? `Actionable signal matched ("${matchedKeyword}")`
        : "Direct question or reply requested"
    }
  }

  return {
    priority: "fyi",
    filteredAsSlop: false,
    reason: "Informational message"
  }
}
