import { Command, Component, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  ensureBuiltInEnvironments,
  resolveActiveEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  PersistWorkspaceContextCommand,
  PrefillComposerCommand,
  StartTurnCommand,
  SteerCommand
} from "../commands/SessionCommands.ts"
import {
  readSessionEnvHint,
  readWorkspaceContextHint
} from "../services/LocalCache.ts"
import { voiceService } from "../services/VoiceService.ts"
import {
  AppMessage,
  defineAppUpdateHandlers,
  FALLBACK_ENVIRONMENTS,
  findLastAssistantMessage,
  invalidateQueryDomains
} from "./AppTypes.ts"

export const voiceEventsSubscription = Subscription.make(
  "openagents/VoiceEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const pushSnap = () => {
          const snap = voiceService.getSnapshot()
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedVoiceSnapshot({
              state: snap.state,
              duplexActive: snap.duplexActive,
              level: snap.level,
              partial: snap.partial,
              error: snap.error,
              speakingMessageId: snap.speakingMessageId,
              autoSpeak: snap.settings.autoSpeak,
              speechRate: snap.settings.speechRate,
              vadSilenceCommitMs: snap.settings.vadSilenceCommitMs,
              microphoneDeviceId: snap.settings.microphoneDeviceId,
              silenceFiltering: snap.settings.silenceFiltering,
              removeFillerWords: snap.settings.removeFillerWords,
              customDictionary: [...snap.settings.customDictionary]
            })
          )
        }
        pushSnap()
        void voiceService.syncFromHost()
        return voiceService.subscribe((ev) => {
          if (ev.kind === "snapshot") {
            Queue.offerUnsafe(
              queue,
              AppMessage.ReceivedVoiceSnapshot({
                state: ev.snapshot.state,
                duplexActive: ev.snapshot.duplexActive,
                level: ev.snapshot.level,
                partial: ev.snapshot.partial,
                error: ev.snapshot.error,
                speakingMessageId: ev.snapshot.speakingMessageId,
                autoSpeak: ev.snapshot.settings.autoSpeak,
                speechRate: ev.snapshot.settings.speechRate,
                vadSilenceCommitMs: ev.snapshot.settings.vadSilenceCommitMs,
                microphoneDeviceId: ev.snapshot.settings.microphoneDeviceId,
                silenceFiltering: ev.snapshot.settings.silenceFiltering,
                removeFillerWords: ev.snapshot.settings.removeFillerWords,
                customDictionary: [...ev.snapshot.settings.customDictionary]
              })
            )
            return
          }
          if (ev.kind === "final") {
            Queue.offerUnsafe(queue, AppMessage.ReceivedVoiceFinalTranscript({ text: ev.text }))
            return
          }
          if (ev.kind === "autoSubmit") {
            Queue.offerUnsafe(queue, AppMessage.ReceivedVoiceAutoSubmit({ text: ev.text }))
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

export const ToggleDictationCommand = Command.make(
  "openagents/VoiceToggleDictation",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.toggleDictation()
      return Component.noop
    })
)

export const ToggleLiveVoiceCommand = Command.make(
  "openagents/VoiceToggleLive",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.toggleDuplex()
      return Component.noop
    })
)

export const StopVoiceCommand = Command.make(
  "openagents/VoiceStopAll",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.stopAll()
      return Component.noop
    })
)

export const SpeakMessageCommand = Command.make(
  "openagents/VoiceSpeakMessage",
  { args: { messageId: Schema.String, text: Schema.String }, mode: "switch" },
  ({ messageId, text }) =>
    Effect.promise(async () => {
      await voiceService.speakText(text, messageId)
      return Component.noop
    })
)

export const FeedVoiceAssistantStreamCommand = Command.make(
  "openagents/VoiceFeedAssistantStream",
  {
    args: { itemId: Schema.String, fullText: Schema.String, complete: Schema.Boolean },
    mode: "queue"
  },
  ({ itemId, fullText, complete }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") {
        voiceService.feedAssistantStream(itemId, fullText, complete)
      }
      return Component.noop
    })
)

export const SaveVoiceSettingsCommand = Command.make(
  "openagents/VoiceSaveSettings",
  {
    args: {
      autoSpeak: Schema.optional(Schema.Boolean),
      speechRate: Schema.optional(Schema.Number),
      vadSilenceCommitMs: Schema.optional(Schema.Number),
      microphoneDeviceId: Schema.optional(Schema.String),
      silenceFiltering: Schema.optional(Schema.Boolean),
      removeFillerWords: Schema.optional(Schema.Boolean),
      customDictionary: Schema.optional(Schema.Array(Schema.String)),
      feedItemId: Schema.optional(Schema.String),
      feedFullText: Schema.optional(Schema.String),
      feedComplete: Schema.optional(Schema.Boolean)
    },
    mode: "switch"
  },
  (s) =>
    Effect.promise(async () => {
      await voiceService.saveSettings({
        ...(s.autoSpeak !== undefined ? { autoSpeak: s.autoSpeak } : {}),
        ...(s.speechRate !== undefined ? { speechRate: s.speechRate } : {}),
        ...(s.vadSilenceCommitMs !== undefined
          ? { vadSilenceCommitMs: s.vadSilenceCommitMs }
          : {}),
        ...(s.microphoneDeviceId !== undefined
          ? { microphoneDeviceId: s.microphoneDeviceId }
          : {}),
        ...(s.silenceFiltering !== undefined ? { silenceFiltering: s.silenceFiltering } : {}),
        ...(s.removeFillerWords !== undefined ? { removeFillerWords: s.removeFillerWords } : {}),
        ...(s.customDictionary !== undefined ? { customDictionary: s.customDictionary } : {})
      })
      if (s.feedItemId && s.feedFullText && typeof window !== "undefined") {
        voiceService.feedAssistantStream(s.feedItemId, s.feedFullText, Boolean(s.feedComplete))
      }
      return Component.noop
    })
)

export const voiceUpdateHandlers = defineAppUpdateHandlers({
  ToggledDictation: ($) => $.run(ToggleDictationCommand.make()),
  ToggledLiveVoice: ($) => $.run(ToggleLiveVoiceCommand.make()),
  StoppedVoice: ($) => $.run(StopVoiceCommand.make()),
  ToggledSpeakMessage: ($, { messageId, text }) =>
    $.run(SpeakMessageCommand.make({ messageId, text })),
  UpdatedVoiceSettings: ($, s) => {
    const lastAsst =
      s.autoSpeak === true &&
      !$.model.voiceAutoSpeak &&
      !$.model.voiceDuplexActive &&
      AsyncResult.isSuccess($.queries.session) &&
      $.queries.session.value.sessionId === $.model.sessionId
        ? findLastAssistantMessage($.queries.session.value.messages)
        : undefined
    return $.evolve({
      ...(s.autoSpeak !== undefined ? { voiceAutoSpeak: s.autoSpeak } : {}),
      ...(s.speechRate !== undefined ? { voiceSpeechRate: s.speechRate } : {}),
      ...(s.vadSilenceCommitMs !== undefined
        ? { voiceVadSilenceMs: s.vadSilenceCommitMs }
        : {}),
      ...(s.microphoneDeviceId !== undefined
        ? { voiceMicrophoneDeviceId: s.microphoneDeviceId }
        : {}),
      ...(s.silenceFiltering !== undefined
        ? { voiceSilenceFiltering: s.silenceFiltering }
        : {}),
      ...(s.removeFillerWords !== undefined
        ? { voiceRemoveFillerWords: s.removeFillerWords }
        : {}),
      ...(s.customDictionary !== undefined
        ? { voiceCustomDictionary: [...s.customDictionary] }
        : {})
    }).run(
      SaveVoiceSettingsCommand.make({
        ...(s.autoSpeak !== undefined ? { autoSpeak: s.autoSpeak } : {}),
        ...(s.speechRate !== undefined ? { speechRate: s.speechRate } : {}),
        ...(s.vadSilenceCommitMs !== undefined
          ? { vadSilenceCommitMs: s.vadSilenceCommitMs }
          : {}),
        ...(s.microphoneDeviceId !== undefined
          ? { microphoneDeviceId: s.microphoneDeviceId }
          : {}),
        ...(s.silenceFiltering !== undefined ? { silenceFiltering: s.silenceFiltering } : {}),
        ...(s.removeFillerWords !== undefined ? { removeFillerWords: s.removeFillerWords } : {}),
        ...(s.customDictionary !== undefined
          ? { customDictionary: [...s.customDictionary] }
          : {}),
        ...(lastAsst && lastAsst.text.length > 0
          ? {
              feedItemId: lastAsst.id,
              feedFullText: lastAsst.text,
              feedComplete: !lastAsst.streaming
            }
          : {})
      })
    )
  },
  ReceivedVoiceSnapshot: ($, snapMsg) => {
    const newlyEnabled =
      (snapMsg.duplexActive && !$.model.voiceDuplexActive) ||
      (snapMsg.autoSpeak && !$.model.voiceAutoSpeak)
    const evolved = $.evolve({
      voiceState: snapMsg.state,
      voiceDuplexActive: snapMsg.duplexActive,
      voiceLevel: snapMsg.level,
      voicePartial: snapMsg.partial,
      voiceError: snapMsg.error,
      speakingMessageId: snapMsg.speakingMessageId,
      voiceAutoSpeak: snapMsg.autoSpeak,
      voiceSpeechRate: snapMsg.speechRate,
      voiceVadSilenceMs: snapMsg.vadSilenceCommitMs,
      voiceMicrophoneDeviceId: snapMsg.microphoneDeviceId,
      voiceSilenceFiltering: snapMsg.silenceFiltering,
      voiceRemoveFillerWords: snapMsg.removeFillerWords,
      voiceCustomDictionary: [...snapMsg.customDictionary]
    })
    if (newlyEnabled && AsyncResult.isSuccess($.queries.session)) {
      const snap = $.queries.session.value
      const last =
        snap.sessionId === $.model.sessionId
          ? findLastAssistantMessage(snap.messages)
          : undefined
      if (last && last.text.length > 0) {
        return evolved.run(
          FeedVoiceAssistantStreamCommand.make({
            itemId: last.id,
            fullText: last.text,
            complete: !last.streaming
          })
        )
      }
    }
    return evolved
  },
  UpdatedSessionAssistantVoice: (
    $,
    {
      sessionId,
      messageId,
      text,
      complete,
      hasExistingThread,
      sessionTeamId,
      sessionProjectId,
      detectedDocId,
      detectedDocTeamId,
      detectedDocFromWriteTool
    }
  ) => {
    const isCurrent = sessionId === $.model.sessionId
    let nextModel =
      isCurrent && hasExistingThread === true && $.model.verifiedExistingSessionId !== sessionId
        ? { ...$.model, verifiedExistingSessionId: sessionId }
        : $.model
    let persistTeamCmd: ReturnType<typeof PersistWorkspaceContextCommand.make> | null = null

    // Lock active team context to the requested chat's owning team so navigating directly
    // to another team's chat URL automatically switches teams (and environments/projects/sidebar)
    // instead of rendering a cross-team chat under the wrong team.
    if (
      isCurrent &&
      hasExistingThread === true &&
      $.model.unsavedDraftSessionId !== sessionId &&
      sessionTeamId !== undefined &&
      sessionTeamId !== $.model.activeTeamId
    ) {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const nextProjectId = sessionProjectId ?? null
      nextModel = {
        ...nextModel,
        activeTeamId: sessionTeamId,
        activeProjectId: nextProjectId,
        activeEnvId: null,
        invalidations: invalidateQueryDomains(nextModel.invalidations, [
          "projects",
          "sidebar",
          "environments",
          "balance"
        ])
      }
      persistTeamCmd = PersistWorkspaceContextCommand.make({
        activeTeamId: sessionTeamId,
        activeProjectId: nextProjectId,
        activeEnvId: null,
        accountId: acctKey
      })
    }

    if (isCurrent && detectedDocId && detectedDocId.length > 0) {
      const autoKey = `${messageId}:${detectedDocId}`
      const shouldBind =
        nextModel.lastAutoOpenedDocKey !== autoKey &&
        (nextModel.threadView === "doc" || detectedDocFromWriteTool === true)
      if (shouldBind) {
        const split = nextModel.isWide && !nextModel.isMobile
        nextModel = {
          ...nextModel,
          lastAutoOpenedDocKey: autoKey,
          threadDocId: detectedDocId,
          ...(detectedDocTeamId && !nextModel.activeTeamId
            ? { activeTeamId: detectedDocTeamId }
            : {}),
          ...(detectedDocFromWriteTool === true && nextModel.threadView !== "doc"
            ? { threadView: "doc" as const, threadViewSplit: split }
            : {})
        }
      }
    }
    const needsVoice =
      (nextModel.voiceDuplexActive || nextModel.voiceAutoSpeak) && isCurrent && text.length > 0
    const cmds = [
      ...(persistTeamCmd !== null ? [persistTeamCmd] : []),
      ...(needsVoice
        ? [
            FeedVoiceAssistantStreamCommand.make({
              itemId: messageId,
              fullText: text,
              complete
            })
          ]
        : [])
    ]
    if (cmds.length > 0) {
      return nextModel === $.model ? $.run(...cmds) : $.evolve(nextModel).run(...cmds)
    }
    return nextModel === $.model ? $.model : $.evolve(nextModel)
  },
  ReceivedVoiceFinalTranscript: ($, { text }) =>
    text.trim().length > 0
      ? $.run(PrefillComposerCommand.make({ text: text.trim(), append: true }))
      : $.model,
  ReceivedVoiceAutoSubmit: ($, { text }) => {
    const cleaned = text.trim()
    if (cleaned.length === 0 || $.model.sessionId.length === 0) return $.model
    const snapshot = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
    const baseMessages = snapshot?.messages ?? []
    const showOptimistic =
      $.model.pendingPrompt !== null &&
      $.model.pendingPrompt.sessionId === $.model.sessionId &&
      baseMessages.length <= $.model.pendingPrompt.minCount
    const status = showOptimistic ? "running" : (snapshot?.status ?? "starting")
    const running = status === "running" || status === "waiting_approval"
    const activeTurn = snapshot?.activeTurn ?? 0
    const messageCount = baseMessages.length
    const allEnvironments = ensureBuiltInEnvironments(
      AsyncResult.isSuccess($.queries.environments) &&
        $.queries.environments.value.environments.length > 0
        ? $.queries.environments.value.environments
        : FALLBACK_ENVIRONMENTS,
      0
    )
    const teams = AsyncResult.isSuccess($.queries.teams) ? $.queries.teams.value.teams : []
    const projects = AsyncResult.isSuccess($.queries.projects)
      ? $.queries.projects.value.projects
      : []
    const activeTeam = $.model.activeTeamId
      ? (teams.find((t) => t.id === $.model.activeTeamId) ?? null)
      : null
    const activeProject = $.model.activeProjectId
      ? (projects.find((p) => p.id === $.model.activeProjectId) ?? null)
      : null
    const sessionProject = snapshot?.projectId
      ? (projects.find((p) => p.id === snapshot.projectId) ?? null)
      : null
    const effectiveProject = activeProject ?? (messageCount > 0 ? sessionProject : null)
    const authStatus = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
    const acctKey = authStatus?.accountId ?? authStatus?.email ?? null
    const preferredEnvId =
      $.model.activeEnvId ??
      (snapshot?.environmentId?.trim() || null) ??
      readSessionEnvHint($.model.sessionId, acctKey) ??
      (effectiveProject === null && activeTeam === null
        ? (readWorkspaceContextHint(acctKey).activeEnvId ?? null)
        : null)
    const activeEnv = resolveActiveEnvironment({
      environments: allEnvironments,
      activeEnvId: preferredEnvId,
      activeTeam,
      activeProject: effectiveProject,
      teams,
      projects
    })
    const envId = activeEnv.id
    const repos =
      activeProject && activeProject.repos.length > 0
        ? [...activeProject.repos]
        : [...activeEnv.repos]
    const setupCommand = activeEnv.setupCommand
    if (running) {
      return $.evolve({
        pendingSteers: [
          ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
          { sessionId: $.model.sessionId, text: cleaned, minCount: messageCount }
        ]
      }).run(
        Command.map(
          SteerCommand.make({
            sessionId: $.model.sessionId,
            steer: cleaned,
            turn: activeTurn
          }),
          () => Component.noop
        )
      )
    }
    return $.evolve({
      unsavedDraftSessionId: null,
      invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
      dismissedWorkerError: null,
      dismissedStreamError: null,
      pendingPrompt: {
        sessionId: $.model.sessionId,
        text: cleaned,
        minCount: messageCount
      }
    }).run(
      Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: cleaned,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          environmentId: envId,
          teamId: $.model.activeTeamId ?? undefined,
          projectId: $.model.activeProjectId ?? undefined,
          repos,
          setupCommand: setupCommand || undefined
        }),
        () => Component.noop
      )
    )
  }
})
