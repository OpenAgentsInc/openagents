import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import { ChatMessage, PendingPermit } from "@openagentsinc/shared/wire.ts"
import {
  ExperimentalLiveChat,
  ExperimentalModelOption
} from "@openagentsinc/ui/experimental"
import {
  ApproveCommand,
  CommandAck,
  StartTurnCommand,
  SteerCommand,
  StopCommand
} from "../commands/SessionCommands.ts"

export const ExperimentalLiveChatContainerProps = Schema.Struct({
  sessionId: Schema.String,
  sessionTitle: Schema.String,
  envName: Schema.String,
  environmentId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  repos: Schema.Array(EnvironmentRepo),
  setupCommand: Schema.String,
  messages: Schema.Array(ChatMessage),
  baseMessageCount: Schema.Number,
  activeTurn: Schema.Number,
  running: Schema.Boolean,
  phaseLabel: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  modelId: Schema.String,
  modelOptions: Schema.Array(ExperimentalModelOption),
  mode: Schema.Literals(["build", "plan", "ask"]),
  effort: Schema.String,
  gated: Schema.Boolean,
  providerAccountId: Schema.NullOr(Schema.String),
  harness: Schema.NullOr(ProviderHarnessSchema),
  runtimeId: Schema.NullOr(Schema.String),
  runtimeKind: Schema.NullOr(AgentRuntimeKind),
  runtimeLabel: Schema.NullOr(Schema.String),
  pendingPermit: Schema.NullOr(PendingPermit)
})
export type ExperimentalLiveChatContainerProps = typeof ExperimentalLiveChatContainerProps.Type

export const ExperimentalLiveChatContainerEvents = UiSchema.TaggedEnum({
  SubmittedTask: { task: Schema.String, messageCount: Schema.Number },
  SubmittedSteer: { steer: Schema.String, messageCount: Schema.Number },
  ChangedModel: {
    modelId: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ChangedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ChangedEffort: { effort: Schema.String },
  RequestedNewChat: {}
})

const ContainerModel = Schema.Struct({
  localError: Schema.NullOr(Schema.String)
})

const ContainerMessage = UiSchema.TaggedEnum({
  SubmittedPrompt: { text: Schema.String },
  StoppedRun: {},
  ResolvedPermit: { ticket: Schema.Number, answer: Schema.Boolean },
  ChangedModel: {
    modelId: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ChangedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ToggledThinking: { pressed: Schema.Boolean },
  RequestedNewChat: {},
  SettledCommand: { ack: CommandAck }
})

export const ExperimentalLiveChatContainer = Html.component({
  name: "ExperimentalLiveChatContainer",
  props: ExperimentalLiveChatContainerProps,
  model: ContainerModel,
  message: ContainerMessage,
  events: ExperimentalLiveChatContainerEvents
}).make({
  init: () => ({ localError: null }),
  update: {
    SubmittedPrompt: ($, { text }) => {
      const trimmed = text.trim()
      if (trimmed.length === 0) return $.model
      if ($.props.running) {
        return $.evolve({ localError: null })
          .emit(
            ExperimentalLiveChatContainerEvents.SubmittedSteer({
              steer: trimmed,
              messageCount: $.props.baseMessageCount
            })
          )
          .run(
            Command.map(
              SteerCommand.make({
                sessionId: $.props.sessionId,
                steer: trimmed,
                turn: $.props.activeTurn
              }),
              (ack) => ContainerMessage.SettledCommand({ ack })
            )
          )
      }
      return $.evolve({ localError: null })
        .emit(
          ExperimentalLiveChatContainerEvents.SubmittedTask({
            task: trimmed,
            messageCount: $.props.baseMessageCount
          })
        )
        .run(
          Command.map(
            StartTurnCommand.make({
              sessionId: $.props.sessionId,
              task: trimmed,
              model:
                $.props.modelOptions.find(
                  (opt) => opt.value === $.props.modelId || opt.modelId === $.props.modelId
                )?.modelId ?? $.props.modelId,
              effort: $.props.effort,
              gated: $.props.gated,
              mode: $.props.mode,
              environmentId: $.props.environmentId,
              ...($.props.teamId ? { teamId: $.props.teamId } : {}),
              ...($.props.projectId ? { projectId: $.props.projectId } : {}),
              ...($.props.repos.length > 0 ? { repos: [...$.props.repos] } : {}),
              ...($.props.setupCommand.trim().length > 0
                ? { setupCommand: $.props.setupCommand }
                : {}),
              ...($.props.providerAccountId
                ? { providerAccountId: $.props.providerAccountId }
                : {}),
              ...($.props.harness ? { harness: $.props.harness } : {}),
              ...($.props.runtimeId ? { runtimeId: $.props.runtimeId } : {}),
              ...($.props.runtimeKind ? { runtimeKind: $.props.runtimeKind } : {}),
              ...($.props.runtimeLabel ? { runtimeLabel: $.props.runtimeLabel } : {})
            }),
            (ack) => ContainerMessage.SettledCommand({ ack })
          )
        )
    },
    StoppedRun: ($) =>
      $.run(
        Command.map(
          StopCommand.make({ sessionId: $.props.sessionId }),
          (ack) => ContainerMessage.SettledCommand({ ack })
        )
      ),
    ResolvedPermit: ($, { ticket, answer }) =>
      $.run(
        Command.map(
          ApproveCommand.make({
            sessionId: $.props.sessionId,
            ticket,
            answer
          }),
          (ack) => ContainerMessage.SettledCommand({ ack })
        )
      ),
    ChangedModel: ($, payload) =>
      $.emit(ExperimentalLiveChatContainerEvents.ChangedModel(payload)),
    ChangedMode: ($, { mode }) =>
      $.emit(ExperimentalLiveChatContainerEvents.ChangedMode({ mode })),
    ToggledThinking: ($, { pressed }) =>
      $.emit(
        ExperimentalLiveChatContainerEvents.ChangedEffort({
          effort: pressed ? "high" : "low"
        })
      ),
    RequestedNewChat: ($) => $.emit(ExperimentalLiveChatContainerEvents.RequestedNewChat()),
    SettledCommand: ($, { ack }) => {
      if (ack._tag === "Failed") {
        return $.evolve({ localError: ack.message })
      }
      return $.evolve({ localError: null })
    }
  },
  view: (h, model) => {
    const props = h.props
    return ExperimentalLiveChat(h, {
      key: `experimental-live-${props.sessionId}`,
      props: {
        sessionId: props.sessionId,
        sessionTitle: props.sessionTitle,
        envName: props.envName,
        messages: props.messages,
        pendingPromptText: null,
        running: props.running,
        phaseLabel: props.phaseLabel,
        lastError: model.localError ?? props.lastError,
        modelId: props.modelId,
        modelOptions: props.modelOptions,
        mode: props.mode,
        thinking: props.effort === "high" || props.effort === "xhigh",
        pendingPermit: props.pendingPermit
      },
      onEmit: {
        SubmittedPrompt: ({ text }) => ContainerMessage.SubmittedPrompt({ text }),
        StoppedRun: () => ContainerMessage.StoppedRun(),
        ChangedModel: (payload) => ContainerMessage.ChangedModel(payload),
        ChangedMode: ({ mode }) => ContainerMessage.ChangedMode({ mode }),
        ToggledThinking: ({ pressed }) => ContainerMessage.ToggledThinking({ pressed }),
        RequestedNewChat: () => ContainerMessage.RequestedNewChat(),
        ResolvedPermit: ({ ticket, answer }) =>
          ContainerMessage.ResolvedPermit({ ticket, answer })
      }
    })
  }
})
