import { Duration, Effect, Layer, Schema } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import { ConversationAccessSchema } from "@openagentsinc/shared/conversation-access.ts"
import {
  MCP_APP_MIME_TYPE,
  MCP_APPS_EXTENSION_ID,
  OpenAgentsStatusAppResource
} from "./ext/Apps.ts"
import { MCP_EVENTS_EXTENSION_ID } from "./ext/Events.ts"
import { formatTurnTaskId, MCP_TASKS_EXTENSION_ID, summarizeTurnEvents } from "./ext/Tasks.ts"
import {
  makeMcpAuthMiddleware,
  McpCurrentAccount,
  type McpAccountContext
} from "./OAuthServer.ts"
import { makeBriefingsControlPlaneRegistrations } from "./BriefingsControlPlane.ts"
import { makeDocsControlPlaneRegistrations } from "./DocsControlPlane.ts"
import { makeInteractionsControlPlaneRegistrations } from "./InteractionsControlPlane.ts"
import { makeProPrimitivesControlPlaneRegistrations } from "./ProPrimitivesControlPlane.ts"
import { makeBrowserControlPlaneRegistrations } from "./BrowserControlPlane.ts"
import { makeCapabilitiesControlPlaneRegistrations } from "./CapabilitiesControlPlane.ts"
import { makePersonalConnectorsControlPlaneRegistrations } from "./PersonalConnectorsControlPlane.ts"
import { makeScopedConnectorsControlPlaneRegistrations } from "./ScopedConnectorsControlPlane.ts"
import { makePreviewControlPlaneRegistrations } from "./PreviewControlPlane.ts"
import { makeProjectsControlPlaneRegistrations } from "./ProjectsControlPlane.ts"
import { makeRuntimesControlPlaneRegistrations } from "./RuntimesControlPlane.ts"
import { makeTracesControlPlaneRegistrations } from "./TracesControlPlane.ts"
import { makeWebControlPlaneRegistrations } from "./WebControlPlane.ts"
import {
  callerToMcpAccount,
  makeActionBusControlPlaneRegistrations
} from "./ActionBusControlPlane.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * Shared Effect v4 (`effect@4.1.7`) MCP `2026-07-28` Control Plane Server:
 *  - Typed `Toolkit` with all 8 OpenAgents Control Plane tools (`outputSchema` + `structuredContent` + annotations)
 *  - Static MCP Resources (`openagents://conversations`, `openagents://hosts`)
 *  - Parameterized Resource Template (`openagents://conversations/{conversationId}`) with completions
 *  - MCP Prompts (`delegate_task`, `debug_desktop_host`)
 *  - SEP-2640 Agent Skill (`skill://openagents/control-plane/SKILL.md`) with SHA-256 manifest
 *  - Per-request `McpCurrentAccount` auth middleware (discharged cleanly for HTTP, stdio, and `McpTest`)
 */

const ConversationItemSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  workspace: Schema.String,
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  lastEventId: Schema.Number,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})

const ToolCallSummarySchema = Schema.Struct({
  tool: Schema.String,
  args: Schema.String,
  failed: Schema.Boolean,
  outputHead: Schema.String
})

const ConversationEventSummarySchema = Schema.Struct({
  eventId: Schema.Number,
  turn: Schema.String,
  kind: Schema.String,
  text: Schema.String,
  toolName: Schema.String,
  toolArgs: Schema.String,
  failed: Schema.Boolean,
  createdAtMs: Schema.Number
})

const DesktopGrantSummarySchema = Schema.Struct({
  id: Schema.String,
  epoch: Schema.Number,
  rights: Schema.Array(Schema.String),
  workspaceRoots: Schema.Array(Schema.String),
  expiresAtMs: Schema.Number
})

const DesktopHostItemSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hostname: Schema.String,
  platform: Schema.String,
  arch: Schema.String,
  epoch: Schema.Number,
  online: Schema.Boolean,
  workspaceRoots: Schema.Array(Schema.String),
  activeGrants: Schema.Array(DesktopGrantSummarySchema)
})

const ListConversationsTool = Tool.make("list_conversations", {
  description:
    "List conversations on OpenAgents (https://openagents.com) for the authenticated account or an authorized Team/Project.",
  parameters: Schema.Struct({
    limit: Schema.optional(Schema.Number),
    archived: Schema.optional(Schema.Boolean),
    team_id: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    conversations: Schema.Array(ConversationItemSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CreateConversationTool = Tool.make("create_conversation", {
  description:
    "Create a new OpenAgents Cloud or Team conversation with optional team_id, project_id, and private/people/team visibility.",
  parameters: Schema.Struct({
    title: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String),
    project_id: Schema.optional(Schema.String),
    access: Schema.optional(ConversationAccessSchema),
    member_account_ids: Schema.optional(Schema.Array(Schema.String))
  }),
  success: Schema.Struct({
    conversation: ConversationItemSchema,
    url: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const SendMessageTool = Tool.make("send_message", {
  description:
    "Send a prompt/message to an OpenAgents Cloud conversation (creates a new conversation if conversation_id is omitted). Returns a durable taskId compatible with tasks/get, tasks/update, and tasks/cancel, or waits when wait=true.",
  parameters: Schema.Struct({
    conversation_id: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    message: Schema.String,
    model: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.Literals(["auto", "plan", "full"])),
    environment_id: Schema.optional(Schema.String),
    wait: Schema.optional(Schema.Boolean),
    timeout_seconds: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    conversationId: Schema.String,
    turnId: Schema.String,
    taskId: Schema.String,
    url: Schema.String,
    status: Schema.Literals(["running", "completed", "failed", "still_running"]),
    assistantText: Schema.optional(Schema.String),
    toolCalls: Schema.optional(Schema.Array(ToolCallSummarySchema)),
    eventCount: Schema.optional(Schema.Number)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const GetConversationTool = Tool.make("get_conversation", {
  description:
    "Fetch a conversation's metadata, active turn status, and recent persisted events/messages.",
  parameters: Schema.Struct({
    conversation_id: Schema.String,
    after_event_id: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    conversation: ConversationItemSchema,
    url: Schema.String,
    summary: Schema.Struct({
      assistantText: Schema.String,
      toolCalls: Schema.Array(ToolCallSummarySchema),
      eventCount: Schema.Number
    }),
    events: Schema.Array(ConversationEventSummarySchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const SteerOrStopTool = Tool.make("steer_or_stop", {
  description:
    "Steer a currently running OpenAgents session with follow-up guidance, or stop/cancel it.",
  parameters: Schema.Struct({
    conversation_id: Schema.String,
    action: Schema.Literals(["steer", "stop"]),
    message: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    conversationId: Schema.String,
    action: Schema.Literals(["steer", "stop"]),
    status: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const ListDesktopHostsTool = Tool.make("list_desktop_hosts", {
  description:
    "List connected personal computers (Mac, Linux/NixOS desktops, GPU workstations), online status, active NIP-HOST grants, and admitted NIP-WS workspace roots.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    hosts: Schema.Array(DesktopHostItemSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const DesktopExecTool = Tool.make("desktop_exec", {
  description:
    "Delegate a scoped shell command directly to a connected desktop host inside an admitted NIP-WS workspace root.",
  parameters: Schema.Struct({
    host: Schema.optional(Schema.String),
    command: Schema.String,
    cwd: Schema.optional(Schema.String),
    timeout_ms: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    status: Schema.Literals(["completed", "failed", "refused", "timeout"]),
    requestId: Schema.String,
    hostId: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    stdout: Schema.String,
    stderr: Schema.String,
    truncated: Schema.Boolean,
    durationMs: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const RevokeDesktopHostTool = Tool.make("revoke_desktop_host", {
  description:
    "Immediately revoke active NIP-HOST grants on a connected desktop host and bump its revocation epoch.",
  parameters: Schema.Struct({
    host_id: Schema.String,
    reason: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    hostId: Schema.String,
    epoch: Schema.Number,
    revokedCount: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const OpenAgentsMcpToolkit = Toolkit.make(
  ListConversationsTool,
  CreateConversationTool,
  SendMessageTool,
  GetConversationTool,
  SteerOrStopTool,
  ListDesktopHostsTool,
  DesktopExecTool,
  RevokeDesktopHostTool
)

export const OPENAGENTS_CONTROL_PLANE_SKILL_URI =
  "skill://openagents/control-plane/SKILL.md" as const

export const OPENAGENTS_CONTROL_PLANE_SKILL_FILES = {
  "SKILL.md": `---
name: control-plane
description: Control OpenAgents Cloud conversations, Projects v2 workspaces, hash-chained memory ledger, durable tasks, and connected desktop hosts over MCP 2026-07-28.
---

# OpenAgents Control Plane

Use this skill when delegating engineering work to OpenAgents Cloud agents, orchestrating Projects v2 workspaces, or inspecting connected Mac/Linux desktops.

## Recommended Workflow
1. Read \`openagents://conversations\` or call \`list_conversations\` to locate existing chats; read \`openagents://projects\` or call \`list_projects\` to locate Projects v2 workspaces.
2. For single-thread tasks, call \`send_message\` to launch a durable cloud turn (\`conversationId\` + \`taskId\`), then poll \`tasks/get\` / \`get_conversation\`, steer with \`tasks/update\` / \`steer_or_stop\`, or cancel with \`tasks/cancel\`.
3. For multi-thread engineering work, inspect \`get_project_workspace\` (or \`openagents://projects/{projectId}/workspace\`), dispatch goals through \`project_coordinator_message\` / \`project_launch_plan\`, answer blocked threads via \`answer_project_thread\`, and sync/merge PRs via \`sync_project_prs\` / \`merge_project_pr\`.
4. Persist project knowledge in \`update_project_memory\` (Markdown) or the verifiable hash-chained Memory Ledger (\`list_memory_facts\`, \`upsert_memory_fact\`, \`delete_memory_fact\`, \`verify_memory_ledger\`), manage Library artifacts and Routines, or invoke mounted third-party MCP tools via \`list_project_connector_tools\` / \`call_project_connector_tool\`.
5. Read \`openagents://hosts\` or call \`list_desktop_hosts\` before invoking \`desktop_exec\` inside an admitted workspace root.
6. For conversational agent runtime setup (Grok Build, Hermes, OpenClaw, Muse Code, Devin, OpenCode, or remote ACP/A2A agents) and Day-0 OpenAI-compatible model endpoints (OpenRouter, xAI, Fireworks, Together, Ollama, custom HTTPS), use \`openagents.runtimes.*\` (\`runtimes_search_registry\`, \`runtimes_registry_whats_new\`, \`runtimes_list\`, \`runtimes_probe_host\`, \`runtimes_register\`, \`runtimes_install\`, \`runtimes_attach_model_endpoint\`, \`runtimes_authenticate\`, \`runtimes_health_check\`, \`runtimes_disconnect\`, \`runtimes_import_sessions\`). Always confirm installs/registrations (\`confirmed: true\`) and NEVER accept raw secrets in chat — always use \`runtimes_authenticate\` or the returned \`SecretRequestCard\`.
7. For authenticated external browser sessions (Human-Supremacy vault), use \`openagents.browser.*\` (\`browser_open_signin\`, \`browser_sessions_list\`, \`browser_revoke_session\`, \`browser_navigate\`, \`browser_act\`). Users log in via Take Control (zero password capture), and state-changing actions pause for explicit ApprovalCard confirmation.
8. For 1-click consumer OAuth personal connectors (Google Workspace Gmail/Calendar, Slack, Notion), use \`openagents.mail.*\`, \`openagents.calendar.*\`, and \`openagents.notes.*\`. Agents may read, triage, and create pending drafts autonomously, but NEVER send emails or mutate external calendars/notes without an explicit single-use user confirmation token from \`DraftApprovalCard\`.
9. For signal-over-slop daily briefings & reader subscriptions, use \`openagents.briefings.*\` (\`briefings_subscribe\`, \`briefings_list_sources\`, \`briefings_mute\`, \`briefings_run_now\`, \`briefings_mark_read\`). Feeds are strictly validated against SSRF, scored against watched & muted topics, and deduplicated via the provenance-backed Memory Ledger.

See \`references/workflows.md\` for full task lifecycle, Projects v2 orchestration, and security details.
`,
  "references/workflows.md": `# OpenAgents MCP 2026-07-28 Workflows

## Progressive Gateway & Code-Mode (\`POST /mcp/gateway\` / \`oa-mcp\`)
- Use \`search({ query, namespace })\` to find exact dotted tool paths (e.g. \`openagents.projects.list\`, \`openagents.memory.upsert_fact\`, \`sentry.search_issues\`).
- Use \`describe({ paths })\` to load full TypeScript signatures and JSON schemas on demand.
- Use \`call({ calls })\` for 1 or an array of independent tool calls, or \`execute({ code })\` to chain/filter across multiple tools in one turn via \`tools.<namespace>.<tool>(input)\`.

## Projects v2 Orchestration
- **Projects & Workspace**: \`list_projects\`, \`create_project\`, \`update_project\`, \`delete_project\`, \`get_project_workspace\`, plus resources \`openagents://projects\` and \`openagents://projects/{projectId}/{workspace,memory,prs,library,routines}\`.
- **Coordinator & Threads**: Send goals to \`project_coordinator_message\`. If \`planBeforeStart\` is enabled, inspect \`proposedPlan.tasks\` and approve via \`project_launch_plan\`. Unblock waiting threads with \`answer_project_thread\` or adjust triage state with \`update_project_thread\`.
- **Pull Requests & CI**: Inspect via \`list_project_prs\`, refresh GitHub CI/review state via \`sync_project_prs\`, and merge via \`merge_project_pr\`.
- **Library & Routines**: Manage artifacts/comments (\`list_project_library\`, \`add_project_library_item\`, \`comment_project_library_item\`, \`delete_project_library_item\`) and scheduled routines (\`list_project_routines\`, \`create_project_routine\`, \`update_project_routine\`, \`run_project_routine\`, \`delete_project_routine\`).
- **Memory & Hash-Chained Ledger (#14172)**: Read/update project \`memoryDoc\` (\`get_project_memory\`, \`update_project_memory\`) and manage verifiable facts (\`list_memory_facts\`, \`upsert_memory_fact\`, \`delete_memory_fact\`, \`verify_memory_ledger\`). Secret-like values are rejected fail-closed.
- **Project MCP Connectors**: Inspect mounted connectors (\`list_project_connectors\`), discover deferred tools (\`list_project_connector_tools\`), and call them safely through the encrypted Gateway (\`call_project_connector_tool\`).
- **Team Docs (#14466)**: Collaboratively read, create, and edit living team documents without locking human co-editors (\`docs_list\` / \`openagents.docs.list\`, \`docs_get\` / \`openagents.docs.get\`, \`docs_create\` / \`openagents.docs.create\`, \`docs_edit\` / \`openagents.docs.edit\`, \`docs_update\` / \`openagents.docs.update\`). Always read with \`docs_get\` before \`docs_edit\`.

## Durable Tasks (SEP-2663)
- Every \`send_message\` call returns a \`taskId\` (\`turn:<conversationId>:<turnId>\`).
- \`tasks/get\`: inspect current status (\`working\`, \`input_required\`, \`completed\`, \`failed\`, \`cancelled\`).
- \`tasks/update\`: steer an active run (\`action: "steer"\`) or answer an approval (\`action: "approve" | "deny"\`).
- \`tasks/cancel\`: immediately stop a turn and mark \`stop_requested\` so sandboxes never auto-resume it.

## Desktop Hosts (NIP-HOST / NIP-WS)
- \`desktop_exec\` requires scope \`mcp:desktop\` and an active, non-revoked NIP-HOST grant whose admitted workspace roots contain \`cwd\`.
- \`revoke_desktop_host\` immediately bumps the host revocation epoch and invalidates active grants.
`
}

export const OpenAgentsControlPlaneSkill = McpServer.skill({
  uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI,
  files: OPENAGENTS_CONTROL_PLANE_SKILL_FILES
})

export const OPENAGENTS_MCP_SERVER_META = {
  name: "openagents-mcp",
  version: "2.0.0",
  description: "OpenAgents Cloud Control Plane, Projects v2 & Connected Desktop MCP Server (2026-07-28)",
  websiteUrl: "https://openagents.com",
  instructions:
    "Manage OpenAgents Cloud conversations, Projects v2 workspaces (coordinator, threads, PRs, library, routines, hash-chained memory ledger, project MCP connectors), durable tasks, and connected desktop hosts.",
  extensions: {
    [MCP_TASKS_EXTENSION_ID]: {
      list: false,
      update: true,
      cancel: true
    },
    [MCP_EVENTS_EXTENSION_ID]: {
      list: true,
      subscribe: true,
      webhooks: true
    },
    [MCP_APPS_EXTENSION_ID]: {
      mimeTypes: [MCP_APP_MIME_TYPE]
    }
  },
  cacheHints: {
    discover: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    tools: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    resources: { ttl: "10 seconds" as const, cacheScope: "private" as const },
    resourceTemplates: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    prompts: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    skills: { ttl: "5 minutes" as const, cacheScope: "private" as const }
  }
} as const

const toConversationItem = (c: {
  readonly id: string
  readonly title: string
  readonly pinned: boolean
  readonly archived: boolean
  readonly workspace: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly access?: typeof ConversationAccessSchema.Type | undefined
  readonly lastEventId: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
}) => ({
  id: c.id,
  title: c.title,
  pinned: c.pinned,
  archived: c.archived,
  workspace: c.workspace,
  ...(c.teamId !== undefined ? { teamId: c.teamId } : {}),
  ...(c.projectId !== undefined ? { projectId: c.projectId } : {}),
  ...(c.access !== undefined ? { access: c.access } : {}),
  lastEventId: c.lastEventId,
  createdAtMs: c.createdAtMs,
  updatedAtMs: c.updatedAtMs
})

export interface ControlPlaneRegistrationsOptions {
  readonly fallbackAccount?: McpAccountContext | undefined
  readonly fallbackOrigin?: string | undefined
}

/**
 * Builds reusable Effect handler Layer for `OpenAgentsMcpToolkit` (8 core tools)
 * shared by both flat `POST /mcp` and progressive `POST /mcp/gateway`.
 */
export const makeOpenAgentsToolkitHandlers = (deps: {
  readonly hub: SessionHub["Service"]
  readonly store: SessionEventStore["Service"]
  readonly desktopHub: DesktopHostHub["Service"]
}) => {
  const { hub, store, desktopHub } = deps
  return OpenAgentsMcpToolkit.toLayer({
    list_conversations: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 25)))
        const effProjectId = params.project_id?.trim() || account.defaultProjectId || undefined
        const effTeamId =
          params.team_id?.trim() ||
          (effProjectId ? undefined : account.defaultTeamId) ||
          undefined
        const list = yield* store
          .listConversations(account.accountId, {
            includeArchived: params.archived === true,
            limit,
            ...(effTeamId !== undefined ? { teamId: effTeamId } : {}),
            ...(effProjectId !== undefined ? { projectId: effProjectId } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
        return { conversations: list.map(toConversationItem) }
      }).pipe(withMcpSpan({ method: "tools/call", target: "list_conversations" })),

    create_conversation: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const effProjectId = params.project_id?.trim() || account.defaultProjectId || undefined
        const effTeamId =
          params.team_id?.trim() ||
          (effProjectId ? undefined : account.defaultTeamId) ||
          undefined
        const effAccess = params.access ?? account.defaultAccess
        const conv = yield* store
          .createConversation(account.accountId, {
            ...(params.title !== undefined ? { title: params.title } : {}),
            ...(effTeamId !== undefined ? { teamId: effTeamId } : {}),
            ...(effProjectId !== undefined ? { projectId: effProjectId } : {}),
            ...(effAccess !== undefined ? { access: effAccess } : {}),
            ...(params.member_account_ids !== undefined
              ? { memberAccountIds: params.member_account_ids }
              : {}),
            sourceDevice: "openagents-mcp"
          })
          .pipe(Effect.mapError((e) => e.message))
        return {
          conversation: toConversationItem(conv),
          url: `${account.origin}/chat/${conv.id}`
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "create_conversation" })),

    send_message: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const message = params.message.trim()
        if (message.length === 0) {
          return yield* Effect.fail("message is required")
        }

        let conversationId = (params.conversation_id ?? "").trim()
        if (conversationId.length === 0) {
          const created = yield* store
            .createConversation(account.accountId, {
              ...(params.title !== undefined ? { title: params.title } : {}),
              sourceDevice: "openagents-mcp"
            })
            .pipe(Effect.mapError((e) => e.message))
          conversationId = created.id
        }

        const existingEvents = yield* store
          .listEvents(account.accountId, conversationId, 0, 500)
          .pipe(Effect.orElseSucceed(() => []))
        const baselineEventId = existingEvents.reduce(
          (max, ev) => (ev.eventId > max ? ev.eventId : max),
          0
        )

        const ctx = { accountId: account.accountId, accountKind: account.kind }
        yield* hub
          .startTurn(
            conversationId,
            {
              task: message,
              model:
                params.model && params.model.trim().length > 0
                  ? params.model.trim()
                  : "google/gemini-4-neon",
              mode: params.mode ?? "auto",
              ...(params.environment_id !== undefined
                ? { environmentId: params.environment_id }
                : {})
            },
            ctx
          )
          .pipe(Effect.mapError((e) => e.message))

        const latestTurn = yield* store
          .getLatestTurn(account.accountId, conversationId)
          .pipe(Effect.orElseSucceed(() => null))
        const turnId = latestTurn?.id ?? makeTurnId()
        const taskId = formatTurnTaskId(conversationId, turnId)
        const url = `${account.origin}/chat/${conversationId}`

        if (params.wait !== true) {
          return {
            ok: true,
            conversationId,
            turnId,
            taskId,
            url,
            status: "running" as const
          }
        }

        const maxSec = Math.max(1, Math.min(600, Math.floor(params.timeout_seconds ?? 180)))
        const deadline = Date.now() + maxSec * 1000
        while (Date.now() < deadline) {
          const evs = yield* store
            .listEvents(account.accountId, conversationId, baselineEventId, 500)
            .pipe(Effect.orElseSucceed(() => []))
          const completed = evs.some((e) => e.kind === "completed")
          const failed = evs.some((e) => e.kind === "failed" || e.kind === "cancelled")
          if (completed || failed) {
            const summary = summarizeTurnEvents(evs)
            return {
              ok: !failed,
              conversationId,
              turnId,
              taskId,
              url,
              status: failed ? ("failed" as const) : ("completed" as const),
              assistantText: summary.assistantText,
              toolCalls: [...summary.toolCalls],
              eventCount: summary.eventCount
            }
          }
          yield* Effect.sleep(Duration.millis(250))
        }

        const partialEvs = yield* store
          .listEvents(account.accountId, conversationId, baselineEventId, 500)
          .pipe(Effect.orElseSucceed(() => []))
        const partial = summarizeTurnEvents(partialEvs)
        return {
          ok: true,
          conversationId,
          turnId,
          taskId,
          url,
          status: "still_running" as const,
          assistantText: partial.assistantText,
          toolCalls: [...partial.toolCalls],
          eventCount: partial.eventCount
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "send_message" })),

    get_conversation: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const cid = params.conversation_id.trim()
        if (cid.length === 0) {
          return yield* Effect.fail("conversation_id is required")
        }
        const conv = yield* store
          .getConversation(account.accountId, cid)
          .pipe(Effect.mapError((e) => e.message))
        if (!conv) {
          return yield* Effect.fail(`Conversation '${cid}' not found`)
        }
        const after = Math.max(0, Math.floor(params.after_event_id ?? 0))
        const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 100)))
        const events = yield* store
          .listEvents(account.accountId, cid, after, limit)
          .pipe(Effect.mapError((e) => e.message))
        const summary = summarizeTurnEvents(events)
        return {
          conversation: toConversationItem(conv),
          url: `${account.origin}/chat/${cid}`,
          summary: {
            assistantText: summary.assistantText,
            toolCalls: [...summary.toolCalls],
            eventCount: summary.eventCount
          },
          events: events.map((ev) => ({
            eventId: ev.eventId,
            turn: ev.turn,
            kind: ev.kind,
            text: ev.text,
            toolName: ev.toolName,
            toolArgs: ev.toolArgs,
            failed: ev.failed,
            createdAtMs: ev.createdAtMs
          }))
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "get_conversation" })),

    steer_or_stop: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const cid = params.conversation_id.trim()
        if (cid.length === 0) {
          return yield* Effect.fail("conversation_id is required")
        }
        const ctx = { accountId: account.accountId, accountKind: account.kind }
        if (params.action === "steer") {
          const text = (params.message ?? "").trim()
          if (text.length === 0) {
            return yield* Effect.fail("message is required when action='steer'")
          }
          const snap = yield* hub
            .steer(cid, { steer: text }, ctx)
            .pipe(Effect.mapError((e) => e.message))
          return { ok: true, conversationId: cid, action: "steer" as const, status: snap.status }
        }
        const snap = yield* hub
          .stop(cid, {}, ctx)
          .pipe(Effect.mapError((e) => e.message))
        return { ok: true, conversationId: cid, action: "stop" as const, status: snap.status }
      }).pipe(withMcpSpan({ method: "tools/call", target: "steer_or_stop" })),

    list_desktop_hosts: () =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const result = yield* desktopHub
          .listHosts(account.accountId)
          .pipe(Effect.mapError((e) => e.message))
        return {
          hosts: result.hosts.map((h) => ({
            id: h.id,
            label: h.label,
            hostname: h.hostname,
            platform: h.platform,
            arch: h.arch,
            epoch: h.epoch,
            online: h.online,
            workspaceRoots: [...h.workspaceRoots],
            activeGrants: h.activeGrants.map((g) => ({
              id: g.id,
              epoch: g.epoch,
              rights: [...g.rights],
              workspaceRoots: [...g.workspaceRoots],
              expiresAtMs: g.expiresAtMs
            }))
          }))
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "list_desktop_hosts" })),

    desktop_exec: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const command = params.command.trim()
        if (command.length === 0) {
          return yield* Effect.fail("command is required")
        }
        const res = yield* desktopHub
          .execCommand(account.accountId, {
            command,
            ...(params.host !== undefined ? { hostId: params.host } : {}),
            ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
            ...(params.timeout_ms !== undefined ? { timeoutMs: params.timeout_ms } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          ok: res.status === "completed" && (res.exitCode === 0 || res.exitCode === null),
          status: res.status,
          requestId: res.requestId,
          hostId: res.hostId,
          exitCode: res.exitCode ?? null,
          stdout: res.stdout,
          stderr: res.stderr,
          truncated: res.truncated,
          durationMs: res.durationMs
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "desktop_exec" })),

    revoke_desktop_host: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const hostId = params.host_id.trim()
        if (hostId.length === 0) {
          return yield* Effect.fail("host_id is required")
        }
        const res = yield* desktopHub
          .revokeHost(account.accountId, hostId, {
            reason: params.reason ?? "Revoked via OpenAgents MCP"
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return res
      }).pipe(withMcpSpan({ method: "tools/call", target: "revoke_desktop_host" }))
  })
}

/**
 * Builds the complete Effect `McpServer` registration layer for OpenAgents:
 * Toolkit (45 tools) + Resources + Resource Templates + Prompts + SEP-2640 Skill,
 * with `McpCurrentAccount` discharged via `McpAuthMiddleware`.
 */
export const makeControlPlaneRegistrations = (
  options?: ControlPlaneRegistrationsOptions
) =>
  Layer.unwrap(
    Effect.gen(function*() {
      const auth = yield* Auth
      const hub = yield* SessionHub
      const store = yield* SessionEventStore
      const desktopHub = yield* DesktopHostHub
      const actionInvokeOpt = yield* Effect.serviceOption(ActionInvokeService)
      const resolveCollaboratorToken =
        actionInvokeOpt._tag === "Some"
          ? (raw: string, origin: string) =>
              actionInvokeOpt.value
                .resolveBearerCaller(raw, origin)
                .pipe(Effect.map((c) => (c ? callerToMcpAccount(c) : null)))
          : undefined

      const authMiddleware = makeMcpAuthMiddleware(auth, {
        ...options,
        resolveCollaboratorToken
      })

      const toolkitHandlers = makeOpenAgentsToolkitHandlers({ hub, store, desktopHub })

      const ConversationsListResource = McpServer.resource({
        uri: "openagents://conversations",
        name: "conversations",
        description: "Recent OpenAgents Cloud conversations for the authenticated account.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          const account = yield* McpCurrentAccount
          const conversations = yield* store
            .listConversations(account.accountId, { includeArchived: false, limit: 50 })
            .pipe(Effect.orElseSucceed(() => []))
          return JSON.stringify({ conversations: conversations.map(toConversationItem) }, null, 2)
        })
      })

      const DesktopHostsResource = McpServer.resource({
        uri: "openagents://hosts",
        name: "desktop_hosts",
        description: "Connected desktop hosts, online status, active grants, and admitted workspace roots.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          const account = yield* McpCurrentAccount
          const res = yield* desktopHub
            .listHosts(account.accountId)
            .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
          return JSON.stringify({ hosts: res.hosts }, null, 2)
        })
      })

      const ConversationDetailResource =
        McpServer.resource`openagents://conversations/${McpSchema.param("conversationId", Schema.String)}`({
          name: "conversation_detail",
          description: "Read a specific OpenAgents conversation metadata and recent event log.",
          mimeType: "application/json",
          completion: {
            conversationId: (input) =>
              Effect.gen(function*() {
                const account = yield* McpCurrentAccount
                const convs = yield* store
                  .listConversations(account.accountId, { includeArchived: false, limit: 25 })
                  .pipe(Effect.orElseSucceed(() => []))
                const prefix = input.trim().toLowerCase()
                return convs
                  .map((c) => c.id)
                  .filter((id) => prefix.length === 0 || id.toLowerCase().startsWith(prefix))
              })
          },
          content: (_uri, conversationId) =>
            Effect.gen(function*() {
              const account = yield* McpCurrentAccount
              const conv = yield* store
                .getConversation(account.accountId, conversationId)
                .pipe(Effect.orElseSucceed(() => null))
              if (!conv) {
                return JSON.stringify({ error: `Conversation '${conversationId}' not found` })
              }
              const events = yield* store
                .listEvents(account.accountId, conversationId, 0, 200)
                .pipe(Effect.orElseSucceed(() => []))
              return JSON.stringify(
                {
                  conversation: toConversationItem(conv),
                  url: `${account.origin}/chat/${conversationId}`,
                  summary: summarizeTurnEvents(events),
                  events
                },
                null,
                2
              )
            })
        })

      const DelegateTaskPrompt = McpServer.prompt({
        name: "delegate_task",
        title: "Delegate Engineering Task",
        description:
          "Compose a structured prompt to delegate an engineering task to an OpenAgents Cloud or desktop worker.",
        parameters: {
          goal: Schema.String,
          repo: Schema.optional(Schema.String),
          host: Schema.optional(Schema.String)
        },
        content: (params) =>
          Effect.succeed(
            [
              `Delegate the following engineering goal via OpenAgents MCP:`,
              `Goal: ${params.goal}`,
              ...(params.repo ? [`Repository: ${params.repo}`] : []),
              ...(params.host ? [`Preferred desktop host: ${params.host}`] : []),
              `Steps: create or reuse a conversation with send_message, poll tasks/get until complete, and report verified changes.`
            ].join("\n")
          )
      })

      const DebugDesktopHostPrompt = McpServer.prompt({
        name: "debug_desktop_host",
        title: "Debug Connected Desktop Host",
        description:
          "Diagnose an issue on a connected Mac/Linux desktop host using scoped NIP-WS commands.",
        parameters: {
          host: Schema.String,
          symptom: Schema.optional(Schema.String)
        },
        content: (params) =>
          Effect.succeed(
            [
              `Inspect connected desktop host '${params.host}' via OpenAgents MCP.`,
              ...(params.symptom ? [`Reported symptom: ${params.symptom}`] : []),
              `1. Call list_desktop_hosts to verify online status, active NIP-HOST grants, and admitted workspace roots.`,
              `2. Run read-only diagnostic commands via desktop_exec strictly inside an admitted workspace root.`,
              `3. Summarize findings and propose a fix before modifying files.`
            ].join("\n")
          )
      })

      return Layer.mergeAll(
        McpServer.toolkit(OpenAgentsMcpToolkit).pipe(Layer.provide(toolkitHandlers)),
        makeProjectsControlPlaneRegistrations(),
        makeTracesControlPlaneRegistrations(),
        makePreviewControlPlaneRegistrations(),
        makeRuntimesControlPlaneRegistrations(),
        makeCapabilitiesControlPlaneRegistrations(),
        makeBrowserControlPlaneRegistrations(),
        makeWebControlPlaneRegistrations(),
        makePersonalConnectorsControlPlaneRegistrations(),
        makeScopedConnectorsControlPlaneRegistrations(),
        makeBriefingsControlPlaneRegistrations(),
        makeDocsControlPlaneRegistrations(),
        makeInteractionsControlPlaneRegistrations(),
        makeProPrimitivesControlPlaneRegistrations(),
        makeActionBusControlPlaneRegistrations(),
        ConversationsListResource,
        DesktopHostsResource,
        ConversationDetailResource,
        DelegateTaskPrompt,
        DebugDesktopHostPrompt,
        OpenAgentsControlPlaneSkill,
        OpenAgentsStatusAppResource
      ).pipe(Layer.provide(authMiddleware.layer))
    })
  )
