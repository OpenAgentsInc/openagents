import { dispatchComposerPrefill } from "@openagentsinc/ui/composer"
import type {
  CreateTeamRequest,
  InviteTeamMemberRequest,
  TeamPlan,
  TeamRole,
  UpdateTeamMemberRoleRequest,
  UpdateTeamRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { deriveAppTitle, detectAppSourceDevice } from "../../services/AppConvexSync.ts"
import {
  APP_PERSONAL_TEAM_VALUE,
  type AppTeamsProjectsState,
  teamIdOfNode
} from "../teamsProjectsState.ts"
import {
  bareVoiceRuntime,
  type AppVoiceState
} from "../../services/AppVoiceRuntime.ts"
import { writeStoredVoicePrefs } from "../../services/AppVoiceTools.ts"
import {
  type AppMessage,
  type AppThreadSnapshot,
  isAppInteractiveAuth
} from "../schemas.ts"
import {
  isAnyPsionicModel,
  isNarrowViewport,
  upsertConversationChronological
} from "../helpers.ts"
import {
  focusAppInput,
  isElectronLocalModelHost,
  scrollThreadToBottom,
  requestAppLiveRefresh
} from "../bridge.ts"
import {
  fetchAppCreditsCmd,
  fetchAppTeamDetailsCmd,
  extractKnownSubagentIdsFromMessages,
  fetchAppProjectWorkspaceCmd,
  fetchAppTeamsProjectsCmd,
  LoadAppConversation,
  SaveAppUserMessage,
  SetAppConversation,
  SubmitAppPrompt,
  persistAppTeamId,
  runAppTeamMutationCmd
} from "../commands.ts"
import {
  localDictationCancelCmd,
  localDictationDownloadCmd,
  localDictationSetConfigCmd,
  localDictationStartCmd,
  localDictationStopCmd
} from "../dictationCommands.ts"
import {
  setLatestAppVoiceModel,
  voiceClearApiKeyCmd,
  voiceConnectCmd,
  voiceDisconnectCmd,
  voiceSaveApiKeyCmd
} from "../subscriptions.ts"
import {
  omitBackgroundThread,
  stashForegroundIfBusy
} from "../subagentsAndJobsReducer.ts"
import { defineAppUpdateHandlers } from "./types.ts"

export const voiceAndTeamsHandlers = defineAppUpdateHandlers({
    InsertedMentionText: ($, { text }) => {
      const current = $.model.draft
      const sep = current.length > 0 && !current.endsWith(" ") && !current.endsWith("\n") ? " " : ""
      queueMicrotask(() => {
        dispatchComposerPrefill(`${sep}${text}`, true)
        focusAppInput(true)
      })
      return $.evolve({ draft: `${current}${sep}${text}` })
    },

    TpOpenedTeams: ($) => {
      const closeAfter = isNarrowViewport()
      const nextInspected =
        $.model.tp.inspectedTeamId ??
        $.model.tp.activeTeamId ??
        $.model.tp.teams.find((t) => t.status !== "archived")?.id ??
        null
      const nextTp: AppTeamsProjectsState = {
        ...$.model.tp,
        loading: true,
        error: null,
        notice: null,
        inspectedTeamId: nextInspected
      }
      const cmds = [
        fetchAppTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: !$.model.tp.loaded
        }),
        ...(nextInspected ? [fetchAppTeamDetailsCmd.make({ teamId: nextInspected })] : [])
      ]
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        draft: "Show my teams",
        tp: nextTp,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(...cmds)
    },

    TpOpenedProjects: ($) => {
      const closeAfter = isNarrowViewport()
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        draft: "List my projects",
        tp: {
          ...$.model.tp,
          loading: true,
          error: null,
          notice: null,
          projectFormMode: "none" as const
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(
        fetchAppTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: !$.model.tp.loaded
        })
      )
    },

    TpOpenedProject: ($, { projectId }) => {
      const pid = projectId.trim()
      const closeAfter = isNarrowViewport()
      const proj = $.model.tp.projects.find((p) => p.id === pid) ?? null
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        chatInfoOpen: !closeAfter,
        tp: {
          ...$.model.tp,
          activeProjectId: pid,
          workspaceTab: "coordinator" as const,
          workspaceLoading: true,
          workspace: $.model.tp.workspace?.project.id === pid ? $.model.tp.workspace : null,
          error: null,
          notice: null,
          coordinatorReply: null,
          projectEditingId: pid,
          projectDraftName: proj?.name ?? "",
          projectDraftGoal: proj?.goal ?? "",
          projectDraftDescription: proj?.description ?? "",
          projectDraftInstructions: proj?.instructions ?? "",
          projectDraftRepos: proj ? [...proj.repos] : [],
          projectRepoInput: "",
          projectDraftVisibility: proj?.visibility ?? "team",
          projectDraftPinned: proj?.pinned ?? false
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(fetchAppProjectWorkspaceCmd.make({ projectId: pid }))
    },

    TpBackToChat: ($) => {
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const
      })
    },

    ToggledVoiceView: ($) => {
      setLatestAppVoiceModel($.model)
      const isLive =
        $.model.voice.status === "connected" || $.model.voice.status === "connecting"
      if (isLive) {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          voice: {
            ...$.model.voice,
            status: "idle" as const,
            activity: "idle" as const,
            micActive: false,
            inputLevel: 0,
            outputLevel: 0,
            error: null
          }
        }).run(voiceDisconnectCmd.make())
      }
      const closeAfter = isNarrowViewport()
      const nextVoice: AppVoiceState = {
        ...$.model.voice,
        status: "connecting" as const,
        error: null
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        voice: nextVoice,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(
        voiceConnectCmd.make({
          voiceName: $.model.voice.voiceName,
          thinkingLevel: $.model.voice.thinkingLevel
        })
      )
    },

    VoiceSnapshotReceived: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          status: msg.status,
          activity: msg.activity,
          model: msg.model,
          voiceName: msg.voiceName,
          thinkingLevel: msg.thinkingLevel,
          muted: msg.muted,
          micActive: msg.micActive,
          micNotice: msg.micNotice,
          inputLevel: msg.inputLevel,
          outputLevel: msg.outputLevel,
          ttfaMs: msg.ttfaMs,
          connectedAtMs: msg.connectedAtMs,
          error: msg.error,
          transcripts: msg.transcripts,
          actions: msg.actions,
          voiceConversationId: msg.voiceConversationId,
          savedTurnCount: msg.savedTurnCount
        }
      }),

    VoiceConfigLoaded: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          model: msg.model,
          micPermission: msg.micPermission
        }
      }),

    VoiceConnectRequested: ($) => {
      setLatestAppVoiceModel($.model)
      return $.evolve({
        voice: {
          ...$.model.voice,
          status: "connecting" as const,
          error: null
        }
      }).run(
        voiceConnectCmd.make({
          voiceName: $.model.voice.voiceName,
          thinkingLevel: $.model.voice.thinkingLevel
        })
      )
    },

    VoiceConnectSettled: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          micPermission: msg.micPermission,
          ...(msg.ok
            ? { error: null, keyPanelOpen: false }
            : {
                status: "error" as const,
                activity: "idle" as const,
                error: msg.error ?? "Could not connect to Gemini 4 Live.",
                // No key yet: open the panel on the key field.
                ...(msg.configured ? {} : { moreOpen: true, keyPanelOpen: true })
              })
        }
      }),

    VoiceDisconnectRequested: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          status: "idle" as const,
          activity: "idle" as const,
          micActive: false,
          inputLevel: 0,
          outputLevel: 0,
          error: null
        }
      }).run(voiceDisconnectCmd.make()),

    VoiceDisconnectSettled: ($) => $.model,

    VoiceToggledMute: ($) => {
      const nextMuted = !$.model.voice.muted
      bareVoiceRuntime.setMuted(nextMuted)
      return $.evolve({
        voice: {
          ...$.model.voice,
          muted: nextMuted,
          ...(nextMuted ? { inputLevel: 0 } : {})
        }
      })
    },

    VoiceInterrupted: ($) => {
      bareVoiceRuntime.interrupt()
      return $.evolve({
        voice: {
          ...$.model.voice,
          activity: $.model.voice.status === "connected" ? ("listening" as const) : ("idle" as const),
          outputLevel: 0
        }
      })
    },

    VoicePresetSelected: ($, { voiceName }) => {
      const clean = voiceName.trim()
      if (!clean || clean === $.model.voice.voiceName) return $.model
      writeStoredVoicePrefs({
        voiceName: clean,
        thinkingLevel: $.model.voice.thinkingLevel
      })
      setLatestAppVoiceModel($.model)
      const shouldReconnect =
        $.model.voice.status === "connected" || $.model.voice.status === "connecting"
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          voiceName: clean,
          ...(shouldReconnect ? { status: "connecting" as const, error: null } : {})
        }
      })
      return shouldReconnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: clean,
              thinkingLevel: $.model.voice.thinkingLevel,
              preserveConversation: true
            })
          )
        : evolved
    },

    VoiceThinkingLevelSelected: ($, { thinkingLevel }) => {
      if (thinkingLevel === $.model.voice.thinkingLevel) return $.model
      writeStoredVoicePrefs({
        voiceName: $.model.voice.voiceName,
        thinkingLevel
      })
      setLatestAppVoiceModel($.model)
      const shouldReconnect =
        $.model.voice.status === "connected" || $.model.voice.status === "connecting"
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          thinkingLevel,
          ...(shouldReconnect ? { status: "connecting" as const, error: null } : {})
        }
      })
      return shouldReconnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: $.model.voice.voiceName,
              thinkingLevel,
              preserveConversation: true
            })
          )
        : evolved
    },

    VoicePromptDraftChanged: ($, { value }) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          promptDraft: value
        }
      }),

    VoicePromptSent: ($) => {
      const text = $.model.voice.promptDraft.trim()
      if (!text || $.model.voice.status !== "connected") return $.model
      bareVoiceRuntime.sendText(text)
      return $.evolve({
        voice: {
          ...$.model.voice,
          promptDraft: ""
        }
      })
    },

    VoiceQuickPromptSent: ($, { text }) => {
      const trimmed = text.trim()
      if (!trimmed || $.model.voice.status !== "connected") return $.model
      bareVoiceRuntime.sendText(trimmed)
      return $.model
    },

    VoiceMoreToggled: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          moreOpen: !$.model.voice.moreOpen
        }
      }),

    VoiceKeyPanelToggled: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          keyPanelOpen: !$.model.voice.keyPanelOpen
        }
      }),

    VoiceApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          apiKeyDraft: value
        }
      }),

    VoiceApiKeySaveRequested: ($) => {
      const key = $.model.voice.apiKeyDraft.trim()
      if (!key) return $.model
      return $.evolve({
        voice: {
          ...$.model.voice,
          keyBusy: true,
          error: null
        }
      }).run(voiceSaveApiKeyCmd.make({ apiKey: key }))
    },

    VoiceApiKeyClearRequested: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          keyBusy: true,
          error: null
        }
      }).run(voiceClearApiKeyCmd.make()),

    VoiceKeyActionSettled: ($, msg) => {
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          micPermission: msg.micPermission,
          keyBusy: false,
          apiKeyDraft: "",
          keyPanelOpen: msg.configured ? false : $.model.voice.keyPanelOpen,
          error: msg.error,
          ...(msg.autoConnect ? { status: "connecting" as const } : {})
        }
      })
      return msg.autoConnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: $.model.voice.voiceName,
              thinkingLevel: $.model.voice.thinkingLevel
            })
          )
        : evolved
    },

    VoiceOpenTargetRequested: ($, { conversationId, projectId, view }) => {
      const cleanConvId = conversationId?.trim() ?? ""
      const cleanProjId = projectId?.trim() ?? ""
      if (cleanConvId.length > 0 && (view === "conversation" || !view || view === "chat")) {
        if (!isAppInteractiveAuth($.model.authState)) return $.model
        const isSignedIn = $.model.authState === "signed_in"
        const closeAfter = isNarrowViewport()
        if (cleanConvId === $.model.conversationId && $.model.loadingConversationId.length === 0) {
          if (!isSignedIn || $.model.submitting || $.model.streaming) {
            queueMicrotask(() => focusAppInput(true))
            return $.evolve({
              settingsOpen: false,
              activeView: "chat" as const,
              ...(closeAfter ? { sidebarOpen: false } : {})
            })
          }
          const nextGen = $.model.conversationLoadGen + 1
          requestAppLiveRefresh(true)
          queueMicrotask(() => focusAppInput(true))
          return $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            conversationLoadGen: nextGen,
            ...(closeAfter ? { sidebarOpen: false } : {})
          }).run(
            LoadAppConversation.make({
              accountId: $.model.authAccountId,
              conversationId: cleanConvId,
              gen: nextGen
            })
          )
        }
        const nextGen = $.model.conversationLoadGen + 1
        const stashed = stashForegroundIfBusy($.model)
        const cached = stashed[cleanConvId]
        if (cached !== undefined) {
          const nextBackgroundThreads = omitBackgroundThread(stashed, cleanConvId)
          const isCachedBusy = cached.submitting || cached.streaming
          scrollThreadToBottom(true)
          queueMicrotask(() => {
            scrollThreadToBottom(true)
            focusAppInput(true)
          })
          const next = $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            conversationId: cleanConvId,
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
            conversationId: cleanConvId,
            ...(cachedKnownChildIds.length > 0 ? { knownChildIds: [...cachedKnownChildIds] } : {})
          })
          return !isSignedIn || isCachedBusy
            ? next.run(setConvCmd)
            : next.run(
                setConvCmd,
                LoadAppConversation.make({
                  accountId: $.model.authAccountId,
                  conversationId: cleanConvId,
                  gen: nextGen
                })
              )
        }
        const switched = $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          conversationId: cleanConvId,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: isSignedIn ? cleanConvId : "",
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
        })
        if (!isSignedIn) {
          queueMicrotask(() => focusAppInput(true))
          return switched.run(SetAppConversation.make({ conversationId: cleanConvId }))
        }
        return switched.run(
          SetAppConversation.make({ conversationId: cleanConvId }),
          LoadAppConversation.make({
            accountId: $.model.authAccountId,
            conversationId: cleanConvId,
            gen: nextGen
          })
        )
      }
      if (cleanProjId.length > 0 && (view === "project" || !view)) {
        const proj = $.model.tp.projects.find((p) => p.id === cleanProjId) ?? null
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          chatInfoOpen: !isNarrowViewport(),
          tp: {
            ...$.model.tp,
            activeProjectId: cleanProjId,
            workspaceTab: "coordinator" as const,
            workspaceLoading: true,
            workspace:
              $.model.tp.workspace?.project.id === cleanProjId ? $.model.tp.workspace : null,
            error: null,
            notice: null,
            projectEditingId: cleanProjId,
            projectDraftName: proj?.name ?? "",
            projectDraftGoal: proj?.goal ?? "",
            projectDraftDescription: proj?.description ?? "",
            projectDraftInstructions: proj?.instructions ?? "",
            projectDraftRepos: proj ? [...proj.repos] : []
          }
        }).run(fetchAppProjectWorkspaceCmd.make({ projectId: cleanProjId }))
      }
      if (view === "projects") {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          draft: "List my projects"
        }).run(
          fetchAppTeamsProjectsCmd.make({
            teamId: $.model.tp.activeTeamId,
            initialAutoPick: !$.model.tp.loaded
          })
        )
      }
      if (view === "teams") {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          draft: "Show my teams"
        })
      }
      if (view === "settings") {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          draft: "/settings"
        })
      }
      if (view === "voice") {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const
        })
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const
      })
    },

    VoiceStartedCodingChat: ($, { conversationId, openOnScreen, prompt, turnId }) => {
      const convId = conversationId.trim()
      const trimmed = prompt.trim()
      if (!convId || !trimmed || !isAppInteractiveAuth($.model.authState)) {
        return $.model
      }
      if ($.model.authState === "local_only" && !isAnyPsionicModel($.model.selectedModel)) {
        return $.model
      }
      const isForeground = convId === $.model.conversationId
      const existingBg = $.model.backgroundThreads[convId]
      const existingConv = $.model.conversations.find((c) => c.id === convId)
      const baseMessages = isForeground ? $.model.messages : (existingBg?.messages ?? [])
      const isFirstMessage = baseMessages.length === 0 && !existingConv
      const now = Date.now()
      const nextConversations = upsertConversationChronological($.model.conversations, {
        id: convId,
        title:
          existingConv && existingConv.title.trim().length > 0
            ? existingConv.title
            : deriveAppTitle(trimmed),
        workspace: $.model.cwd || existingConv?.workspace || "",
        sourceDevice: existingConv?.sourceDevice || detectAppSourceDevice(),
        updatedMs: now
      })
      const userSeq = $.model.nextSeq + 1
      const assistantSeq = userSeq + 1
      const nextMessages: ReadonlyArray<AppMessage> = [
        ...baseMessages,
        {
          id: `msg-${userSeq}`,
          role: "user",
          text: trimmed,
          rawText: trimmed,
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
          model: $.model.selectedModel,
          streaming: true,
          fadeActive: openOnScreen || isForeground
        }
      ]
      const submitCmd = SubmitAppPrompt.make({
        conversationId: convId,
        text: trimmed
      })
      const saveUserCmd =
        $.model.authState === "signed_in"
          ? SaveAppUserMessage.make({
              conversationId: convId,
              turnId,
              text: trimmed,
              cwd: $.model.cwd,
              isFirstMessage,
              model: $.model.selectedModel
            })
          : null

      if (openOnScreen || isForeground) {
        const stashed = isForeground ? $.model.backgroundThreads : stashForegroundIfBusy($.model)
        const nextBg = omitBackgroundThread(stashed, convId)
        const nextGen = $.model.conversationLoadGen + 1
        scrollThreadToBottom(true)
        queueMicrotask(() => {
          scrollThreadToBottom(true)
          if (openOnScreen) focusAppInput(true)
        })
        const nextTransition = $.evolve({
          ...(openOnScreen ? { settingsOpen: false, activeView: "chat" as const } : {}),
          conversationId: convId,
          conversations: nextConversations,
          activeTurnId: turnId,
          submitting: true,
          streaming: true,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          nextSeq: assistantSeq,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: nextMessages,
          backgroundThreads: nextBg
        })
        const setConvCmd = SetAppConversation.make({ conversationId: convId })
        if (saveUserCmd) {
          return nextTransition.run(setConvCmd, submitCmd, saveUserCmd)
        }
        return nextTransition.run(setConvCmd, submitCmd)
      }

      const nextBgEntry: AppThreadSnapshot = {
        conversationId: convId,
        activeTurnId: turnId,
        submitting: true,
        streaming: true,
        cwd: existingBg?.cwd ?? $.model.cwd,
        lastSyncedSeq: existingBg?.lastSyncedSeq ?? 0,
        messages: nextMessages
      }
      const nextTransition = $.evolve({
        conversations: nextConversations,
        nextSeq: assistantSeq,
        backgroundThreads: {
          ...$.model.backgroundThreads,
          [convId]: nextBgEntry
        }
      })
      if (saveUserCmd) {
        return nextTransition.run(submitCmd, saveUserCmd)
      }
      return nextTransition.run(submitCmd)
    },

    TpToggledProjectsGroup: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectsCollapsed: !$.model.tp.projectsCollapsed
        }
      }),

    TpPickedTeamContext: ($, { value }) => {
      const nextTeamId = value === APP_PERSONAL_TEAM_VALUE ? null : value.trim() || null
      persistAppTeamId(nextTeamId)
      return $.evolve({
        activeView: "chat" as const,
        tp: {
          ...$.model.tp,
          activeTeamId: nextTeamId,
          activeProjectId: null,
          workspace: null,
          loading: true,
          error: null,
          notice: null
        }
      }).run(
        fetchAppTeamsProjectsCmd.make({ teamId: nextTeamId, initialAutoPick: false }),
        ...($.model.authState === "signed_in"
          ? [fetchAppCreditsCmd.make({ teamId: nextTeamId })]
          : [])
      )
    },

    TpRefreshedAll: ($) =>
      $.evolve({
        tp: { ...$.model.tp, loading: true, error: null, notice: null }
      }).run(
        fetchAppTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: false
        })
      ),

    TpWorkspaceDataLoaded: ($, msg) => {
      persistAppTeamId(msg.activeTeamId)
      const activeTeams = msg.teams.filter((t) => t.status !== "archived")
      const nextInspected =
        $.model.tp.inspectedTeamId &&
        activeTeams.some((t) => t.id === $.model.tp.inspectedTeamId)
          ? $.model.tp.inspectedTeamId
          : msg.activeTeamId ?? activeTeams[0]?.id ?? null
      const teamChanged = msg.activeTeamId !== $.model.tp.activeTeamId
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          teams: [...msg.teams],
          pendingInvitations: [...msg.pendingInvitations],
          projects: [...msg.projects],
          cachedRepos: [...msg.cachedRepos],
          activeTeamId: msg.activeTeamId,
          inspectedTeamId: nextInspected,
          ...(msg.error ? { error: msg.error } : {})
        }
      })
      return teamChanged && $.model.authState === "signed_in"
        ? tr.run(fetchAppCreditsCmd.make({ teamId: msg.activeTeamId }))
        : tr
    },

    // Selecting a team on the map opens it: its people load and are drawn around it.
    TpTeamsMapChanged: ($, { map }) => {
      const teamId = teamIdOfNode(map.graph.selectedId)
      if (teamId === null || teamId === $.model.tp.inspectedTeamId) {
        return $.evolve({ tp: { ...$.model.tp, teamsMap: map } })
      }
      return $.evolve({
        tp: {
          ...$.model.tp,
          teamsMap: map,
          inspectedTeamId: teamId,
          teamDetails: $.model.tp.teamDetails?.teamId === teamId ? $.model.tp.teamDetails : null
        }
      }).run(fetchAppTeamDetailsCmd.make({ teamId }))
    },

    TpStartedInvite: ($, { teamId }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamsMap: { ...$.model.tp.teamsMap, inviteOpen: true },
          inspectedTeamId: teamId,
          error: null,
          notice: null
        }
      }).run(fetchAppTeamDetailsCmd.make({ teamId })),

    TpInspectedTeam: ($, { teamId }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          inspectedTeamId: teamId,
          teamDetails: $.model.tp.teamDetails?.teamId === teamId ? $.model.tp.teamDetails : null,
          error: null,
          notice: null
        }
      }).run(fetchAppTeamDetailsCmd.make({ teamId })),

    TpTeamDetailsLoaded: ($, { details, error }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(details ? { teamDetails: details } : {}),
          ...(error ? { error } : {})
        }
      }),

    TpStartedCreateTeam: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "create" as const,
          teamEditingId: null,
          teamDraftName: "",
          teamDraftDescription: "",
          teamDraftPlan: "free",
          error: null,
          notice: null
        }
      }),

    TpStartedEditTeam: ($, { teamId }) => {
      const team = $.model.tp.teams.find((t) => t.id === teamId)
      if (!team) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "edit" as const,
          teamEditingId: team.id,
          teamDraftName: team.name,
          teamDraftDescription: team.description,
          teamDraftPlan: team.plan || "free",
          error: null,
          notice: null
        }
      })
    },

    TpCancelledTeamForm: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "none" as const,
          teamEditingId: null,
          error: null
        }
      }),

    TpTeamDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "name" ? { teamDraftName: value } : {}),
          ...(field === "description" ? { teamDraftDescription: value } : {}),
          ...(field === "plan" ? { teamDraftPlan: value } : {})
        }
      }),

    TpSubmittedTeamForm: ($) => {
      const name = $.model.tp.teamDraftName.trim()
      if (name.length === 0 || $.model.tp.busy) return $.model
      const isEdit = $.model.tp.teamFormMode === "edit" && $.model.tp.teamEditingId !== null
      const method = isEdit ? ("PATCH" as const) : ("POST" as const)
      const path = isEdit
        ? `/api/teams/${encodeURIComponent($.model.tp.teamEditingId!)}`
        : "/api/teams"
      const rawPlan = $.model.tp.teamDraftPlan
      const plan: TeamPlan =
        rawPlan === "personal" || rawPlan === "free" || rawPlan === "pro" || rawPlan === "enterprise"
          ? rawPlan
          : "free"
      const body: CreateTeamRequest | UpdateTeamRequest = isEdit
        ? ({
            name,
            description: $.model.tp.teamDraftDescription.trim(),
            plan
          } satisfies UpdateTeamRequest)
        : ({
            name,
            description: $.model.tp.teamDraftDescription.trim(),
            plan
          } satisfies CreateTeamRequest)
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method,
          path,
          bodyJson: JSON.stringify(body),
          successNotice: isEdit ? `Updated team "${name}".` : `Created team "${name}".`,
          selectCreatedTeam: !isEdit
        })
      )
    },

    TpArchivedTeam: ($, { teamId }) => {
      if ($.model.tp.busy) return $.model
      const archiveBody: UpdateTeamRequest = { status: "archived" }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "PATCH",
          path: `/api/teams/${encodeURIComponent(teamId)}`,
          bodyJson: JSON.stringify(archiveBody),
          successNotice: "Team archived.",
          selectCreatedTeam: false
        })
      )
    },

    TpInviteFieldChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "email" ? { teamInviteEmail: value } : {}),
          ...(field === "role" ? { teamInviteRole: value } : {})
        }
      }),

    TpSentTeamInvite: ($) => {
      const email = $.model.tp.teamInviteEmail.trim()
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || !email.includes("@") || $.model.tp.busy) return $.model
      const rawRole = $.model.tp.teamInviteRole
      const inviteRole: TeamRole =
        rawRole === "owner" || rawRole === "admin" || rawRole === "member" || rawRole === "viewer"
          ? rawRole
          : "member"
      const inviteBody: InviteTeamMemberRequest = { email, role: inviteRole }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "POST",
          path: `/api/teams/${encodeURIComponent(teamId)}/members`,
          bodyJson: JSON.stringify(inviteBody),
          successNotice: `Invited ${email}.`,
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpChangedMemberRole: ($, { memberAccountId, role }) => {
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || $.model.tp.busy) return $.model
      const nextRole: TeamRole =
        role === "owner" || role === "admin" || role === "member" || role === "viewer"
          ? role
          : "member"
      const roleBody: UpdateTeamMemberRoleRequest = { role: nextRole }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "PATCH",
          path: `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
          bodyJson: JSON.stringify(roleBody),
          successNotice: "Updated member role.",
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpRemovedMember: ($, { memberAccountId }) => {
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "DELETE",
          path: `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
          bodyJson: "",
          successNotice: "Member removed.",
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpAcceptedInvite: ($, { inviteId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "POST",
          path: `/api/teams/invitations/${encodeURIComponent(inviteId)}/accept`,
          bodyJson: "{}",
          successNotice: "Invitation accepted.",
          selectCreatedTeam: true
        })
      )
    },

    TpRevokedInvite: ($, { inviteId }) => {
      const teamId = $.model.tp.inspectedTeamId
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppTeamMutationCmd.make({
          method: "DELETE",
          path: `/api/teams/invitations/${encodeURIComponent(inviteId)}`,
          bodyJson: "",
          successNotice: "Invitation revoked.",
          selectCreatedTeam: false,
          ...(teamId ? { reloadTeamId: teamId } : {})
        })
      )
    },

    TpTeamMutationSettled: ($, msg) => {
      const nextTeamId =
        msg.ok && msg.selectTeamId !== undefined ? msg.selectTeamId : $.model.tp.activeTeamId
      if (msg.ok && msg.selectTeamId !== undefined) {
        persistAppTeamId(nextTeamId)
      }
      const nextTp: AppTeamsProjectsState = {
        ...$.model.tp,
        busy: false,
        error: msg.error,
        notice: msg.notice,
        ...(msg.ok
          ? {
              teamFormMode: "none" as const,
              teamEditingId: null,
              teamInviteEmail: "",
              teamsMap: { ...$.model.tp.teamsMap, inviteOpen: false },
              activeTeamId: nextTeamId
            }
          : {})
      }
      if (!msg.ok) {
        return $.evolve({ tp: nextTp })
      }
      const cmds = [
        fetchAppTeamsProjectsCmd.make({ teamId: nextTeamId, initialAutoPick: false }),
        ...(msg.reloadTeamId ? [fetchAppTeamDetailsCmd.make({ teamId: msg.reloadTeamId })] : [])
      ]
      return $.evolve({ tp: nextTp }).run(...cmds)
    },

    TpProjectSearchChanged: ($, { value }) =>
      $.evolve({ tp: { ...$.model.tp, projectSearch: value } }),

    TpToggledShowArchived: ($, { checked }) =>
      $.evolve({ tp: { ...$.model.tp, showArchivedProjects: checked } }),

    TpStartedNewProject: ($) => {
      const closeAfter = isNarrowViewport()
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        draft: "Create a new project",
        tp: {
          ...$.model.tp,
          projectFormMode: "create" as const,
          projectEditingId: null,
          projectDraftName: "",
          projectDraftGoal: "",
          projectDraftDescription: "",
          projectDraftInstructions: "",
          projectDraftRepos: [],
          projectRepoInput: "",
          projectDraftVisibility: $.model.tp.activeTeamId ? "team" : "private",
          projectDraftPinned: false,
          error: null,
          notice: null
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
    },

    LocalDictationToggled: ($) => {
      if (!isElectronLocalModelHost()) {
        // Non-Desktop host toggles inline live voice inside the active chat.
        setLatestAppVoiceModel($.model)
        const isLive =
          $.model.voice.status === "connected" || $.model.voice.status === "connecting"
        if (isLive) {
          return $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            voice: {
              ...$.model.voice,
              status: "idle" as const,
              activity: "idle" as const,
              micActive: false,
              inputLevel: 0,
              outputLevel: 0,
              error: null
            }
          }).run(voiceDisconnectCmd.make())
        }
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          voice: {
            ...$.model.voice,
            status: "connecting" as const,
            error: null
          }
        }).run(
          voiceConnectCmd.make({
            voiceName: $.model.voice.voiceName,
            thinkingLevel: $.model.voice.thinkingLevel
          })
        )
      }
      const st = $.model.dictation.status
      if (st === "dictating" || st === "starting") {
        return $.evolve({
          dictation: {
            ...$.model.dictation,
            status: "transcribing" as const,
            level: 0
          }
        }).run(localDictationStopCmd.make())
      }
      if (st === "downloading" || st === "transcribing") {
        return $.model
      }
      return $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "starting" as const,
          partial: "",
          level: 0,
          error: null
        }
      }).run(localDictationStartCmd.make())
    },

    LocalDictationStopped: ($) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "transcribing" as const,
          level: 0
        }
      }).run(localDictationStopCmd.make()),

    LocalDictationCancelled: ($) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "idle" as const,
          partial: "",
          level: 0,
          error: null
        }
      }).run(localDictationCancelCmd.make()),

    LocalDictationLevelChanged: ($, { level }) =>
      $.model.dictation.status === "dictating"
        ? $.evolve({ dictation: { ...$.model.dictation, level } })
        : $.model,

    LocalDictationPartialReceived: ($, { text }) =>
      $.model.dictation.status === "dictating" || $.model.dictation.status === "transcribing"
        ? $.evolve({ dictation: { ...$.model.dictation, partial: text } })
        : $.model,

    LocalDictationDownloadProgress: ($, { percent }) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "downloading" as const,
          downloadPercent: percent
        }
      }),

    LocalDictationStatusReceived: ($, msg) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          binaryReady: msg.binaryReady,
          nanoInstalled: msg.nanoInstalled,
          bigInstalled: msg.bigInstalled,
          mode: msg.mode,
          language: msg.language,
          modelId: msg.modelId
        }
      }),

    LocalDictationStarted: ($, msg) => {
      if (msg.ok) {
        return $.evolve({
          dictation: {
            ...$.model.dictation,
            status: "dictating" as const,
            error: null
          }
        })
      }
      if (msg.needsDownload) {
        return $.evolve({
          dictation: {
            ...$.model.dictation,
            status: "downloading" as const,
            downloadPercent: 0,
            error: null
          }
        }).run(localDictationDownloadCmd.make({ modelId: $.model.dictation.modelId }))
      }
      return $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "error" as const,
          level: 0,
          partial: "",
          error: msg.error ?? "Local dictation failed to start."
        }
      })
    },

    LocalDictationSettled: ($, msg) => {
      const trimmed = msg.text.trim()
      if (msg.ok && trimmed.length > 0) {
        const current = $.model.draft
        const sep =
          current.length > 0 && !current.endsWith(" ") && !current.endsWith("\n") ? " " : ""
        queueMicrotask(() => {
          dispatchComposerPrefill(`${sep}${trimmed}`, true)
          focusAppInput(true)
        })
        return $.evolve({
          draft: `${current}${sep}${trimmed}`,
          dictation: {
            ...$.model.dictation,
            status: "idle" as const,
            partial: "",
            level: 0,
            error: null
          }
        })
      }
      return $.evolve({
        dictation: {
          ...$.model.dictation,
          status: msg.ok ? ("idle" as const) : ("error" as const),
          partial: "",
          level: 0,
          error: msg.ok ? null : (msg.error ?? "Local dictation failed.")
        }
      })
    },

    LocalDictationDownloadRequested: ($, { modelId }) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          status: "downloading" as const,
          downloadPercent: 0,
          error: null
        }
      }).run(localDictationDownloadCmd.make({ modelId })),

    LocalDictationDownloadSettled: ($, msg) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          status: msg.ok ? ("idle" as const) : ("error" as const),
          downloadPercent: null,
          error: msg.ok ? null : (msg.error ?? "Model download failed.")
        }
      }),

    LocalDictationConfigChanged: ($, patch) =>
      $.evolve({
        dictation: {
          ...$.model.dictation,
          ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
          ...(patch.language !== undefined ? { language: patch.language } : {}),
          ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {})
        }
      }).run(localDictationSetConfigCmd.make(patch)),

    TpStartedEditProject: ($, { projectId }) => {
      const proj = $.model.tp.projects.find((p) => p.id === projectId)
      if (!proj) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          projectFormMode: "edit" as const,
          projectEditingId: proj.id,
          projectDraftName: proj.name,
          projectDraftGoal: proj.goal,
          projectDraftDescription: proj.description,
          projectDraftInstructions: proj.instructions,
          projectDraftRepos: [...proj.repos],
          projectRepoInput: "",
          projectDraftVisibility: proj.visibility,
          projectDraftPinned: proj.pinned,
          error: null,
          notice: null
        }
      })
    },
})
