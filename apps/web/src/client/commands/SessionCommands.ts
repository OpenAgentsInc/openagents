import { Command, Component, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { ProposedPlanTask } from "@openagentsinc/shared/coordinator-planning.ts"
import { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import { encodeCommandError, extractMessageFromRawBody } from "@openagentsinc/shared/error-format.ts"
import { ProjectMcpAuthMode } from "@openagentsinc/shared/project-connectors.ts"
import { ProviderHarnessSchema, type ProviderHarness } from "@openagentsinc/shared/provider-adapter.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  CoordinatorMessageResponse,
  EffortLevel,
  LibraryItemKind,
  ProjectDefaultExecutionTarget,
  ProjectHarnessSetting,
  ProjectRecord,
  ProjectThreadSummary,
  ProjectVisibility,
  PullRequestStatus,
  TeamPlan,
  TeamRole,
  TeamStatus,
  TeamSummary,
  TeamVisibility,
  ThreadExecutionTarget,
  ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import { clearWorkspaceContextHint, writeSessionEnvHint, writeWorkspaceContextHint } from "../services/LocalCache.ts"
import {
  AuthorizeUrlEnvelopeSchema, ConversationCreatedEnvelopeSchema, DesktopTokenEnvelopeSchema,
  EnvironmentSavedEnvelopeSchema, InviteTeamMemberEnvelopeSchema, MagicVerifyEnvelopeSchema,
  MultiModelLaunchEnvelopeSchema, ProjectEnvelopeSchema, TeamEnvelopeSchema, ThreadEnvelopeSchema
} from "../services/clientWireSchemas.ts"
import { decodeResponseJson, decodeResponseJsonOrElse, parseHttpErrorMessage } from "../services/fetchSchemaJson.ts"
import { isDesktopHost, openDesktopExternalUrl } from "../services/DesktopBridge.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"
import {
  getDefaultOfflineOutbox,
  isLikelyOfflineTransportError
} from "../services/OfflineOutbox.ts"
import { DesktopCommandsWeb } from "../queries/DesktopQueries.ts"
import {
  DiagnosticsCommandsBrowser,
  DiagnosticsCommandsNoop
} from "../queries/DiagnosticsQueries.ts"
import {
  MobilePushCommandsBrowser,
  MobilePushCommandsNoop
} from "./MobilePushCommands.ts"
import {
  ProviderAccountCommandsBrowser,
  ProviderAccountCommandsNoop
} from "./ProviderAccountCommands.ts"
import {
  BrowserSessionCommandsBrowser,
  BrowserSessionCommandsNoop
} from "../queries/BrowserSessionQueries.ts"
import {
  ConsumerAppsCommandsBrowser,
  ConsumerAppsCommandsNoop
} from "../queries/ConsumerAppQueries.ts"
import {
  SovereignIdentityCommandsBrowser,
  SovereignIdentityCommandsNoop
} from "../queries/SovereignIdentityQueries.ts"
import {
  RuntimeCommandsBrowser,
  RuntimeCommandsNoop
} from "./RuntimeCommands.ts"
import {
  SourceControlCommandsBrowser,
  SourceControlCommandsNoop
} from "./SourceControlCommands.ts"
import { dispatchComposerPrefill } from "@openagentsinc/ui/composer/prosemirror"
import { TeamDocsNoop } from "../queries/TeamDocsQueries.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"

export const FocusComposerCommand = Command.make(
  "openagents/FocusComposer",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const focusNow = () => {
          const el = document.querySelector<HTMLTextAreaElement>(
            "[data-testid=\"composer-input\"], [data-testid=\"coordinator-composer-input\"]"
          )
          el?.focus()
        }
        focusNow()
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(focusNow)
        }
      }
      return Component.noop
    })
)

export const PrefillComposerCommand = Command.make(
  "openagents/PrefillComposer",
  {
    args: {
      text: Schema.String,
      append: Schema.optional(Schema.Boolean)
    },
    mode: "switch"
  },
  ({ text, append }) =>
    Effect.sync(() => {
      const applyNow = (isRetry: boolean) => {
        // When !append, re-dispatch on the next tick/frame as well so a newly-mounted
        // Composer (e.g. after switching sessionId during a /settings -> /chat/:id redirect)
        // receives the prefill even if the outgoing Composer consumed the synchronous call.
        const handled =
          !isRetry || !append ? dispatchComposerPrefill(text, Boolean(append)) : false
        if (typeof document === "undefined") return
        const el = document.querySelector<HTMLTextAreaElement>(
          "[data-testid=\"composer-input\"], [data-testid=\"coordinator-composer-input\"]"
        )
        if (!el) return
        el.focus()
        if (!handled) {
          const nextValue =
            append && el.value.trim().length > 0
              ? `${el.value.replace(/\s+$/, "")} ${text.trim()}`
              : text
          el.value = nextValue
          el.dispatchEvent(new Event("input", { bubbles: true }))
          el.setSelectionRange(nextValue.length, nextValue.length)
        } else {
          el.setSelectionRange(el.value.length, el.value.length)
        }
      }
      applyNow(false)
      if (typeof document !== "undefined") {
        queueMicrotask(() => applyNow(true))
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => applyNow(true))
        }
      }
      return Component.noop
    })
)

export const CommandAck = UiSchema.TaggedEnum({
  Ok: {},
  Failed: { message: Schema.String }
})
export type CommandAck = typeof CommandAck.Type

export const CreateConversationAck = UiSchema.TaggedEnum({
  Created: { id: Schema.String, title: Schema.String },
  Failed: { message: Schema.String }
})
export type CreateConversationAck = typeof CreateConversationAck.Type

const sendJson = (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: Record<string, unknown>
): Effect.Effect<CommandAck> =>
  Effect.promise(async (): Promise<CommandAck> => {
    try {
      const res = await defaultApiHttpBoundary.fetch(url, {
        method,
        ...(body !== undefined
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body)
            }
          : {})
      })
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        const extracted = extractMessageFromRawBody(text)
        return CommandAck.Failed({
          message: encodeCommandError({
            status: res.status,
            statusText: res.statusText || undefined,
            method,
            url,
            message: extracted || res.statusText || `HTTP ${res.status}`,
            rawBody: text.slice(0, 1200) || undefined,
            timestamp: new Date().toISOString()
          })
        })
      }
      return CommandAck.Ok()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return CommandAck.Failed({
        message: encodeCommandError({
          method,
          url,
          message: msg,
          timestamp: new Date().toISOString()
        })
      })
    }
  })

const isBrowserOffline = (): boolean =>
  typeof navigator !== "undefined" && navigator.onLine === false

export class StartTurnCommand extends Command.Service<StartTurnCommand>()(
  "oa-spike/StartTurn",
  {
    args: {
      sessionId: Schema.String,
      task: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
      contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
      model: Schema.String,
      effort: Schema.String,
      gated: Schema.Boolean,
      mode: Schema.optional(Schema.String),
      providerAccountId: Schema.optional(Schema.String),
      runtimeId: Schema.optional(Schema.String),
      runtimeKind: Schema.optional(AgentRuntimeKind),
      runtimeLabel: Schema.optional(Schema.String),
      harness: Schema.optional(ProviderHarnessSchema),
      executionTarget: Schema.optional(ThreadExecutionTarget),
      desktopHostId: Schema.optional(Schema.String),
      environmentId: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String),
      repos: Schema.optional(Schema.Array(EnvironmentRepo)),
      setupCommand: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly task: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
    readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
    readonly model: string
    readonly effort: string
    readonly gated: boolean
    readonly mode?: string | undefined
    readonly providerAccountId?: string | undefined
    readonly runtimeId?: string | undefined
    readonly runtimeKind?: AgentRuntimeKind | undefined
    readonly runtimeLabel?: string | undefined
    readonly harness?: ProviderHarness | undefined
    readonly executionTarget?: ThreadExecutionTarget | undefined
    readonly desktopHostId?: string | undefined
    readonly environmentId?: string | undefined
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
    readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
    readonly setupCommand?: string | undefined
  }): Effect.Effect<CommandAck> =>
    Effect.promise(async (): Promise<CommandAck> => {
      const {
        sessionId,
        task,
        attachments,
        fileAttachments,
        contextChips,
        model,
        effort,
        gated,
        mode,
        providerAccountId,
        runtimeId,
        runtimeKind,
        runtimeLabel,
        harness,
        executionTarget,
        desktopHostId,
        environmentId,
        teamId,
        projectId,
        repos,
        setupCommand
      } = args
      const outboxPayload = {
        sessionId,
        task,
        ...(attachments !== undefined && attachments.length > 0
          ? { attachments: [...attachments] }
          : {}),
        ...(fileAttachments !== undefined && fileAttachments.length > 0
          ? { fileAttachments: [...fileAttachments] }
          : {}),
        ...(contextChips !== undefined && contextChips.length > 0
          ? { contextChips: [...contextChips] }
          : {}),
        model,
        effort,
        gated,
        ...(mode !== undefined && mode.length > 0 ? { mode } : {}),
        ...(environmentId !== undefined && environmentId.length > 0 ? { environmentId } : {}),
        ...(teamId !== undefined && teamId.length > 0 ? { teamId } : {}),
        ...(projectId !== undefined && projectId.length > 0 ? { projectId } : {}),
        ...(repos !== undefined ? { repos: [...repos] } : {}),
        ...(setupCommand !== undefined && setupCommand.length > 0 ? { setupCommand } : {})
      }
      if (isBrowserOffline()) {
        await getDefaultOfflineOutbox().enqueueMessage(outboxPayload)
        return CommandAck.Ok()
      }
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/turn`
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            task,
            ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
            ...(fileAttachments !== undefined && fileAttachments.length > 0
              ? { fileAttachments }
              : {}),
            ...(contextChips !== undefined && contextChips.length > 0
              ? { contextChips }
              : {}),
            model,
            effort,
            gated,
            ...(mode !== undefined && mode.length > 0 ? { mode } : {}),
            ...(providerAccountId !== undefined && providerAccountId.length > 0
              ? { providerAccountId }
              : {}),
            ...(runtimeId !== undefined && runtimeId.length > 0 ? { runtimeId } : {}),
            ...(runtimeKind !== undefined ? { runtimeKind } : {}),
            ...(runtimeLabel !== undefined && runtimeLabel.length > 0 ? { runtimeLabel } : {}),
            ...(harness !== undefined ? { harness } : {}),
            ...(executionTarget !== undefined ? { executionTarget } : {}),
            ...(desktopHostId !== undefined && desktopHostId.length > 0 ? { desktopHostId } : {}),
            ...(environmentId !== undefined && environmentId.length > 0 ? { environmentId } : {}),
            ...(teamId !== undefined && teamId.length > 0 ? { teamId } : {}),
            ...(projectId !== undefined && projectId.length > 0 ? { projectId } : {}),
            ...(repos !== undefined ? { repos } : {}),
            ...(setupCommand !== undefined && setupCommand.length > 0 ? { setupCommand } : {})
          })
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          const extracted = extractMessageFromRawBody(text)
          return CommandAck.Failed({
            message: encodeCommandError({
              status: res.status,
              statusText: res.statusText || undefined,
              method: "POST",
              url,
              message: extracted || res.statusText || `HTTP ${res.status}`,
              rawBody: text.slice(0, 1200) || undefined,
              timestamp: new Date().toISOString()
            })
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        if (isLikelyOfflineTransportError(err)) {
          await getDefaultOfflineOutbox().enqueueMessage(outboxPayload)
          return CommandAck.Ok()
        }
        const msg = err instanceof Error ? err.message : String(err)
        return CommandAck.Failed({
          message: encodeCommandError({
            method: "POST",
            url,
            message: msg,
            timestamp: new Date().toISOString()
          })
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => StartTurnCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class EnqueueTurnCommand extends Command.Service<EnqueueTurnCommand>()(
  "openagents/EnqueueTurn",
  {
    args: {
      sessionId: Schema.String,
      task: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
      contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
      model: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.String),
      gated: Schema.optional(Schema.Boolean),
      mode: Schema.optional(Schema.String),
      environmentId: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly task: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
    readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
    readonly model?: string | undefined
    readonly effort?: string | undefined
    readonly gated?: boolean | undefined
    readonly mode?: string | undefined
    readonly environmentId?: string | undefined
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson("POST", `/api/sessions/${encodeURIComponent(args.sessionId)}/queue`, {
      task: args.task,
      ...(args.attachments !== undefined && args.attachments.length > 0
        ? { attachments: args.attachments }
        : {}),
      ...(args.fileAttachments !== undefined && args.fileAttachments.length > 0
        ? { fileAttachments: args.fileAttachments }
        : {}),
      ...(args.contextChips !== undefined && args.contextChips.length > 0
        ? { contextChips: args.contextChips }
        : {}),
      ...(args.model !== undefined && args.model.length > 0 ? { model: args.model } : {}),
      ...(args.effort !== undefined && args.effort.length > 0 ? { effort: args.effort } : {}),
      ...(args.gated !== undefined ? { gated: args.gated } : {}),
      ...(args.mode !== undefined && args.mode.length > 0 ? { mode: args.mode } : {}),
      ...(args.environmentId !== undefined && args.environmentId.length > 0
        ? { environmentId: args.environmentId }
        : {}),
      ...(args.teamId !== undefined && args.teamId.length > 0 ? { teamId: args.teamId } : {}),
      ...(args.projectId !== undefined && args.projectId.length > 0
        ? { projectId: args.projectId }
        : {})
    })

  static readonly layerBrowser = this.toLayer((args) => EnqueueTurnCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class EditQueuedTurnCommand extends Command.Service<EditQueuedTurnCommand>()(
  "openagents/EditQueuedTurn",
  {
    args: {
      sessionId: Schema.String,
      queuedId: Schema.String,
      task: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
      contextChips: Schema.optional(Schema.Array(ContextChipRecord))
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly queuedId: string
    readonly task: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
    readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson(
      "PATCH",
      `/api/sessions/${encodeURIComponent(args.sessionId)}/queue/${encodeURIComponent(args.queuedId)}`,
      {
        task: args.task,
        ...(args.attachments !== undefined ? { attachments: args.attachments } : {}),
        ...(args.fileAttachments !== undefined ? { fileAttachments: args.fileAttachments } : {}),
        ...(args.contextChips !== undefined ? { contextChips: args.contextChips } : {})
      }
    )

  static readonly layerBrowser = this.toLayer((args) => EditQueuedTurnCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class RemoveQueuedTurnCommand extends Command.Service<RemoveQueuedTurnCommand>()(
  "openagents/RemoveQueuedTurn",
  {
    args: {
      sessionId: Schema.String,
      queuedId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly queuedId: string
  }): Effect.Effect<CommandAck> =>
    sendJson(
      "DELETE",
      `/api/sessions/${encodeURIComponent(args.sessionId)}/queue/${encodeURIComponent(args.queuedId)}`
    )

  static readonly layerBrowser = this.toLayer((args) => RemoveQueuedTurnCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class PromoteQueuedTurnCommand extends Command.Service<PromoteQueuedTurnCommand>()(
  "openagents/PromoteQueuedTurn",
  {
    args: {
      sessionId: Schema.String,
      queuedId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly queuedId: string
  }): Effect.Effect<CommandAck> =>
    sendJson(
      "POST",
      `/api/sessions/${encodeURIComponent(args.sessionId)}/queue/${encodeURIComponent(args.queuedId)}/send-now`,
      {}
    )

  static readonly layerBrowser = this.toLayer((args) => PromoteQueuedTurnCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class ApproveCommand extends Command.Service<ApproveCommand>()(
  "oa-spike/Approve",
  {
    args: {
      sessionId: Schema.String,
      ticket: Schema.Number,
      answer: Schema.Boolean,
      why: Schema.optional(Schema.String),
      option: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = ({
    sessionId,
    ticket,
    answer,
    why,
    option
  }: {
    readonly sessionId: string
    readonly ticket: number
    readonly answer: boolean
    readonly why?: string | undefined
    readonly option?: string | undefined
  }): Effect.Effect<CommandAck> =>
    Effect.promise(async (): Promise<CommandAck> => {
      const outboxPayload = {
        sessionId,
        ticket,
        answer,
        ...(why !== undefined ? { why } : {}),
        ...(option !== undefined ? { option } : {})
      }
      if (isBrowserOffline()) {
        await getDefaultOfflineOutbox().enqueueApprovalReply(outboxPayload)
        return CommandAck.Ok()
      }
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/approve`
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ticket,
            answer,
            ...(why !== undefined ? { why } : {}),
            ...(option !== undefined ? { option } : {})
          })
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          const extracted = extractMessageFromRawBody(text)
          return CommandAck.Failed({
            message: encodeCommandError({
              status: res.status,
              statusText: res.statusText || undefined,
              method: "POST",
              url,
              message: extracted || res.statusText || `HTTP ${res.status}`,
              rawBody: text.slice(0, 1200) || undefined,
              timestamp: new Date().toISOString()
            })
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        if (isLikelyOfflineTransportError(err)) {
          await getDefaultOfflineOutbox().enqueueApprovalReply(outboxPayload)
          return CommandAck.Ok()
        }
        const msg = err instanceof Error ? err.message : String(err)
        return CommandAck.Failed({
          message: encodeCommandError({
            method: "POST",
            url,
            message: msg,
            timestamp: new Date().toISOString()
          })
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => ApproveCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class SteerCommand extends Command.Service<SteerCommand>()(
  "oa-spike/Steer",
  {
    args: {
      sessionId: Schema.String,
      steer: Schema.String,
      turn: Schema.Number
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    sessionId,
    steer,
    turn
  }: {
    readonly sessionId: string
    readonly steer: string
    readonly turn: number
  }): Effect.Effect<CommandAck> =>
    Effect.promise(async (): Promise<CommandAck> => {
      if (isBrowserOffline()) {
        await getDefaultOfflineOutbox().enqueueSteer({ sessionId, steer, turn })
        return CommandAck.Ok()
      }
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/steer`
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ steer, turn })
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          const extracted = extractMessageFromRawBody(text)
          return CommandAck.Failed({
            message: encodeCommandError({
              status: res.status,
              statusText: res.statusText || undefined,
              method: "POST",
              url,
              message: extracted || res.statusText || `HTTP ${res.status}`,
              rawBody: text.slice(0, 1200) || undefined,
              timestamp: new Date().toISOString()
            })
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        if (isLikelyOfflineTransportError(err)) {
          await getDefaultOfflineOutbox().enqueueSteer({ sessionId, steer, turn })
          return CommandAck.Ok()
        }
        const msg = err instanceof Error ? err.message : String(err)
        return CommandAck.Failed({
          message: encodeCommandError({
            method: "POST",
            url,
            message: msg,
            timestamp: new Date().toISOString()
          })
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => SteerCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class StopCommand extends Command.Service<StopCommand>()(
  "oa-spike/Stop",
  {
    args: {
      sessionId: Schema.String
    },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = ({
    sessionId
  }: {
    readonly sessionId: string
  }): Effect.Effect<CommandAck> =>
    sendJson("POST", `/api/sessions/${encodeURIComponent(sessionId)}/stop`, {})

  static readonly layerBrowser = this.toLayer((args) => StopCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class CreateConversationCommand extends Command.Service<CreateConversationCommand>()(
  "openagents/CreateConversation",
  {
    args: {
      title: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String)
    },
    success: CreateConversationAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    title,
    teamId,
    projectId
  }: {
    readonly title?: string | undefined
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
  }): Effect.Effect<CreateConversationAck> =>
    Effect.promise(async (): Promise<CreateConversationAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/v1/conversations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(title !== undefined ? { title } : {}),
            ...(teamId !== undefined && teamId.length > 0 ? { teamId } : {}),
            ...(projectId !== undefined && projectId.length > 0 ? { projectId } : {})
          })
        })
        if (!res.ok) {
          return CreateConversationAck.Failed({ message: `HTTP ${res.status}` })
        }
        const data = await decodeResponseJson(res, ConversationCreatedEnvelopeSchema)
        const id = data.conversation?.id
        if (!id) {
          return CreateConversationAck.Failed({ message: "Missing conversation id" })
        }
        return CreateConversationAck.Created({ id, title: data.conversation?.title ?? "" })
      } catch (err) {
        return CreateConversationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => CreateConversationCommand.runBrowser(args))

  static readonly layerNoop = this.toLayer(({ title }) =>
    Effect.succeed(
      CreateConversationAck.Created({
        id: globalThis.crypto.randomUUID(),
        title: title ?? ""
      })
    )
  )
}

export class UpdateConversationMetaCommand extends Command.Service<UpdateConversationMetaCommand>()(
  "openagents/UpdateConversationMeta",
  {
    args: {
      id: Schema.String,
      title: Schema.optional(Schema.String),
      pinned: Schema.optional(Schema.Boolean),
      archived: Schema.optional(Schema.Boolean),
      archivedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
      settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
      snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
      autoSettleOptOut: Schema.optional(Schema.Boolean),
      lastReadAtMs: Schema.optional(Schema.Number),
      unread: Schema.optional(Schema.Boolean),
      isSideChat: Schema.optional(Schema.Boolean),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      projectId: Schema.optional(Schema.NullOr(Schema.String)),
      isShared: Schema.optional(Schema.Boolean)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    id,
    title,
    pinned,
    archived,
    archivedAtMs,
    settledAtMs,
    snoozedUntilMs,
    autoSettleOptOut,
    lastReadAtMs,
    unread,
    isSideChat,
    teamId,
    projectId,
    isShared
  }: {
    readonly id: string
    readonly title?: string | undefined
    readonly pinned?: boolean | undefined
    readonly archived?: boolean | undefined
    readonly archivedAtMs?: number | null | undefined
    readonly settledAtMs?: number | null | undefined
    readonly snoozedUntilMs?: number | null | undefined
    readonly autoSettleOptOut?: boolean | undefined
    readonly lastReadAtMs?: number | undefined
    readonly unread?: boolean | undefined
    readonly isSideChat?: boolean | undefined
    readonly teamId?: string | null | undefined
    readonly projectId?: string | null | undefined
    readonly isShared?: boolean | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson("PATCH", `/api/v1/conversations/${encodeURIComponent(id)}/meta`, {
      ...(title !== undefined ? { title } : {}),
      ...(pinned !== undefined ? { pinned } : {}),
      ...(archived !== undefined ? { archived } : {}),
      ...(archivedAtMs !== undefined ? { archivedAtMs } : {}),
      ...(settledAtMs !== undefined ? { settledAtMs } : {}),
      ...(snoozedUntilMs !== undefined ? { snoozedUntilMs } : {}),
      ...(autoSettleOptOut !== undefined ? { autoSettleOptOut } : {}),
      ...(lastReadAtMs !== undefined ? { lastReadAtMs } : {}),
      ...(unread !== undefined ? { unread } : {}),
      ...(isSideChat !== undefined ? { isSideChat } : {}),
      ...(teamId !== undefined ? { teamId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(isShared !== undefined ? { isShared } : {})
    })

  static readonly layerBrowser = this.toLayer((args) =>
    UpdateConversationMetaCommand.runBrowser(args)
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const SaveEnvironmentAck = UiSchema.TaggedEnum({
  Saved: { id: Schema.String },
  Failed: { message: Schema.String }
})
export type SaveEnvironmentAck = typeof SaveEnvironmentAck.Type

export class SaveEnvironmentCommand extends Command.Service<SaveEnvironmentCommand>()(
  "openagents/SaveEnvironment",
  {
    args: {
      id: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      name: Schema.String,
      description: Schema.optional(Schema.String),
      image: Schema.optional(Schema.String),
      repos: Schema.Array(EnvironmentRepo),
      setupCommand: Schema.optional(Schema.String),
      isDefault: Schema.optional(Schema.Boolean)
    },
    success: SaveEnvironmentAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ id, teamId, name, description, image, repos, setupCommand, isDefault }) =>
      Effect.promise(async (): Promise<SaveEnvironmentAck> => {
        try {
          const res = await defaultApiHttpBoundary.fetch("/api/environments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(id !== undefined && id.length > 0 ? { id } : {}),
              ...(teamId !== undefined ? { teamId } : {}),
              name,
              ...(description !== undefined ? { description } : {}),
              ...(image !== undefined ? { image } : {}),
              repos,
              ...(setupCommand !== undefined ? { setupCommand } : {}),
              ...(isDefault !== undefined ? { isDefault } : {})
            })
          })
          if (!res.ok) {
            const text = await res.text().catch(() => "")
            return SaveEnvironmentAck.Failed({ message: text.slice(0, 200) || `HTTP ${res.status}` })
          }
          const data = await decodeResponseJson(res, EnvironmentSavedEnvelopeSchema)
          return SaveEnvironmentAck.Saved({ id: data.environment?.id ?? id ?? "" })
        } catch (err) {
          return SaveEnvironmentAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )
  static readonly layerNoop = this.toLayer(({ id }) =>
    Effect.succeed(SaveEnvironmentAck.Saved({ id: id ?? globalThis.crypto.randomUUID() }))
  )
}

export class DeleteEnvironmentCommand extends Command.Service<DeleteEnvironmentCommand>()(
  "openagents/DeleteEnvironment",
  {
    args: { id: Schema.String },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ id }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/environments/${encodeURIComponent(id)}`, {
          method: "DELETE"
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          return CommandAck.Failed({ message: text.slice(0, 200) || `HTTP ${res.status}` })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class DisconnectGitHubCommand extends Command.Service<DisconnectGitHubCommand>()(
  "openagents/DisconnectGitHub",
  {
    args: {},
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(() => sendJson("POST", "/api/auth/github/disconnect", {}))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

const extractErrorMessage = (res: Response, fallback: string): Promise<string> =>
  parseHttpErrorMessage(res, fallback, {
    appendStatusToFallback: false,
    allowPlainTextFallback: true
  })

export const LoginOrgChoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type LoginOrgChoice = typeof LoginOrgChoice.Type

export const MagicVerifyAck = UiSchema.TaggedEnum({
  Verified: { next: Schema.String },
  NeedOrg: { pending: Schema.String, organizations: Schema.Array(LoginOrgChoice) },
  Failed: { message: Schema.String }
})
export type MagicVerifyAck = typeof MagicVerifyAck.Type

export class StartMagicAuthCommand extends Command.Service<StartMagicAuthCommand>()(
  "openagents/StartMagicAuth",
  {
    args: { email: Schema.String },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(({ email }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email })
        })
        if (!res.ok) {
          const message = await extractErrorMessage(
            res,
            "Could not send log-in code. Try again."
          )
          return CommandAck.Failed({ message })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : "Could not send log-in code. Try again."
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class VerifyMagicAuthCommand extends Command.Service<VerifyMagicAuthCommand>()(
  "openagents/VerifyMagicAuth",
  {
    args: {
      email: Schema.String,
      code: Schema.String,
      next: Schema.optional(Schema.String)
    },
    success: MagicVerifyAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = ({
    email,
    code,
    next
  }: {
    readonly email: string
    readonly code: string
    readonly next?: string | undefined
  }): Effect.Effect<MagicVerifyAck> =>
    Effect.promise(async (): Promise<MagicVerifyAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, code, ...(next ? { next } : {}) })
        })
        if (!res.ok) {
          const message = await extractErrorMessage(
            res,
            "That code didn't work. Check it and try again."
          )
          return MagicVerifyAck.Failed({ message })
        }
        const data = await decodeResponseJsonOrElse(res, MagicVerifyEnvelopeSchema, () => ({}))
        const dest =
          typeof data.next === "string" && data.next.startsWith("/") && !data.next.startsWith("//")
            ? data.next
            : next || "/chat"
        return MagicVerifyAck.Verified({ next: dest })
      } catch (err) {
        return MagicVerifyAck.Failed({
          message:
            err instanceof Error
              ? err.message
              : "That code didn't work. Check it and try again."
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => VerifyMagicAuthCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(({ next }) =>
    Effect.succeed(MagicVerifyAck.Verified({ next: next || "/chat" }))
  )
}

export const MintDesktopTokenAck = UiSchema.TaggedEnum({
  Issued: { command: Schema.String, origin: Schema.String, expiresAtMs: Schema.Number },
  Failed: { message: Schema.String }
})
export type MintDesktopTokenAck = typeof MintDesktopTokenAck.Type

export class MintDesktopTokenCommand extends Command.Service<MintDesktopTokenCommand>()(
  "openagents/MintDesktopToken",
  {
    args: {},
    success: MintDesktopTokenAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Effect.promise(async (): Promise<MintDesktopTokenAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/desktop/token", {
          method: "POST",
          headers: { "content-type": "application/json" }
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          return MintDesktopTokenAck.Failed({ message: text.slice(0, 200) || `HTTP ${res.status}` })
        }
        const data = await decodeResponseJson(res, DesktopTokenEnvelopeSchema)
        if (typeof data.command !== "string" || data.command.length === 0) {
          return MintDesktopTokenAck.Failed({ message: "Missing bridge command in server response." })
        }
        return MintDesktopTokenAck.Issued({
          command: data.command,
          origin: typeof data.origin === "string" ? data.origin : "",
          expiresAtMs: typeof data.expiresAtMs === "number" ? data.expiresAtMs : Date.now()
        })
      } catch (err) {
        return MintDesktopTokenAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      MintDesktopTokenAck.Issued({
        command: "node scripts/desktop-host-bridge.mjs --origin https://openagents.com --workspace \"$PWD\"",
        origin: "https://openagents.com",
        expiresAtMs: Date.now() + 86_400_000
      })
    )
  )
}

export class RevokeDesktopHostCommand extends Command.Service<RevokeDesktopHostCommand>()(
  "openagents/RevokeDesktopHost",
  {
    args: { hostId: Schema.String },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(({ hostId }) =>
    sendJson("POST", `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`, {
      reason: "Revoked from OpenAgents Web UI"
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class LogoutCommand extends Command.Service<LogoutCommand>()(
  "openagents/Logout",
  {
    args: {},
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = (): Effect.Effect<CommandAck> =>
    isMobileHost()
      ? Effect.promise(async (): Promise<CommandAck> => {
        try {
          await invokeMobileRpc("account.logout", {})
          return CommandAck.Ok()
        } catch (err) {
          return CommandAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
      : sendJson("POST", "/api/auth/logout", {})

  static readonly layerBrowser = this.toLayer(() => LogoutCommand.runBrowser())
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const NavigateLocationCommand = Command.make(
  "openagents/NavigateLocation",
  { args: { href: Schema.String }, mode: "switch" },
  ({ href }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") {
        window.location.assign(href)
      }
      return Component.noop
    })
)

export const FocusLoginInputCommand = Command.make(
  "openagents/FocusLoginInput",
  { args: { testId: Schema.String }, mode: "switch" },
  ({ testId }) =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const focusNow = () => {
          const el = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)
          el?.focus()
        }
        focusNow()
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(focusNow)
        }
      }
      return Component.noop
    })
)

export const PersistWorkspaceContextCommand = Command.make(
  "openagents/PersistWorkspaceContext",
  {
    args: {
      activeTeamId: Schema.NullOr(Schema.String),
      activeProjectId: Schema.NullOr(Schema.String),
      activeEnvId: Schema.optional(Schema.NullOr(Schema.String)),
      sessionId: Schema.optional(Schema.String),
      accountId: Schema.optional(Schema.NullOr(Schema.String)),
      clear: Schema.optional(Schema.Boolean)
    },
    mode: "switch"
  },
  ({ activeTeamId, activeProjectId, activeEnvId, sessionId, accountId, clear }) =>
    Effect.sync(() => {
      if (clear === true) {
        clearWorkspaceContextHint()
        return Component.noop
      }
      writeWorkspaceContextHint({
        activeTeamId,
        activeProjectId,
        ...(activeEnvId !== undefined ? { activeEnvId } : {}),
        ...(accountId !== undefined ? { accountId } : {})
      })
      if (sessionId && sessionId.trim().length > 0 && activeEnvId !== undefined) {
        writeSessionEnvHint(sessionId, activeEnvId, accountId)
      }
      return Component.noop
    })
)

export const SaveTeamAck = UiSchema.TaggedEnum({
  Saved: { team: TeamSummary },
  Failed: { message: Schema.String }
})
export type SaveTeamAck = typeof SaveTeamAck.Type

export const InviteTeamMemberAck = UiSchema.TaggedEnum({
  Done: {
    kind: Schema.Literals(["added", "invited"]),
    email: Schema.String,
    emailDelivered: Schema.optional(Schema.Boolean),
    emailError: Schema.optional(Schema.NullOr(Schema.String))
  },
  Failed: { message: Schema.String }
})
export type InviteTeamMemberAck = typeof InviteTeamMemberAck.Type

export const SaveProjectAck = UiSchema.TaggedEnum({
  Saved: { project: ProjectRecord },
  Failed: { message: Schema.String }
})
export type SaveProjectAck = typeof SaveProjectAck.Type

const noopTeamSummary = (name: string): TeamSummary => ({
  id: globalThis.crypto.randomUUID(),
  name,
  slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "team",
  description: "",
  plan: "free",
  status: "active",
  ownerAccountId: "acct_local_dev",
  role: "owner",
  memberCount: 1,
  projectCount: 0,
  defaultModel: null,
  allowGuestAccess: false,
  createdAtMs: Date.now(),
  updatedAtMs: Date.now()
})

const noopProjectRecord = (args: {
  readonly id?: string | undefined
  readonly teamId?: string | null | undefined
  readonly name: string
  readonly icon?: string | undefined
  readonly description?: string | undefined
  readonly goal?: string | undefined
  readonly githubRepo?: string | undefined
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
  readonly instructions?: string | undefined
  readonly defaultEnvironmentId?: string | null | undefined
  readonly defaultModel?: string | null | undefined
  readonly coordinatorProviderAccountId?: string | null | undefined
  readonly coordinatorModel?: string | null | undefined
  readonly coordinatorEffort?: EffortLevel | undefined
  readonly coordinatorHarness?: ProjectHarnessSetting | undefined
  readonly threadProviderAccountId?: string | null | undefined
  readonly threadModel?: string | null | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly threadHarness?: ProjectHarnessSetting | undefined
  readonly defaultExecutionTarget?: ProjectDefaultExecutionTarget | undefined
  readonly maxConcurrentThreads?: number | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly autoContinueOnLimitReset?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly memoryDoc?: string | undefined
  readonly visibility?: ProjectVisibility | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
}): ProjectRecord => ({
  id: args.id ?? globalThis.crypto.randomUUID(),
  accountId: "acct_local_dev",
  teamId: args.teamId ?? null,
  name: args.name,
  slug: args.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "project",
  ...(args.icon !== undefined ? { icon: args.icon } : {}),
  description: args.description ?? "",
  goal: args.goal ?? "",
  githubRepo: args.githubRepo ?? args.repos?.[0]?.slug ?? "",
  repos: args.repos ? [...args.repos] : [],
  instructions: args.instructions ?? "",
  coordinatorConversationId: globalThis.crypto.randomUUID(),
  defaultEnvironmentId: args.defaultEnvironmentId ?? null,
  defaultModel: args.defaultModel ?? null,
  coordinatorProviderAccountId: args.coordinatorProviderAccountId ?? null,
  coordinatorModel: args.coordinatorModel ?? null,
  coordinatorEffort: args.coordinatorEffort ?? "low",
  coordinatorHarness: args.coordinatorHarness ?? "auto",
  threadProviderAccountId: args.threadProviderAccountId ?? null,
  threadModel: args.threadModel ?? null,
  threadEffort: args.threadEffort ?? "medium",
  threadHarness: args.threadHarness ?? "auto",
  defaultExecutionTarget: args.defaultExecutionTarget ?? "auto",
  maxConcurrentThreads: args.maxConcurrentThreads ?? 5,
  planBeforeStart: args.planBeforeStart ?? false,
  autoContinueOnLimitReset: args.autoContinueOnLimitReset ?? true,
  paused: args.paused ?? false,
  memoryDoc: args.memoryDoc ?? "",
  memoryUpdatedAtMs: null,
  defaultTools: [],
  visibility: args.visibility ?? (args.teamId ? "team" : "private"),
  pinned: args.pinned ?? false,
  archived: args.archived ?? false,
  createdByAccountId: "acct_local_dev",
  createdAtMs: Date.now(),
  updatedAtMs: Date.now()
})

export class CreateTeamCommand extends Command.Service<CreateTeamCommand>()(
  "openagents/CreateTeam",
  {
    args: {
      name: Schema.String,
      description: Schema.optional(Schema.String),
      plan: Schema.optional(TeamPlan),
      visibility: Schema.optional(TeamVisibility)
    },
    success: SaveTeamAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ name, description, plan, visibility }) =>
    Effect.promise(async (): Promise<SaveTeamAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/teams", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            ...(description !== undefined ? { description } : {}),
            ...(plan !== undefined ? { plan } : {}),
            ...(visibility !== undefined ? { visibility } : {})
          })
        })
        if (!res.ok) {
          return SaveTeamAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, TeamEnvelopeSchema)
        if (!data.team) return SaveTeamAck.Failed({ message: "Missing team in response." })
        return SaveTeamAck.Saved({ team: data.team })
      } catch (err) {
        return SaveTeamAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(({ name }) =>
    Effect.succeed(SaveTeamAck.Saved({ team: noopTeamSummary(name) }))
  )
}

export class UpdateTeamCommand extends Command.Service<UpdateTeamCommand>()(
  "openagents/UpdateTeam",
  {
    args: {
      teamId: Schema.String,
      name: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String),
      plan: Schema.optional(TeamPlan),
      status: Schema.optional(TeamStatus),
      visibility: Schema.optional(TeamVisibility),
      defaultModel: Schema.optional(Schema.String),
      defaultEnvironmentId: Schema.optional(Schema.String)
    },
    success: SaveTeamAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ teamId, name, description, plan, status, visibility, defaultModel, defaultEnvironmentId }) =>
      Effect.promise(async (): Promise<SaveTeamAck> => {
        try {
          const settings =
            defaultModel !== undefined || defaultEnvironmentId !== undefined
              ? {
                ...(defaultModel !== undefined ? { defaultModel } : {}),
                ...(defaultEnvironmentId !== undefined ? { defaultEnvironmentId } : {})
              }
              : undefined
          const res = await defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(name !== undefined ? { name } : {}),
              ...(description !== undefined ? { description } : {}),
              ...(plan !== undefined ? { plan } : {}),
              ...(status !== undefined ? { status } : {}),
              ...(visibility !== undefined ? { visibility } : {}),
              ...(settings !== undefined ? { settings } : {})
            })
          })
          if (!res.ok) {
            return SaveTeamAck.Failed({
              message: await extractErrorMessage(res, `HTTP ${res.status}`)
            })
          }
          const data = await decodeResponseJson(res, TeamEnvelopeSchema)
          if (!data.team) return SaveTeamAck.Failed({ message: "Missing team in response." })
          return SaveTeamAck.Saved({ team: data.team })
        } catch (err) {
          return SaveTeamAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )
  static readonly layerNoop = this.toLayer(({ teamId, name }) =>
    Effect.succeed(
      SaveTeamAck.Saved({ team: { ...noopTeamSummary(name ?? "Team"), id: teamId } })
    )
  )
}

export class InviteTeamMemberCommand extends Command.Service<InviteTeamMemberCommand>()(
  "openagents/InviteTeamMember",
  {
    args: {
      teamId: Schema.String,
      email: Schema.String,
      role: TeamRole
    },
    success: InviteTeamMemberAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId, email, role }) =>
    Effect.promise(async (): Promise<InviteTeamMemberAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, role })
        })
        if (!res.ok) {
          return InviteTeamMemberAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, InviteTeamMemberEnvelopeSchema)
        return InviteTeamMemberAck.Done({
          kind: data.kind === "added" ? "added" : "invited",
          email: email.trim().toLowerCase(),
          ...(data.emailDelivered !== undefined ? { emailDelivered: data.emailDelivered } : {}),
          ...(data.emailError !== undefined ? { emailError: data.emailError } : {})
        })
      } catch (err) {
        return InviteTeamMemberAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(({ email }) =>
    Effect.succeed(InviteTeamMemberAck.Done({ kind: "invited", email, emailDelivered: true }))
  )
}

export class UpdateTeamMemberRoleCommand extends Command.Service<UpdateTeamMemberRoleCommand>()(
  "openagents/UpdateTeamMemberRole",
  {
    args: {
      teamId: Schema.String,
      memberAccountId: Schema.String,
      role: TeamRole
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId, memberAccountId, role }) =>
    sendJson(
      "PATCH",
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
      { role }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class RemoveTeamMemberCommand extends Command.Service<RemoveTeamMemberCommand>()(
  "openagents/RemoveTeamMember",
  {
    args: {
      teamId: Schema.String,
      memberAccountId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId, memberAccountId }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
          { method: "DELETE" }
        )
        if (!res.ok) {
          return CommandAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class AcceptTeamInvitationCommand extends Command.Service<AcceptTeamInvitationCommand>()(
  "openagents/AcceptTeamInvitation",
  {
    args: { inviteId: Schema.String },
    success: SaveTeamAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ inviteId }) =>
    Effect.promise(async (): Promise<SaveTeamAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/invitations/${encodeURIComponent(inviteId)}/accept`,
          { method: "POST" }
        )
        if (!res.ok) {
          return SaveTeamAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, TeamEnvelopeSchema)
        if (!data.team) return SaveTeamAck.Failed({ message: "Missing team in response." })
        return SaveTeamAck.Saved({ team: data.team })
      } catch (err) {
        return SaveTeamAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SaveTeamAck.Saved({ team: noopTeamSummary("Invited Team") }))
  )
}

export class RevokeTeamInvitationCommand extends Command.Service<RevokeTeamInvitationCommand>()(
  "openagents/RevokeTeamInvitation",
  {
    args: { inviteId: Schema.String },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ inviteId }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/teams/invitations/${encodeURIComponent(inviteId)}`, {
          method: "DELETE"
        })
        if (!res.ok) {
          return CommandAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class SaveProjectCommand extends Command.Service<SaveProjectCommand>()(
  "openagents/SaveProject",
  {
    args: {
      id: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      name: Schema.String,
      icon: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String),
      goal: Schema.optional(Schema.String),
      githubRepo: Schema.optional(Schema.String),
      repos: Schema.optional(Schema.Array(EnvironmentRepo)),
      instructions: Schema.optional(Schema.String),
      defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
      defaultModel: Schema.optional(Schema.NullOr(Schema.String)),
      coordinatorProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
      coordinatorModel: Schema.optional(Schema.NullOr(Schema.String)),
      coordinatorEffort: Schema.optional(EffortLevel),
      coordinatorHarness: Schema.optional(ProjectHarnessSetting),
      threadProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
      threadModel: Schema.optional(Schema.NullOr(Schema.String)),
      threadEffort: Schema.optional(EffortLevel),
      threadHarness: Schema.optional(ProjectHarnessSetting),
      defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTarget),
      maxConcurrentThreads: Schema.optional(Schema.Number),
      planBeforeStart: Schema.optional(Schema.Boolean),
      autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
      paused: Schema.optional(Schema.Boolean),
      memoryDoc: Schema.optional(Schema.String),
      visibility: Schema.optional(ProjectVisibility),
      pinned: Schema.optional(Schema.Boolean),
      archived: Schema.optional(Schema.Boolean)
    },
    success: SaveProjectAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<SaveProjectAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(args.id ? { id: args.id } : {}),
            ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
            name: args.name,
            ...(args.icon !== undefined ? { icon: args.icon } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.goal !== undefined ? { goal: args.goal } : {}),
            ...(args.githubRepo !== undefined ? { githubRepo: args.githubRepo } : {}),
            ...(args.repos !== undefined ? { repos: args.repos } : {}),
            ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
            ...(args.defaultEnvironmentId !== undefined
              ? { defaultEnvironmentId: args.defaultEnvironmentId }
              : {}),
            ...(args.defaultModel !== undefined ? { defaultModel: args.defaultModel } : {}),
            ...(args.coordinatorProviderAccountId !== undefined
              ? { coordinatorProviderAccountId: args.coordinatorProviderAccountId }
              : {}),
            ...(args.coordinatorModel !== undefined
              ? { coordinatorModel: args.coordinatorModel }
              : {}),
            ...(args.coordinatorEffort !== undefined
              ? { coordinatorEffort: args.coordinatorEffort }
              : {}),
            ...(args.coordinatorHarness !== undefined
              ? { coordinatorHarness: args.coordinatorHarness }
              : {}),
            ...(args.threadProviderAccountId !== undefined
              ? { threadProviderAccountId: args.threadProviderAccountId }
              : {}),
            ...(args.threadModel !== undefined ? { threadModel: args.threadModel } : {}),
            ...(args.threadEffort !== undefined ? { threadEffort: args.threadEffort } : {}),
            ...(args.threadHarness !== undefined ? { threadHarness: args.threadHarness } : {}),
            ...(args.defaultExecutionTarget !== undefined
              ? { defaultExecutionTarget: args.defaultExecutionTarget }
              : {}),
            ...(args.maxConcurrentThreads !== undefined
              ? { maxConcurrentThreads: args.maxConcurrentThreads }
              : {}),
            ...(args.planBeforeStart !== undefined
              ? { planBeforeStart: args.planBeforeStart }
              : {}),
            ...(args.autoContinueOnLimitReset !== undefined
              ? { autoContinueOnLimitReset: args.autoContinueOnLimitReset }
              : {}),
            ...(args.paused !== undefined ? { paused: args.paused } : {}),
            ...(args.memoryDoc !== undefined ? { memoryDoc: args.memoryDoc } : {}),
            ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
            ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
            ...(args.archived !== undefined ? { archived: args.archived } : {})
          })
        })
        if (!res.ok) {
          return SaveProjectAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, ProjectEnvelopeSchema)
        if (!data.project) return SaveProjectAck.Failed({ message: "Missing project in response." })
        return SaveProjectAck.Saved({ project: data.project })
      } catch (err) {
        return SaveProjectAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer((args) =>
    Effect.succeed(SaveProjectAck.Saved({ project: noopProjectRecord(args) }))
  )
}

export class ArchiveProjectCommand extends Command.Service<ArchiveProjectCommand>()(
  "openagents/ArchiveProject",
  {
    args: {
      id: Schema.String,
      archived: Schema.Boolean
    },
    success: SaveProjectAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ id, archived }) =>
    Effect.promise(async (): Promise<SaveProjectAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/projects/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ archived })
        })
        if (!res.ok) {
          return SaveProjectAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, ProjectEnvelopeSchema)
        if (!data.project) return SaveProjectAck.Failed({ message: "Missing project in response." })
        return SaveProjectAck.Saved({ project: data.project })
      } catch (err) {
        return SaveProjectAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(({ id, archived }) =>
    Effect.succeed(SaveProjectAck.Saved({ project: noopProjectRecord({ id, name: "Project", archived }) }))
  )
}

export class DeleteProjectCommand extends Command.Service<DeleteProjectCommand>()(
  "openagents/DeleteProject",
  {
    args: { id: Schema.String },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ id }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/projects/${encodeURIComponent(id)}`, {
          method: "DELETE"
        })
        if (!res.ok) {
          return CommandAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const CoordinatorMessageAck = UiSchema.TaggedEnum({
  Handled: { response: CoordinatorMessageResponse },
  Failed: { message: Schema.String }
})
export type CoordinatorMessageAck = typeof CoordinatorMessageAck.Type

export const SpawnProjectThreadAck = UiSchema.TaggedEnum({
  Spawned: { thread: ProjectThreadSummary },
  Failed: { message: Schema.String }
})
export type SpawnProjectThreadAck = typeof SpawnProjectThreadAck.Type

const noopThreadSummary = (projectId: string, title: string): ProjectThreadSummary => ({
  conversationId: globalThis.crypto.randomUUID(),
  projectId,
  teamId: null,
  title,
  branchName: `oa/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "task"}`,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "working",
  triageSummary: "Running",
  blockedQuestion: null,
  progressDone: 0,
  progressTotal: 0,
  model: "",
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: Date.now(),
  updatedAtMs: Date.now()
})

const sendMethodJson = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: Record<string, unknown>
): Effect.Effect<CommandAck> =>
  Effect.promise(async (): Promise<CommandAck> => {
    try {
      const res = await defaultApiHttpBoundary.fetch(url, {
        method,
        ...(body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : {})
      })
      if (!res.ok) {
        return CommandAck.Failed({
          message: await extractErrorMessage(res, `HTTP ${res.status}`)
        })
      }
      return CommandAck.Ok()
    } catch (err) {
      return CommandAck.Failed({
        message: err instanceof Error ? err.message : String(err)
      })
    }
  })

export class SendCoordinatorMessageCommand extends Command.Service<SendCoordinatorMessageCommand>()(
  "openagents/SendCoordinatorMessage",
  {
    args: {
      projectId: Schema.String,
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      model: Schema.optional(Schema.String),
      effort: Schema.optional(EffortLevel),
      providerAccountId: Schema.optional(Schema.String),
      harness: Schema.optional(ProviderHarnessSchema),
      gated: Schema.optional(Schema.Boolean),
      mode: Schema.optional(Schema.Literals(["auto", "ask", "plan"])),
      executionTarget: Schema.optional(ThreadExecutionTarget),
      desktopHostId: Schema.optional(Schema.String),
      skipPlan: Schema.optional(Schema.Boolean)
    },
    success: CoordinatorMessageAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    projectId,
    text,
    attachments,
    model,
    effort,
    providerAccountId,
    harness,
    gated,
    mode,
    executionTarget,
    desktopHostId,
    skipPlan
  }: {
    readonly projectId: string
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly model?: string | undefined
    readonly effort?: EffortLevel | undefined
    readonly providerAccountId?: string | undefined
    readonly harness?: ProviderHarness | undefined
    readonly gated?: boolean | undefined
    readonly mode?: "auto" | "ask" | "plan" | undefined
    readonly executionTarget?: ThreadExecutionTarget | undefined
    readonly desktopHostId?: string | undefined
    readonly skipPlan?: boolean | undefined
  }): Effect.Effect<CoordinatorMessageAck> =>
    Effect.promise(async (): Promise<CoordinatorMessageAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              text,
              ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
              ...(model !== undefined && model.trim().length > 0 ? { model } : {}),
              ...(effort !== undefined ? { effort } : {}),
              ...(providerAccountId !== undefined && providerAccountId.trim().length > 0
                ? { providerAccountId }
                : {}),
              ...(harness !== undefined ? { harness } : {}),
              ...(gated !== undefined ? { gated } : {}),
              ...(mode !== undefined ? { mode } : {}),
              ...(executionTarget !== undefined ? { executionTarget } : {}),
              ...(desktopHostId !== undefined ? { desktopHostId } : {}),
              ...(skipPlan !== undefined ? { skipPlan } : {})
            })
          }
        )
        if (!res.ok) {
          return CoordinatorMessageAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, CoordinatorMessageResponse)
        return CoordinatorMessageAck.Handled({ response: data })
      } catch (err) {
        return CoordinatorMessageAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) =>
    SendCoordinatorMessageCommand.runBrowser(args)
  )
  static readonly layerNoop = this.toLayer(({ text }) =>
    Effect.succeed(
      CoordinatorMessageAck.Handled({
        response: {
          action: "spawned_threads",
          coordinatorConversationId: globalThis.crypto.randomUUID(),
          summary: `Handled "${text}"`,
          spawnedThreadIds: [],
          routedThreadId: null,
          routineId: null,
          mergedPrIds: []
        }
      })
    )
  )
}

export class LaunchCoordinatorPlanCommand extends Command.Service<LaunchCoordinatorPlanCommand>()(
  "openagents/LaunchCoordinatorPlan",
  {
    args: {
      projectId: Schema.String,
      tasks: Schema.Array(ProposedPlanTask)
    },
    success: CoordinatorMessageAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    projectId,
    tasks
  }: {
    readonly projectId: string
    readonly tasks: ReadonlyArray<ProposedPlanTask>
  }): Effect.Effect<CoordinatorMessageAck> =>
    Effect.promise(async (): Promise<CoordinatorMessageAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(projectId)}/coordinator/launch-plan`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ tasks })
          }
        )
        if (!res.ok) {
          return CoordinatorMessageAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, CoordinatorMessageResponse)
        return CoordinatorMessageAck.Handled({ response: data })
      } catch (err) {
        return CoordinatorMessageAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) =>
    LaunchCoordinatorPlanCommand.runBrowser(args)
  )
  static readonly layerNoop = this.toLayer(({ tasks }) =>
    Effect.succeed(
      CoordinatorMessageAck.Handled({
        response: {
          action: "spawned_threads",
          coordinatorConversationId: globalThis.crypto.randomUUID(),
          summary: `Approved plan — spun up ${tasks.length} thread${tasks.length === 1 ? "" : "s"}.`,
          spawnedThreadIds: tasks.map(() => globalThis.crypto.randomUUID()),
          routedThreadId: null,
          routineId: null,
          mergedPrIds: [],
          proposedPlan: null
        }
      })
    )
  )
}

export class AnswerProjectThreadCommand extends Command.Service<AnswerProjectThreadCommand>()(
  "openagents/AnswerProjectThread",
  {
    args: {
      projectId: Schema.String,
      threadId: Schema.String,
      answer: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, threadId, answer }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      if (isBrowserOffline()) {
        await getDefaultOfflineOutbox().enqueueTriageMutation({
          projectId,
          threadId,
          action: "quick_answer",
          answer
        })
        return CommandAck.Ok()
      }
      const url = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/answer`
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answer })
        })
        if (!res.ok) {
          return CommandAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        if (isLikelyOfflineTransportError(err)) {
          await getDefaultOfflineOutbox().enqueueTriageMutation({
            projectId,
            threadId,
            action: "quick_answer",
            answer
          })
          return CommandAck.Ok()
        }
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class UpsertProjectMcpConnectorCommand extends Command.Service<UpsertProjectMcpConnectorCommand>()(
  "openagents/UpsertProjectMcpConnector",
  {
    args: {
      projectId: Schema.String,
      id: Schema.optional(Schema.String),
      name: Schema.String,
      url: Schema.String,
      enabled: Schema.Boolean,
      authMode: ProjectMcpAuthMode,
      bearerToken: Schema.optional(Schema.String),
      scopes: Schema.optional(Schema.Array(Schema.String))
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, id, name, url, enabled, authMode, bearerToken, scopes }) =>
      sendMethodJson("POST", `/api/projects/${encodeURIComponent(projectId)}/mcp/connectors`, {
        ...(id !== undefined ? { id } : {}),
        name,
        url,
        enabled,
        authMode,
        ...(bearerToken !== undefined && bearerToken.trim().length > 0
          ? { bearerToken: bearerToken.trim() }
          : {}),
        ...(scopes !== undefined && scopes.length > 0 ? { scopes } : {})
      })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class DeleteProjectMcpConnectorCommand extends Command.Service<DeleteProjectMcpConnectorCommand>()(
  "openagents/DeleteProjectMcpConnector",
  {
    args: {
      projectId: Schema.String,
      connectorId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, connectorId }) =>
    sendMethodJson(
      "DELETE",
      `/api/projects/${encodeURIComponent(projectId)}/mcp/connectors/${encodeURIComponent(connectorId)}`
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

const OAUTH_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

const parseSafeOAuthAuthorizeUrl = (rawUrl: string): string | null => {
  if (OAUTH_CONTROL_CHAR_RE.test(rawUrl)) return null
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.username !== "" || parsed.password !== "") return null
  if (parsed.hostname.length === 0) return null
  const host = parsed.hostname.toLowerCase()
  const isHttps = parsed.protocol === "https:"
  const isLoopbackHttp =
    parsed.protocol === "http:" &&
    (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1")
  return isHttps || isLoopbackHttp ? parsed.toString() : null
}

export class StartProjectMcpOAuthCommand extends Command.Service<StartProjectMcpOAuthCommand>()(
  "openagents/StartProjectMcpOAuth",
  {
    args: {
      projectId: Schema.String,
      connectorId: Schema.String,
      scopes: Schema.optional(Schema.Array(Schema.String))
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, connectorId, scopes }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(projectId)}/mcp/connectors/${encodeURIComponent(connectorId)}/oauth/start`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(scopes !== undefined && scopes.length > 0 ? { scopes } : {}),
              returnTo: `/projects/${encodeURIComponent(projectId)}?tab=connectors`
            })
          }
        )
        if (!res.ok) {
          return CommandAck.Failed({
            message: await extractErrorMessage(res, `OAuth start failed (HTTP ${res.status})`)
          })
        }
        const data = await decodeResponseJsonOrElse(res, AuthorizeUrlEnvelopeSchema, () => ({}))
        const safeAuthorizeUrl =
          typeof data.authorizeUrl === "string"
            ? parseSafeOAuthAuthorizeUrl(data.authorizeUrl)
            : null
        if (safeAuthorizeUrl !== null) {
          if (isMobileHost()) {
            void invokeMobileRpc("mobile.openExternal", { url: safeAuthorizeUrl }).catch(() => undefined)
          } else if (isDesktopHost()) {
            void openDesktopExternalUrl(safeAuthorizeUrl)
          } else if (typeof window !== "undefined") {
            window.location.assign(safeAuthorizeUrl)
          }
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class SpawnProjectThreadCommand extends Command.Service<SpawnProjectThreadCommand>()(
  "openagents/SpawnProjectThread",
  {
    args: {
      projectId: Schema.String,
      title: Schema.String,
      prompt: Schema.String,
      branchName: Schema.optional(Schema.String),
      executionTarget: Schema.optional(ThreadExecutionTarget),
      desktopHostId: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      effort: Schema.optional(EffortLevel),
      providerAccountId: Schema.optional(Schema.String),
      harness: Schema.optional(ProviderHarnessSchema)
    },
    success: SpawnProjectThreadAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    projectId,
    title,
    prompt,
    branchName,
    executionTarget,
    desktopHostId,
    model,
    effort,
    providerAccountId,
    harness
  }: {
    readonly projectId: string
    readonly title: string
    readonly prompt: string
    readonly branchName?: string | undefined
    readonly executionTarget?: ThreadExecutionTarget | undefined
    readonly desktopHostId?: string | undefined
    readonly model?: string | undefined
    readonly effort?: EffortLevel | undefined
    readonly providerAccountId?: string | undefined
    readonly harness?: ProviderHarness | undefined
  }): Effect.Effect<SpawnProjectThreadAck> =>
    Effect.promise(async (): Promise<SpawnProjectThreadAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/projects/${encodeURIComponent(projectId)}/threads`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title,
            prompt,
            ...(branchName !== undefined ? { branchName } : {}),
            ...(executionTarget !== undefined ? { executionTarget } : {}),
            ...(desktopHostId !== undefined ? { desktopHostId } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(effort !== undefined ? { effort } : {}),
            ...(providerAccountId !== undefined ? { providerAccountId } : {}),
            ...(harness !== undefined ? { harness } : {})
          })
        })
        if (!res.ok) {
          return SpawnProjectThreadAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, ThreadEnvelopeSchema)
        if (!data.thread) return SpawnProjectThreadAck.Failed({ message: "Missing thread in response." })
        return SpawnProjectThreadAck.Spawned({ thread: data.thread })
      } catch (err) {
        return SpawnProjectThreadAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => SpawnProjectThreadCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(({ projectId, title }) =>
    Effect.succeed(SpawnProjectThreadAck.Spawned({ thread: noopThreadSummary(projectId, title) }))
  )
}

export class PatchProjectThreadCommand extends Command.Service<PatchProjectThreadCommand>()(
  "openagents/PatchProjectThread",
  {
    args: {
      projectId: Schema.String,
      threadId: Schema.String,
      executionTarget: Schema.optional(ThreadExecutionTarget),
      desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
      triageState: Schema.optional(ThreadTriageState),
      triageSummary: Schema.optional(Schema.String),
      threadModel: Schema.optional(Schema.String),
      threadEffort: Schema.optional(EffortLevel),
      providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
      harness: Schema.optional(ProviderHarnessSchema),
      unread: Schema.optional(Schema.Boolean),
      snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
      settledAtMs: Schema.optional(Schema.NullOr(Schema.Number))
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({
      projectId,
      threadId,
      executionTarget,
      desktopHostId,
      triageState,
      triageSummary,
      threadModel,
      threadEffort,
      providerAccountId,
      harness,
      unread,
      snoozedUntilMs,
      settledAtMs
    }) =>
      Effect.promise(async (): Promise<CommandAck> => {
        const inferAction = () => {
          if (triageState === "resolved" || (settledAtMs !== undefined && settledAtMs !== null)) {
            return "settle" as const
          }
          if (snoozedUntilMs !== undefined && snoozedUntilMs !== null) {
            return "snooze" as const
          }
          if (snoozedUntilMs === null) {
            return "unsnooze" as const
          }
          return "update_state" as const
        }
        const triagePayload = {
          projectId,
          threadId,
          action: inferAction(),
          ...(triageState !== undefined ? { triageState } : {}),
          ...(triageSummary !== undefined ? { triageSummary } : {}),
          ...(unread !== undefined ? { unread } : {}),
          ...(snoozedUntilMs !== undefined ? { snoozedUntilMs } : {}),
          ...(settledAtMs !== undefined ? { settledAtMs } : {})
        }
        if (isBrowserOffline()) {
          await getDefaultOfflineOutbox().enqueueTriageMutation(triagePayload)
          return CommandAck.Ok()
        }
        const url = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}`
        try {
          const res = await defaultApiHttpBoundary.fetch(url, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(executionTarget !== undefined ? { executionTarget } : {}),
              ...(desktopHostId !== undefined ? { desktopHostId } : {}),
              ...(triageState !== undefined ? { triageState } : {}),
              ...(triageSummary !== undefined ? { triageSummary } : {}),
              ...(threadModel !== undefined ? { threadModel } : {}),
              ...(threadEffort !== undefined ? { threadEffort } : {}),
              ...(providerAccountId !== undefined ? { providerAccountId } : {}),
              ...(harness !== undefined ? { harness } : {}),
              ...(unread !== undefined ? { unread } : {}),
              ...(snoozedUntilMs !== undefined ? { snoozedUntilMs } : {}),
              ...(settledAtMs !== undefined ? { settledAtMs } : {})
            })
          })
          if (!res.ok) {
            return CommandAck.Failed({
              message: await extractErrorMessage(res, `HTTP ${res.status}`)
            })
          }
          return CommandAck.Ok()
        } catch (err) {
          if (isLikelyOfflineTransportError(err)) {
            await getDefaultOfflineOutbox().enqueueTriageMutation(triagePayload)
            return CommandAck.Ok()
          }
          return CommandAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class UpsertPullRequestCommand extends Command.Service<UpsertPullRequestCommand>()(
  "openagents/UpsertPullRequest",
  {
    args: {
      projectId: Schema.String,
      conversationId: Schema.String,
      repoSlug: Schema.String,
      prNumber: Schema.optional(Schema.Number),
      title: Schema.String,
      branchName: Schema.optional(Schema.String),
      createOnGitHub: Schema.optional(Schema.Boolean),
      status: Schema.optional(PullRequestStatus)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, conversationId, repoSlug, prNumber, title, branchName, createOnGitHub, status }) =>
      sendMethodJson("POST", `/api/projects/${encodeURIComponent(projectId)}/prs`, {
        conversationId,
        repoSlug,
        ...(prNumber !== undefined ? { prNumber } : {}),
        title,
        ...(branchName !== undefined ? { branchName } : {}),
        ...(createOnGitHub !== undefined ? { createOnGitHub } : {}),
        ...(status !== undefined ? { status } : {})
      })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class SyncProjectPullRequestsCommand extends Command.Service<SyncProjectPullRequestsCommand>()(
  "openagents/SyncProjectPullRequests",
  {
    args: {
      projectId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId }) =>
    sendMethodJson("POST", `/api/projects/${encodeURIComponent(projectId)}/prs/sync`, {})
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class MergePullRequestCommand extends Command.Service<MergePullRequestCommand>()(
  "openagents/MergePullRequest",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      mergeMethod: Schema.optional(Schema.Literals(["squash", "merge", "rebase"]))
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, mergeMethod }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/merge`,
      mergeMethod !== undefined ? { mergeMethod } : {}
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class PatchPullRequestCommand extends Command.Service<PatchPullRequestCommand>()(
  "openagents/PatchPullRequest",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      status: Schema.optional(PullRequestStatus),
      autoFixCi: Schema.optional(Schema.Boolean),
      autoMerge: Schema.optional(Schema.Boolean)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, status, autoFixCi, autoMerge }) =>
    sendMethodJson(
      "PATCH",
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}`,
      {
        ...(status !== undefined ? { status } : {}),
        ...(autoFixCi !== undefined ? { autoFixCi } : {}),
        ...(autoMerge !== undefined ? { autoMerge } : {})
      }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class UpsertLibraryItemCommand extends Command.Service<UpsertLibraryItemCommand>()(
  "openagents/UpsertLibraryItem",
  {
    args: {
      projectId: Schema.String,
      id: Schema.optional(Schema.String),
      kind: LibraryItemKind,
      folder: Schema.optional(Schema.String),
      title: Schema.String,
      content: Schema.String,
      pinned: Schema.optional(Schema.Boolean)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, id, kind, folder, title, content, pinned }) =>
    sendMethodJson("POST", `/api/projects/${encodeURIComponent(projectId)}/library`, {
      ...(id !== undefined ? { id } : {}),
      kind,
      ...(folder !== undefined ? { folder } : {}),
      title,
      content,
      ...(pinned !== undefined ? { pinned } : {})
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

const bytesToBase64Browser = (bytes: Uint8Array): string => {
  const chunkSize = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

export class UploadLibraryFileCommand extends Command.Service<UploadLibraryFileCommand>()(
  "openagents/UploadLibraryFile",
  {
    args: {
      projectId: Schema.String,
      fileName: Schema.String,
      mimeType: Schema.String,
      file: Schema.Unknown,
      folder: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, fileName, mimeType, file, folder }) =>
    Effect.promise(async () => {
      try {
        if (!(file instanceof Blob)) {
          return CommandAck.Failed({ message: "Selected file could not be read." })
        }
        const buf = new Uint8Array(await file.arrayBuffer())
        const dataBase64 = bytesToBase64Browser(buf)
        const res = await defaultApiHttpBoundary.fetch(`/api/projects/${encodeURIComponent(projectId)}/library/upload`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            fileName,
            mimeType,
            dataBase64,
            ...(folder !== undefined ? { folder } : {})
          })
        })
        if (!res.ok) {
          return CommandAck.Failed({
            message: await parseHttpErrorMessage(res, `Upload failed (HTTP ${res.status})`, {
              appendStatusToFallback: false
            })
          })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class AddLibraryCommentCommand extends Command.Service<AddLibraryCommentCommand>()(
  "openagents/AddLibraryComment",
  {
    args: {
      projectId: Schema.String,
      itemId: Schema.String,
      text: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, itemId, text }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/library/${encodeURIComponent(itemId)}/comments`,
      { text }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class DeleteLibraryItemCommand extends Command.Service<DeleteLibraryItemCommand>()(
  "openagents/DeleteLibraryItem",
  {
    args: {
      projectId: Schema.String,
      itemId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, itemId }) =>
    sendMethodJson(
      "DELETE",
      `/api/projects/${encodeURIComponent(projectId)}/library/${encodeURIComponent(itemId)}`
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class UpsertRoutineCommand extends Command.Service<UpsertRoutineCommand>()(
  "openagents/UpsertRoutine",
  {
    args: {
      projectId: Schema.String,
      id: Schema.optional(Schema.String),
      name: Schema.String,
      scheduleLabel: Schema.optional(Schema.String),
      cronExpression: Schema.optional(Schema.String),
      prompt: Schema.String,
      enabled: Schema.optional(Schema.Boolean)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, id, name, scheduleLabel, cronExpression, prompt, enabled }) =>
    sendMethodJson("POST", `/api/projects/${encodeURIComponent(projectId)}/routines`, {
      ...(id !== undefined ? { id } : {}),
      name,
      ...(scheduleLabel !== undefined ? { scheduleLabel } : {}),
      ...(cronExpression !== undefined ? { cronExpression } : {}),
      prompt,
      ...(enabled !== undefined ? { enabled } : {})
    })
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class ToggleRoutineCommand extends Command.Service<ToggleRoutineCommand>()(
  "openagents/ToggleRoutine",
  {
    args: {
      projectId: Schema.String,
      routineId: Schema.String,
      enabled: Schema.Boolean
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, routineId, enabled }) =>
    sendMethodJson(
      "PATCH",
      `/api/projects/${encodeURIComponent(projectId)}/routines/${encodeURIComponent(routineId)}`,
      { enabled }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class RunRoutineNowCommand extends Command.Service<RunRoutineNowCommand>()(
  "openagents/RunRoutineNow",
  {
    args: {
      projectId: Schema.String,
      routineId: Schema.String
    },
    success: SpawnProjectThreadAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = ({
    projectId,
    routineId
  }: {
    readonly projectId: string
    readonly routineId: string
  }): Effect.Effect<SpawnProjectThreadAck> =>
    Effect.promise(async (): Promise<SpawnProjectThreadAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(projectId)}/routines/${encodeURIComponent(routineId)}/run`,
          { method: "POST" }
        )
        if (!res.ok) {
          return SpawnProjectThreadAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, ThreadEnvelopeSchema)
        if (!data.thread) return SpawnProjectThreadAck.Failed({ message: "Missing thread in response." })
        return SpawnProjectThreadAck.Spawned({ thread: data.thread })
      } catch (err) {
        return SpawnProjectThreadAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => RunRoutineNowCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(({ projectId }) =>
    Effect.succeed(SpawnProjectThreadAck.Spawned({ thread: noopThreadSummary(projectId, "Routine Run") }))
  )
}

export class DeleteRoutineCommand extends Command.Service<DeleteRoutineCommand>()(
  "openagents/DeleteRoutine",
  {
    args: {
      projectId: Schema.String,
      routineId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, routineId }) =>
    sendMethodJson(
      "DELETE",
      `/api/projects/${encodeURIComponent(projectId)}/routines/${encodeURIComponent(routineId)}`
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class ToggleConnectorCommand extends Command.Service<ToggleConnectorCommand>()(
  "openagents/ToggleConnector",
  {
    args: {
      projectId: Schema.String,
      connectorSlug: Schema.String,
      enabled: Schema.Boolean,
      name: Schema.optional(Schema.String),
      category: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, connectorSlug, enabled, name, category, description }) =>
    sendMethodJson(
      "PUT",
      `/api/projects/${encodeURIComponent(projectId)}/connectors/${encodeURIComponent(connectorSlug)}`,
      {
        enabled,
        ...(name !== undefined ? { name } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(description !== undefined ? { description } : {})
      }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class UpdateProjectMemoryCommand extends Command.Service<UpdateProjectMemoryCommand>()(
  "openagents/UpdateProjectMemory",
  {
    args: {
      projectId: Schema.String,
      mode: Schema.Literals(["replace", "instruction"]),
      text: Schema.String
    },
    success: SaveProjectAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, mode, text }) =>
    Effect.promise(async (): Promise<SaveProjectAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/projects/${encodeURIComponent(projectId)}/memory`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode, text })
        })
        if (!res.ok) {
          return SaveProjectAck.Failed({
            message: await extractErrorMessage(res, `HTTP ${res.status}`)
          })
        }
        const data = await decodeResponseJson(res, ProjectEnvelopeSchema)
        if (!data.project) return SaveProjectAck.Failed({ message: "Missing project in response." })
        return SaveProjectAck.Saved({ project: data.project })
      } catch (err) {
        return SaveProjectAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )
  static readonly layerNoop = this.toLayer(({ projectId, text }) =>
    Effect.succeed(
      SaveProjectAck.Saved({ project: noopProjectRecord({ id: projectId, name: "Project", memoryDoc: text }) })
    )
  )
}

export const OpenExternalLinkCommand = Command.make(
  "openagents/OpenExternalLink",
  { args: { url: Schema.String }, mode: "switch" },
  ({ url }) =>
    Effect.sync(() => {
      const trimmed = url.trim()
      if (!trimmed.startsWith("https://")) return Component.noop
      if (isDesktopHost()) {
        void openDesktopExternalUrl(trimmed)
      } else if (typeof window !== "undefined") {
        window.open(trimmed, "_blank", "noopener,noreferrer")
      }
      return Component.noop
    })
)

export class RespondMcpElicitationCommand extends Command.Service<RespondMcpElicitationCommand>()(
  "openagents/RespondMcpElicitation",
  {
    args: {
      sessionId: Schema.String,
      projectId: Schema.optional(Schema.String),
      connectorId: Schema.optional(Schema.String),
      toolName: Schema.optional(Schema.String),
      requestKey: Schema.String,
      mode: Schema.Literals(["form", "url", "oauth"]),
      action: Schema.Literals(["accept", "decline", "cancel"]),
      contentJson: Schema.optional(Schema.String),
      requestState: Schema.optional(Schema.String),
      toolArgumentsJson: Schema.optional(Schema.String),
      running: Schema.optional(Schema.Boolean),
      activeTurn: Schema.optional(Schema.Number)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly projectId?: string | undefined
    readonly connectorId?: string | undefined
    readonly toolName?: string | undefined
    readonly requestKey: string
    readonly mode: "form" | "url" | "oauth"
    readonly action: "accept" | "decline" | "cancel"
    readonly contentJson?: string | undefined
    readonly requestState?: string | undefined
    readonly toolArgumentsJson?: string | undefined
    readonly running?: boolean | undefined
    readonly activeTurn?: number | undefined
  }): Effect.Effect<CommandAck> =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        let parsedContent: Record<string, unknown> | undefined
        if (args.contentJson && args.contentJson.trim().length > 0) {
          try {
            const raw = JSON.parse(args.contentJson) as unknown
            if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
              parsedContent = raw as Record<string, unknown>
            }
          } catch {
            // ignore non-object contentJson
          }
        }

        if (args.mode === "oauth" && args.action === "accept") {
          const callbackUrl =
            typeof parsedContent?.["callbackUrl"] === "string"
              ? parsedContent["callbackUrl"].trim()
              : ""
          if (callbackUrl.length > 0) {
            const res = await defaultApiHttpBoundary.fetch("/api/mcp/oauth/complete-url", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ callbackUrl })
            })
            if (!res.ok) {
              return CommandAck.Failed({
                message: await extractErrorMessage(res, `HTTP ${res.status}`)
              })
            }
          }
          if (args.sessionId.trim().length > 0) {
            const note = `Completed MCP OAuth login for ${args.connectorId ?? args.requestKey}. Continue with the previous request.`
            const endpoint = args.running
              ? `/api/sessions/${encodeURIComponent(args.sessionId)}/steer`
              : `/api/sessions/${encodeURIComponent(args.sessionId)}/turn`
            const body = args.running
              ? { steer: note, turn: args.activeTurn ?? 1 }
              : {
                  task: note,
                  ...(args.projectId ? { projectId: args.projectId } : {})
                }
            await defaultApiHttpBoundary.fetch(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body)
            }).catch(() => undefined)
          }
          return CommandAck.Ok()
        }

        if (
          args.projectId &&
          args.connectorId &&
          args.toolName &&
          args.requestState &&
          args.requestState.trim().length > 0
        ) {
          let toolArgs: Record<string, unknown> = {}
          if (args.toolArgumentsJson) {
            try {
              const raw = JSON.parse(args.toolArgumentsJson) as unknown
              if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
                toolArgs = raw as Record<string, unknown>
              }
            } catch {
              // keep empty toolArgs
            }
          }
          const callRes = await defaultApiHttpBoundary.fetch(
            `/api/projects/${encodeURIComponent(args.projectId)}/mcp/call`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                connectorId: args.connectorId,
                toolName: args.toolName,
                arguments: toolArgs,
                requestState: args.requestState,
                inputResponses: {
                  [args.requestKey]: {
                    action: args.action,
                    ...(args.action === "accept" && parsedContent !== undefined
                      ? { content: parsedContent }
                      : {})
                  }
                },
                ...(args.sessionId.trim().length > 0 ? { conversationId: args.sessionId } : {})
              })
            }
          )
          if (!callRes.ok && callRes.status !== 202) {
            return CommandAck.Failed({
              message: await extractErrorMessage(callRes, `HTTP ${callRes.status}`)
            })
          }
        }

        if (args.sessionId.trim().length > 0) {
          const summary =
            args.action === "accept"
              ? `[MCP elicitation accepted: ${args.requestKey}] ${args.contentJson ?? "{}"}`
              : `[MCP elicitation ${args.action}: ${args.requestKey}]`
          const endpoint = args.running
            ? `/api/sessions/${encodeURIComponent(args.sessionId)}/steer`
            : `/api/sessions/${encodeURIComponent(args.sessionId)}/turn`
          const body = args.running
            ? { steer: summary, turn: args.activeTurn ?? 1 }
            : {
                task: summary,
                ...(args.projectId ? { projectId: args.projectId } : {})
              }
          await defaultApiHttpBoundary.fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
          }).catch(() => undefined)
        }

        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) =>
    RespondMcpElicitationCommand.runBrowser(args)
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class CallMcpAppToolCommand extends Command.Service<CallMcpAppToolCommand>()(
  "openagents/CallMcpAppTool",
  {
    args: {
      sessionId: Schema.String,
      projectId: Schema.optional(Schema.String),
      connectorId: Schema.optional(Schema.String),
      toolName: Schema.String,
      argumentsJson: Schema.String,
      running: Schema.optional(Schema.Boolean),
      activeTurn: Schema.optional(Schema.Number)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly projectId?: string | undefined
    readonly connectorId?: string | undefined
    readonly toolName: string
    readonly argumentsJson: string
    readonly running?: boolean | undefined
    readonly activeTurn?: number | undefined
  }): Effect.Effect<CommandAck> =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        let parsedArgs: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(args.argumentsJson) as unknown
          if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
            parsedArgs = raw as Record<string, unknown>
          }
        } catch {
          // keep empty args
        }

        if (args.projectId && args.connectorId) {
          const res = await defaultApiHttpBoundary.fetch(
            `/api/projects/${encodeURIComponent(args.projectId)}/mcp/call`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                connectorId: args.connectorId,
                toolName: args.toolName,
                arguments: parsedArgs,
                ...(args.sessionId.trim().length > 0 ? { conversationId: args.sessionId } : {})
              })
            }
          )
          if (!res.ok && res.status !== 202) {
            return CommandAck.Failed({
              message: await extractErrorMessage(res, `HTTP ${res.status}`)
            })
          }
          return CommandAck.Ok()
        }

        if (args.sessionId.trim().length > 0) {
          const prompt = `[MCP App tool call approved: ${args.toolName}] ${args.argumentsJson}`
          const endpoint = args.running
            ? `/api/sessions/${encodeURIComponent(args.sessionId)}/steer`
            : `/api/sessions/${encodeURIComponent(args.sessionId)}/turn`
          const body = args.running
            ? { steer: prompt, turn: args.activeTurn ?? 1 }
            : {
                task: prompt,
                ...(args.projectId ? { projectId: args.projectId } : {})
              }
          const res = await defaultApiHttpBoundary.fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
          })
          if (!res.ok) {
            return CommandAck.Failed({
              message: await extractErrorMessage(res, `HTTP ${res.status}`)
            })
          }
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => CallMcpAppToolCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class StartWorkflowRunCommand extends Command.Service<StartWorkflowRunCommand>()(
  "openagents/StartWorkflowRun",
  {
    args: {
      projectId: Schema.String,
      workflowId: Schema.String,
      payload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      title: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, workflowId, payload, title }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/workflows/${encodeURIComponent(workflowId)}/runs`,
      {
        ...(payload !== undefined ? { payload } : {}),
        ...(title !== undefined ? { title } : {})
      }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class ResumeWorkflowRunCommand extends Command.Service<ResumeWorkflowRunCommand>()(
  "openagents/ResumeWorkflowRun",
  {
    args: {
      projectId: Schema.String,
      runId: Schema.String
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, runId }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/workflows/runs/${encodeURIComponent(runId)}/resume`,
      {}
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class CancelWorkflowRunCommand extends Command.Service<CancelWorkflowRunCommand>()(
  "openagents/CancelWorkflowRun",
  {
    args: {
      projectId: Schema.String,
      runId: Schema.String,
      reason: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, runId, reason }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/workflows/runs/${encodeURIComponent(runId)}/cancel`,
      reason !== undefined ? { reason } : {}
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class AnswerWorkflowQuestionCommand extends Command.Service<AnswerWorkflowQuestionCommand>()(
  "openagents/AnswerWorkflowQuestion",
  {
    args: {
      projectId: Schema.String,
      runId: Schema.String,
      stepName: Schema.String,
      choice: Schema.String,
      reason: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, runId, stepName, choice, reason }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/workflows/runs/${encodeURIComponent(runId)}/questions/${encodeURIComponent(stepName)}/answer`,
      {
        choice,
        ...(reason !== undefined ? { reason } : {})
      }
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class WithdrawWorkflowQuestionCommand extends Command.Service<WithdrawWorkflowQuestionCommand>()(
  "openagents/WithdrawWorkflowQuestion",
  {
    args: {
      projectId: Schema.String,
      runId: Schema.String,
      stepName: Schema.String,
      reason: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, runId, stepName, reason }) =>
    sendMethodJson(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/workflows/runs/${encodeURIComponent(runId)}/questions/${encodeURIComponent(stepName)}/withdraw`,
      reason !== undefined ? { reason } : {}
    )
  )
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const WorkflowCommandsBrowser = Layer.mergeAll(
  StartWorkflowRunCommand.layerBrowser,
  ResumeWorkflowRunCommand.layerBrowser,
  CancelWorkflowRunCommand.layerBrowser,
  AnswerWorkflowQuestionCommand.layerBrowser,
  WithdrawWorkflowQuestionCommand.layerBrowser
)

export const WorkflowCommandsNoop = Layer.mergeAll(
  StartWorkflowRunCommand.layerNoop,
  ResumeWorkflowRunCommand.layerNoop,
  CancelWorkflowRunCommand.layerNoop,
  AnswerWorkflowQuestionCommand.layerNoop,
  WithdrawWorkflowQuestionCommand.layerNoop
)

export const MultiModelLaunchedSessionSchema = Schema.Struct({
  sessionId: Schema.String,
  title: Schema.String,
  branchName: Schema.String,
  model: Schema.String,
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  executionTarget: Schema.String,
  desktopHostId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String)
})
export type MultiModelLaunchedSession = typeof MultiModelLaunchedSessionSchema.Type

export const MultiModelLaunchAck = UiSchema.TaggedEnum({
  Launched: {
    sessions: Schema.Array(MultiModelLaunchedSessionSchema)
  },
  Failed: {
    message: Schema.String
  }
})
export type MultiModelLaunchAck = typeof MultiModelLaunchAck.Type

export class SwitchProviderCommand extends Command.Service<SwitchProviderCommand>()(
  "openagents/SwitchProvider",
  {
    args: {
      sessionId: Schema.String,
      model: Schema.String,
      providerAccountId: Schema.optional(Schema.String),
      harness: Schema.optional(ProviderHarnessSchema),
      effort: Schema.optional(Schema.String),
      tokenBudget: Schema.optional(Schema.Number),
      modelContextWindow: Schema.optional(Schema.Number),
      stopActiveTurn: Schema.optional(Schema.Boolean),
      continuePrompt: Schema.optional(Schema.String)
    },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly model: string
    readonly providerAccountId?: string | undefined
    readonly harness?: ProviderHarness | undefined
    readonly effort?: string | undefined
    readonly tokenBudget?: number | undefined
    readonly modelContextWindow?: number | undefined
    readonly stopActiveTurn?: boolean | undefined
    readonly continuePrompt?: string | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson("POST", `/api/sessions/${encodeURIComponent(args.sessionId)}/switch-provider`, {
      model: args.model,
      ...(args.providerAccountId !== undefined && args.providerAccountId.length > 0
        ? { providerAccountId: args.providerAccountId }
        : {}),
      ...(args.harness !== undefined ? { harness: args.harness } : {}),
      ...(args.effort !== undefined && args.effort.length > 0 ? { effort: args.effort } : {}),
      ...(args.tokenBudget !== undefined ? { tokenBudget: args.tokenBudget } : {}),
      ...(args.modelContextWindow !== undefined
        ? { modelContextWindow: args.modelContextWindow }
        : {}),
      ...(args.stopActiveTurn !== undefined ? { stopActiveTurn: args.stopActiveTurn } : {}),
      ...(args.continuePrompt !== undefined && args.continuePrompt.length > 0
        ? { continuePrompt: args.continuePrompt }
        : {})
    })

  static readonly layerBrowser = this.toLayer((args) => SwitchProviderCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class SwitchRuntimeCommand extends Command.Service<SwitchRuntimeCommand>()(
  "openagents/SwitchRuntime",
  {
    args: {
      sessionId: Schema.String,
      targetRuntimeId: Schema.String,
      targetModel: Schema.optional(Schema.String),
      targetEffort: Schema.optional(Schema.String),
      targetExecutionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
      targetDesktopHostId: Schema.optional(Schema.String),
      tokenCap: Schema.optional(Schema.Number),
      stopActiveTurn: Schema.optional(Schema.Boolean),
      continuePrompt: Schema.optional(Schema.String),
      checkoutRemotePrBranch: Schema.optional(Schema.Boolean)
    },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly targetRuntimeId: string
    readonly targetModel?: string | undefined
    readonly targetEffort?: string | undefined
    readonly targetExecutionTarget?: "cloud" | "desktop" | undefined
    readonly targetDesktopHostId?: string | undefined
    readonly tokenCap?: number | undefined
    readonly stopActiveTurn?: boolean | undefined
    readonly continuePrompt?: string | undefined
    readonly checkoutRemotePrBranch?: boolean | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson("POST", `/api/sessions/${encodeURIComponent(args.sessionId)}/switch-runtime`, {
      targetRuntimeId: args.targetRuntimeId,
      ...(args.targetModel !== undefined && args.targetModel.length > 0
        ? { targetModel: args.targetModel }
        : {}),
      ...(args.targetEffort !== undefined && args.targetEffort.length > 0
        ? { targetEffort: args.targetEffort }
        : {}),
      ...(args.targetExecutionTarget !== undefined
        ? { targetExecutionTarget: args.targetExecutionTarget }
        : {}),
      ...(args.targetDesktopHostId !== undefined && args.targetDesktopHostId.length > 0
        ? { targetDesktopHostId: args.targetDesktopHostId }
        : {}),
      ...(args.tokenCap !== undefined ? { tokenCap: args.tokenCap } : {}),
      ...(args.stopActiveTurn !== undefined ? { stopActiveTurn: args.stopActiveTurn } : {}),
      ...(args.continuePrompt !== undefined && args.continuePrompt.length > 0
        ? { continuePrompt: args.continuePrompt }
        : {}),
      ...(args.checkoutRemotePrBranch !== undefined
        ? { checkoutRemotePrBranch: args.checkoutRemotePrBranch }
        : {})
    })

  static readonly layerBrowser = this.toLayer((args) => SwitchRuntimeCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export class HandoffTargetCommand extends Command.Service<HandoffTargetCommand>()(
  "openagents/HandoffTarget",
  {
    args: {
      sessionId: Schema.String,
      target: Schema.Literals(["cloud", "desktop"]),
      desktopHostId: Schema.optional(Schema.String),
      branchName: Schema.optional(Schema.String),
      repo: Schema.optional(Schema.String),
      pushBranch: Schema.optional(Schema.Boolean),
      tokenBudget: Schema.optional(Schema.Number)
    },
    success: CommandAck,
    mode: "switch"
  }
) {
  static readonly runBrowser = (args: {
    readonly sessionId: string
    readonly target: "cloud" | "desktop"
    readonly desktopHostId?: string | undefined
    readonly branchName?: string | undefined
    readonly repo?: string | undefined
    readonly pushBranch?: boolean | undefined
    readonly tokenBudget?: number | undefined
  }): Effect.Effect<CommandAck> =>
    sendJson("POST", `/api/sessions/${encodeURIComponent(args.sessionId)}/handoff-target`, {
      target: args.target,
      ...(args.desktopHostId !== undefined && args.desktopHostId.length > 0
        ? { desktopHostId: args.desktopHostId }
        : {}),
      ...(args.branchName !== undefined && args.branchName.length > 0
        ? { branchName: args.branchName }
        : {}),
      ...(args.repo !== undefined && args.repo.length > 0 ? { repo: args.repo } : {}),
      ...(args.pushBranch !== undefined ? { pushBranch: args.pushBranch } : {}),
      ...(args.tokenBudget !== undefined ? { tokenBudget: args.tokenBudget } : {})
    })

  static readonly layerBrowser = this.toLayer((args) => HandoffTargetCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const LaunchMultiModelTargetArg = Schema.Struct({
  model: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  effort: Schema.optional(Schema.String),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})

export class LaunchMultiModelCommand extends Command.Service<LaunchMultiModelCommand>()(
  "openagents/LaunchMultiModel",
  {
    args: {
      prompt: Schema.String,
      targets: Schema.Array(LaunchMultiModelTargetArg),
      title: Schema.optional(Schema.String),
      baseBranch: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.String),
      mode: Schema.optional(Schema.String),
      gated: Schema.optional(Schema.Boolean),
      environmentId: Schema.optional(Schema.String),
      teamId: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String),
      repos: Schema.optional(Schema.Array(EnvironmentRepo)),
      setupCommand: Schema.optional(Schema.String),
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
      contextChips: Schema.optional(Schema.Array(ContextChipRecord))
    },
    success: MultiModelLaunchAck,
    mode: "queue"
  }
) {
  static readonly runBrowser = (args: {
    readonly prompt: string
    readonly targets: ReadonlyArray<typeof LaunchMultiModelTargetArg.Type>
    readonly title?: string | undefined
    readonly baseBranch?: string | undefined
    readonly effort?: string | undefined
    readonly mode?: string | undefined
    readonly gated?: boolean | undefined
    readonly environmentId?: string | undefined
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
    readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
    readonly setupCommand?: string | undefined
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
    readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
  }): Effect.Effect<MultiModelLaunchAck> =>
    Effect.promise(async (): Promise<MultiModelLaunchAck> => {
      const url = "/api/sessions/multi-model-launch"
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(args)
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          const extracted = extractMessageFromRawBody(text)
          return MultiModelLaunchAck.Failed({
            message: extracted || res.statusText || `HTTP ${res.status}`
          })
        }
        const raw = await decodeResponseJson(res, MultiModelLaunchEnvelopeSchema)
        const decoded = Schema.decodeUnknownOption(Schema.Array(MultiModelLaunchedSessionSchema))(
          raw.launched ?? []
        )
        return MultiModelLaunchAck.Launched({
          sessions: decoded._tag === "Some" ? [...decoded.value] : []
        })
      } catch (err) {
        return MultiModelLaunchAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) => LaunchMultiModelCommand.runBrowser(args))
  static readonly layerNoop = this.toLayer(({ targets }) =>
    Effect.succeed(
      MultiModelLaunchAck.Launched({
        sessions: targets.map((t, idx) => ({
          sessionId: `multi-${idx + 1}`,
          title: t.label ?? t.runtimeLabel ?? t.model ?? t.runtimeId ?? `target-${idx + 1}`,
          branchName: `oa/compare-${idx + 1}`,
          model: t.model ?? t.runtimeId ?? "",
          ...(t.providerAccountId !== undefined ? { providerAccountId: t.providerAccountId } : {}),
          ...(t.runtimeId !== undefined ? { runtimeId: t.runtimeId } : {}),
          ...(t.runtimeKind !== undefined ? { runtimeKind: t.runtimeKind } : {}),
          ...(t.runtimeLabel !== undefined ? { runtimeLabel: t.runtimeLabel } : {}),
          ...(t.harness !== undefined ? { harness: t.harness } : {}),
          executionTarget: t.executionTarget ?? "cloud"
        }))
      })
    )
  )
}

export class ResetCloudSyncCommand extends Command.Service<ResetCloudSyncCommand>()(
  "openagents/ResetCloudSync",
  {
    args: {},
    success: CommandAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
  static readonly layerNoop = this.toLayer(() => Effect.succeed(CommandAck.Ok()))
}

export const SessionCommandsBrowser = Layer.mergeAll(
  StartTurnCommand.layerBrowser,
  EnqueueTurnCommand.layerBrowser,
  EditQueuedTurnCommand.layerBrowser,
  RemoveQueuedTurnCommand.layerBrowser,
  PromoteQueuedTurnCommand.layerBrowser,
  ApproveCommand.layerBrowser,
  SteerCommand.layerBrowser,
  StopCommand.layerBrowser,
  SwitchProviderCommand.layerBrowser,
  SwitchRuntimeCommand.layerBrowser,
  HandoffTargetCommand.layerBrowser,
  LaunchMultiModelCommand.layerBrowser,
  CreateConversationCommand.layerBrowser,
  UpdateConversationMetaCommand.layerBrowser,
  SaveEnvironmentCommand.layerBrowser,
  DeleteEnvironmentCommand.layerBrowser,
  DisconnectGitHubCommand.layerBrowser,
  MintDesktopTokenCommand.layerBrowser,
  RevokeDesktopHostCommand.layerBrowser,
  StartMagicAuthCommand.layerBrowser,
  VerifyMagicAuthCommand.layerBrowser,
  LogoutCommand.layerBrowser,
  ResetCloudSyncCommand.layerBrowser,
  CreateTeamCommand.layerBrowser,
  UpdateTeamCommand.layerBrowser,
  InviteTeamMemberCommand.layerBrowser,
  UpdateTeamMemberRoleCommand.layerBrowser,
  RemoveTeamMemberCommand.layerBrowser,
  AcceptTeamInvitationCommand.layerBrowser,
  RevokeTeamInvitationCommand.layerBrowser,
  SaveProjectCommand.layerBrowser,
  ArchiveProjectCommand.layerBrowser,
  DeleteProjectCommand.layerBrowser,
  SendCoordinatorMessageCommand.layerBrowser,
  LaunchCoordinatorPlanCommand.layerBrowser,
  AnswerProjectThreadCommand.layerBrowser,
  SpawnProjectThreadCommand.layerBrowser,
  PatchProjectThreadCommand.layerBrowser,
  UpsertPullRequestCommand.layerBrowser,
  SyncProjectPullRequestsCommand.layerBrowser,
  MergePullRequestCommand.layerBrowser,
  PatchPullRequestCommand.layerBrowser,
  UpsertLibraryItemCommand.layerBrowser,
  UploadLibraryFileCommand.layerBrowser,
  AddLibraryCommentCommand.layerBrowser,
  DeleteLibraryItemCommand.layerBrowser,
  UpsertRoutineCommand.layerBrowser,
  ToggleRoutineCommand.layerBrowser,
  RunRoutineNowCommand.layerBrowser,
  DeleteRoutineCommand.layerBrowser,
  ToggleConnectorCommand.layerBrowser,
  UpsertProjectMcpConnectorCommand.layerBrowser,
  DeleteProjectMcpConnectorCommand.layerBrowser,
  StartProjectMcpOAuthCommand.layerBrowser,
  RespondMcpElicitationCommand.layerBrowser,
  CallMcpAppToolCommand.layerBrowser,
  UpdateProjectMemoryCommand.layerBrowser,
  WorkflowCommandsBrowser,
  DesktopCommandsWeb,
  DiagnosticsCommandsBrowser,
  ProviderAccountCommandsBrowser,
  RuntimeCommandsBrowser,
  BrowserSessionCommandsBrowser,
  ConsumerAppsCommandsBrowser,
  SovereignIdentityCommandsBrowser,
  MobilePushCommandsBrowser,
  SourceControlCommandsBrowser
)

export const SessionCommandsNoop = Layer.mergeAll(
  TeamDocsNoop,
  StartTurnCommand.layerNoop,
  EnqueueTurnCommand.layerNoop,
  EditQueuedTurnCommand.layerNoop,
  RemoveQueuedTurnCommand.layerNoop,
  PromoteQueuedTurnCommand.layerNoop,
  ApproveCommand.layerNoop,
  SteerCommand.layerNoop,
  StopCommand.layerNoop,
  SwitchProviderCommand.layerNoop,
  SwitchRuntimeCommand.layerNoop,
  HandoffTargetCommand.layerNoop,
  LaunchMultiModelCommand.layerNoop,
  CreateConversationCommand.layerNoop,
  UpdateConversationMetaCommand.layerNoop,
  SaveEnvironmentCommand.layerNoop,
  DeleteEnvironmentCommand.layerNoop,
  DisconnectGitHubCommand.layerNoop,
  MintDesktopTokenCommand.layerNoop,
  RevokeDesktopHostCommand.layerNoop,
  StartMagicAuthCommand.layerNoop,
  VerifyMagicAuthCommand.layerNoop,
  LogoutCommand.layerNoop,
  ResetCloudSyncCommand.layerNoop,
  CreateTeamCommand.layerNoop,
  UpdateTeamCommand.layerNoop,
  InviteTeamMemberCommand.layerNoop,
  UpdateTeamMemberRoleCommand.layerNoop,
  RemoveTeamMemberCommand.layerNoop,
  AcceptTeamInvitationCommand.layerNoop,
  RevokeTeamInvitationCommand.layerNoop,
  SaveProjectCommand.layerNoop,
  ArchiveProjectCommand.layerNoop,
  DeleteProjectCommand.layerNoop,
  SendCoordinatorMessageCommand.layerNoop,
  LaunchCoordinatorPlanCommand.layerNoop,
  AnswerProjectThreadCommand.layerNoop,
  SpawnProjectThreadCommand.layerNoop,
  PatchProjectThreadCommand.layerNoop,
  UpsertPullRequestCommand.layerNoop,
  SyncProjectPullRequestsCommand.layerNoop,
  MergePullRequestCommand.layerNoop,
  PatchPullRequestCommand.layerNoop,
  UpsertLibraryItemCommand.layerNoop,
  UploadLibraryFileCommand.layerNoop,
  AddLibraryCommentCommand.layerNoop,
  DeleteLibraryItemCommand.layerNoop,
  UpsertRoutineCommand.layerNoop,
  ToggleRoutineCommand.layerNoop,
  RunRoutineNowCommand.layerNoop,
  DeleteRoutineCommand.layerNoop,
  ToggleConnectorCommand.layerNoop,
  UpsertProjectMcpConnectorCommand.layerNoop,
  DeleteProjectMcpConnectorCommand.layerNoop,
  StartProjectMcpOAuthCommand.layerNoop,
  RespondMcpElicitationCommand.layerNoop,
  CallMcpAppToolCommand.layerNoop,
  UpdateProjectMemoryCommand.layerNoop,
  WorkflowCommandsNoop,
  DesktopCommandsWeb,
  DiagnosticsCommandsNoop,
  ProviderAccountCommandsNoop,
  RuntimeCommandsNoop,
  BrowserSessionCommandsNoop,
  ConsumerAppsCommandsNoop,
  SovereignIdentityCommandsNoop,
  MobilePushCommandsNoop,
  SourceControlCommandsNoop
)
