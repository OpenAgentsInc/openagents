// Firm reason: 1 (Effect v4 MCP 2026-07-28 control-plane toolkit for OpenAgents Protocol v1 Interactions & Attention Inbox).
import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  AttentionInboxResponse,
  CreateInteractionResponse,
  InteractionChoice,
  InteractionDeliveryChannel,
  InteractionKind,
  InteractionResumeMode,
  InteractionState,
  InteractionTargetKind,
  ProjectInteractionsListResponse,
  ResolveInteractionResponse
} from "@openagentsinc/shared/interactions.ts"
import {
  InteractionService,
  makeInteractionServiceImpl,
  type InteractionServiceApi
} from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { INTERACTIONS_MCP_WRITE_TOOLS, McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { INTERACTIONS_MCP_WRITE_TOOLS }

export const INTERACTIONS_MCP_TOOL_NAMES = [
  "list_project_interactions",
  "create_project_interaction",
  "resolve_project_interaction",
  "list_attention_inbox"
] as const

const ListProjectInteractionsTool = Tool.make("list_project_interactions", {
  description:
    "List project-scoped human-in-the-loop Interactions ([ASK] email/Slack digests, open decisions, and reply-ready responses).",
  parameters: Schema.Struct({
    project_id: Schema.String,
    state: Schema.optional(InteractionState),
    limit: Schema.optional(Schema.Number)
  }),
  success: ProjectInteractionsListResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CreateProjectInteractionTool = Tool.make("create_project_interaction", {
  description:
    "Create a durable Interaction ([ASK]) for a project session/thread and optionally dispatch a mobile-first [ASK] HTML email or Slack Block Kit digest with HMAC reply correlation.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    target_kind: Schema.optional(InteractionTargetKind),
    target_id: Schema.optional(Schema.String),
    kind: Schema.optional(InteractionKind),
    title: Schema.optional(Schema.String),
    prompt: Schema.optional(Schema.String),
    supporting_context: Schema.optional(Schema.String),
    choices: Schema.optional(Schema.Array(InteractionChoice)),
    resume_mode: Schema.optional(InteractionResumeMode),
    channel: Schema.optional(InteractionDeliveryChannel),
    recipient_ref: Schema.optional(Schema.String),
    subject: Schema.optional(Schema.String),
    session_tainted: Schema.optional(Schema.Boolean),
    confirm_tainted_send: Schema.optional(Schema.Boolean)
  }),
  success: CreateInteractionResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ResolveProjectInteractionTool = Tool.make("resolve_project_interaction", {
  description:
    "Resolve an open or reply-ready project Interaction, lock the decision as a session constraint, and optionally resume the waiting session.",
  parameters: Schema.Struct({
    project_id: Schema.String,
    interaction_id: Schema.String,
    choice_id: Schema.optional(Schema.String),
    freeform_text: Schema.optional(Schema.String),
    respondent_label: Schema.optional(Schema.String),
    inject_into_session: Schema.optional(Schema.Boolean)
  }),
  success: ResolveInteractionResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ListAttentionInboxTool = Tool.make("list_attention_inbox", {
  description:
    "List cross-project open and reply-ready Interactions requiring the authenticated user's attention.",
  parameters: Schema.Struct({
    state: Schema.optional(InteractionState),
    limit: Schema.optional(Schema.Number)
  }),
  success: AttentionInboxResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const InteractionsMcpToolkit = Toolkit.make(
  ListProjectInteractionsTool,
  CreateProjectInteractionTool,
  ResolveProjectInteractionTool,
  ListAttentionInboxTool
)

export const makeInteractionsToolkitHandlers = (deps: {
  readonly interactions: InteractionServiceApi
}) =>
  InteractionsMcpToolkit.toLayer({
    list_project_interactions: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.interactions
          .listProjectInteractions(account.accountId, params.project_id, {
            ...(params.state !== undefined ? { state: params.state } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "list_project_interactions" })),

    create_project_interaction: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.interactions
          .createInteraction(
            account.accountId,
            params.project_id,
            {
              ...(params.target_kind !== undefined ? { targetKind: params.target_kind } : {}),
              ...(params.target_id !== undefined ? { targetId: params.target_id } : {}),
              ...(params.kind !== undefined ? { kind: params.kind } : {}),
              ...(params.title !== undefined ? { title: params.title } : {}),
              ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
              ...(params.supporting_context !== undefined
                ? { supportingContext: params.supporting_context }
                : {}),
              ...(params.choices !== undefined ? { choices: [...params.choices] } : {}),
              ...(params.resume_mode !== undefined ? { resumeMode: params.resume_mode } : {}),
              ...(params.channel !== undefined ? { channel: params.channel } : {}),
              ...(params.recipient_ref !== undefined
                ? { recipientRef: params.recipient_ref }
                : {}),
              ...(params.subject !== undefined ? { subject: params.subject } : {}),
              ...(params.session_tainted !== undefined
                ? { sessionTainted: params.session_tainted }
                : {}),
              ...(params.confirm_tainted_send !== undefined
                ? { confirmTaintedSend: params.confirm_tainted_send }
                : {})
            },
            {
              origin: account.origin,
              senderLabel: account.label,
              ...(account.email ? { senderEmail: account.email } : {})
            }
          )
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "create_project_interaction" })),

    resolve_project_interaction: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.interactions
          .resolveInteraction(
            account.accountId,
            params.project_id,
            params.interaction_id,
            {
              ...(params.choice_id !== undefined ? { choiceId: params.choice_id } : {}),
              ...(params.freeform_text !== undefined
                ? { freeformText: params.freeform_text }
                : {}),
              ...(params.respondent_label !== undefined
                ? { respondentLabel: params.respondent_label }
                : {}),
              ...(params.inject_into_session !== undefined
                ? { injectIntoSession: params.inject_into_session }
                : {})
            },
            {
              accountId: account.accountId,
              accountKind: account.kind,
              label: account.label,
              ...(account.email ? { email: account.email } : {})
            }
          )
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "resolve_project_interaction" })),

    list_attention_inbox: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.interactions
          .listAttentionInbox(account.accountId, {
            ...(params.state !== undefined ? { state: params.state } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError((e) => e.message))
      }).pipe(withMcpSpan({ method: "tools/call", target: "list_attention_inbox" }))
  })

export const makeInteractionsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const serviceOpt = yield* Effect.serviceOption(InteractionService)
      if (serviceOpt._tag === "Some") {
        const handlers = makeInteractionsToolkitHandlers({ interactions: serviceOpt.value })
        return McpServer.toolkit(InteractionsMcpToolkit).pipe(Layer.provide(handlers))
      }
      const wsOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const storeOpt = yield* Effect.serviceOption(SessionEventStore)
      const hubOpt = yield* Effect.serviceOption(SessionHub)
      const workspaceStore =
        wsOpt._tag === "Some"
          ? wsOpt.value
          : yield* Effect.provide(
              ProjectWorkspaceStore,
              ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(TeamProjectStore.layerMemory))
            )
      const eventStore =
        storeOpt._tag === "Some"
          ? storeOpt.value
          : yield* Effect.provide(SessionEventStore, SessionEventStore.layerMemory)
      if (hubOpt._tag === "Some") {
        const fallback = makeInteractionServiceImpl({
          workspaceStore,
          eventStore,
          hub: hubOpt.value
        })
        const handlers = makeInteractionsToolkitHandlers({ interactions: fallback })
        return McpServer.toolkit(InteractionsMcpToolkit).pipe(Layer.provide(handlers))
      }
      return Layer.empty
    })
  )
