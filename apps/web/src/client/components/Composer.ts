import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  CANONICAL_AGENT_Q_MODEL_ID,
  isCanonicalAgentQModelId
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  buildTaskWithComposerContext,
  ComposerDispatchMode,
  ComposerMentionFile,
  ComposerMentionPr,
  ComposerMentionThread,
  ComposerSlashCommandName,
  ComposerTBenchTaskOption,
  PromptStashEntry
} from "@openagentsinc/shared/composer.ts"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { WorkspaceModeKind } from "@openagentsinc/shared/briefings.ts"
import { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import { isWebExtendedWorkspaceUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import { parseSessionMention } from "@openagentsinc/shared/introspect.ts"
import { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment,
  QueuedTurnItem
} from "@openagentsinc/shared/wire.ts"
import { getDefaultOfflineOutbox } from "../services/OfflineOutbox.ts"
import { sessionControlService } from "../services/SessionControlService.ts"
import { dispatchComposerDraft } from "@openagentsinc/ui/composer/prosemirror"
import {
  buildComposerModelOptions,
  OAComposerRuntimeOptionSchema,
  OAEffortLevel,
  OAHandoffHostOption,
  OAModelOptionSchema,
  OARuntimeMode,
  OASelectedModelTarget,
  OAVoiceState
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { ErrorBanner } from "@openagentsinc/ui/ai"
import { SplitRoutingBar } from "./SplitRoutingBar.ts"
import {
  CommandAck,
  EditQueuedTurnCommand,
  EnqueueTurnCommand,
  FocusComposerCommand,
  HandoffTargetCommand,
  LaunchMultiModelCommand,
  MultiModelLaunchAck,
  MultiModelLaunchedSessionSchema,
  PromoteQueuedTurnCommand,
  RemoveQueuedTurnCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand
} from "../commands/SessionCommands.ts"

const focusComposer = () => FocusComposerCommand.make()

const LoadComposerDraftCommand = Command.make(
  "openagents/LoadComposerDraft",
  { args: { sessionId: Schema.String }, mode: "switch" },
  ({ sessionId }) =>
    Effect.promise(async () => {
      if (typeof window === "undefined") return Component.noop
      const draft = await getDefaultOfflineOutbox().loadDraft(sessionId).catch(() => null)
      if (draft && (draft.text.length > 0 || draft.attachments.length > 0)) {
        dispatchComposerDraft(sessionId, draft.text, draft.attachments)
      }
      return Component.noop
    })
)

const SaveComposerDraftCommand = Command.make(
  "openagents/SaveComposerDraft",
  {
    args: {
      sessionId: Schema.String,
      prompt: Schema.String,
      attachments: Schema.Array(ImageAttachment)
    },
    mode: "switch"
  },
  ({ sessionId, prompt, attachments }) =>
    Effect.promise(async () => {
      if (typeof window === "undefined") return Component.noop
      await getDefaultOfflineOutbox()
        .saveDraft(sessionId, { text: prompt, attachments: [...attachments] })
        .catch(() => undefined)
      return Component.noop
    })
)

const ClearComposerDraftCommand = Command.make(
  "openagents/ClearComposerDraft",
  { args: { sessionId: Schema.String }, mode: "queue" },
  ({ sessionId }) =>
    Effect.promise(async () => {
      if (typeof window === "undefined") return Component.noop
      await getDefaultOfflineOutbox().clearDraft(sessionId).catch(() => undefined)
      return Component.noop
    })
)

const SendSessionMentionCommand = Command.make(
  "openagents/SendSessionMention",
  { args: { targetId: Schema.String, body: Schema.String }, mode: "queue" },
  ({ targetId, body }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      const res = await sessionControlService.send({
        sessionId: targetId,
        prompt: body,
        mode: "prompt",
        submit: true
      })
      return res.ok
        ? CommandAck.Ok()
        : CommandAck.Failed({ message: res.error ?? `Failed to send command to ${targetId}` })
    })
)

const toRuntimeMode = (mode: string | undefined, gated: boolean): OARuntimeMode => {
  if (mode === "plan") return "plan"
  if (mode === "ask" || gated) return "approval-required"
  return "full-access"
}

const fromRuntimeMode = (mode: OARuntimeMode): "auto" | "ask" | "plan" => {
  if (mode === "plan") return "plan"
  if (mode === "approval-required") return "ask"
  return "auto"
}

const ComposerHistoryItemProp = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord)
})

export const ComposerProps = Schema.Struct({
  sessionId: Schema.String,
  running: Schema.Boolean,
  activeTurn: Schema.Number,
  messageCount: Schema.optional(Schema.Number),
  centered: Schema.optional(Schema.Boolean),
  isMobile: Schema.optional(Schema.Boolean),
  model: Schema.String,
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  runtimes: Schema.optional(Schema.Array(OAComposerRuntimeOptionSchema)),
  selectedRuntimeId: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(ProviderHarnessSchema),
  effort: Schema.String,
  gated: Schema.Boolean,
  mode: Schema.optional(Schema.String),
  dispatchMode: Schema.optional(ComposerDispatchMode),
  queuedTurns: Schema.optional(Schema.Array(QueuedTurnItem)),
  mentionFiles: Schema.optional(Schema.Array(ComposerMentionFile)),
  mentionPrs: Schema.optional(Schema.Array(ComposerMentionPr)),
  mentionThreads: Schema.optional(Schema.Array(ComposerMentionThread)),
  tbenchTasks: Schema.optional(Schema.Array(ComposerTBenchTaskOption)),
  promptHistory: Schema.optional(Schema.Array(ComposerHistoryItemProp)),
  promptSuggestions: Schema.optional(Schema.Array(Schema.String)),
  initialStashEntries: Schema.optional(Schema.Array(PromptStashEntry)),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  environmentName: Schema.optional(Schema.String),
  environmentRepos: Schema.optional(Schema.Array(EnvironmentRepo)),
  environmentSetupCommand: Schema.optional(Schema.String),
  workspaceMode: Schema.optional(WorkspaceModeKind),
  customModels: Schema.optional(Schema.Array(OAModelOptionSchema)),
  showContextStrip: Schema.optional(Schema.Boolean),
  contextBranchLabel: Schema.optional(Schema.String),
  voiceState: Schema.optional(OAVoiceState),
  voiceDuplexActive: Schema.optional(Schema.Boolean),
  voiceLevel: Schema.optional(Schema.Number),
  voicePartial: Schema.optional(Schema.String),
  voiceError: Schema.optional(Schema.NullOr(Schema.String)),
  allowTargetHandoff: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  desktopHosts: Schema.optional(Schema.Array(OAHandoffHostOption))
})
export type ComposerProps = typeof ComposerProps.Type

export const ComposerModel = Schema.Struct({
  submitting: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type ComposerModel = typeof ComposerModel.Type

export const ComposerMessage = UiSchema.TaggedEnum({
  Submitted: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    action: Schema.optional(ComposerDispatchMode),
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String),
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode
  },
  SubmittedMultiModel: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode,
    targets: Schema.Array(OASelectedModelTarget)
  },
  SettledMultiModel: { result: MultiModelLaunchAck },
  RequestedTargetHandoff: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  SettledTargetHandoff: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String),
    result: CommandAck
  },
  ChangedDraft: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment)
  },
  ClickedStop: {},
  DismissedError: {},
  SettledCommand: { result: CommandAck },
  PickedModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  PickedEffort: { effort: OAEffortLevel },
  PickedRuntimeMode: { mode: OARuntimeMode },
  PickedDispatchMode: { mode: ComposerDispatchMode },
  RequestedSendQueuedNow: { id: Schema.String },
  RequestedRemoveQueued: { id: Schema.String },
  SavedQueuedEdit: {
    id: Schema.String,
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.Array(FileAttachmentRef),
    chips: Schema.Array(ContextChipRecord),
    sendNow: Schema.Boolean
  },
  ExecutedSlashCommand: {
    command: ComposerSlashCommandName,
    args: Schema.String
  },
  UpdatedStashEntries: {
    entries: Schema.Array(PromptStashEntry)
  },
  ClickedEnvironments: {},
  ClickedDictation: {},
  ClickedLiveVoice: {},
  ClickedStopVoice: {}
})
export type ComposerMessage = typeof ComposerMessage.Type

export const ComposerEmit = UiSchema.TaggedEnum({
  ChangedModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ChangedEffort: { effort: Schema.String },
  ChangedMode: { mode: Schema.String },
  ChangedDispatchMode: { mode: ComposerDispatchMode },
  ToggledGated: {},
  RequestedOpenEnvironments: {},
  RequestedToggleDictation: {},
  RequestedToggleLiveVoice: {},
  RequestedStopVoice: {},
  ExecutedSlashCommand: {
    command: ComposerSlashCommandName,
    args: Schema.String
  },
  UpdatedStashEntries: {
    entries: Schema.Array(PromptStashEntry)
  },
  ErrorVisibilityChanged: { hasError: Schema.Boolean },
  SubmittedTask: {
    task: Schema.String,
    attachments: Schema.optional(Schema.Array(ImageAttachment)),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
    messageCount: Schema.Number
  },
  SubmittedSteer: { steer: Schema.String, messageCount: Schema.Number },
  LaunchedMultiModel: {
    sessions: Schema.Array(MultiModelLaunchedSessionSchema)
  },
  HandedOffTarget: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  }
})
export type ComposerEmit = typeof ComposerEmit.Type

/**
 * Live workspace chat composer powered by `OAComposer` (follow-up queue vs. steer,
 * fuzzy mentions & slash commands, inline context chips, prompt stash & history recall,
 * smart large-paste conversion, multi-format attachments, and voice controls).
 */
export const Composer = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEmit
}).make({
  init: ($) =>
    $.set({
      submitting: false,
      error: null
    }).run(
      LoadComposerDraftCommand.make({ sessionId: $.props.sessionId }),
      ...(!$.props.isMobile || $.props.centered ? [focusComposer()] : [])
    ),
  update: {
    ChangedDraft: ($, { prompt, attachments }) =>
      $.run(
        SaveComposerDraftCommand.make({
          sessionId: $.props.sessionId,
          prompt,
          attachments: [...attachments]
        })
      ),
    Submitted: (
      $,
      {
        prompt,
        attachments,
        fileAttachments,
        chips,
        action,
        providerAccountId,
        harness,
        runtimeId,
        runtimeKind,
        runtimeLabel,
        effort,
        runtimeMode
      }
    ) => {
      const text = prompt.trim()
      const files = fileAttachments ?? []
      const contextChips = chips ?? []
      if ($.model.submitting) return $.model

      const sideMatch = /^\/(side|btw)(?:\s+([\s\S]*))?$/i.exec(text)
      if (sideMatch) {
        const slashCmd = sideMatch[1]!.toLowerCase() === "btw" ? "btw" : "side"
        const slashArgs = (sideMatch[2] ?? "").trim()
        return $.evolve({ error: null })
          .emit(ComposerEmit.ExecutedSlashCommand({ command: slashCmd, args: slashArgs }))
          .run(ClearComposerDraftCommand.make({ sessionId: $.props.sessionId }))
      }

      const mention = parseSessionMention(text)
      if (mention !== null) {
        const mentionCmd = Command.map(
          SendSessionMentionCommand.make({ targetId: mention.targetId, body: mention.body }),
          (result) => ComposerMessage.SettledCommand({ result })
        )
        return $.evolve({ submitting: true, error: null }).run(
          mentionCmd,
          ...($.props.isMobile ? [] : [focusComposer()])
        )
      }

      const nextMode = fromRuntimeMode(runtimeMode)
      const nextGated = runtimeMode !== "full-access"
      const resolvedModel = CANONICAL_AGENT_Q_MODEL_ID

      if ($.props.running) {
        const effectiveAction = action ?? $.props.dispatchMode ?? "queue"
        if (effectiveAction === "queue") {
          if (
            text.length === 0 &&
            attachments.length === 0 &&
            files.length === 0 &&
            contextChips.length === 0
          ) {
            return $.model
          }
          const enqueueCmd = Command.map(
            EnqueueTurnCommand.make({
              sessionId: $.props.sessionId,
              task: text,
              ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
              ...(files.length > 0 ? { fileAttachments: [...files] } : {}),
              ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
              model: resolvedModel,
              effort,
              gated: nextGated,
              mode: nextMode,
              ...($.props.environmentId !== undefined
                ? { environmentId: $.props.environmentId }
                : {}),
              ...($.props.teamId !== undefined ? { teamId: $.props.teamId } : {}),
              ...($.props.projectId !== undefined ? { projectId: $.props.projectId } : {})
            }),
            (result) => ComposerMessage.SettledCommand({ result })
          )
          return $.evolve({ submitting: true, error: null }).run(
            ClearComposerDraftCommand.make({ sessionId: $.props.sessionId }),
            enqueueCmd,
            ...($.props.isMobile ? [] : [focusComposer()])
          )
        }

        const steerText =
          files.length > 0 || contextChips.length > 0
            ? buildTaskWithComposerContext({
                prompt: text,
                contextChips,
                fileAttachments: files
              })
            : text
        if (steerText.length === 0) return $.model
        const steerCmd = Command.map(
          SteerCommand.make({
            sessionId: $.props.sessionId,
            steer: steerText,
            turn: $.props.activeTurn
          }),
          (result) => ComposerMessage.SettledCommand({ result })
        )
        return $.evolve({ submitting: true, error: null })
          .emit(
            ComposerEmit.SubmittedSteer({
              steer: text.length > 0 ? text : steerText,
              messageCount: $.props.messageCount ?? 0
            })
          )
          .run(
            ClearComposerDraftCommand.make({ sessionId: $.props.sessionId }),
            steerCmd,
            ...($.props.isMobile ? [] : [focusComposer()])
          )
      }
      if (
        text.length === 0 &&
        attachments.length === 0 &&
        files.length === 0 &&
        contextChips.length === 0
      ) {
        return $.model
      }

      const resolvedProviderAccountId =
        providerAccountId ?? $.props.providerAccountId ?? undefined
      const resolvedHarness = harness ?? $.props.harness
      const resolvedRuntimeId = runtimeId ?? $.props.selectedRuntimeId ?? undefined
      const startCmd = Command.map(
        StartTurnCommand.make({
          sessionId: $.props.sessionId,
          task: text,
          ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
          ...(files.length > 0 ? { fileAttachments: [...files] } : {}),
          ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
          model: resolvedModel,
          effort,
          gated: nextGated,
          mode: nextMode,
          ...(resolvedProviderAccountId ? { providerAccountId: resolvedProviderAccountId } : {}),
          ...(resolvedRuntimeId ? { runtimeId: resolvedRuntimeId } : {}),
          ...(runtimeKind !== undefined ? { runtimeKind } : {}),
          ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
          ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
          environmentId: $.props.environmentId,
          teamId: $.props.teamId,
          projectId: $.props.projectId,
          repos: $.props.environmentRepos,
          setupCommand: $.props.environmentSetupCommand
        }),
        (result) => ComposerMessage.SettledCommand({ result })
      )
      return $.evolve({ submitting: true, error: null })
        .emit(
          ComposerEmit.SubmittedTask({
            task: text,
            ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
            ...(files.length > 0 ? { fileAttachments: [...files] } : {}),
            ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
            messageCount: $.props.messageCount ?? 0
          })
        )
        .run(
          ClearComposerDraftCommand.make({ sessionId: $.props.sessionId }),
          startCmd,
          ...($.props.isMobile ? [] : [focusComposer()])
        )
    },

    SubmittedMultiModel: (
      $,
      { prompt, attachments, fileAttachments, chips, effort, runtimeMode, targets }
    ) => {
      const text = prompt.trim()
      const files = fileAttachments ?? []
      const contextChips = chips ?? []
      if ($.model.submitting || targets.length === 0) return $.model
      if (
        text.length === 0 &&
        attachments.length === 0 &&
        files.length === 0 &&
        contextChips.length === 0
      ) {
        return $.model
      }
      const nextMode = fromRuntimeMode(runtimeMode)
      const nextGated = runtimeMode !== "full-access"
      const onlineHost = ($.props.desktopHosts ?? []).find((h) => h.online)
      const accounts = $.props.providerAccounts ?? []
      const launchTargets = targets.map((t) => {
        const acct = t.providerAccountId
          ? accounts.find((a) => a.providerAccountId === t.providerAccountId)
          : undefined
        const isLocal = t.executionScope === "local_only" || acct?.executionScope === "local_only"
        const hostId = isLocal ? (t.desktopHostId ?? acct?.desktopHostId ?? onlineHost?.id) : undefined
        return {
          model: t.model === "local" ? "" : t.model,
          ...(t.providerAccountId ? { providerAccountId: t.providerAccountId } : {}),
          ...(t.runtimeId ? { runtimeId: t.runtimeId } : {}),
          ...(t.runtimeKind !== undefined ? { runtimeKind: t.runtimeKind } : {}),
          ...(t.runtimeLabel ? { runtimeLabel: t.runtimeLabel } : {}),
          ...(t.harness !== undefined ? { harness: t.harness } : {}),
          effort,
          executionTarget: isLocal ? ("desktop" as const) : ("cloud" as const),
          ...(hostId ? { desktopHostId: hostId } : {}),
          label: t.label
        }
      })
      const launchCmd = Command.map(
        LaunchMultiModelCommand.make({
          prompt: text,
          targets: launchTargets,
          effort,
          mode: nextMode,
          gated: nextGated,
          ...($.props.environmentId !== undefined ? { environmentId: $.props.environmentId } : {}),
          ...($.props.teamId !== undefined ? { teamId: $.props.teamId } : {}),
          ...($.props.projectId !== undefined ? { projectId: $.props.projectId } : {}),
          ...($.props.environmentRepos !== undefined ? { repos: [...$.props.environmentRepos] } : {}),
          ...($.props.environmentSetupCommand !== undefined
            ? { setupCommand: $.props.environmentSetupCommand }
            : {}),
          ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
          ...(files.length > 0 ? { fileAttachments: [...files] } : {}),
          ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {})
        }),
        (result) => ComposerMessage.SettledMultiModel({ result })
      )
      return $.evolve({ submitting: true, error: null }).run(
        ClearComposerDraftCommand.make({ sessionId: $.props.sessionId }),
        launchCmd
      )
    },

    SettledMultiModel: ($, { result }) =>
      result._tag === "Launched"
        ? $.evolve({ submitting: false, error: null }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: false }),
            ComposerEmit.LaunchedMultiModel({ sessions: [...result.sessions] })
          )
        : $.evolve({ submitting: false, error: result.message }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: true })
          ),

    RequestedTargetHandoff: ($, { target, desktopHostId }) =>
      $.evolve({ submitting: true, error: null }).run(
        Command.map(
          HandoffTargetCommand.make({
            sessionId: $.props.sessionId,
            target,
            ...(desktopHostId !== undefined ? { desktopHostId } : {})
          }),
          (result) =>
            ComposerMessage.SettledTargetHandoff({
              target,
              ...(desktopHostId !== undefined ? { desktopHostId } : {}),
              result
            })
        )
      ),

    SettledTargetHandoff: ($, { target, desktopHostId, result }) =>
      result._tag === "Ok"
        ? $.evolve({ submitting: false, error: null }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: false }),
            ComposerEmit.HandedOffTarget({
              target,
              ...(desktopHostId !== undefined ? { desktopHostId } : {})
            })
          )
        : $.evolve({ submitting: false, error: result.message }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: true })
          ),

    RequestedSendQueuedNow: ($, { id }) =>
      $.evolve({ error: null }).run(
        Command.map(
          PromoteQueuedTurnCommand.make({
            sessionId: $.props.sessionId,
            queuedId: id
          }),
          (result) => ComposerMessage.SettledCommand({ result })
        )
      ),

    RequestedRemoveQueued: ($, { id }) =>
      $.evolve({ error: null }).run(
        Command.map(
          RemoveQueuedTurnCommand.make({
            sessionId: $.props.sessionId,
            queuedId: id
          }),
          (result) => ComposerMessage.SettledCommand({ result })
        )
      ),

    SavedQueuedEdit: ($, { id, prompt, attachments, fileAttachments, chips, sendNow }) => {
      const editCmd = Command.map(
        EditQueuedTurnCommand.make({
          sessionId: $.props.sessionId,
          queuedId: id,
          task: prompt,
          attachments: [...attachments],
          fileAttachments: [...fileAttachments],
          contextChips: [...chips]
        }),
        (result) => ComposerMessage.SettledCommand({ result })
      )
      if (sendNow) {
        const promoteCmd = Command.map(
          PromoteQueuedTurnCommand.make({
            sessionId: $.props.sessionId,
            queuedId: id
          }),
          (result) => ComposerMessage.SettledCommand({ result })
        )
        return $.evolve({ error: null }).run(editCmd, promoteCmd)
      }
      return $.evolve({ error: null }).run(editCmd)
    },

    ClickedStop: ($) =>
      $.evolve({ error: null })
        .emit(ComposerEmit.ErrorVisibilityChanged({ hasError: false }))
        .run(
          Command.map(
            StopCommand.make({ sessionId: $.props.sessionId }),
            (result) => ComposerMessage.SettledCommand({ result })
          )
        ),

    DismissedError: ($) =>
      $.evolve({ error: null }).emit(
        ComposerEmit.ErrorVisibilityChanged({ hasError: false })
      ),

    SettledCommand: ($, { result }) =>
      (result._tag === "Ok"
        ? $.evolve({ submitting: false, error: null }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: false })
          )
        : $.evolve({ submitting: false, error: result.message }).emit(
            ComposerEmit.ErrorVisibilityChanged({ hasError: true })
          )
      ).run(...($.props.isMobile ? [] : [focusComposer()])),

    PickedModel: ($, { model, providerAccountId, harness, runtimeId, runtimeKind, runtimeLabel }) =>
      isCanonicalAgentQModelId(model)
        ? $.emit(
            ComposerEmit.ChangedModel({
              model: CANONICAL_AGENT_Q_MODEL_ID,
              ...(providerAccountId !== undefined ? { providerAccountId } : {}),
              ...(harness !== undefined ? { harness } : {}),
              ...(runtimeId !== undefined ? { runtimeId } : {}),
              ...(runtimeKind !== undefined ? { runtimeKind } : {}),
              ...(runtimeLabel !== undefined ? { runtimeLabel } : {})
            })
          )
        : $.model,
    PickedEffort: ($, { effort }) => $.emit(ComposerEmit.ChangedEffort({ effort })),
    PickedRuntimeMode: ($, { mode }) =>
      $.emit(ComposerEmit.ChangedMode({ mode: fromRuntimeMode(mode) })),
    PickedDispatchMode: ($, { mode }) => $.emit(ComposerEmit.ChangedDispatchMode({ mode })),
    ExecutedSlashCommand: ($, { command, args }) =>
      $.emit(ComposerEmit.ExecutedSlashCommand({ command, args })),
    UpdatedStashEntries: ($, { entries }) =>
      $.emit(ComposerEmit.UpdatedStashEntries({ entries })),
    ClickedEnvironments: ($) => $.emit(ComposerEmit.RequestedOpenEnvironments()),
    ClickedDictation: ($) => $.emit(ComposerEmit.RequestedToggleDictation()),
    ClickedLiveVoice: ($) => $.emit(ComposerEmit.RequestedToggleLiveVoice()),
    ClickedStopVoice: ($) => $.emit(ComposerEmit.RequestedStopVoice())
  },
  view: (h, model) => {
    const props = h.props
    const selectedModelId = CANONICAL_AGENT_Q_MODEL_ID
    const runtimeMode = toRuntimeMode(props.mode, props.gated)
    const repos = props.environmentRepos ?? []
    const repoCount = repos.length
    const isKnowledgeMode = props.workspaceMode === "knowledge"
    const envLabel = props.environmentName || (isKnowledgeMode ? "Knowledge Workspace" : "Cloud Sandbox")
    const branchLabel = isKnowledgeMode
      ? undefined
      : props.contextBranchLabel !== undefined
        ? props.contextBranchLabel
        : repoCount === 0
          ? "empty"
          : repoCount === 1
            ? repos[0]!.ref || "main"
            : `${repoCount} repos`
    const baseModels =
      props.customModels && props.customModels.length > 0
        ? props.customModels
        : buildComposerModelOptions(props.providerAccounts, props.runtimes)
    const lockedModels = baseModels.map((m) =>
      isCanonicalAgentQModelId(m.id) ? { ...m, disabled: false } : { ...m, disabled: true }
    )

    return h.div
      .attrs({
        "data-slot": "composer-form",
        "data-workspace-landmark": "composer",
        tabindex: "-1",
        "data-centered": props.centered ? "true" : undefined
      })
      .class(
        props.centered
          ? "w-full px-3 py-1 sm:px-6"
          : "w-full px-3.5 pt-0 pb-1.5 sm:px-6 sm:pb-2"
      )
      .children(
        model.error !== null
          ? h.div.class("mx-auto mb-2.5 w-full max-w-3xl").children(
              ErrorBanner(h, {
                key: `composer-error-${props.sessionId}`,
                props: {
                  rawError: model.error,
                  source: "composer",
                  sessionId: props.sessionId,
                  testId: "composer-error"
                },
                onEmit: {
                  Dismissed: () => ComposerMessage.DismissedError()
                }
              })
            )
          : null,

        SplitRoutingBar(h, {
          key: "chat-split-routing-bar",
          props: {
            sessionId: props.sessionId,
            selectedModel: selectedModelId
          }
        }),

        OAComposer(h, {
          key: "chat-oa-composer",
          props: {
            sessionId: props.sessionId,
            models: lockedModels,
            ...(props.providerAccounts !== undefined
              ? { providerAccounts: [...props.providerAccounts] }
              : {}),
            ...(props.providerAccountId !== undefined
              ? { providerAccountId: props.providerAccountId }
              : {}),
            ...(props.runtimes !== undefined ? { runtimes: [...props.runtimes] } : {}),
            ...(props.selectedRuntimeId !== undefined
              ? { selectedRuntimeId: props.selectedRuntimeId }
              : {}),
            model: selectedModelId,
            effort: props.effort,
            runtimeMode,
            ...(props.dispatchMode !== undefined ? { dispatchMode: props.dispatchMode } : {}),
            ...(props.queuedTurns !== undefined ? { queuedTurns: [...props.queuedTurns] } : {}),
            ...(props.mentionFiles !== undefined ? { mentionFiles: [...props.mentionFiles] } : {}),
            ...(props.mentionPrs !== undefined ? { mentionPrs: [...props.mentionPrs] } : {}),
            ...(props.mentionThreads !== undefined
              ? { mentionThreads: [...props.mentionThreads] }
              : {}),
            ...(props.tbenchTasks !== undefined ? { tbenchTasks: [...props.tbenchTasks] } : {}),
            ...(props.promptHistory !== undefined
              ? { promptHistory: [...props.promptHistory] }
              : {}),
            ...(props.promptSuggestions !== undefined
              ? { promptSuggestions: [...props.promptSuggestions] }
              : {}),
            ...(props.initialStashEntries !== undefined
              ? { initialStashEntries: [...props.initialStashEntries] }
              : {}),
            controlSize: "sm",
            showContextStrip: Boolean(props.showContextStrip),
            extendedWorkspaceUi: isWebExtendedWorkspaceUiEnabled(),
            running: props.running,
            submitting: model.submitting,
            autoFocus: !props.isMobile,
            ariaLabel: "Message",
            textareaTestId: "composer-input",
            sendAriaLabel: "Send",
            stopAriaLabel: "Stop",
            sendTestId: "composer-send",
            stopTestId: "composer-stop",
            envTestId: "environment-picker-btn",
            environmentLabel: envLabel,
            ...(branchLabel !== undefined ? { branchLabel } : {}),
            voiceState: props.voiceState,
            voiceDuplexActive: props.voiceDuplexActive,
            voiceLevel: props.voiceLevel,
            voicePartial: props.voicePartial,
            voiceError: props.voiceError,
            allowMultiModel: false,
            ...(props.allowTargetHandoff !== undefined
              ? { allowTargetHandoff: props.allowTargetHandoff }
              : {}),
            ...(props.executionTarget !== undefined
              ? { executionTarget: props.executionTarget }
              : {}),
            ...(props.desktopHostId !== undefined ? { desktopHostId: props.desktopHostId } : {}),
            ...(props.desktopHosts !== undefined ? { desktopHosts: [...props.desktopHosts] } : {}),
            draftKey: props.sessionId,
            testId: "prompt-input-group"
          },
          onEmit: {
            Submitted: (payload) => ComposerMessage.Submitted(payload),
            SubmittedMultiModel: (payload) => ComposerMessage.SubmittedMultiModel(payload),
            RequestedTargetHandoff: (payload) => ComposerMessage.RequestedTargetHandoff(payload),
            ChangedDraft: ({ prompt, attachments }) =>
              ComposerMessage.ChangedDraft({ prompt, attachments: [...attachments] }),
            Stopped: () => ComposerMessage.ClickedStop(),
            ChangedModel: ({ model: m, providerAccountId, harness, runtimeId, runtimeKind, runtimeLabel }) =>
              ComposerMessage.PickedModel({
                model: m,
                ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                ...(harness !== undefined ? { harness } : {}),
                ...(runtimeId !== undefined ? { runtimeId } : {}),
                ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                ...(runtimeLabel !== undefined ? { runtimeLabel } : {})
              }),
            ChangedEffort: ({ effort }) => ComposerMessage.PickedEffort({ effort }),
            ChangedRuntimeMode: ({ mode }) => ComposerMessage.PickedRuntimeMode({ mode }),
            ChangedDispatchMode: ({ mode }) => ComposerMessage.PickedDispatchMode({ mode }),
            RequestedSendQueuedNow: ({ id }) => ComposerMessage.RequestedSendQueuedNow({ id }),
            RequestedRemoveQueued: ({ id }) => ComposerMessage.RequestedRemoveQueued({ id }),
            SavedQueuedEdit: (payload) => ComposerMessage.SavedQueuedEdit(payload),
            ExecutedSlashCommand: (payload) => ComposerMessage.ExecutedSlashCommand(payload),
            UpdatedStashEntries: ({ entries }) =>
              ComposerMessage.UpdatedStashEntries({ entries }),
            RequestedOpenEnvironments: () => ComposerMessage.ClickedEnvironments(),
            RequestedIngestUrl: () => undefined,
            ToggledDictation: () => ComposerMessage.ClickedDictation(),
            ToggledLiveVoice: () => ComposerMessage.ClickedLiveVoice(),
            StoppedVoice: () => ComposerMessage.ClickedStopVoice()
          }
        })
      )
  }
})
