import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import { type ActivityItem } from "@openagentsinc/shared/wire.ts"
import {
  ASSISTANT_DELIVERY_THROTTLE_MS,
  ASSISTANT_IDLE_FLUSH_MS,
  streamableAssistantPrefix
} from "@openagentsinc/ui/dom"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { generateAppUuid } from "../services/AppConvexSync.ts"
import {
  type AppAutonomousWakeup,
  type AppMessage,
  type AppModel,
  type AppSubagentState,
  type AppThreadSnapshot,
  type AppWorkerEvent,
  EMPTY_APP_CREDITS,
  isAppInteractiveAuth
} from "./schemas.ts"
import {
  DEFAULT_CLOUD_MODEL_ID,
  isAgentQModel,
  isCloudAuthBypassModel,
  isLocalAgentQReady,
  isLocalPsionicModel,
  upsertConversationChronological,
  writeCachedAppMsgStats
} from "./helpers.ts"
import {
  clearAppStreamDeltaBuffer,
  defaultConvexSync,
  focusAppInput,
  focusLoginField,
  isElectronLocalModelHost,
  postNativeMessage,
  queueAppStreamDelta,
  scanByMessageId,
  scrollThreadToBottom,
  syncDesktopIdePreferences
} from "./bridge.ts"
import {
  fetchAppJobDetailCmd,
  HydrateAppConvex,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  scheduleAppToastDismissCmd,
  SubmitAppPrompt
} from "./commands.ts"
import { notifyVoiceDispatchedOutcome } from "./subscriptions.ts"
import {
  applyBackgroundWorkerEvent,
  applyDeltaToSubagent,
  type AppStreamCommand,
  closeRunningThoughts,
  durationBetween,
  mergeAppBackgroundJobsSync,
  scrollSubagentPaneToBottom,
  syncSubagentsOntoMessages,
  upsertAppBackgroundJobSnapshot,
  upsertAppSubagentSnapshot,
  type WorkerUpdateResult
} from "./subagentsAndJobsReducer.ts"

export const normalizeWakeupTextForMatch = (raw: string): string => raw.replace(/\s+/g, " ").trim()

export const reconcileAutonomousWakeups = (
  model: AppModel,
  conversationId: string,
  wakeups: ReadonlyArray<AppAutonomousWakeup>,
  at: number
): WorkerUpdateResult => {
  if (wakeups.length === 0) {
    return { model, commands: [] }
  }
  const nextMessages = [...model.messages]
  const commands: Array<AppStreamCommand> = []
  let addedAny = false
  let latestMs = 0

  for (const w of wakeups) {
    if (
      (w.acknowledgedQuietly === true || w.ending === "acknowledged") &&
      w.text.trim().length === 0 &&
      w.errorText.trim().length === 0 &&
      !w.activity.some((item) => item.kind !== "thought")
    ) {
      continue
    }
    const turnId = `oc-wakeup-${w.id}`
    const convexMsgId = `convex-a-${turnId}`
    const localMsgId = `msg-wakeup-${w.id}`
    const normText = normalizeWakeupTextForMatch(w.text)
    const normErr = normalizeWakeupTextForMatch(w.errorText)
    const alreadyPresent = nextMessages.some((m) => {
      if (m.role !== "assistant") return false
      if (m.id === convexMsgId || m.id === localMsgId) return true
      if (normText.length > 0 && normalizeWakeupTextForMatch(m.text) === normText) return true
      if (
        normText.length === 0 &&
        normErr.length > 0 &&
        normalizeWakeupTextForMatch(m.errorText) === normErr
      ) {
        return true
      }
      return false
    })
    if (alreadyPresent) continue

    nextMessages.push({
      id: localMsgId,
      role: "assistant",
      text: w.text,
      rawText: w.text,
      activity: [...w.activity],
      errorText: w.errorText,
      startedAtMs: w.createdMs > 0 ? w.createdMs : at > 0 ? at : Date.now(),
      durationMs: w.durationMs,
      streaming: false,
      fadeActive: false
    })
    addedAny = true
    if (w.createdMs > latestMs) latestMs = w.createdMs

    if (model.authState === "signed_in" && conversationId.length > 0) {
      commands.push(
        SaveAppAssistantTurn.make({
          conversationId,
          turnId,
          text: w.text,
          activity: w.activity,
          errorText: w.errorText,
          ending: w.ending || "finished",
          cwd: model.cwd,
          model: model.selectedModel
        })
      )
    }
  }

  if (!addedAny) {
    return { model: { ...model, pendingWakeups: null }, commands: [] }
  }

  scrollThreadToBottom(false, true)
  const nextConversations =
    conversationId.length > 0
      ? (() => {
          const existing = model.conversations.find((c) => c.id === conversationId)
          if (!existing) return model.conversations
          const nextUpdated = Math.max(
            existing.updatedMs,
            latestMs > 0 ? latestMs : at > 0 ? at : Date.now()
          )
          if (nextUpdated <= existing.updatedMs) return model.conversations
          return upsertConversationChronological(model.conversations, {
            ...existing,
            updatedMs: nextUpdated
          })
        })()
      : model.conversations

  return {
    model: {
      ...model,
      messages: syncSubagentsOntoMessages(nextMessages, model.subagents, at),
      nextSeq: Math.max(model.nextSeq, nextMessages.length + 1),
      conversations: nextConversations,
      pendingWakeups: null
    },
    commands
  }
}

export const openAutonomousAssistantTurn = (model: AppModel, at: number): AppModel => {
  const assistantSeq = model.nextSeq + 1
  const turnId = generateAppUuid()
  const nextMessages: ReadonlyArray<AppMessage> = [
    ...model.messages,
    {
      id: `msg-${assistantSeq}`,
      role: "assistant",
      text: "",
      rawText: "",
      activity: [],
      errorText: "",
      startedAtMs: at > 0 ? at : Date.now(),
      durationMs: null,
      streaming: true,
      fadeActive: true
    }
  ]
  scrollThreadToBottom(false, true)
  return {
    ...model,
    activeTurnId: turnId,
    streaming: true,
    nextSeq: assistantSeq,
    lastDeliveryAt: -1,
    idleTimerArmed: false,
    idleFlushDueAt: 0,
    flushGen: model.flushGen + 1,
    messages: nextMessages
  }
}
export const applyWorkerEvent = (
  model: AppModel,
  event: AppWorkerEvent,
  at: number
): WorkerUpdateResult => {
  if (event.kind === "creditsRefresh") {
    return { model, commands: [] }
  }
  if (event.kind === "programmatic_ui_sync") {
    const nextSelectedModel = event.selectedModel?.trim() || model.selectedModel
    const unlockLocalOnly =
      model.authState === "signed_out" && isCloudAuthBypassModel(nextSelectedModel)
    const targetConvId = event.conversationId?.trim() ?? ""
    if (targetConvId.length > 0 && targetConvId !== model.conversationId) {
      const nextBackground: Record<string, AppThreadSnapshot> = { ...model.backgroundThreads }
      if (model.conversationId.length > 0 && model.messages.length > 0) {
        nextBackground[model.conversationId] = {
          conversationId: model.conversationId,
          activeTurnId: model.activeTurnId,
          submitting: model.submitting,
          streaming: model.streaming,
          cwd: model.cwd,
          lastSyncedSeq: model.lastSyncedSeq,
          messages: [...model.messages]
        }
      }
      const restored = nextBackground[targetConvId]
      delete nextBackground[targetConvId]
      return {
        model: {
          ...model,
          ...(unlockLocalOnly ? { authState: "local_only" as const, authLabel: "Local Mode" } : {}),
          selectedModel: nextSelectedModel,
          conversationId: targetConvId,
          activeTurnId: restored?.activeTurnId ?? "",
          submitting: restored?.submitting ?? false,
          streaming: restored?.streaming ?? false,
          lastSyncedSeq: restored?.lastSyncedSeq ?? 0,
          messages: restored ? [...restored.messages] : [],
          backgroundThreads: nextBackground
        },
        commands: []
      }
    }
    return {
      model: {
        ...model,
        ...(unlockLocalOnly ? { authState: "local_only" as const, authLabel: "Local Mode" } : {}),
        selectedModel: nextSelectedModel
      },
      commands: []
    }
  }
  if (event.kind === "programmatic_prompt") {
    const nowMs = at > 0 ? at : Date.now()
    const userSeq = model.nextSeq + 1
    const assistantSeq = model.nextSeq + 2
    const turnId = generateAppUuid()
    const nextConversations = upsertConversationChronological(model.conversations, {
      id: event.conversationId,
      title: event.title,
      workspace: model.cwd,
      sourceDevice: "programmatic",
      updatedMs: nowMs
    })
    const userMsg: AppMessage = {
      id: `msg-${userSeq}`,
      role: "user",
      text: event.text,
      rawText: event.text,
      activity: [],
      errorText: "",
      startedAtMs: 0,
      durationMs: null,
      streaming: false,
      fadeActive: false
    }
    const assistantMsg: AppMessage = {
      id: `msg-${assistantSeq}`,
      role: "assistant",
      text: "",
      rawText: "",
      activity: [],
      errorText: "",
      startedAtMs: nowMs,
      durationMs: null,
      model: event.model,
      statusPhase: "Starting",
      statusDetail: event.model,
      streaming: true,
      fadeActive: event.focusConversation
    }

    if (!event.focusConversation) {
      const existingBg = model.backgroundThreads[event.conversationId]
      const nextBg: AppThreadSnapshot = {
        conversationId: event.conversationId,
        activeTurnId: turnId,
        submitting: false,
        streaming: true,
        cwd: existingBg?.cwd ?? model.cwd,
        lastSyncedSeq: existingBg?.lastSyncedSeq ?? 0,
        messages: [...(existingBg?.messages ?? []), userMsg, assistantMsg]
      }
      return {
        model: {
          ...model,
          conversations: nextConversations,
          nextSeq: assistantSeq,
          backgroundThreads: {
            ...model.backgroundThreads,
            [event.conversationId]: nextBg
          }
        },
        commands: []
      }
    }

    const unlockLocalOnly = model.authState === "signed_out" && isCloudAuthBypassModel(event.model)
    const nextBackground: Record<string, AppThreadSnapshot> = { ...model.backgroundThreads }
    let baseMessages: ReadonlyArray<AppMessage> = model.messages
    if (model.conversationId !== event.conversationId) {
      if (model.conversationId.length > 0 && model.messages.length > 0) {
        nextBackground[model.conversationId] = {
          conversationId: model.conversationId,
          activeTurnId: model.activeTurnId,
          submitting: model.submitting,
          streaming: model.streaming,
          cwd: model.cwd,
          lastSyncedSeq: model.lastSyncedSeq,
          messages: [...model.messages]
        }
      }
      const restored = nextBackground[event.conversationId]
      delete nextBackground[event.conversationId]
      baseMessages = restored ? [...restored.messages] : []
    }
    scrollThreadToBottom(false, true)
    return {
      model: {
        ...model,
        ...(unlockLocalOnly ? { authState: "local_only" as const, authLabel: "Local Mode" } : {}),
        selectedModel: event.model?.trim() || model.selectedModel,
        conversationId: event.conversationId,
        conversations: nextConversations,
        activeTurnId: turnId,
        submitting: false,
        streaming: true,
        nextSeq: assistantSeq,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: model.flushGen + 1,
        messages: [...baseMessages, userMsg, assistantMsg],
        backgroundThreads: nextBackground
      },
      commands: []
    }
  }
  if (event.kind === "auth") {
    if (event.state === "signed_in") {
      const changedAccount =
        event.accountId.length > 0 && event.accountId !== model.hydratedAccountId
      const shouldHydrate =
        changedAccount && model.messages.length === 0 && !model.streaming && !model.submitting
      const fallbackToCloud =
        isAgentQModel(model.selectedModel) && !isLocalAgentQReady(model.localModel)
      if (fallbackToCloud) {
        syncDesktopIdePreferences({ selectedModel: DEFAULT_CLOUD_MODEL_ID })
        postNativeMessage({
          method: "setModel",
          model: DEFAULT_CLOUD_MODEL_ID,
          id: `model_cloud_${Date.now()}`
        })
      }
      const nextToastGen = fallbackToCloud ? model.toastGen + 1 : model.toastGen
      const nextModel: AppModel = {
        ...model,
        authState: "signed_in",
        localSetupRequested: false,
        authAccountId: event.accountId,
        authEmail: event.email,
        authLabel: event.label,
        ...(fallbackToCloud
          ? {
              selectedModel: DEFAULT_CLOUD_MODEL_ID,
              toastNotice: "Switching to cloud",
              toastGen: nextToastGen
            }
          : {}),
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null,
        loginCode: "",
        ...(changedAccount
          ? {
              hydratedAccountId: event.accountId,
              conversationsLoading: shouldHydrate
            }
          : {})
      }
      queueMicrotask(() => focusAppInput(true))
      return {
        model: nextModel,
        commands: [
          ...(shouldHydrate ? [HydrateAppConvex.make({ accountId: event.accountId })] : []),
          ...(fallbackToCloud ? [scheduleAppToastDismissCmd.make({ gen: nextToastGen })] : [])
        ]
      }
    }

    if (event.state === "local_only") {
      if (!isElectronLocalModelHost()) {
        return { model, commands: [] }
      }
      const nextSelected = "agent-q/agent-q"
      const hasLocalOption = model.availableModels.some((m) => isLocalPsionicModel(m.id))
      const nextModels = hasLocalOption
        ? model.availableModels
        : [
            ...model.availableModels,
            {
              id: "psionic/inkling-2-mini",
              name: "Inkling 2 Mini (Local · $0)",
              contextLimit: model.localModel?.effectiveContextTokens ?? 32768,
              outputLimit: Math.min(
                8192,
                Math.floor((model.localModel?.effectiveContextTokens ?? 32768) / 4)
              )
            }
          ]
      queueMicrotask(() => focusAppInput(true))
      return {
        model: {
          ...model,
          authState: "local_only",
          authAccountId: "",
          authEmail: "",
          authLabel: event.label || "Local Mode",
          selectedModel: nextSelected,
          availableModels: nextModels,
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null,
          loginCode: "",
          credits: EMPTY_APP_CREDITS,
          conversationsLoading: false
        },
        commands: []
      }
    }

    if (event.state === "checking") {
      if (model.authState === "local_only") {
        return { model, commands: [] }
      }
      return {
        model: { ...model, authState: "checking" },
        commands: []
      }
    }

    // Never evict an active local-only offline session on background WorkOS sign-out notices.
    if (model.authState === "local_only") {
      return { model, commands: [] }
    }

    // Signed out: wipe live session state and strictly re-lock to the WorkOS Login Gate.
    clearAppStreamDeltaBuffer()
    defaultConvexSync.clearToken()
    scanByMessageId.clear()
    queueMicrotask(() => focusLoginField("login-email-input"))
    return {
      model: {
        ...model,
        authState: "signed_out",
        authAccountId: "",
        authEmail: "",
        authLabel: "",
        loginScreen: "email",
        loginCode: "",
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null,
        credits: EMPTY_APP_CREDITS,
        creditsBusy: false,
        creditsError: null,
        creditsInfo: null,
        conversationId: "",
        activeTurnId: "",
        hydratedAccountId: "",
        lastSyncedSeq: 0,
        conversations: [],
        conversationsLoading: false,
        loadingConversationId: "",
        conversationLoadGen: model.conversationLoadGen + 1,
        draft: "",
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: model.attachmentGen + 1,
        draggingImages: false,
        submitting: false,
        streaming: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: model.flushGen + 1,
        messages: [],
        backgroundThreads: {},
        subagents: [],
        activeSubagentId: null,
        jobs: [],
        activeJobId: null,
        jobsStripExpanded: null,
        jobStoppingId: null,
        jobLoadingId: null,
        rightPaneMode: "closed" as const,
        rightPaneExpanded: false,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        subagentClockMs: 0,
        pendingWakeups: null
      },
      commands: []
    }
  }

  if (event.kind === "cwd") {
    const nextCwd = event.cwd.trim()
    const nextRecent = event.recentCwds.filter((p) => p.trim().length > 0)
    return {
      model: {
        ...model,
        cwd: nextCwd.length > 0 ? nextCwd : model.cwd,
        recentCwds:
          nextRecent.length > 0 ? nextRecent : nextCwd.length > 0 ? [nextCwd] : model.recentCwds
      },
      commands: []
    }
  }

  if (event.kind === "update") {
    return {
      model: {
        ...model,
        updateState: event.state
      },
      commands: []
    }
  }

  if (event.kind === "appVersion") {
    return {
      model: {
        ...model,
        appVersion: event.version
      },
      commands: []
    }
  }

  if (event.kind === "colorTheme") {
    applyColorTheme(event.colorTheme, { persist: true })
    return {
      model: {
        ...model,
        colorTheme: event.colorTheme
      },
      commands: []
    }
  }

  // Strict auth gate: never process or display inference/worker events while unauthenticated.
  if (!isAppInteractiveAuth(model.authState)) {
    return { model, commands: [] }
  }

  if (event.kind === "subagent_update") {
    const nextSubagents = upsertAppSubagentSnapshot(model.subagents, event.subagent)
    const nextMessages = syncSubagentsOntoMessages(
      model.messages,
      nextSubagents,
      at > 0 ? at : Date.now()
    )
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        messages: nextMessages,
        ...(model.subagentStoppingId === event.subagent.id && event.subagent.status !== "running"
          ? { subagentStoppingId: null }
          : {})
      },
      commands: []
    }
  }

  if (event.kind === "subagent_activity") {
    const idx = model.subagents.findIndex((s) => s.id === event.subagentId)
    if (idx === -1) return { model, commands: [] }
    const updated = applyDeltaToSubagent(model.subagents[idx]!, event.delta, at)
    const nextSubagents = [...model.subagents]
    nextSubagents[idx] = updated
    const nextMessages = syncSubagentsOntoMessages(
      model.messages,
      nextSubagents,
      at > 0 ? at : Date.now()
    )
    if (model.activeSubagentId === event.subagentId) {
      scrollSubagentPaneToBottom()
    }
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        messages: nextMessages
      },
      commands: []
    }
  }

  if (event.kind === "subagents_sync") {
    const nextSubagents = [...event.subagents].sort((a, b) => a.startedAtMs - b.startedAtMs)
    const nextMessages = syncSubagentsOntoMessages(
      model.messages,
      nextSubagents,
      at > 0 ? at : Date.now()
    )
    const activeStillPresent =
      model.activeSubagentId !== null && nextSubagents.some((s) => s.id === model.activeSubagentId)
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        activeSubagentId: activeStillPresent ? model.activeSubagentId : null,
        rightPaneMode:
          !activeStillPresent && model.rightPaneMode === "subagent"
            ? ("closed" as const)
            : model.rightPaneMode,
        messages: nextMessages
      },
      commands: []
    }
  }

  if (event.kind === "job_update") {
    if (
      model.conversationId.length > 0 &&
      event.job.conversationId.length > 0 &&
      event.job.conversationId !== model.conversationId
    ) {
      return { model, commands: [] }
    }
    const prevJob = model.jobs.find((j) => j.id === event.job.id)
    const nextJobs = upsertAppBackgroundJobSnapshot(model.jobs, event.job)
    const isViewingThisJob = model.rightPaneMode === "jobs" && model.activeJobId === event.job.id
    const transitionedToTerminal = prevJob?.status === "running" && event.job.status !== "running"
    const previewChanged =
      event.job.outputPreview.length > 0 &&
      event.job.outputPreview !== (prevJob?.outputPreview ?? "")
    const shouldRefreshDetail = isViewingThisJob && (transitionedToTerminal || previewChanged)
    return {
      model: {
        ...model,
        jobs: nextJobs,
        ...(model.jobStoppingId === event.job.id && event.job.status !== "running"
          ? { jobStoppingId: null }
          : {})
      },
      commands: shouldRefreshDetail ? [fetchAppJobDetailCmd.make({ jobId: event.job.id })] : []
    }
  }

  if (event.kind === "jobs_sync") {
    const scopedJobs =
      model.conversationId.length > 0
        ? event.jobs.filter(
            (j) => j.conversationId.length === 0 || j.conversationId === model.conversationId
          )
        : event.jobs
    const nextJobs = mergeAppBackgroundJobsSync(model.jobs, scopedJobs)
    const activeStillPresent =
      model.activeJobId !== null && nextJobs.some((j) => j.id === model.activeJobId)
    return {
      model: {
        ...model,
        jobs: nextJobs,
        activeJobId: activeStillPresent ? model.activeJobId : null,
        rightPaneMode:
          !activeStillPresent && model.rightPaneMode === "jobs"
            ? ("closed" as const)
            : model.rightPaneMode
      },
      commands: []
    }
  }

  if (event.kind === "session_wakeups_sync") {
    if (event.wakeups.length === 0) {
      return { model, commands: [] }
    }
    const targetConvId = event.conversationId.trim()
    // Background wakeup for a different conversation: persist to Convex without touching the visible thread.
    if (
      targetConvId.length > 0 &&
      model.conversationId.length > 0 &&
      targetConvId !== model.conversationId
    ) {
      const nonQuietWakeups = event.wakeups.filter(
        (w) =>
          !(
            (w.acknowledgedQuietly === true || w.ending === "acknowledged") &&
            w.text.trim().length === 0 &&
            w.errorText.trim().length === 0 &&
            !w.activity.some((item) => item.kind !== "thought")
          )
      )
      if (nonQuietWakeups.length === 0) {
        return { model, commands: [] }
      }
      const commands: Array<AppStreamCommand> =
        model.authState === "signed_in"
          ? nonQuietWakeups.map((w) =>
              SaveAppAssistantTurn.make({
                conversationId: targetConvId,
                turnId: `oc-wakeup-${w.id}`,
                text: w.text,
                activity: w.activity,
                errorText: w.errorText,
                ending: w.ending || "finished",
                cwd: model.cwd,
                model: model.selectedModel
              })
            )
          : []
      const latestMs = nonQuietWakeups.reduce((acc, w) => Math.max(acc, w.createdMs), 0)
      const existing = model.conversations.find((c) => c.id === targetConvId)
      const nextConversations =
        existing !== undefined
          ? upsertConversationChronological(model.conversations, {
              ...existing,
              updatedMs: Math.max(
                existing.updatedMs,
                latestMs > 0 ? latestMs : at > 0 ? at : Date.now()
              )
            })
          : model.conversations
      return {
        model: { ...model, conversations: nextConversations },
        commands
      }
    }
    const activeConvId = targetConvId || model.conversationId
    // Wait until Convex history finishes loading so we deduplicate accurately against saved messages.
    if (
      model.loadingConversationId.length > 0 ||
      (model.messages.length === 0 && activeConvId.length > 0)
    ) {
      return {
        model: {
          ...model,
          pendingWakeups: {
            conversationId: activeConvId,
            wakeups: [...event.wakeups]
          }
        },
        commands: []
      }
    }
    if (model.streaming || model.submitting) {
      return { model, commands: [] }
    }
    return reconcileAutonomousWakeups(model, activeConvId, event.wakeups, at)
  }

  const evConvId = event.conversationId?.trim() ?? ""
  if (evConvId.length > 0 && evConvId !== model.conversationId) {
    return applyBackgroundWorkerEvent(model, evConvId, event, at)
  }
  if (
    evConvId.length === 0 &&
    event.kind !== "turn_started" &&
    !model.streaming &&
    !model.submitting
  ) {
    const activeBg = Object.values(model.backgroundThreads).find(
      (thread) => thread.streaming || thread.submitting
    )
    if (activeBg) {
      return applyBackgroundWorkerEvent(model, activeBg.conversationId, event, at)
    }
  }

  if (event.kind === "turn_started") {
    if (model.streaming) {
      return { model, commands: [] }
    }
    return {
      model: openAutonomousAssistantTurn(model, at),
      commands: []
    }
  }

  // Belt-and-suspenders: if an autonomous parent wakeup streams content without a preceding
  // `turn_started` event, open a fresh streaming assistant turn with a fresh `activeTurnId` so it
  // never mutates a finished message or skips Convex persistence on `ended`.
  const workingModel =
    !model.streaming &&
    (event.kind === "thought" ||
      event.kind === "reply" ||
      event.kind === "ask" ||
      event.kind === "subagent_spawned")
      ? openAutonomousAssistantTurn(model, at)
      : model

  if (workingModel.messages.length === 0) return { model: workingModel, commands: [] }
  const lastIdx = workingModel.messages.length - 1
  const last = workingModel.messages[lastIdx]
  if (!last || last.role !== "assistant") return { model: workingModel, commands: [] }

  let nextSeq = workingModel.nextSeq
  let lastDeliveryAt = workingModel.lastDeliveryAt
  let flushGen = workingModel.flushGen
  let idleTimerArmed = workingModel.idleTimerArmed
  let idleFlushDueAt = workingModel.idleFlushDueAt
  const activity = [...last.activity]
  let nextSubagents: ReadonlyArray<AppSubagentState> = workingModel.subagents
  let replyText = last.text
  let replyRawText = last.rawText
  let errorText = last.errorText
  const startedAtMs = last.startedAtMs > 0 ? last.startedAtMs : at
  let firstTokenAtMs = last.firstTokenAtMs
  let durationMs = last.durationMs
  let messageModel = last.model
  let messageStats = last.stats
  let statusPhase = last.statusPhase
  let statusDetail = last.statusDetail
  let streaming = last.streaming
  let fadeActive = last.fadeActive
  const commands: Array<AppStreamCommand> = []
  let shouldScroll = false
  let smoothScroll = false

  const promoteInterimReply = () => {
    const trimmed = replyRawText.trim()
    if (trimmed.length > 0) {
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    replyText = ""
    replyRawText = ""
    scanByMessageId.delete(last.id)
    lastDeliveryAt = -1
    idleFlushDueAt = 0
  }

  switch (event.kind) {
    case "turn_status": {
      statusPhase = event.phase
      statusDetail = event.detail
      break
    }
    case "thought": {
      if (event.text.length === 0) return { model: workingModel, commands: [] }
      statusPhase = undefined
      statusDetail = undefined
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (workingModel.authState === "signed_in") {
        queueAppStreamDelta(
          workingModel.conversationId,
          workingModel.activeTurnId,
          "thinking_delta",
          event.text
        )
      }
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${event.text}`
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "thought",
          text: event.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      shouldScroll = true
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "command",
        command: event.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      shouldScroll = true
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      let matched = -1
      for (let i = activity.length - 1; i >= 0; i -= 1) {
        const item = activity[i]
        if (item && item.kind === "command" && item.running === true) {
          if (item.command === event.command || matched === -1) {
            matched = i
            if (item.command === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = activity[matched]!
        const itemDuration = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: event.command || cur.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false,
          ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "command",
          command: event.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false
        })
      }
      shouldScroll = true
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "view",
        path: event.path,
        found: event.found,
        running: false
      })
      shouldScroll = true
      break
    }
    case "reply": {
      if (event.text.length === 0) return { model: workingModel, commands: [] }
      statusPhase = undefined
      statusDetail = undefined
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (workingModel.authState === "signed_in") {
        queueAppStreamDelta(
          workingModel.conversationId,
          workingModel.activeTurnId,
          "text_delta",
          event.text
        )
      }
      closeRunningThoughts(activity, at)
      replyRawText += event.text

      const throttled = lastDeliveryAt >= 0 && at - lastDeliveryAt < ASSISTANT_DELIVERY_THROTTLE_MS
      const streamable = streamableAssistantPrefix(replyRawText)
      if (!throttled && streamable.length > replyText.length) {
        replyText = streamable
        lastDeliveryAt = at
        shouldScroll = true
        smoothScroll = true
      }

      if (replyText !== replyRawText) {
        const nextWakeAt =
          throttled && streamable.length > replyText.length
            ? lastDeliveryAt + ASSISTANT_DELIVERY_THROTTLE_MS
            : at + ASSISTANT_IDLE_FLUSH_MS
        idleFlushDueAt = nextWakeAt
        const delayMs = Math.max(1, idleFlushDueAt - at)
        if (!idleTimerArmed) {
          flushGen += 1
          idleTimerArmed = true
          commands.push(
            ScheduleAppStreamFlush.make({
              gen: flushGen,
              delayMs,
              wakeAt: idleFlushDueAt
            })
          )
        }
      } else {
        idleFlushDueAt = 0
      }
      break
    }
    case "subagent_spawned": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const ticketItemId = `act-sub-t${event.ticket}`
      const isRealSession = event.id.startsWith("ses_")
      const isRunning = event.status === "running"
      let existingIdx = activity.findIndex(
        (it) =>
          it.kind === "subagent" &&
          (it.id === ticketItemId || (isRealSession && it.subagentId === event.id))
      )
      if (existingIdx === -1 && isRealSession) {
        existingIdx = activity.findIndex(
          (it) =>
            it.kind === "subagent" &&
            (!it.subagentId || it.subagentId.startsWith("pending:")) &&
            it.description === event.description
        )
      }
      const nextItem: ActivityItem = {
        id: existingIdx >= 0 ? activity[existingIdx]!.id : ticketItemId,
        kind: "subagent",
        ...(isRealSession ? { subagentId: event.id } : {}),
        agent: event.agent,
        description: event.description,
        directory: event.directory,
        status: event.status,
        running: isRunning,
        ...(event.output.length > 0 ? { output: event.output } : {}),
        ...(at > 0
          ? {
              startedAtMs:
                existingIdx >= 0 && activity[existingIdx]!.startedAtMs
                  ? activity[existingIdx]!.startedAtMs
                  : at
            }
          : {})
      }
      if (existingIdx >= 0) {
        activity[existingIdx] = { ...activity[existingIdx]!, ...nextItem }
      } else {
        activity.push(nextItem)
      }
      if (isRealSession) {
        nextSubagents = upsertAppSubagentSnapshot(nextSubagents, {
          id: event.id,
          parentSessionId: event.parentSessionId,
          agent: event.agent,
          title: event.description,
          description: event.description,
          prompt: event.prompt,
          directory: event.directory,
          status: event.status,
          startedAtMs: at > 0 ? at : Date.now(),
          endedAtMs: isRunning ? null : at > 0 ? at : Date.now(),
          toolCount: 0,
          currentAction: isRunning ? "Working" : "",
          waitingPermission: false,
          reply: "",
          errorText: event.status === "failed" ? event.output : ""
        })
      }
      shouldScroll = true
      break
    }
    case "ended": {
      clearAppStreamDeltaBuffer(model.conversationId)
      closeRunningThoughts(activity, at)
      const flushed = replyText !== replyRawText
      replyText = replyRawText
      scanByMessageId.delete(last.id)
      streaming = false
      lastDeliveryAt = -1
      idleFlushDueAt = 0
      idleTimerArmed = false
      flushGen += 1
      const interrupted = event.ending === "interrupted" || event.ending === "stopped"
      for (let i = 0; i < activity.length; i += 1) {
        const item = activity[i]
        // Background subagents continue running independently after the parent turn finishes.
        if (item && item.running === true && item.kind !== "subagent") {
          const itemDuration = durationBetween(item.startedAtMs, at)
          activity[i] = {
            ...item,
            running: false,
            ...(interrupted ? { interrupted: true } : {}),
            ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
          }
        }
      }
      const turnDuration = durationBetween(startedAtMs, at)
      if (turnDuration !== undefined) {
        durationMs = turnDuration
      }
      const fallbackTtftMs =
        firstTokenAtMs !== undefined && startedAtMs > 0 && firstTokenAtMs >= startedAtMs
          ? Math.round(firstTokenAtMs - startedAtMs)
          : 0
      const resolvedModel = event.stats?.model || messageModel || workingModel.selectedModel
      messageModel = resolvedModel
      if (event.stats !== undefined) {
        messageStats = {
          ...event.stats,
          model: resolvedModel,
          ttftMs: event.stats.ttftMs > 0 ? event.stats.ttftMs : fallbackTtftMs
        }
      } else if (fallbackTtftMs > 0) {
        messageStats = {
          model: resolvedModel,
          ttftMs: fallbackTtftMs,
          decodeMs: Math.max(1, turnDuration ?? 1),
          outputTokens: 0,
          tokPerSec: 0
        }
      }
      writeCachedAppMsgStats(workingModel.conversationId, replyText, messageStats)
      const isErr =
        event.ending === "error" ||
        event.ending === "failed" ||
        event.ending === "usage_limit" ||
        event.ending === "auth_required"
      const endedNote = event.text.trim()
      if (isErr && endedNote.length > 0) {
        errorText = endedNote
      } else if (interrupted && endedNote.length > 0 && replyText.trim().length === 0) {
        errorText = endedNote
      }
      const isQuietAck =
        event.ending === "acknowledged" &&
        replyText.trim().length === 0 &&
        errorText.trim().length === 0 &&
        !activity.some((item) => item.kind !== "thought")
      if (isQuietAck) {
        return {
          model: {
            ...workingModel,
            nextSeq,
            lastDeliveryAt,
            flushGen,
            idleTimerArmed,
            idleFlushDueAt,
            streaming: false,
            activeTurnId: "",
            submitting: false,
            messages: workingModel.messages.slice(0, lastIdx)
          },
          commands
        }
      }
      if (replyText.length > 0) {
        fadeActive = true
        commands.push(ScheduleAppFadeSettle.make({ messageId: last.id }))
      } else {
        fadeActive = false
      }
      if (
        workingModel.authState === "signed_in" &&
        workingModel.conversationId.length > 0 &&
        workingModel.activeTurnId.length > 0
      ) {
        commands.push(
          SaveAppAssistantTurn.make({
            conversationId: workingModel.conversationId,
            turnId: workingModel.activeTurnId,
            text: replyText,
            activity,
            errorText,
            ending: event.ending,
            cwd: workingModel.cwd,
            model: workingModel.selectedModel
          })
        )
      }
      notifyVoiceDispatchedOutcome(workingModel.conversationId, {
        ending: event.ending,
        replyText,
        errorText
      })
      shouldScroll = true
      smoothScroll = flushed
      statusPhase = undefined
      statusDetail = undefined
      break
    }
  }

  const sanitizedEndedProvenance =
    event.kind === "ended"
      ? sanitizeCapabilityProvenanceList(event.capabilityProvenance)
      : undefined
  const nextMessages = [...workingModel.messages]
  const { statusPhase: _prevPhase, statusDetail: _prevDetail, ...lastBase } = last
  nextMessages[lastIdx] = {
    ...lastBase,
    text: replyText,
    rawText: replyRawText,
    activity,
    errorText,
    startedAtMs,
    ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
    durationMs,
    ...(messageModel !== undefined ? { model: messageModel } : {}),
    ...(messageStats !== undefined ? { stats: messageStats } : {}),
    ...(sanitizedEndedProvenance !== undefined
      ? { capabilityProvenance: sanitizedEndedProvenance }
      : {}),
    ...(statusPhase !== undefined ? { statusPhase } : {}),
    ...(statusDetail !== undefined ? { statusDetail } : {}),
    ...(event.kind === "ended" && (event.ending === "interrupted" || event.ending === "stopped")
      ? { stopped: true }
      : {}),
    streaming,
    fadeActive
  }
  if (shouldScroll) {
    scrollThreadToBottom(false, smoothScroll)
  }

  const nextConversations =
    event.kind === "ended" && workingModel.conversationId.length > 0
      ? (() => {
          const existing = workingModel.conversations.find(
            (c) => c.id === workingModel.conversationId
          )
          if (!existing) return workingModel.conversations
          return upsertConversationChronological(workingModel.conversations, {
            ...existing,
            updatedMs: at > 0 ? at : Date.now()
          })
        })()
      : workingModel.conversations

  // Auto-drain next queued follow-up for this conversation when the active turn ends cleanly.
  let remainingQueued = workingModel.queuedFollowUps
  let nextActiveTurnId = streaming ? workingModel.activeTurnId : ""
  let nextSubmitting = workingModel.submitting
  if (event.kind === "ended") {
    const interrupted = event.ending === "interrupted" || event.ending === "stopped"
    const isErr =
      event.ending === "error" ||
      event.ending === "failed" ||
      event.ending === "usage_limit" ||
      event.ending === "auth_required"
    if (!interrupted && !isErr) {
      const qIdx = workingModel.queuedFollowUps.findIndex(
        (q) => q.conversationId === workingModel.conversationId
      )
      if (qIdx >= 0) {
        const nextQueued = workingModel.queuedFollowUps[qIdx]!
        remainingQueued = [
          ...workingModel.queuedFollowUps.slice(0, qIdx),
          ...workingModel.queuedFollowUps.slice(qIdx + 1)
        ]
        const userSeq = nextSeq + 1
        const assistantSeq = userSeq + 1
        nextSeq = assistantSeq
        const nextTurnId = generateAppUuid()
        nextActiveTurnId = nextTurnId
        streaming = true
        nextSubmitting = true
        nextMessages.push(
          {
            id: `msg-${userSeq}`,
            role: "user",
            text: nextQueued.text,
            rawText: nextQueued.text,
            ...(nextQueued.attachments && nextQueued.attachments.length > 0
              ? { attachments: [...nextQueued.attachments] }
              : {}),
            activity: [],
            errorText: "",
            startedAtMs: 0,
            durationMs: null,
            streaming: false,
            fadeActive: false
          },
          {
            id: `msg-${assistantSeq}`,
            role: "assistant",
            text: "",
            rawText: "",
            activity: [],
            errorText: "",
            startedAtMs: at > 0 ? at : Date.now(),
            durationMs: null,
            model: workingModel.selectedModel,
            statusPhase: "Sending",
            statusDetail:
              workingModel.availableModels.find((m) => m.id === workingModel.selectedModel)?.name ??
              workingModel.selectedModel,
            streaming: true,
            fadeActive: true
          }
        )
        commands.push(
          SubmitAppPrompt.make({
            ...(workingModel.conversationId.length > 0
              ? { conversationId: workingModel.conversationId }
              : {}),
            text: nextQueued.text,
            ...(nextQueued.attachments && nextQueued.attachments.length > 0
              ? { attachments: [...nextQueued.attachments] }
              : {}),
            ...(nextQueued.fileAttachments && nextQueued.fileAttachments.length > 0
              ? { fileAttachments: [...nextQueued.fileAttachments] }
              : {})
          })
        )
        if (workingModel.authState === "signed_in" && workingModel.conversationId.length > 0) {
          commands.push(
            SaveAppUserMessage.make({
              conversationId: workingModel.conversationId,
              turnId: nextTurnId,
              text: nextQueued.text,
              cwd: workingModel.cwd,
              model: workingModel.selectedModel,
              isFirstMessage: false
            })
          )
        }
        scrollThreadToBottom(true)
      }
    }
  }

  return {
    model: {
      ...workingModel,
      conversations: nextConversations,
      nextSeq,
      lastDeliveryAt,
      flushGen,
      idleTimerArmed,
      idleFlushDueAt,
      streaming,
      submitting: nextSubmitting,
      activeTurnId: nextActiveTurnId,
      queuedFollowUps: remainingQueued,
      ...(event.kind === "ended" && !streaming
        ? {
            inferenceDismissedTurnId: null,
            inferenceLiveActive: false,
            inferenceLivePhase: "idle" as const,
            inferenceLiveTokPerSec: 0,
            pendingQuestions: workingModel.pendingQuestions.filter(
              (q) =>
                Boolean(q.conversationId) &&
                Boolean(workingModel.conversationId) &&
                q.conversationId !== workingModel.conversationId
            )
          }
        : {}),
      messages: nextMessages,
      subagents: nextSubagents
    },
    commands
  }
}
