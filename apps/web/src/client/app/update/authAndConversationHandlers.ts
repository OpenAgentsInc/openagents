import { Command, type Component } from "effect/ui"
import {
  parseComposerDelegateCommand,
  parseInferSlashCommand,
  parseTBenchSlashCommand,
  redactCloudTunnelInvitesInText
} from "@openagentsinc/shared/composer.ts"
import { OLDER_CHATS_PAGE_SIZE } from "@openagentsinc/shared/workspace-flags.ts"
import { syncDesktopIdePreferences } from "../bridge.ts"
import {
  defaultImagePrompt,
  MAX_IMAGE_ATTACHMENTS,
  sanitizeImageAttachments,
  type ContextChipRecord,
  type FileAttachmentRef,
  type ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  deriveAppTitle,
  detectAppSourceDevice,
  generateAppUuid
} from "../../services/AppConvexSync.ts"
import { bareVoiceRuntime } from "../../services/AppVoiceRuntime.ts"
import {
  type AppMessage,
  type AppModel,
  EMPTY_APP_CREDITS,
  isAppInteractiveAuth
} from "../schemas.ts"
import {
  DEFAULT_CLOUD_MODEL_ID,
  isAgentQModel,
  isAppModelTextOnly,
  isCloudAuthBypassModel,
  isLocalAgentQReady,
  isNarrowViewport,
  isValidEmail,
  mergeConversationsChronological,
  psionicTextOnlyTooltip,
  upsertConversationChronological
} from "../helpers.ts"
import { CLOSED_COMMAND_PALETTE_STATE } from "../commandPaletteSchemas.ts"
import { dispatchComposerAttachments } from "@openagentsinc/ui/composer"
import {
  clearAppStreamDeltaBuffer,
  focusAppInput,
  focusLoginField,
  hasElectronIdeBridge,
  isElectronLocalModelHost,
  postNativeMessage,
  requestAppLiveRefresh,
  scrollThreadToBottom
} from "../bridge.ts"
import {
  extractKnownSubagentIdsFromMessages,
  fetchAppCreditsCmd,
  fetchAppTeamsProjectsCmd,
  fetchLocalModelStateCmd,
  formatInitialTBenchStatus,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  mergeAppMessageClientMetadata,
  ProcessAppImages,
  runTBenchSlashCmd,
  SaveAppUserMessage,
  SetAppConversation,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth,
  focusAppSidebarSearchCmd,
  updateAppConversationMetaCmd
} from "../commands.ts"
import {
  type AppStreamCommand,
  omitBackgroundThread,
  stashForegroundIfBusy,
  syncSubagentsOntoMessages
} from "../subagentsAndJobsReducer.ts"
import { reconcileAutonomousWakeups } from "../workerEventReducer.ts"
import { bareMessagesEquivalent } from "../views/subagentsAndJobsViews.ts"
import { fetchAppEnvironmentsCmd } from "../environmentCommands.ts"
import { defineAppUpdateHandlers } from "./types.ts"
import { formatRichAttachmentsAndChips } from "./promptFormat.ts"
import { type AppMsg } from "../msg.ts"

const submitAppPromptTransition = <Tag extends AppMsg["_tag"]>(
  $: Component.Update<AppModel, AppMsg, never, {}, {}, Extract<AppMsg, { readonly _tag: Tag }>>,
  input: {
    readonly rawPrompt: string
    readonly rawAttachments: ReadonlyArray<ImageAttachment>
    readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
    readonly chips?: ReadonlyArray<ContextChipRecord> | undefined
    readonly action?: "steer" | "queue" | undefined
    readonly bypassFastPath?: boolean | undefined
    readonly escalateFastPathRuleId?: string | undefined
  }
) => {
  // Strict client-side guard: never allow submitting prompts unless authenticated or local_only.
  if (
    !isAppInteractiveAuth($.model.authState) ||
    $.model.submitting ||
    $.model.processingImages ||
    $.model.loadingConversationId.length > 0
  ) {
    return $.model
  }
  const trimmed = formatRichAttachmentsAndChips(
    input.rawPrompt.trim(),
    input.fileAttachments,
    input.chips
  )
  const stagedAttachments = sanitizeImageAttachments(input.rawAttachments)
  if (trimmed.length === 0 && stagedAttachments.length === 0) {
    return $.model
  }
  const isMidStream = $.model.streaming
  if (isMidStream) {
    const effectiveAction = input.action ?? $.model.composerDispatchMode
    const activeConvId = $.model.conversationId
    if (effectiveAction === "queue") {
      const queuedItem = {
        id: `q-${generateAppUuid()}`,
        conversationId: activeConvId,
        text: trimmed,
        ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
        ...(input.fileAttachments && input.fileAttachments.length > 0
          ? { fileAttachments: [...input.fileAttachments] }
          : {}),
        ...(input.chips && input.chips.length > 0 ? { chips: [...input.chips] } : {}),
        createdAtMs: Date.now()
      }
      return $.evolve({
        draft: "",
        attachments: [],
        processingImages: false,
        attachmentError: null,
        draggingImages: false,
        queuedFollowUps: [...$.model.queuedFollowUps, queuedItem]
      })
    }

    // Mid-stream STEER: immediately surface the user's message in the chat thread,
    // settle the active streaming slot, and dispatch an immediate steer to the engine.
    if (
      $.model.authState === "local_only" &&
      !isCloudAuthBypassModel($.model.selectedModel)
    ) {
      return $.model
    }
    const baseSteerPrompt =
      trimmed.length > 0 ? trimmed : defaultImagePrompt(stagedAttachments.length)
    const now = Date.now()
    const priorMessages = [...$.model.messages]
    const lastIdx = priorMessages.length - 1
    const lastMsg = lastIdx >= 0 ? priorMessages[lastIdx] : undefined
    if (lastMsg && lastMsg.role === "assistant") {
      const hasContent =
        lastMsg.text.trim().length > 0 ||
        lastMsg.rawText.trim().length > 0 ||
        lastMsg.activity.length > 0 ||
        lastMsg.errorText.trim().length > 0
      if (!hasContent) {
        priorMessages.pop()
      } else {
        priorMessages[lastIdx] = {
          ...lastMsg,
          streaming: false,
          fadeActive: false,
          activity: lastMsg.activity.map((item) =>
            item.running === true && item.kind !== "subagent"
              ? { ...item, running: false }
              : item
          )
        }
      }
    }
    const userSeq = $.model.nextSeq + 1
    const assistantSeq = userSeq + 1
    const steerTurnId = generateAppUuid()
    const nextMessages: ReadonlyArray<AppMessage> = [
      ...priorMessages,
      {
        id: `msg-${userSeq}`,
        role: "user",
        text: trimmed,
        rawText: trimmed,
        ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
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
        startedAtMs: now,
        durationMs: null,
        model: $.model.selectedModel,
        statusPhase: "Steering",
        statusDetail:
          $.model.availableModels.find((m) => m.id === $.model.selectedModel)?.name ??
          $.model.selectedModel,
        streaming: true,
        fadeActive: true
      }
    ]
    clearAppStreamDeltaBuffer(activeConvId)
    scrollThreadToBottom(true)
    queueMicrotask(() => {
      scrollThreadToBottom(true)
      focusAppInput(true)
    })
    const steerCmd = SubmitAppPrompt.make({
      ...(activeConvId.length > 0 ? { conversationId: activeConvId } : {}),
      text: baseSteerPrompt,
      model: $.model.selectedModel,
      ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
      ...(input.fileAttachments && input.fileAttachments.length > 0
        ? { fileAttachments: [...input.fileAttachments] }
        : {}),
      delivery: "steer"
    })
    const nextTr = $.evolve({
      activeTurnId: steerTurnId,
      draft: "",
      attachments: [],
      processingImages: false,
      attachmentError: null,
      attachmentGen: $.model.attachmentGen + 1,
      draggingImages: false,
      submitting: true,
      streaming: true,
      nextSeq: assistantSeq,
      messages: nextMessages
    })
    if ($.model.authState === "signed_in" && activeConvId.length > 0) {
      return nextTr.run(
        steerCmd,
        SaveAppUserMessage.make({
          conversationId: activeConvId,
          turnId: steerTurnId,
          text: trimmed,
          cwd: $.model.cwd,
          model: $.model.selectedModel,
          isFirstMessage: false
        })
      )
    }
    return nextTr.run(steerCmd)
  }
  if (trimmed.toLowerCase() === "/model" && stagedAttachments.length === 0) {
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    const cmds =
      isElectronLocalModelHost() && $.model.localModel === null
        ? [fetchLocalModelStateCmd.make()]
        : []
    const tr = $.evolve({
      draft: "",
      modelPickerOpen: true
    })
    return cmds.length > 0 ? tr.run(...cmds) : tr
  }
  const inferParsed =
    stagedAttachments.length === 0 ? parseInferSlashCommand(trimmed) : null
  if (inferParsed !== null && !isElectronLocalModelHost()) {
    return $.evolve({
      draft: "",
      attachmentError:
        "Cloud GPU E2EE tunnel commands (/infer) are only available in OpenAgents Desktop."
    })
  }
  const tbenchParsed =
    stagedAttachments.length === 0 && inferParsed === null ? parseTBenchSlashCommand(trimmed) : null
  if (tbenchParsed !== null && !isElectronLocalModelHost()) {
    return $.evolve({
      attachmentError:
        "Terminal-Bench container practice (/tbench) is only available in OpenAgents Desktop."
    })
  }
  const delegateParsed =
    tbenchParsed === null
      ? parseComposerDelegateCommand(trimmed)
      : null
  if (delegateParsed?.kind === "direct" || delegateParsed?.kind === "direct_missing_task") {
    return $.evolve({
      attachmentError: "Only Agent Q is enabled."
    })
  }

  const effectiveSelectedModel = $.model.selectedModel.trim() || "agent-q/agent-q"
  const baseWorkerPrompt =
    trimmed.length > 0 ? trimmed : defaultImagePrompt(stagedAttachments.length)
  const workerPrompt =
    delegateParsed?.kind === "inline_mention" &&
    isElectronLocalModelHost() &&
    delegateParsed.delegateId === "claude" &&
    $.model.claudeDelegateStatus?.enabled === true
      ? `<delegation_hint>The user mentioned @claude in this prompt. Delegate the @claude-scoped portion using delegate_agent({ target: "claude", mode: "worktree_patch", description, prompt }) (or external_agents.delegate_claude via call_dynamic_tool).</delegation_hint>\n\n${baseWorkerPrompt}`
      : baseWorkerPrompt
  // Always strip single-use oat1_ cloud GPU invites before storing in conversation title/history (#14413)
  const displayUserText = redactCloudTunnelInvitesInText(trimmed)
  const titleSource =
    displayUserText.length > 0
      ? displayUserText
      : stagedAttachments.length === 1
        ? stagedAttachments[0]?.name || "Image"
        : `${stagedAttachments.length} images`
  const isFirstMessage = $.model.messages.length === 0
  const conversationId =
    $.model.conversationId.length > 0 ? $.model.conversationId : generateAppUuid()
  const turnId = generateAppUuid()
  const now = Date.now()
  const existingConv = $.model.conversations.find((c) => c.id === conversationId)
  const nextConversations = upsertConversationChronological($.model.conversations, {
    id: conversationId,
    title:
      existingConv && existingConv.title.trim().length > 0
        ? existingConv.title
        : deriveAppTitle(titleSource),
    workspace: $.model.cwd || existingConv?.workspace || "",
    sourceDevice: existingConv?.sourceDevice || detectAppSourceDevice(),
    updatedMs: now
  })
  const userSeq = $.model.nextSeq + 1
  const assistantSeq = userSeq + 1
  const nextMessages: ReadonlyArray<AppMessage> = [
    ...$.model.messages,
    {
      id: `msg-${userSeq}`,
      role: "user",
      text: displayUserText,
      rawText: displayUserText,
      ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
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
      startedAtMs: 0,
      durationMs: null,
      model: effectiveSelectedModel,
      ...(() => {
        if (tbenchParsed !== null) {
          return formatInitialTBenchStatus(tbenchParsed)
        }
        const selectedLabel =
          $.model.availableModels.find((m) => m.id === effectiveSelectedModel)?.name ??
          effectiveSelectedModel
        const q4Srv = $.model.localModel?.qwen4?.server
        if ($.model.selectedModel === "psionic/qwen4-35b-a3b") {
          const hwBackend = $.model.localModel?.hardware?.backend
          const backendTag =
            hwBackend === "cuda"
              ? "CUDA"
              : hwBackend === "metal"
                ? "Metal 4"
                : "Local Psionic"
          if (q4Srv?.state === "starting") {
            return {
              statusPhase: q4Srv.startupPhase || "Loading model",
              statusDetail: q4Srv.startupDetail || `Initializing ${backendTag}`
            }
          }
          if (q4Srv?.state === "ready") {
            return {
              statusPhase: "Sending",
              statusDetail: `Qwen4 35B-A3B · ${backendTag}`
            }
          }
          return {
            statusPhase: "Starting",
            statusDetail: `Qwen4 35B-A3B · local ${backendTag} runtime`
          }
        }
        return {
          statusPhase: "Sending",
          statusDetail: selectedLabel
        }
      })(),
      streaming: true,
      fadeActive: true
    }
  ]
  scrollThreadToBottom(true)
  queueMicrotask(() => {
    scrollThreadToBottom(true)
    focusAppInput(true)
  })
  const submitCmd =
    tbenchParsed !== null
      ? runTBenchSlashCmd.make({
          conversationId,
          commandText: trimmed
        })
      : SubmitAppPrompt.make({
          conversationId,
          text: workerPrompt,
          model: effectiveSelectedModel,
          ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
          ...(input.fileAttachments && input.fileAttachments.length > 0
            ? { fileAttachments: [...input.fileAttachments] }
            : {}),
          ...(input.bypassFastPath === true ? { bypassFastPath: true } : {}),
          ...(input.escalateFastPathRuleId
            ? { escalateFastPathRuleId: input.escalateFastPathRuleId }
            : {})
        })
  const nextTransition = $.evolve({
    selectedModel: effectiveSelectedModel,
    conversationId,
    conversations: nextConversations,
    activeTurnId: turnId,
    draft: "",
    attachments: [],
    processingImages: false,
    attachmentError: null,
    attachmentGen: $.model.attachmentGen + 1,
    draggingImages: false,
    submitting: true,
    streaming: true,
    nextSeq: assistantSeq,
    lastDeliveryAt: -1,
    idleTimerArmed: false,
    idleFlushDueAt: 0,
    flushGen: $.model.flushGen + 1,
    messages: nextMessages,
    backgroundThreads: omitBackgroundThread($.model.backgroundThreads, conversationId)
  })
  if ($.model.authState === "signed_in") {
    return nextTransition.run(
      submitCmd,
      SaveAppUserMessage.make({
        conversationId,
        turnId,
        text: trimmed,
        ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
        cwd: $.model.cwd,
        isFirstMessage,
        model: $.model.selectedModel
      })
    )
  }
  return nextTransition.run(submitCmd)
}

export const authAndConversationHandlers = defineAppUpdateHandlers({
    FastPathEscalateRequested: ($, msg) =>
      submitAppPromptTransition($, { rawPrompt: msg.prompt, rawAttachments: [], bypassFastPath: true, escalateFastPathRuleId: msg.ruleId }),

    LoginEmailChanged: ($, msg) =>
      $.evolve({ loginEmail: msg.value, loginError: null }),

    LoginCodeChanged: ($, msg) =>
      $.evolve({ loginCode: msg.value, loginError: null }),

    LoginSubmittedEmail: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const email = $.model.loginEmail.trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({ loginError: "Enter a valid email address.", loginInfo: null })
      }
      return $.evolve({
        loginPendingAction: "email" as const,
        loginSentEmail: email,
        loginError: null,
        loginInfo: null
      }).run(StartAppMagicAuth.make({ email }))
    },

    LoginClickedResend: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const email = ($.model.loginSentEmail || $.model.loginEmail).trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({
          loginScreen: "email" as const,
          loginError: "Enter a valid email address.",
          loginInfo: null
        })
      }
      return $.evolve({
        loginPendingAction: "resend" as const,
        loginError: null,
        loginInfo: null
      }).run(StartAppMagicAuth.make({ email }))
    },

    LoginMagicStartSettled: ($, { result }) => {
      if (result.ok) {
        queueMicrotask(() => focusLoginField("login-code-input"))
        return $.evolve({
          loginPendingAction: "none" as const,
          loginScreen: "code" as const,
          loginCode: "",
          loginError: null,
          loginInfo: "Enter the 6-digit code we emailed you."
        })
      }
      return $.evolve({
        loginPendingAction: "none" as const,
        loginError: result.message || "Could not send log-in code. Try again.",
        loginInfo: null
      })
    },

    LoginSubmittedCode: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const digits = $.model.loginCode.replace(/\D/g, "")
      if (digits.length < 4) {
        return $.evolve({
          loginError: "Enter the 6-digit verification code from your email.",
          loginInfo: null
        })
      }
      const email = ($.model.loginSentEmail || $.model.loginEmail).trim().toLowerCase()
      return $.evolve({
        loginPendingAction: "verify" as const,
        loginError: null,
        loginInfo: null
      }).run(VerifyAppMagicAuth.make({ email, code: digits }))
    },

    LoginClickedChangeEmail: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      queueMicrotask(() => focusLoginField("login-email-input"))
      return $.evolve({
        loginScreen: "email" as const,
        loginCode: "",
        loginError: null,
        loginInfo: null
      })
    },

    LoginClickedOAuth: ($, { provider }) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const emailHint = $.model.loginEmail.trim()
      const pendingAction = provider === "AppleOAuth" ? ("apple" as const) : ("google" as const)
      return $.evolve({
        loginPendingAction: pendingAction,
        loginError: null,
        loginInfo: null
      }).run(
        StartAppOAuth.make({
          provider,
          ...(emailHint.length > 0 ? { emailHint } : {})
        })
      )
    },

    LoginClickedUseLocally: ($) => {
      if (!isElectronLocalModelHost()) return $.model
      const lm = $.model.localModel
      const localModelId = "agent-q/agent-q"
      const activeVar = lm ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null : null
      syncDesktopIdePreferences({ selectedModel: localModelId })
      postNativeMessage({ method: "setModel", model: localModelId, id: `model_${Date.now()}` })
      postNativeMessage({ method: "enterLocalOnly", id: `local_only_${Date.now()}` })
      const nextModels = $.model.availableModels.some((m) => isAgentQModel(m.id))
        ? $.model.availableModels
        : [
            { id: localModelId, name: "Agent Q", contextLimit: lm?.qwen4?.effectiveContextTokens ?? 262_144, outputLimit: 32_768, local: true, ready: true },
            ...$.model.availableModels
          ]
      if (activeVar?.installed || lm?.variants.some((v) => v.installed)) queueMicrotask(() => focusAppInput(true))
      return $.evolve({
        authState: "local_only" as const, authAccountId: "", authEmail: "", authLabel: "Local Mode",
        localSetupRequested: true,
        loginPendingAction: "none" as const, loginError: null, loginInfo: null, loginCode: "",
        credits: EMPTY_APP_CREDITS, conversationsLoading: false, selectedModel: localModelId,
        availableModels: nextModels, settingsOpen: false, activeView: "chat" as const,
        localModelHighlight: false, attachments: [], draggingImages: false, attachmentError: null
      }).run(fetchLocalModelStateCmd.make())
    },

    RequestedSignInFromLocalOnly: ($) => {
      postNativeMessage({ method: "exitLocalOnly", id: `exit_local_${Date.now()}` })
      if ($.model.hydratedAccountId.trim().length > 0) {
        const switchToCloudModel = isAgentQModel($.model.selectedModel) && !isLocalAgentQReady($.model.localModel)
        if (switchToCloudModel) {
          syncDesktopIdePreferences({ selectedModel: DEFAULT_CLOUD_MODEL_ID })
          postNativeMessage({ method: "setModel", model: DEFAULT_CLOUD_MODEL_ID, id: `model_cloud_${Date.now()}` })
        }
        queueMicrotask(() => focusAppInput(true))
        return $.evolve({
          authState: "signed_in" as const, authAccountId: $.model.hydratedAccountId,
          localSetupRequested: false,
          ...(switchToCloudModel ? { selectedModel: DEFAULT_CLOUD_MODEL_ID } : {}),
          settingsOpen: false, activeView: "chat" as const, loginPendingAction: "none" as const,
          loginError: null, loginInfo: null
        }).run(fetchAppCreditsCmd.make({ teamId: $.model.tp.activeTeamId }))
      }
      queueMicrotask(() => focusLoginField("login-email-input"))
      return $.evolve({
        authState: "signed_out" as const, localSetupRequested: false, settingsOpen: false, activeView: "chat" as const,
        loginScreen: "email" as const, loginCode: "", loginPendingAction: "none" as const,
        loginError: null, loginInfo: null
      })
    },

    LoginAuthSettled: ($, { result }) => {
      if (result.ok) {
        const accountId = result.accountId ?? $.model.authAccountId
        const shouldHydrate =
          accountId.length > 0 &&
          accountId !== $.model.hydratedAccountId &&
          $.model.messages.length === 0
        queueMicrotask(() => focusAppInput(true))
        const next = $.evolve({
          authState: "signed_in" as const,
          localSetupRequested: false,
          authAccountId: accountId,
          authEmail: result.email ?? $.model.authEmail,
          authLabel: result.label ?? $.model.authLabel,
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null,
          loginCode: "",
          ...(accountId.length > 0
            ? {
                hydratedAccountId: accountId,
                conversationsLoading: shouldHydrate
              }
            : {})
        })
        return shouldHydrate
          ? next.run(
              HydrateAppConvex.make({ accountId }),
              fetchAppTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true }),
              fetchAppEnvironmentsCmd.make({})
            )
          : next.run(
              fetchAppTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true }),
              fetchAppEnvironmentsCmd.make({})
            )
      }
      if (result.cancelled === true) {
        return $.evolve({
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null
        })
      }
      return $.evolve({
        loginPendingAction: "none" as const,
        loginError: result.message || "Log-in did not finish. Try again.",
        loginInfo: null
      })
    },

    ConvexHydrated: ($, { result }) => {
      if ($.model.authState !== "signed_in") return $.model
      if (result.accountId !== $.model.authAccountId) return $.model
      const mergedConversations = mergeConversationsChronological(
        result.conversations ?? [],
        $.model.conversations
      )
      const hydratedSeq = result.lastEventSeq ?? 0
      if (
        $.model.messages.length > 0 ||
        $.model.loadingConversationId.length > 0 ||
        $.model.submitting ||
        $.model.streaming ||
        Object.keys($.model.backgroundThreads).length > 0
      ) {
        return $.evolve({
          conversations: mergedConversations,
          conversationsLoading: false,
          ...(result.conversationId.length > 0 && $.model.conversationId.length === 0
            ? { conversationId: result.conversationId, lastSyncedSeq: hydratedSeq }
            : {})
        })
      }
      if (result.messages.length === 0) {
        return $.evolve({
          conversations: mergedConversations,
          conversationsLoading: false,
          ...(result.conversationId.length > 0 && $.model.conversationId.length === 0
            ? { conversationId: result.conversationId, lastSyncedSeq: hydratedSeq }
            : {})
        })
      }
      scrollThreadToBottom(true)
      queueMicrotask(() => scrollThreadToBottom(true))
      const hydratedMessages =
        result.conversationId === $.model.conversationId
          ? mergeAppMessageClientMetadata($.model.messages, result.messages, result.conversationId)
          : mergeAppMessageClientMetadata([], result.messages, result.conversationId)
      const hydratedModel: AppModel = {
        ...$.model,
        conversations: mergedConversations,
        conversationsLoading: false,
        conversationId: result.conversationId,
        lastSyncedSeq: hydratedSeq,
        nextSeq: Math.max($.model.nextSeq, hydratedMessages.length + 1),
        messages: syncSubagentsOntoMessages(hydratedMessages, $.model.subagents, Date.now())
      }
      if (
        $.model.pendingWakeups &&
        ($.model.pendingWakeups.conversationId === "" ||
          $.model.pendingWakeups.conversationId === result.conversationId)
      ) {
        const reconciled = reconcileAutonomousWakeups(
          hydratedModel,
          result.conversationId,
          $.model.pendingWakeups.wakeups,
          Date.now()
        )
        return reconciled.commands.length > 0
          ? $.set(reconciled.model).run(...reconciled.commands)
          : $.set(reconciled.model)
      }
      return $.set(hydratedModel)
    },

    ConversationsSynced: ($, { accountId, conversations }) => {
      if ($.model.authState !== "signed_in" || accountId !== $.model.authAccountId) {
        return $.model
      }
      const mergedConversations = mergeConversationsChronological(
        conversations,
        $.model.conversations
      )
      return $.evolve({
        conversations: mergedConversations,
        conversationsLoading: false
      })
    },

    PsionicDaemonSessionsReceived: ($, { conversations }) => {
      if (conversations.length === 0) return $.model
      const mergedConversations = mergeConversationsChronological(
        conversations,
        $.model.conversations
      )
      return $.evolve({
        conversations: mergedConversations,
        conversationsLoading: false
      })
    },

    ConversationSynced: ($, { snapshot }) => {
      if (
        $.model.authState !== "signed_in" ||
        snapshot.accountId !== $.model.authAccountId ||
        snapshot.conversationId.length === 0 ||
        snapshot.conversationId !== $.model.conversationId ||
        $.model.submitting ||
        $.model.streaming ||
        $.model.loadingConversationId.length > 0
      ) {
        return $.model
      }
      if (
        snapshot.lastEventSeq > 0 &&
        $.model.lastSyncedSeq > 0 &&
        snapshot.lastEventSeq < $.model.lastSyncedSeq
      ) {
        return $.model
      }
      const hasUnsavedLocal = $.model.messages.some((m) => m.id.startsWith("msg-"))
      if (hasUnsavedLocal && snapshot.messages.length < $.model.messages.length) {
        return $.model
      }
      const localTail = $.model.messages[$.model.messages.length - 1]
      const remoteTail = snapshot.messages[snapshot.messages.length - 1]
      if (
        hasUnsavedLocal &&
        snapshot.messages.length === $.model.messages.length &&
        localTail?.id.startsWith("msg-") &&
        localTail.role === "assistant" &&
        !localTail.streaming &&
        remoteTail?.role === "assistant" &&
        remoteTail.streaming
      ) {
        return $.model
      }

      const nextSyncedSeq = Math.max($.model.lastSyncedSeq, snapshot.lastEventSeq)
      const nextConversations =
        snapshot.updatedMs > 0
          ? (() => {
              const existing = $.model.conversations.find((c) => c.id === snapshot.conversationId)
              if (!existing || snapshot.updatedMs <= existing.updatedMs) {
                return $.model.conversations
              }
              return upsertConversationChronological($.model.conversations, {
                ...existing,
                updatedMs: snapshot.updatedMs
              })
            })()
          : $.model.conversations

      const mergedSnapshotMessages = mergeAppMessageClientMetadata(
        $.model.messages,
        snapshot.messages,
        snapshot.conversationId
      )
      if (bareMessagesEquivalent($.model.messages, mergedSnapshotMessages)) {
        if (nextSyncedSeq === $.model.lastSyncedSeq && nextConversations === $.model.conversations) {
          return $.model
        }
        return $.evolve({
          lastSyncedSeq: nextSyncedSeq,
          conversations: nextConversations
        })
      }

      const grew =
        mergedSnapshotMessages.length > $.model.messages.length ||
        (remoteTail !== undefined &&
          (localTail === undefined ||
            remoteTail.text.length > localTail.text.length ||
            remoteTail.activity.length > localTail.activity.length ||
            (localTail.streaming && !remoteTail.streaming)))
      if (grew) {
        scrollThreadToBottom(false, true)
        queueMicrotask(() => scrollThreadToBottom(false, true))
      }

      return $.evolve({
        lastSyncedSeq: nextSyncedSeq,
        conversations: nextConversations,
        nextSeq: Math.max($.model.nextSeq, mergedSnapshotMessages.length + 1),
        messages: syncSubagentsOntoMessages(mergedSnapshotMessages, $.model.subagents, Date.now())
      })
    },

    SelectedConversation: ($, { id }) => {
      const targetId = id.trim()
      if (targetId.length === 0 || !isAppInteractiveAuth($.model.authState)) {
        return $.model
      }
      const isSignedIn = $.model.authState === "signed_in"
      const canLoadDaemonThread = hasElectronIdeBridge() && targetId.startsWith("ses_")
      const closeAfter = isNarrowViewport()
      if (targetId === $.model.conversationId && $.model.loadingConversationId.length === 0) {
        if ((!isSignedIn && !canLoadDaemonThread) || $.model.submitting || $.model.streaming) {
          queueMicrotask(() => focusAppInput(true))
          return $.evolve({
            settingsOpen: false,
            ...CLOSED_COMMAND_PALETTE_STATE,
            activeView: "chat" as const,
            ...(closeAfter ? { sidebarOpen: false } : {})
          })
        }
        const nextGen = $.model.conversationLoadGen + 1
        requestAppLiveRefresh(true)
        queueMicrotask(() => focusAppInput(true))
        return $.evolve({
          settingsOpen: false,
          ...CLOSED_COMMAND_PALETTE_STATE,
          activeView: "chat" as const,
          conversationLoadGen: nextGen,
          ...(closeAfter ? { sidebarOpen: false } : {})
        }).run(
          LoadAppConversation.make({
            accountId: $.model.authAccountId,
            conversationId: targetId,
            gen: nextGen
          })
        )
      }
      const nextGen = $.model.conversationLoadGen + 1
      const stashed = stashForegroundIfBusy($.model)
      const cached = stashed[targetId]
      if (cached !== undefined) {
        const nextBackgroundThreads = omitBackgroundThread(stashed, targetId)
        const isCachedBusy = cached.submitting || cached.streaming
        scrollThreadToBottom(true)
        queueMicrotask(() => {
          scrollThreadToBottom(true)
          focusAppInput(true)
        })
        const next = $.evolve({
          settingsOpen: false,
          ...CLOSED_COMMAND_PALETTE_STATE,
          activeView: "chat" as const,
          conversationId: targetId,
          sessionModelExplicitlyChanged: false,
          activeTurnId: cached.activeTurnId,
          submitting: cached.submitting,
          streaming: cached.streaming,
          lastSyncedSeq: cached.lastSyncedSeq,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          attachments: [],
          processingImages: false,
          attachmentError: null,
          attachmentGen: $.model.attachmentGen + 1,
          draggingImages: false,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: cached.messages,
          backgroundThreads: nextBackgroundThreads,
          subagents: [],
          activeSubagentId: null,
          jobs: [],
          activeJobId: null,
          jobsStripExpanded: null,
          jobStoppingId: null,
          jobLoadingId: null,
          rightPaneMode:
            $.model.rightPaneMode === "subagent" || $.model.rightPaneMode === "jobs"
              ? ("closed" as const)
              : $.model.rightPaneMode,
          subagentsStripExpanded: null,
          subagentDraft: "",
          subagentSubmitting: false,
          subagentStoppingId: null,
          pendingWakeups: null,
          ...(closeAfter ? { sidebarOpen: false } : {})
        })
        const cachedKnownChildIds = extractKnownSubagentIdsFromMessages(cached.messages)
        const setConvCmd = SetAppConversation.make({
          conversationId: targetId,
          ...(cachedKnownChildIds.length > 0 ? { knownChildIds: [...cachedKnownChildIds] } : {})
        })
        return (!isSignedIn && !canLoadDaemonThread) || isCachedBusy
          ? next.run(setConvCmd)
          : next.run(
              setConvCmd,
              LoadAppConversation.make({
                accountId: $.model.authAccountId,
                conversationId: targetId,
                gen: nextGen
              })
            )
      }
      if (!isSignedIn && !canLoadDaemonThread) {
        queueMicrotask(() => focusAppInput(true))
        return $.evolve({
          settingsOpen: false,
          ...CLOSED_COMMAND_PALETTE_STATE,
          activeView: "chat" as const,
          conversationId: targetId,
          sessionModelExplicitlyChanged: false,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          attachments: [],
          processingImages: false,
          attachmentError: null,
          attachmentGen: $.model.attachmentGen + 1,
          draggingImages: false,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: [],
          backgroundThreads: stashed,
          subagents: [],
          activeSubagentId: null,
          jobs: [],
          activeJobId: null,
          jobsStripExpanded: null,
          jobStoppingId: null,
          jobLoadingId: null,
          rightPaneMode:
            $.model.rightPaneMode === "subagent" || $.model.rightPaneMode === "jobs"
              ? ("closed" as const)
              : $.model.rightPaneMode,
          subagentsStripExpanded: null,
          subagentDraft: "",
          subagentSubmitting: false,
          subagentStoppingId: null,
          pendingWakeups: null,
          ...(closeAfter ? { sidebarOpen: false } : {})
        }).run(SetAppConversation.make({ conversationId: targetId }))
      }
      return $.evolve({
        settingsOpen: false,
        ...CLOSED_COMMAND_PALETTE_STATE,
        activeView: "chat" as const,
        conversationId: targetId,
        sessionModelExplicitlyChanged: false,
        activeTurnId: "",
        submitting: false,
        streaming: false,
        lastSyncedSeq: 0,
        loadingConversationId: targetId,
        conversationLoadGen: nextGen,
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1,
        draggingImages: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: [],
        backgroundThreads: stashed,
        subagents: [],
        activeSubagentId: null,
        jobs: [],
        activeJobId: null,
        jobsStripExpanded: null,
        jobStoppingId: null,
        jobLoadingId: null,
        rightPaneMode:
          $.model.rightPaneMode === "subagent" || $.model.rightPaneMode === "jobs"
            ? ("closed" as const)
            : $.model.rightPaneMode,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        pendingWakeups: null,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(
        SetAppConversation.make({ conversationId: targetId }),
        LoadAppConversation.make({
          accountId: $.model.authAccountId,
          conversationId: targetId,
          gen: nextGen
        })
      )
    },

    ConversationLoaded: ($, { result }) => {
      const canLoadDaemonThread =
        hasElectronIdeBridge() && result.conversationId.startsWith("ses_")
      if (
        ($.model.authState !== "signed_in" && !canLoadDaemonThread) ||
        $.model.submitting ||
        $.model.streaming
      ) {
        return $.model
      }
      if (
        result.accountId !== $.model.authAccountId ||
        result.gen !== $.model.conversationLoadGen ||
        result.conversationId !== $.model.conversationId
      ) {
        return $.model
      }
      const isBackgroundRefresh = $.model.loadingConversationId.length === 0
      const knownChildIds = extractKnownSubagentIdsFromMessages(result.messages)
      if (isBackgroundRefresh) {
        if (!result.ok) return $.model
        const hasUnsavedLocal = $.model.messages.some((m) => m.id.startsWith("msg-"))
        if (hasUnsavedLocal && result.messages.length < $.model.messages.length) {
          return $.model
        }
        const nextSyncedSeq = Math.max($.model.lastSyncedSeq, result.lastEventSeq ?? 0)
        const mergedLoadedMessages = mergeAppMessageClientMetadata(
          $.model.messages,
          result.messages,
          result.conversationId
        )
        if (bareMessagesEquivalent($.model.messages, mergedLoadedMessages)) {
          return nextSyncedSeq !== $.model.lastSyncedSeq
            ? $.evolve({ lastSyncedSeq: nextSyncedSeq })
            : $.model
        }
        scrollThreadToBottom(false, true)
        queueMicrotask(() => scrollThreadToBottom(false, true))
        return $.evolve({
          lastSyncedSeq: nextSyncedSeq,
          nextSeq: Math.max($.model.nextSeq, mergedLoadedMessages.length + 1),
          messages: syncSubagentsOntoMessages(mergedLoadedMessages, $.model.subagents, Date.now())
        })
      }
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusAppInput(true)
      })
      const loadedMessages = mergeAppMessageClientMetadata(
        [],
        result.messages,
        result.conversationId
      )
      const loadedModel: AppModel = {
        ...$.model,
        loadingConversationId: "",
        lastSyncedSeq: Math.max($.model.lastSyncedSeq, result.lastEventSeq ?? 0),
        nextSeq: Math.max($.model.nextSeq, loadedMessages.length + 1),
        messages: syncSubagentsOntoMessages(loadedMessages, $.model.subagents, Date.now())
      }
      const pending =
        $.model.pendingWakeups &&
        ($.model.pendingWakeups.conversationId === "" ||
          $.model.pendingWakeups.conversationId === result.conversationId)
          ? $.model.pendingWakeups.wakeups
          : null
      const reconciled = pending
        ? reconcileAutonomousWakeups(loadedModel, result.conversationId, pending, Date.now())
        : { model: loadedModel, commands: [] as ReadonlyArray<AppStreamCommand> }
      const cmds: Array<
        AppStreamCommand | Command.Command<Component.Noop, SetAppConversation>
      > = [...reconciled.commands]
      if (knownChildIds.length > 0) {
        cmds.push(
          SetAppConversation.make({
            conversationId: result.conversationId,
            knownChildIds: [...knownChildIds]
          })
        )
      }
      return cmds.length > 0 ? $.set(reconciled.model).run(...cmds) : $.set(reconciled.model)
    },

    StartedNewConversation: ($) => {
      if (!isAppInteractiveAuth($.model.authState)) {
        return $.model
      }
      const closeAfter = isNarrowViewport()
      const stashed = stashForegroundIfBusy($.model)
      if (!$.model.streaming && !$.model.submitting && $.model.conversationId.length > 0) {
        clearAppStreamDeltaBuffer($.model.conversationId)
      }
      queueMicrotask(() => focusAppInput(true))
      // A new chat starts with no staged images. The draft text stays.
      dispatchComposerAttachments([], { replace: true })
      return $.evolve({
        settingsOpen: false,
        ...CLOSED_COMMAND_PALETTE_STATE,
        activeView: "chat" as const,
        conversationId: "",
        activeTurnId: "",
        submitting: false,
        streaming: false,
        sessionModelExplicitlyChanged: false,
        lastSyncedSeq: 0,
        loadingConversationId: "",
        conversationLoadGen: $.model.conversationLoadGen + 1,
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1,
        draggingImages: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: [],
        backgroundThreads: stashed,
        subagents: [],
        activeSubagentId: null,
        jobs: [],
        activeJobId: null,
        jobsStripExpanded: null,
        jobStoppingId: null,
        jobLoadingId: null,
        rightPaneMode:
          $.model.rightPaneMode === "subagent" || $.model.rightPaneMode === "jobs"
            ? ("closed" as const)
            : $.model.rightPaneMode,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        pendingWakeups: null,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(SetAppConversation.make({ conversationId: "" }))
    },

    StartedNewProjectConversation: ($, { projectId }) => {
      if (!isAppInteractiveAuth($.model.authState)) return $.model
      const closeAfter = isNarrowViewport()
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        tp: { ...$.model.tp, activeProjectId: projectId },
        expandedProjectIds: $.model.expandedProjectIds.includes(projectId)
          ? $.model.expandedProjectIds
          : [...$.model.expandedProjectIds, projectId],
        conversationId: "",
        activeTurnId: "",
        loadingConversationId: "",
        messages: [],
        draft: "",
        submitting: false,
        streaming: false,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(SetAppConversation.make({ conversationId: "" }))
    },

    ToggledSidebar: ($) => {
      if (!isAppInteractiveAuth($.model.authState)) return $.model
      return $.evolve({ sidebarOpen: !$.model.sidebarOpen, ...CLOSED_COMMAND_PALETTE_STATE })
    },

    ClosedSidebar: ($) =>
      $.model.sidebarOpen ? $.evolve({ sidebarOpen: false }) : $.model,

    ToggledSidebarSearch: ($) => {
      if (!isAppInteractiveAuth($.model.authState)) return $.model
      if ($.model.sidebarSearchOpen || $.model.sidebarSearchQuery.length > 0) {
        return $.evolve({ sidebarSearchOpen: false, sidebarSearchQuery: "" })
      }
      return $.evolve({ sidebarOpen: true, sidebarSearchOpen: true }).run(
        focusAppSidebarSearchCmd.make()
      )
    },

    FocusedSidebarSearch: ($) => {
      if (!isAppInteractiveAuth($.model.authState)) return $.model
      return $.evolve({
        sidebarOpen: true,
        sidebarSearchOpen: true,
        focusMode: false,
        ...CLOSED_COMMAND_PALETTE_STATE
      }).run(focusAppSidebarSearchCmd.make())
    },

    UpdatedSidebarSearch: ($, { value }) =>
      $.evolve({ sidebarSearchQuery: value }),

    ToggledProjectFolder: ($, { projectId }) =>
      $.evolve({
        expandedProjectIds: $.model.expandedProjectIds.includes(projectId)
          ? $.model.expandedProjectIds.filter((id) => id !== projectId)
          : [...$.model.expandedProjectIds, projectId]
      }),

    ToggledPinConversation: ($, { id }) => {
      const target = $.model.conversations.find((c) => c.id === id)
      if (!target) return $.model
      const nextPinned = !Boolean(target.pinned)
      return $.evolve({
        conversations: $.model.conversations.map((c) =>
          c.id === id ? { ...c, pinned: nextPinned } : c
        )
      }).run(updateAppConversationMetaCmd.make({ id, pinned: nextPinned }))
    },

    StartedRenameConversation: ($, { id, title }) =>
      $.evolve({ renamingConversationId: id, renameConversationDraft: title }),

    UpdatedRenameConversationDraft: ($, { value }) =>
      $.evolve({ renameConversationDraft: value }),

    SubmittedRenameConversation: ($) => {
      const id = $.model.renamingConversationId
      const trimmed = $.model.renameConversationDraft.trim()
      if (!id || trimmed.length === 0) {
        return $.evolve({ renamingConversationId: null, renameConversationDraft: "" })
      }
      return $.evolve({
        renamingConversationId: null,
        renameConversationDraft: "",
        conversations: $.model.conversations.map((c) =>
          c.id === id ? { ...c, title: trimmed } : c
        )
      }).run(updateAppConversationMetaCmd.make({ id, title: trimmed }))
    },

    CancelledRenameConversation: ($) =>
      $.evolve({ renamingConversationId: null, renameConversationDraft: "" }),

    ArchivedConversation: ($, { id }) => {
      const nextConversations = $.model.conversations.filter((c) => c.id !== id)
      const isCurrent = $.model.conversationId === id
      return $.evolve({
        conversations: nextConversations,
        ...(isCurrent
          ? {
              conversationId: "",
              activeTurnId: "",
              messages: []
            }
          : {})
      }).run(
        updateAppConversationMetaCmd.make({ id, archived: true }),
        ...(isCurrent ? [SetAppConversation.make({ conversationId: "" })] : [])
      )
    },

    SidebarMetaSettled: ($) => $.model,

    ToggledFocusMode: ($) => {
      if (!isAppInteractiveAuth($.model.authState)) return $.model
      return $.model.focusMode
        ? $.evolve({ focusMode: false, sidebarOpen: $.model.preFocusSidebarOpen, ...CLOSED_COMMAND_PALETTE_STATE })
        : $.evolve({ focusMode: true, preFocusSidebarOpen: $.model.sidebarOpen, sidebarOpen: false, ...CLOSED_COMMAND_PALETTE_STATE })
    },

    ToggledRecentGroup: ($) => $.evolve({ recentCollapsed: !$.model.recentCollapsed }),

    ClickedLoadMoreConversations: ($) =>
      $.evolve({
        olderConversationsRevealed: $.model.olderConversationsRevealed + OLDER_CHATS_PAGE_SIZE
      }),

    DraftChanged: ($, msg) =>
      !isAppInteractiveAuth($.model.authState) || $.model.submitting
        ? $.model
        : $.evolve({ draft: msg.value }),

    AddedImageFiles: ($, { files }) => {
      if (
        !isAppInteractiveAuth($.model.authState) ||
        $.model.submitting ||
        $.model.streaming ||
        $.model.loadingConversationId.length > 0 ||
        files.length === 0
      ) {
        return $.model.draggingImages ? $.evolve({ draggingImages: false }) : $.model
      }
      if (isAppModelTextOnly($.model.selectedModel, $.model.localModel)) {
        if (!files.some((file) => file.type.toLowerCase().startsWith("image/"))) {
          return $.model.draggingImages ? $.evolve({ draggingImages: false }) : $.model
        }
        return $.evolve({
          draggingImages: false,
          attachmentError: psionicTextOnlyTooltip($.model.selectedModel)
        })
      }
      const nextGen = $.model.attachmentGen
      return $.evolve({
        processingImages: true,
        attachmentError: null,
        draggingImages: false
      }).run(
        ProcessAppImages.make({
          gen: nextGen,
          files: [...files],
          existingCount: $.model.attachments.length
        })
      )
    },

    ProcessedImages: ($, { attachments, error, gen }) => {
      if (!isAppInteractiveAuth($.model.authState) || gen !== $.model.attachmentGen) {
        return $.model
      }
      const nextAttachments = [...$.model.attachments, ...attachments].slice(
        0,
        MAX_IMAGE_ATTACHMENTS
      )
      return $.evolve({
        attachments: nextAttachments,
        processingImages: false,
        attachmentError: error
      })
    },

    RemovedAttachment: ($, { id }) =>
      $.evolve({
        attachments: $.model.attachments.filter((att) => att.id !== id),
        attachmentError: null
      }),

    DismissedAttachmentError: ($) =>
      $.model.attachmentError !== null ? $.evolve({ attachmentError: null }) : $.model,

    DraggingImagesChanged: ($, { dragging }) => {
      if (
        !isAppInteractiveAuth($.model.authState) ||
        isAppModelTextOnly($.model.selectedModel, $.model.localModel)
      ) {
        return $.model.draggingImages ? $.evolve({ draggingImages: false }) : $.model
      }
      return $.model.draggingImages === dragging
        ? $.model
        : $.evolve({ draggingImages: dragging })
    },

    Submit: ($) =>
      submitAppPromptTransition($, {
        rawPrompt: $.model.draft,
        rawAttachments: $.model.attachments
      }),

    SubmittedRichComposer: ($, { action, attachments, chips, fileAttachments, prompt }) => {
      const trimmedPrompt = prompt.trim()
      if (
        $.model.voice.status === "connected" &&
        bareVoiceRuntime.isPsionicSession() &&
        attachments.length === 0 &&
        (fileAttachments?.length ?? 0) === 0 &&
        trimmedPrompt.length > 0 &&
        !trimmedPrompt.startsWith("/")
      ) {
        bareVoiceRuntime.sendText(trimmedPrompt)
        return $.evolve({ draft: "" })
      }
      if (
        attachments.length > 0 &&
        isAppModelTextOnly($.model.selectedModel, $.model.localModel)
      ) {
        return $.evolve({
          attachmentError: psionicTextOnlyTooltip($.model.selectedModel)
        })
      }
      return submitAppPromptTransition($, {
        rawPrompt: prompt,
        rawAttachments: attachments,
        fileAttachments,
        chips,
        action
      })
    },

    ChangedComposerDispatchMode: ($, { mode }) => $.evolve({ composerDispatchMode: mode }),

    RequestedRemoveQueued: ($, { id }) =>
      $.evolve({ queuedFollowUps: $.model.queuedFollowUps.filter((q) => q.id !== id) }),

    SavedQueuedEdit: ($, { id, text }) => {
      const clean = text.trim()
      return $.evolve({
        queuedFollowUps:
          clean.length === 0
            ? $.model.queuedFollowUps.filter((q) => q.id !== id)
            : $.model.queuedFollowUps.map((q) => (q.id === id ? { ...q, text: clean } : q))
      })
    },

    RequestedSendQueuedNow: ($, { id }) => {
      const target = $.model.queuedFollowUps.find((q) => q.id === id)
      if (!target) return $.model
      const remaining = $.model.queuedFollowUps.filter((q) => q.id !== id)
      const next$ = Object.assign({}, $, { model: { ...$.model, queuedFollowUps: remaining } })
      const result = submitAppPromptTransition(next$, {
        rawPrompt: target.text,
        rawAttachments: target.attachments ?? [],
        fileAttachments: target.fileAttachments,
        chips: target.chips,
        action: "steer"
      })
      return result === next$.model ? $.evolve({ queuedFollowUps: remaining }) : result
    },

    SubmitAck: ($, msg) => {
      const ackConvId = msg.conversationId?.trim() ?? ""
      const bg = $.model.backgroundThreads[ackConvId]
      if (ackConvId.length > 0 && ackConvId !== $.model.conversationId && bg) {
        const lastBg = bg.messages[bg.messages.length - 1]
        const dropBg =
          !msg.accepted &&
          lastBg !== undefined &&
          lastBg.role === "assistant" &&
          lastBg.activity.length === 0 &&
          lastBg.rawText.length === 0
        return $.evolve({
          backgroundThreads: {
            ...$.model.backgroundThreads,
            [ackConvId]: msg.accepted
              ? { ...bg, submitting: false }
              : {
                  ...bg,
                  submitting: false,
                  streaming: false,
                  activeTurnId: "",
                  messages: dropBg ? bg.messages.slice(0, -1) : bg.messages
                }
          }
        })
      }
      if (ackConvId.length > 0 && ackConvId !== $.model.conversationId) return $.model
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusAppInput(true)
      })
      if (msg.accepted) return $.evolve({ submitting: false })
      const prev = $.model.messages
      const last = prev[prev.length - 1]
      const dropEmptyAssistant =
        last !== undefined &&
        last.role === "assistant" &&
        last.activity.length === 0 &&
        last.rawText.length === 0
      return $.evolve({
        submitting: false,
        streaming: false,
        activeTurnId: "",
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        ...(dropEmptyAssistant ? { messages: prev.slice(0, -1) } : {})
      })
    },

    Interrupt: ($) => {
      if (!isAppInteractiveAuth($.model.authState) || !$.model.streaming) return $.model
      return $.run(
        InterruptAppTurn.make({
          ...($.model.conversationId.length > 0 ? { conversationId: $.model.conversationId } : {})
        })
      )
    },
})
