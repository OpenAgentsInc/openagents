import { Effect, Layer, Option, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  ConsumerOAuthService,
  type ConsumerOAuthServiceApi
} from "../server/ConsumerOAuthService.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import {
  CalendarEventSummary,
  EmailDraftRecord,
  EmailMessageSummary,
  EmailPriority,
  EmailThreadDetail,
  WorkspaceNoteDetail,
  WorkspaceNoteSummary
} from "@openagentsinc/shared/consumer-oauth.ts"
import { McpCurrentAccount, PERSONAL_CONNECTORS_MCP_WRITE_TOOLS } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { PERSONAL_CONNECTORS_MCP_WRITE_TOOLS }

/**
 * Personal Consumer Connectors MCP Control-Plane Surface (#51 / ADE-3):
 *  - `mail_list_inbox`       (`openagents.mail.list_inbox`)       — read  (`mcp:read`)
 *  - `mail_read_thread`      (`openagents.mail.read_thread`)      — read  (`mcp:read`)
 *  - `mail_create_draft`     (`openagents.mail.create_draft`)     — write (`mcp:write`); creates pending draft ONLY (never sends)
 *  - `mail_send_draft`       (`openagents.mail.send_draft`)       — write (`mcp:write`, destructive); STRICTLY REQUIRES valid single-use `approval_token` from `DraftApprovalCard`!
 *  - `calendar_list_events`  (`openagents.calendar.list_events`)  — read  (`mcp:read`)
 *  - `calendar_create_event` (`openagents.calendar.create_event`) — write (`mcp:write`); approval-gated with single-use token
 *  - `notes_search`          (`openagents.notes.search`)          — read  (`mcp:read`)
 *  - `notes_read`            (`openagents.notes.read`)            — read  (`mcp:read`)
 *  - `notes_append`          (`openagents.notes.append`)          — write (`mcp:write`); approval-gated with single-use token
 */

export const PERSONAL_CONNECTORS_MCP_TOOL_NAMES = [
  "mail_list_inbox",
  "mail_read_thread",
  "mail_create_draft",
  "mail_send_draft",
  "calendar_list_events",
  "calendar_create_event",
  "notes_search",
  "notes_read",
  "notes_append"
] as const

const MailListInboxTool = Tool.make("mail_list_inbox", {
  description:
    "List recent inbox messages from the user's connected Google Workspace (Gmail) account. Read-only; never leaks OAuth tokens.",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number),
    unread_only: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    messages: Schema.Array(EmailMessageSummary),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const MailReadThreadTool = Tool.make("mail_read_thread", {
  description:
    "Read the full email thread messages for a specific Gmail thread_id on the connected Google Workspace account.",
  parameters: Schema.Struct({
    thread_id: Schema.String
  }),
  success: Schema.Struct({
    thread: EmailThreadDetail
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const MailCreateDraftTool = Tool.make("mail_create_draft", {
  description:
    "Create an email draft with status='pending_approval' for user review in DraftApprovalCard. NEVER sends email automatically and NEVER returns an approval token.",
  parameters: Schema.Struct({
    to: Schema.String,
    cc: Schema.optional(Schema.String),
    subject: Schema.String,
    body: Schema.String,
    in_reply_to_thread_id: Schema.optional(Schema.String),
    priority: Schema.optional(EmailPriority)
  }),
  success: Schema.Struct({
    draft: EmailDraftRecord,
    requiresUserApproval: Schema.Boolean
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const MailSendDraftTool = Tool.make("mail_send_draft", {
  description:
    "Send a pending email draft ONLY when presenting a valid, single-use user-approved confirmation token (`approval_token`) minted by DraftApprovalCard for that exact (accountId, draftId). Strictly fails closed without a valid token or on token replay.",
  parameters: Schema.Struct({
    draft_id: Schema.String,
    approval_token: Schema.String
  }),
  success: Schema.Struct({
    sent: Schema.Boolean,
    providerMessageId: Schema.String,
    draft: EmailDraftRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const CalendarListEventsTool = Tool.make("calendar_list_events", {
  description:
    "List upcoming or time-bounded calendar events from the user's connected Google Workspace Calendar.",
  parameters: Schema.Struct({
    time_min_iso: Schema.optional(Schema.String),
    time_max_iso: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    events: Schema.Array(CalendarEventSummary),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CalendarCreateEventTool = Tool.make("calendar_create_event", {
  description:
    "Create a calendar event on the user's connected Google Workspace Calendar. Approval-gated: without a valid single-use `approval_token`, returns status='approval_required' and an approvalId without mutating the calendar.",
  parameters: Schema.Struct({
    title: Schema.String,
    start_iso: Schema.String,
    end_iso: Schema.String,
    description: Schema.optional(Schema.String),
    location: Schema.optional(Schema.String),
    attendees: Schema.optional(Schema.Array(Schema.String)),
    approval_token: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    status: Schema.Literals(["approval_required", "created"]),
    executed: Schema.Boolean,
    approvalId: Schema.optional(Schema.String),
    summary: Schema.optional(Schema.String),
    event: Schema.optional(CalendarEventSummary)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const NotesSearchTool = Tool.make("notes_search", {
  description:
    "Search personal workspace notes across the user's connected Notion or Google Drive account.",
  parameters: Schema.Struct({
    query: Schema.String,
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    notes: Schema.Array(WorkspaceNoteSummary),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const NotesReadTool = Tool.make("notes_read", {
  description:
    "Read the full content of a workspace note by note_id from the user's connected Notion or Google Drive account.",
  parameters: Schema.Struct({
    note_id: Schema.String
  }),
  success: Schema.Struct({
    note: WorkspaceNoteDetail
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const NotesAppendTool = Tool.make("notes_append", {
  description:
    "Append content to a connected workspace note. Approval-gated: without a valid single-use `approval_token`, returns status='approval_required' and an approvalId without mutating the note.",
  parameters: Schema.Struct({
    note_id: Schema.String,
    content: Schema.String,
    approval_token: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    status: Schema.Literals(["approval_required", "appended"]),
    executed: Schema.Boolean,
    approvalId: Schema.optional(Schema.String),
    summary: Schema.optional(Schema.String),
    note: Schema.optional(WorkspaceNoteDetail)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const PersonalConnectorsMcpToolkit = Toolkit.make(
  MailListInboxTool,
  MailReadThreadTool,
  MailCreateDraftTool,
  MailSendDraftTool,
  CalendarListEventsTool,
  CalendarCreateEventTool,
  NotesSearchTool,
  NotesReadTool,
  NotesAppendTool
)

export interface PersonalConnectorsToolkitDeps {
  readonly consumerOAuth: ConsumerOAuthServiceApi
}

export const makePersonalConnectorsToolkitHandlers = (deps: PersonalConnectorsToolkitDeps) =>
  PersonalConnectorsMcpToolkit.toLayer({
    mail_list_inbox: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const messages = yield* deps.consumerOAuth
          .listInbox(account.accountId, {
            ...(params.query !== undefined ? { query: params.query } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {}),
            ...(params.unread_only !== undefined ? { unreadOnly: params.unread_only } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          messages: [...messages],
          count: messages.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "mail_list_inbox" })),

    mail_read_thread: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const thread = yield* deps.consumerOAuth
          .readThread(account.accountId, params.thread_id)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { thread }
      }).pipe(withMcpSpan({ method: "tools/call", target: "mail_read_thread" })),

    mail_create_draft: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const draft = yield* deps.consumerOAuth
          .createDraft(account.accountId, {
            to: params.to,
            ...(params.cc !== undefined ? { cc: params.cc } : {}),
            subject: params.subject,
            body: params.body,
            ...(params.in_reply_to_thread_id !== undefined
              ? { inReplyToThreadId: params.in_reply_to_thread_id }
              : {}),
            ...(params.priority !== undefined ? { priority: params.priority } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          draft,
          requiresUserApproval: true
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "mail_create_draft" })),

    mail_send_draft: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const result = yield* deps.consumerOAuth
          .approveAndSendDraft(account.accountId, params.draft_id, params.approval_token)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          sent: result.sent,
          providerMessageId: result.providerMessageId,
          draft: result.draft
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "mail_send_draft" })),

    calendar_list_events: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const events = yield* deps.consumerOAuth
          .listCalendarEvents(account.accountId, {
            ...(params.time_min_iso !== undefined ? { timeMinIso: params.time_min_iso } : {}),
            ...(params.time_max_iso !== undefined ? { timeMaxIso: params.time_max_iso } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          events: [...events],
          count: events.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "calendar_list_events" })),

    calendar_create_event: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const res = yield* deps.consumerOAuth
          .createCalendarEvent(account.accountId, {
            title: params.title,
            startIso: params.start_iso,
            endIso: params.end_iso,
            ...(params.description !== undefined ? { description: params.description } : {}),
            ...(params.location !== undefined ? { location: params.location } : {}),
            ...(params.attendees !== undefined ? { attendees: params.attendees } : {}),
            ...(params.approval_token !== undefined ? { approvalToken: params.approval_token } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (res.status === "approval_required") {
          return {
            status: "approval_required" as const,
            executed: false,
            approvalId: res.approvalId,
            summary: res.summary
          }
        }
        return {
          status: "created" as const,
          executed: true,
          event: res.event
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "calendar_create_event" })),

    notes_search: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const notes = yield* deps.consumerOAuth
          .searchNotes(account.accountId, params.query, {
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          notes: [...notes],
          count: notes.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "notes_search" })),

    notes_read: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const note = yield* deps.consumerOAuth
          .readNote(account.accountId, params.note_id)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { note }
      }).pipe(withMcpSpan({ method: "tools/call", target: "notes_read" })),

    notes_append: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const res = yield* deps.consumerOAuth
          .appendNote(account.accountId, {
            noteId: params.note_id,
            content: params.content,
            ...(params.approval_token !== undefined ? { approvalToken: params.approval_token } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (res.status === "approval_required") {
          return {
            status: "approval_required" as const,
            executed: false,
            approvalId: res.approvalId,
            summary: res.summary
          }
        }
        return {
          status: "appended" as const,
          executed: true,
          note: res.note
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "notes_append" }))
  })

export const makePersonalConnectorsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const consumerOAuthOpt = yield* Effect.serviceOption(ConsumerOAuthService)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const consumerOAuth =
        consumerOAuthOpt._tag === "Some"
          ? consumerOAuthOpt.value
          : ConsumerOAuthService.makeMemory({
              mobilePush: Option.getOrUndefined(mobilePushOpt)
            })
      const handlers = makePersonalConnectorsToolkitHandlers({ consumerOAuth })
      return McpServer.toolkit(PersonalConnectorsMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
