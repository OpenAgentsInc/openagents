import { STARTER_CREDIT_DOLLARS, STARTER_CREDIT_EXPIRY_DAYS } from "@openagentsinc/shared/credits.ts"
import {
  MODEL_PICKER_FAVORITES_STORAGE_KEY,
  MODEL_PICKER_RECENT_STORAGE_KEY,
  pushRecentModelId,
  toggleFavoriteModelId,
  writeStoredModelIds
} from "@openagentsinc/ui/ai"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import {
  ASSISTANT_IDLE_FLUSH_MS,
  streamableAssistantPrefix
} from "@openagentsinc/ui/dom"
import {
  previewDesktopIdeTheme,
  syncDesktopIdePreferences
} from "../bridge.ts"
import {
  type AppCreditsSnapshot,
  isAppInteractiveAuth
} from "../schemas.ts"
import {
  DEFAULT_ERGO_URL_PLACEHOLDER,
  QWEN4_LOCAL_MODEL_ID,
  isAppModelTextOnly,
  isCloudAuthBypassModel,
  isFireworksModel,
  isLocalPsionicModel,
  isNarrowViewport,
  isPsionicErgoModel,
  isPsionicQwen4Model,
  isSubqModel,
  syncAvailableModelsWithLocalSnapshot
} from "../helpers.ts"
import {
  focusAppInput,
  isElectronLocalModelHost,
  postNativeMessage,
  scrollThreadToBottom
} from "../bridge.ts"
import {
  ApplyAppUpdate,
  CheckAppUpdate,
  claimAppCreditsCmd,
  clearClaudeDelegateApiKeyCmd,
  clearFireworksApiKeyCmd,
  connectAppGitHubCmd,
  fetchAppCreditsCmd,
  fetchAppTeamsProjectsCmd,
  replyQuestionCmd,
  fetchLocalModelStateCmd,
  persistAppTeamId,
  readStoredAppTeamId,
  saveClaudeDelegateApiKeyCmd,
  saveClaudeDelegateConfigCmd,
  testClaudeDelegateCmd,
  ScheduleAppStreamFlush,
  PickAppCwd,
  probeErgoEndpointCmd,
  probeFireworksEndpointCmd,
  probeSubqEndpointCmd,
  runLocalModelActionCmd,
  saveErgoEndpointCmd,
  saveFireworksApiKeyCmd,
  saveSubqConfigCmd,
  SetAppCwd
} from "../commands.ts"
import { applyWorkerEvent } from "../workerEventReducer.ts"
import { fetchAppEnvironmentsCmd } from "../environmentCommands.ts"
import { defineAppUpdateHandlers } from "./types.ts"

export const workerCreditsAndProviderHandlers = defineAppUpdateHandlers({
    WorkerEvent: ($, msg) => {
      if (msg.event.kind === "creditsRefresh") {
        if ($.model.authState !== "signed_in") return $.model
        return $.evolve({
          creditsClaimBusy: true,
          creditsClaimError: null
        }).run(fetchAppCreditsCmd.make({ autoClaim: msg.event.autoClaim }))
      }
      const prevAuthState = $.model.authState
      const prevAccountId = $.model.authAccountId
      const result = applyWorkerEvent($.model, msg.event, msg.at)
      const justSignedIn =
        msg.event.kind === "auth" &&
        msg.event.state === "signed_in" &&
        (prevAuthState !== "signed_in" || prevAccountId !== msg.event.accountId)
      const shouldFetchCredits =
        justSignedIn ||
        (msg.event.kind === "ended" && result.model.authState === "signed_in")
      const shouldFetchLocalModel =
        msg.event.kind === "auth" &&
        isElectronLocalModelHost() &&
        result.model.localModel === null
      const nextCommands = [
        ...result.commands,
        ...(shouldFetchLocalModel ? [fetchLocalModelStateCmd.make()] : []),
        ...(shouldFetchCredits ? [fetchAppCreditsCmd.make({ autoClaim: false })] : []),
        ...(justSignedIn
          ? [
              fetchAppTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true }),
              fetchAppEnvironmentsCmd.make({})
            ]
          : [])
      ]
      return nextCommands.length > 0
        ? $.set(result.model).run(...nextCommands)
        : result.model
    },

    CreditsStatusLoaded: ($, { autoClaim, credits }) => {
      if (!credits) {
        return $.evolve({ creditsClaimBusy: false })
      }
      if (autoClaim && credits.eligibleToClaim && !credits.starterClaimed) {
        return $.evolve({
          credits,
          creditsClaimBusy: true,
          creditsClaimError: null,
          creditsClaimInfo: null
        }).run(claimAppCreditsCmd.make())
      }
      return $.evolve({
        credits,
        creditsClaimBusy: false,
        ...(credits.starterClaimed && credits.balanceUsdMicros > 0
          ? { creditsClaimModalOpen: false }
          : {})
      })
    },

    CreditsLiveSynced: ($, { accountId, credits }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const prev = $.model.credits
      const nextCredits: AppCreditsSnapshot = {
        ...prev,
        loaded: true,
        balanceUsdMicros: credits.balanceUsdMicros,
        starterClaimed: credits.starterClaimed,
        eligibleToClaim:
          prev.eligibleToClaim && !credits.starterClaimed && !credits.starterCapReached,
        starterClaimsUsed: credits.starterClaimsUsed,
        starterClaimsCap: credits.starterClaimsCap,
        starterClaimsRemaining: credits.starterClaimsRemaining,
        starterCapReached: credits.starterCapReached,
        githubConnected: prev.githubConnected || credits.githubLogin !== null,
        githubLogin: prev.githubLogin ?? credits.githubLogin,
        nearestExpiryMs: credits.nearestExpiryMs,
        expired: credits.expired
      }
      return $.evolve({
        credits: nextCredits,
        ...(nextCredits.starterClaimed && nextCredits.balanceUsdMicros > 0
          ? { creditsClaimModalOpen: false }
          : {})
      })
    },

    GitHubStatusLiveSynced: ($, { accountId, connected, login }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const prev = $.model.credits
      const becameConnected = !prev.githubConnected && connected
      const nextCredits: AppCreditsSnapshot = {
        ...prev,
        githubConnected: connected,
        githubLogin: connected ? login ?? prev.githubLogin : null,
        ...(!connected ? { eligibleToClaim: false } : {})
      }
      const next = $.evolve({ credits: nextCredits })
      if (becameConnected && !nextCredits.starterClaimed) {
        return next.run(fetchAppCreditsCmd.make({ autoClaim: false }))
      }
      return next
    },

    AccountProfileLiveSynced: ($, { accountId, displayName, email }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const nextEmail = email ?? $.model.authEmail
      const nextLabel =
        displayName ??
        ($.model.authLabel.length === 0 || $.model.authLabel === $.model.authEmail
          ? nextEmail
          : $.model.authLabel)
      if (nextEmail === $.model.authEmail && nextLabel === $.model.authLabel) {
        return $.model
      }
      return $.evolve({
        authEmail: nextEmail,
        authLabel: nextLabel
      })
    },

    TpTeamsLiveSynced: ($, { accountId, pendingInvitations, teams }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const activeTeams = teams.filter((t) => t.status !== "archived")
      let nextActiveTeamId = $.model.tp.activeTeamId
      if (nextActiveTeamId !== null && !activeTeams.some((t) => t.id === nextActiveTeamId)) {
        nextActiveTeamId = null
        persistAppTeamId(null)
      } else if (($.model.tp.teams.length === 0 || !$.model.tp.loaded) && nextActiveTeamId === null) {
        const stored = readStoredAppTeamId()
        if (stored && activeTeams.some((t) => t.id === stored)) {
          nextActiveTeamId = stored
        } else {
          const teamWithProjects = activeTeams.find((t) => t.projectCount > 0)
          if (teamWithProjects) nextActiveTeamId = teamWithProjects.id
        }
      }
      const nextInspected =
        $.model.tp.inspectedTeamId &&
        activeTeams.some((t) => t.id === $.model.tp.inspectedTeamId)
          ? $.model.tp.inspectedTeamId
          : nextActiveTeamId ?? activeTeams[0]?.id ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          teams: [...teams],
          pendingInvitations: [...pendingInvitations],
          activeTeamId: nextActiveTeamId,
          inspectedTeamId: nextInspected
        }
      })
    },

    TpTeamDetailsLiveSynced: ($, { accountId, details }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if ($.model.tp.inspectedTeamId && $.model.tp.inspectedTeamId !== details.teamId) {
        return $.model
      }
      return $.evolve({
        tp: {
          ...$.model.tp,
          teamDetails: details
        }
      })
    },

    TpProjectsLiveSynced: ($, { accountId, projects, teamId }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if (teamId !== $.model.tp.activeTeamId) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          projects: [...projects]
        }
      })
    },

    TpCachedReposLiveSynced: ($, { accountId, cachedRepos }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          cachedRepos: [...cachedRepos]
        }
      })
    },

    TpProjectWorkspaceLiveSynced: ($, { accountId, projectId, workspace }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if ($.model.tp.activeProjectId !== projectId) return $.model
      const proj = workspace.project
      const preserveDrafts = $.model.tp.projectFormMode === "edit"
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceLoading: false,
          workspace,
          ...(!preserveDrafts
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    CreditsClickedConnectGitHub: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null,
        creditsClaimInfo: null
      }).run(connectAppGitHubCmd.make()),

    CreditsGitHubConnectSettled: ($, { message, ok }) =>
      $.evolve({
        creditsClaimBusy: false,
        creditsClaimError: ok ? null : message,
        creditsClaimInfo: ok ? message : null
      }),

    CreditsClickedClaim: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null,
        creditsClaimInfo: null
      }).run(claimAppCreditsCmd.make()),

    CreditsClaimSettled: ($, { credits, error, ok }) =>
      $.evolve({
        ...(credits ? { credits } : {}),
        creditsClaimBusy: false,
        creditsClaimError: ok ? null : error,
        creditsClaimInfo: ok
          ? `$${STARTER_CREDIT_DOLLARS}.00 in credits added (valid for ${STARTER_CREDIT_EXPIRY_DAYS} days).`
          : null,
        ...(ok ? { creditsClaimModalOpen: false, creditsClaimDismissed: true } : {})
      }),

    CreditsClickedRefresh: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null
      }).run(fetchAppCreditsCmd.make({ autoClaim: false })),

    CreditsClickedSkip: ($) =>
      $.evolve({
        creditsClaimDismissed: true,
        creditsClaimModalOpen: false,
        creditsClaimError: null
      }),

    CreditsClickedOpenClaim: ($) =>
      $.evolve({
        creditsClaimModalOpen: true,
        creditsClaimError: null,
        creditsClaimBusy: true
      }).run(fetchAppCreditsCmd.make({ autoClaim: false })),

    IdleFlushElapsed: ($, msg) => {
      if (msg.gen !== $.model.flushGen) {
        return $.model
      }
      if (!$.model.streaming || $.model.idleFlushDueAt <= 0) {
        return $.model.idleTimerArmed ? $.evolve({ idleTimerArmed: false }) : $.model
      }
      const remaining = $.model.idleFlushDueAt - msg.at
      if (remaining > 0) {
        return $.run(
          ScheduleAppStreamFlush.make({
            gen: msg.gen,
            delayMs: remaining,
            wakeAt: $.model.idleFlushDueAt
          })
        )
      }
      const lastIdx = $.model.messages.length - 1
      const last = $.model.messages[lastIdx]
      if (!last || last.role !== "assistant") {
        return $.evolve({ idleTimerArmed: false, idleFlushDueAt: 0 })
      }
      const nextMessages = [...$.model.messages]
      const streamable = streamableAssistantPrefix(last.rawText)
      if (streamable.length > last.text.length && streamable !== last.rawText) {
        const nextDueAt = msg.at + ASSISTANT_IDLE_FLUSH_MS
        nextMessages[lastIdx] = { ...last, text: streamable }
        scrollThreadToBottom(false, true)
        return $.evolve({
          lastDeliveryAt: msg.at,
          idleTimerArmed: true,
          idleFlushDueAt: nextDueAt,
          messages: nextMessages
        }).run(
          ScheduleAppStreamFlush.make({
            gen: msg.gen,
            delayMs: ASSISTANT_IDLE_FLUSH_MS,
            wakeAt: nextDueAt
          })
        )
      }
      const changed = last.text !== last.rawText
      if (changed) {
        nextMessages[lastIdx] = { ...last, text: last.rawText }
        scrollThreadToBottom(false, true)
      }
      return $.evolve({
        lastDeliveryAt: changed ? msg.at : $.model.lastDeliveryAt,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        messages: nextMessages
      })
    },

    FadeSettled: ($, msg) => {
      let changed = false
      const nextMessages = $.model.messages.map((item) => {
        if (item.id === msg.messageId && !item.streaming && item.fadeActive) {
          changed = true
          return { ...item, fadeActive: false }
        }
        return item
      })
      return changed ? $.evolve({ messages: nextMessages }) : $.model
    },

    RequestedPickCwd: ($) => {
      if (!isAppInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      return $.run(PickAppCwd.make())
    },

    SelectedCwd: ($, msg) => {
      if (!isAppInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      const next = msg.path.trim()
      if (next.length === 0 || next === $.model.cwd) return $.model
      const updatedRecent = [next, ...$.model.recentCwds.filter((p) => p !== next)].slice(0, 8)
      return $.evolve({ cwd: next, recentCwds: updatedRecent }).run(
        SetAppCwd.make({ path: next })
      )
    },

    RequestedCheckForUpdate: ($) => $.run(CheckAppUpdate.make()),

    RequestedApplyUpdate: ($) => $.run(ApplyAppUpdate.make()),

    RequestedOpenSettings: ($) => {
      const closeAfter = isNarrowViewport()
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchAppCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      const tr = $.evolve({
        settingsOpen: true,
        activeView: "settings" as const,
        modelPickerOpen: false,
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    RequestedOpenLocalModelsSettings: ($) => {
      const closeAfter = isNarrowViewport()
      const lm = $.model.localModel
      const activeVariant = lm
        ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
        : null
      const shouldHighlight = lm !== null && (!activeVariant || !activeVariant.installed)
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="app-settings-local-models"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchAppCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      const tr = $.evolve({
        settingsOpen: true,
        activeView: "settings" as const,
        modelPickerOpen: false,
        localModelHighlight: shouldHighlight,
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ToggledSettings: ($) => {
      const nextOpen = $.model.activeView !== "settings"
      if (!nextOpen && ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme)) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = nextOpen && isNarrowViewport()
      const tr = $.evolve({
        settingsOpen: nextOpen,
        activeView: nextOpen ? ("settings" as const) : ("chat" as const),
        ...(!nextOpen ? { previewColorTheme: null, pinnedPreviewColorTheme: false } : {}),
        ...(nextOpen ? { modelPickerOpen: false } : {}),
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      if (!nextOpen) return tr
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchAppCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ClosedSettings: ($) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        localModelHighlight: false,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    OpenedModelPicker: ($) => {
      if (!isAppInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      if (
        $.model.activeView === "settings" &&
        ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme)
      ) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      if (typeof document !== "undefined") {
        // Blur composer textarea before Dialog marks background main aria-hidden="true".
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }
        const tryFocus = () => {
          const input = document.querySelector<HTMLInputElement>('[data-testid="model-picker-search"]')
          input?.focus({ preventScroll: true })
        }
        queueMicrotask(tryFocus)
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(tryFocus)
        }
      }
      const cmds =
        isElectronLocalModelHost() && $.model.localModel === null
          ? [fetchLocalModelStateCmd.make()]
          : []
      const tr = $.evolve({
        modelPickerOpen: true,
        ...($.model.activeView === "settings"
          ? {
              settingsOpen: false,
              activeView: "chat" as const,
              previewColorTheme: null,
              pinnedPreviewColorTheme: false
            }
          : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ClosedModelPicker: ($) => {
      if (!$.model.modelPickerOpen) return $.model
      queueMicrotask(() => focusAppInput(true))
      return $.evolve({ modelPickerOpen: false })
    },

    ToggledFavoriteModel: ($, { modelId }) => {
      const next = toggleFavoriteModelId($.model.favoriteModels, modelId)
      writeStoredModelIds(MODEL_PICKER_FAVORITES_STORAGE_KEY, next)
      return $.evolve({ favoriteModels: [...next] })
    },

    ModelPickerRequestedDownloadLocal: ($, { modelId }) => {
      const isQwen4 = modelId !== undefined && isPsionicQwen4Model(modelId)
      const localId = isQwen4 ? QWEN4_LOCAL_MODEL_ID : "psionic/inkling-2-mini"
      const qwen4VariantId =
        $.model.localModel?.qwen4?.activeVariantId ?? "qwen4-35b-a3b-q4km"
      const clearImages = isAppModelTextOnly(localId, $.model.localModel)
      syncDesktopIdePreferences({ selectedModel: localId })
      postNativeMessage({ method: "setModel", model: localId, id: `model_${Date.now()}` })
      const nextRecent = pushRecentModelId($.model.recentModels, localId)
      writeStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY, nextRecent)
      queueMicrotask(() => focusAppInput(true))
      return $.evolve({
        selectedModel: localId,
        modelPickerOpen: false,
        recentModels: [...nextRecent],
        localModelActionBusy: true,
        localModelError: null,
        attachmentError: null,
        ...(clearImages
          ? {
              attachments: [],
              draggingImages: false,
              attachmentGen: $.model.attachmentGen + 1
            }
          : {})
      }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify(
            isQwen4
              ? { variantId: qwen4VariantId }
              : { includeDspark: $.model.localModel?.dspark.enabled ?? true }
          )
        })
      )
    },

    SettingsSelectedModel: ($, { model }) => {
      const next = model.trim()
      if (next.length === 0) return $.model
      syncDesktopIdePreferences({ selectedModel: next })
      postNativeMessage({ method: "setModel", model: next, id: `model_${Date.now()}` })
      const nextRecent = pushRecentModelId($.model.recentModels, next)
      writeStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY, nextRecent)
      const selectingLocal = isLocalPsionicModel(next)
      const selectingQwen4 = isPsionicQwen4Model(next)
      const selectingErgo = isPsionicErgoModel(next)
      const selectingSubq = isSubqModel(next)
      const selectingFireworks = isFireworksModel(next)
      const selectingTextOnly = isAppModelTextOnly(next, $.model.localModel)
      const lm = $.model.localModel
      const activeVariant = lm
        ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
        : null
      const needsDownloadHighlight = selectingQwen4
        ? Boolean(lm !== null && !lm.qwen4?.installed)
        : selectingLocal && lm !== null && (!activeVariant || !activeVariant.installed)
      if (needsDownloadHighlight && $.model.settingsOpen && typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="app-settings-local-models"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      if ($.model.modelPickerOpen && !$.model.settingsOpen) {
        queueMicrotask(() => focusAppInput(true))
      }
      const tr = $.evolve({
        selectedModel: next,
        sessionModelExplicitlyChanged: true,
        modelPickerOpen: false,
        recentModels: [...nextRecent],
        localModelHighlight: needsDownloadHighlight,
        attachmentError: null,
        ...(!selectingQwen4 && $.model.rightPaneMode === "qwen4_inference"
          ? {
              rightPaneMode: "closed" as const,
              rightPaneExpanded: false
            }
          : {}),
        ...(selectingTextOnly
          ? {
              attachments: [],
              draggingImages: false,
              attachmentGen: $.model.attachmentGen + 1
            }
          : {})
      })
      if (selectingErgo && isElectronLocalModelHost() && !$.model.ergoActionBusy) {
        return tr.run(probeErgoEndpointCmd.make())
      }
      if (selectingSubq && isElectronLocalModelHost() && !$.model.subqActionBusy) {
        return tr.run(probeSubqEndpointCmd.make())
      }
      if (selectingFireworks && isElectronLocalModelHost() && !$.model.fireworksActionBusy) {
        return tr.run(probeFireworksEndpointCmd.make())
      }
      return tr
    },

    SettingsToggledApprovals: ($, { enabled }) => {
      syncDesktopIdePreferences({ interactiveApprovals: enabled })
      return $.evolve({ interactiveApprovals: enabled })
    },

    SettingsSelectedColorTheme: ($, { themeId }) => {
      applyColorTheme(themeId, { persist: true })
      syncDesktopIdePreferences({ colorTheme: themeId })
      postNativeMessage({ method: "setColorTheme", colorTheme: themeId, id: `theme_${Date.now()}` })
      return $.evolve({
        colorTheme: themeId,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    SettingsHoveredColorTheme: ($, { themeId }) => {
      if ($.model.pinnedPreviewColorTheme) {
        return $.model
      }
      if (themeId !== null) {
        applyColorTheme(themeId, { persist: false })
        previewDesktopIdeTheme(themeId)
        return $.evolve({
          previewColorTheme: themeId === $.model.colorTheme ? null : themeId
        })
      }
      if ($.model.previewColorTheme !== null) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
        return $.evolve({ previewColorTheme: null })
      }
      return $.model
    },

    SettingsToggledPinPreviewColorTheme: ($, { themeId }) => {
      const alreadyPinnedToThis =
        $.model.pinnedPreviewColorTheme && $.model.previewColorTheme === themeId
      if (alreadyPinnedToThis || themeId === $.model.colorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
        return $.evolve({
          previewColorTheme: null,
          pinnedPreviewColorTheme: false
        })
      }
      applyColorTheme(themeId, { persist: false })
      previewDesktopIdeTheme(themeId)
      return $.evolve({
        previewColorTheme: themeId,
        pinnedPreviewColorTheme: true
      })
    },

    SettingsClearedColorThemePreview: ($) => {
      applyColorTheme($.model.colorTheme, { persist: false })
      previewDesktopIdeTheme($.model.colorTheme)
      return $.evolve({
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    IdePreferencesSynced: ($, msg) => {
      const keepLocalModel =
        $.model.authState === "local_only" &&
        isCloudAuthBypassModel($.model.selectedModel) &&
        msg.selectedModel.length > 0 &&
        !isCloudAuthBypassModel(msg.selectedModel)
      return $.evolve({
        selectedModel: keepLocalModel
          ? $.model.selectedModel
          : msg.selectedModel || $.model.selectedModel,
        interactiveApprovals: msg.interactiveApprovals,
        ...(msg.models.length > 0
          ? {
              availableModels: syncAvailableModelsWithLocalSnapshot(
                msg.models,
                $.model.localModel,
                $.model.ergoStatus,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {})
      })
    },

    ErgoStatusReceived: ($, { status, models }) =>
      $.evolve({
        ergoStatus: status,
        ergoUrlDraft: $.model.ergoUrlDraft.length > 0 ? $.model.ergoUrlDraft : status.url,
        ergoError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          status,
          $.model.subqStatus,
          $.model.fireworksStatus
        )
      }),

    ErgoUrlDraftChanged: ($, { value }) =>
      $.evolve({
        ergoUrlDraft: value,
        ergoError: null
      }),

    ErgoApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        ergoApiKeyDraft: value
      }),

    ErgoClickedSaveAndTest: ($) => {
      const rawUrl = $.model.ergoUrlDraft.trim() || DEFAULT_ERGO_URL_PLACEHOLDER
      return $.evolve({
        ergoUrlDraft: rawUrl,
        ergoActionBusy: true,
        ergoError: null
      }).run(
        saveErgoEndpointCmd.make({
          url: rawUrl,
          ...($.model.ergoApiKeyDraft.trim().length > 0
            ? { apiKey: $.model.ergoApiKeyDraft.trim() }
            : {})
        })
      )
    },

    ErgoClickedTest: ($) =>
      $.evolve({
        ergoActionBusy: true,
        ergoError: null
      }).run(probeErgoEndpointCmd.make()),

    ErgoActionSettled: ($, { status, models, error }) =>
      $.evolve({
        ergoActionBusy: false,
        ergoError: error,
        ...(status !== null
          ? {
              ergoStatus: status,
              ergoUrlDraft: status.url || $.model.ergoUrlDraft,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                status,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {})
      }),

    RequestedOpenErgoSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="app-settings-ergo-server"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    SubqStatusReceived: ($, { status, models }) =>
      $.evolve({
        subqStatus: status,
        subqError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          $.model.ergoStatus,
          status,
          $.model.fireworksStatus
        )
      }),

    SubqApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        subqApiKeyDraft: value,
        subqError: null
      }),

    SubqClickedSaveAndTest: ($) => {
      const trimmed = $.model.subqApiKeyDraft.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(saveSubqConfigCmd.make({ apiKey: trimmed }))
    },

    SubqClickedClearKey: ($) =>
      $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(saveSubqConfigCmd.make({ apiKey: "" })),

    SubqClickedTest: ($) =>
      $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(probeSubqEndpointCmd.make()),

    SubqActionSettled: ($, { status, models, error, clearDraft }) =>
      $.evolve({
        subqActionBusy: false,
        subqError: error,
        ...(clearDraft ? { subqApiKeyDraft: "" } : {}),
        ...(status !== null
          ? {
              subqStatus: status,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                $.model.ergoStatus,
                status,
                $.model.fireworksStatus
              )
            }
          : {})
      }),

    RequestedOpenSubqSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="app-settings-subq"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    FireworksStatusReceived: ($, { status, models }) =>
      $.evolve({
        fireworksStatus: status,
        fireworksError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          $.model.ergoStatus,
          $.model.subqStatus,
          status
        )
      }),

    FireworksApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        fireworksApiKeyDraft: value,
        fireworksError: null
      }),

    FireworksClickedSaveAndTest: ($) => {
      const apiKey = $.model.fireworksApiKeyDraft.trim()
      if (apiKey.length === 0) return $.model
      return $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(saveFireworksApiKeyCmd.make({ apiKey }))
    },

    FireworksClickedTest: ($) =>
      $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(probeFireworksEndpointCmd.make()),

    FireworksClickedClearApiKey: ($) =>
      $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(clearFireworksApiKeyCmd.make()),

    FireworksActionSettled: ($, { status, models, clearDraft, error }) =>
      $.evolve({
        fireworksActionBusy: false,
        fireworksError: error,
        ...(clearDraft ? { fireworksApiKeyDraft: "" } : {}),
        ...(status !== null
          ? {
              fireworksStatus: status,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                $.model.ergoStatus,
                $.model.subqStatus,
                status
              )
            }
          : {})
      }),

    RequestedOpenFireworksSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="app-settings-fireworks"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    TBenchCatalogReceived: ($, { tasks }) =>
      $.evolve({
        tbenchTasks: [...tasks]
      }),

    ClaudeDelegateStatusReceived: ($, { status, prefs }) =>
      $.evolve({
        claudeDelegateStatus: status,
        claudeDelegateError: status.error,
        ...(prefs
          ? {
              claudeDelegateBinaryPathDraft: prefs.binaryPath,
              claudeDelegateModelDraft: prefs.model,
              claudeDelegateMaxBudgetDraft: String(prefs.maxBudgetUsd),
              claudeDelegatePermissionMode: prefs.permissionMode,
              claudeDelegateWorktreeByDefault: prefs.worktreeByDefault
            }
          : {})
      }),

    ClaudeDelegateToggledEnabled: ($, { enabled }) =>
      $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(saveClaudeDelegateConfigCmd.make({ enabled })),

    ClaudeDelegateAuthModeSelected: ($, { authMode }) =>
      $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(saveClaudeDelegateConfigCmd.make({ authMode })),

    ClaudeDelegatePermissionModeSelected: ($, { permissionMode }) =>
      $.evolve({
        claudeDelegatePermissionMode: permissionMode,
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(saveClaudeDelegateConfigCmd.make({ permissionMode })),

    ClaudeDelegateToggledWorktreeDefault: ($, { worktreeByDefault }) =>
      $.evolve({
        claudeDelegateWorktreeByDefault: worktreeByDefault,
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(saveClaudeDelegateConfigCmd.make({ worktreeByDefault })),

    ClaudeDelegateBinaryPathDraftChanged: ($, { value }) =>
      $.evolve({
        claudeDelegateBinaryPathDraft: value,
        claudeDelegateError: null
      }),

    ClaudeDelegateModelDraftChanged: ($, { value }) =>
      $.evolve({
        claudeDelegateModelDraft: value,
        claudeDelegateError: null
      }),

    ClaudeDelegateBudgetDraftChanged: ($, { value }) =>
      $.evolve({
        claudeDelegateMaxBudgetDraft: value,
        claudeDelegateError: null
      }),

    ClaudeDelegateApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        claudeDelegateApiKeyDraft: value,
        claudeDelegateError: null
      }),

    ClaudeDelegateClickedSaveConfig: ($) => {
      const parsedBudget = Number.parseFloat($.model.claudeDelegateMaxBudgetDraft.trim())
      const maxBudgetUsd =
        Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : 5
      return $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(
        saveClaudeDelegateConfigCmd.make({
          binaryPath: $.model.claudeDelegateBinaryPathDraft.trim(),
          model: $.model.claudeDelegateModelDraft.trim(),
          permissionMode: $.model.claudeDelegatePermissionMode,
          maxBudgetUsd,
          worktreeByDefault: $.model.claudeDelegateWorktreeByDefault
        })
      )
    },

    ClaudeDelegateClickedSaveApiKey: ($) => {
      const apiKey = $.model.claudeDelegateApiKeyDraft.trim()
      if (apiKey.length === 0) return $.model
      return $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(saveClaudeDelegateApiKeyCmd.make({ apiKey }))
    },

    ClaudeDelegateClickedClearApiKey: ($) =>
      $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(clearClaudeDelegateApiKeyCmd.make()),

    ClaudeDelegateClickedTest: ($) =>
      $.evolve({
        claudeDelegateActionBusy: true,
        claudeDelegateError: null
      }).run(testClaudeDelegateCmd.make()),

    ClaudeDelegateActionSettled: ($, { status, prefs, clearApiKeyDraft, error }) =>
      $.evolve({
        claudeDelegateActionBusy: false,
        claudeDelegateError: error,
        ...(clearApiKeyDraft ? { claudeDelegateApiKeyDraft: "" } : {}),
        ...(status !== null ? { claudeDelegateStatus: status } : {}),
        ...(prefs
          ? {
              claudeDelegateBinaryPathDraft: prefs.binaryPath,
              claudeDelegateModelDraft: prefs.model,
              claudeDelegateMaxBudgetDraft: String(prefs.maxBudgetUsd),
              claudeDelegatePermissionMode: prefs.permissionMode,
              claudeDelegateWorktreeByDefault: prefs.worktreeByDefault
            }
          : {})
      }),

    RequestedOpenClaudeDelegateSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="app-settings-claude-delegate"]'
          )
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    RequestedLogout: ($) => {
      const sent = postNativeMessage({ method: "authLogout", id: `logout_${Date.now()}` })
      if (!sent && typeof fetch === "function") {
        void fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" })
          .catch(() => undefined)
          .finally(() => {
            if (typeof window !== "undefined") window.location.reload()
          })
      }
      return $.model
    },

    QuestionAskedReceived: ($, { question }) => {
      const nextList = [
        ...$.model.pendingQuestions.filter((q) => q.id !== question.id),
        question
      ]
      const nextErrors = { ...$.model.questionErrors }
      delete nextErrors[question.id]
      scrollThreadToBottom(true)
      return $.evolve({
        pendingQuestions: nextList,
        questionErrors: nextErrors
      })
    },

    QuestionResolvedReceived: ($, { id }) => {
      const nextList = $.model.pendingQuestions.filter((q) => q.id !== id)
      const nextErrors = { ...$.model.questionErrors }
      delete nextErrors[id]
      return $.evolve({
        pendingQuestions: nextList,
        questionSubmittingId:
          $.model.questionSubmittingId === id ? null : $.model.questionSubmittingId,
        questionErrors: nextErrors
      })
    },

    PendingQuestionsHydrated: ($, { questions }) => {
      const byId = new Map($.model.pendingQuestions.map((q) => [q.id, q]))
      for (const q of questions) {
        byId.set(q.id, q)
      }
      return $.evolve({
        pendingQuestions: Array.from(byId.values())
      })
    },

    QuestionSubmitted: ($, { id, sessionId, answerJson }) => {
      const nextErrors = { ...$.model.questionErrors }
      delete nextErrors[id]
      return $.evolve({
        questionSubmittingId: id,
        questionErrors: nextErrors
      }).run(
        replyQuestionCmd.make({
          id,
          sessionId,
          cancel: false,
          answerJson
        })
      )
    },

    QuestionCancelled: ($, { id, sessionId }) => {
      const nextErrors = { ...$.model.questionErrors }
      delete nextErrors[id]
      return $.evolve({
        questionSubmittingId: id,
        questionErrors: nextErrors
      }).run(
        replyQuestionCmd.make({
          id,
          sessionId,
          cancel: true
        })
      )
    },

    QuestionReplySettled: ($, { id, ok, error }) => {
      const nextErrors = { ...$.model.questionErrors }
      if (ok) {
        delete nextErrors[id]
        return $.evolve({
          pendingQuestions: $.model.pendingQuestions.filter((q) => q.id !== id),
          questionSubmittingId:
            $.model.questionSubmittingId === id ? null : $.model.questionSubmittingId,
          questionErrors: nextErrors
        })
      }
      if (error) {
        nextErrors[id] = error
      }
      return $.evolve({
        questionSubmittingId:
          $.model.questionSubmittingId === id ? null : $.model.questionSubmittingId,
        questionErrors: nextErrors
      })
    },
})
