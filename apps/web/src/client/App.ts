import { Command, Component, Mount, Router, Subscription } from "effect/ui"
import { HtmlSubscription } from "effect/ui/html"
import { Effect, Queue, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { UpdateTeamDocCommand } from "./queries/TeamDocsQueries.ts"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import {
  buildPromptHistoryEntries,
  readLocalDispatchMode,
  readLocalPromptStash,
  type ComposerMentionFile,
  type ComposerMentionPr,
  type ComposerMentionThread
} from "@openagentsinc/shared/composer.ts"
import {
  ensureBuiltInEnvironments,
  isBuiltInEnvironmentId,
  resolveActiveEnvironment,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  readLocalKeybindingOverrides,
  recordMruThread
} from "@openagentsinc/shared/keybindings.ts"
import { parseOpenAgentsDeepLink } from "@openagentsinc/shared/mobile-notifications.ts"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import {
  readLocalActivityLogMode,
  readLocalAdvancedProjectView,
  readLocalAnnouncerLevel
} from "@openagentsinc/shared/thread-hygiene.ts"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { estimateSessionContextPct } from "@openagentsinc/shared/usage.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import {
  SidebarTeamSwitcher,
  type SidebarTeamAction,
  WorkspaceDashboard
} from "@openagentsinc/ui"
import { agentRuntimeToComposerOption } from "@openagentsinc/ui/composer"
import {
  ApplyThemeCommand,
  readStoredThemeMode
} from "@openagentsinc/ui/tokens"
import { renderSharedRecoveryModal } from "./shell/ChatAppShell.ts"
import {
  CreateConversationCommand,
  FocusComposerCommand,
  LogoutCommand,
  NavigateLocationCommand,
  PersistWorkspaceContextCommand,
  PrefillComposerCommand,
  ResetCloudSyncCommand,
  UpdateConversationMetaCommand
} from "./commands/SessionCommands.ts"
import { filterSidebarConversations } from "@openagentsinc/shared/workspace-flags.ts"
import {
  formatSidebarRelativeAge,
  renderSidebarThreadList,
  type LiveInboxThreadItem
} from "@openagentsinc/ui/workbench"
import { buildComposerModelOptions } from "@openagentsinc/ui/composer"
import { ThemeProvider } from "@openagentsinc/ui/tokens"
import { ExperimentalLiveChatContainer } from "./components/ExperimentalLiveChatContainer.ts"
import { HOME_RELEASE_VERSION } from "./pages/HomePage.ts"
import { PickLocalFolderCommand } from "./queries/DesktopQueries.ts"
import { isDesktopHost, subscribeDesktopEvents } from "./services/DesktopBridge.ts"
import {
  readSessionEnvHint,
  readWorkspaceContextHint
} from "./services/LocalCache.ts"
import { isMobileHost, subscribeMobileEvents } from "./services/MobileBridge.ts"
import {
  mergeDesktopHostCapabilities,
  PlatformCapabilities
} from "./services/PlatformCapabilities.ts"
import {
  AppMessage,
  AppModel,
  AppSpec,
  ExecutionMode,
  FALLBACK_ENVIRONMENTS,
  computeTeamSwitchReset,
  hydrateQueryInvalidations,
  INITIAL_QUERY_INVALIDATIONS,
  InvalidationDomain,
  invalidateAllCloudQueries,
  invalidateDesktopHostQueries,
  invalidateQueryDomains,
  invalidationToken,
  isBrowserHydrated,
  isChatRoute,
  isChatWorkspaceRoute,
  isExperimentalRoute,
  isLegacyRetiredWorkspaceRoute,
  isSettingsRoute,
  isTeamContextResolved,
  makeInitialAppModel,
  mintFreshSessionId,
  QueryInvalidations,
  resolveDesiredTeamId,
  routeTeamIdOf,
  sessionIdFromRoute,
  verifiedTeamIdForQueries
} from "./slices/AppTypes.ts"
import {
  keybindingAndMruUpdateHandlers,
  matchAppDocumentKeydown,
  overridesRecordToArray
} from "./slices/KeybindingAndMruSlice.ts"
import { renderActiveSessionChatMain } from "./slices/SessionChatViewSlice.ts"
import {
  CopyTeamDocLinkCmd,
  offlineOutboxSubscription,
  renderTeamDocsWorkspaceParts,
  renderWorkspaceHeader,
  sessionViewUpdateHandlers,
  type WorkspaceHeaderViewContext
} from "./slices/SessionViewSlice.ts"
import {
  renderEarlyPublicOrAuthRoute,
  renderUiShowcaseOrNotFoundView,
  renderWorkspaceOverlays,
  settingsAndOverlaysUpdateHandlers
} from "./slices/SettingsAndOverlaysSlice.ts"
import {
  voiceEventsSubscription,
  voiceUpdateHandlers
} from "./slices/VoiceSlice.ts"
import { meshUpdateHandlers } from "./slices/MeshSlice.ts"

export {
  AppMessage,
  AppModel,
  ExecutionMode,
  computeTeamSwitchReset,
  hydrateQueryInvalidations,
  INITIAL_QUERY_INVALIDATIONS,
  InvalidationDomain,
  invalidateAllCloudQueries,
  invalidateDesktopHostQueries,
  invalidateQueryDomains,
  invalidationToken,
  isBrowserHydrated,
  QueryInvalidations
}

const hydrateBrowserQueriesSubscription = Subscription.make(
  "openagents/AppHydrateBrowserQueries",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const isMobileNow = () => window.innerWidth < 768
        const isUltrawideNow = () => window.innerWidth >= 1600
        const isWideNow = () => window.innerWidth >= 1440
        Queue.offerUnsafe(
          queue,
          AppMessage.HydratedBrowser({
            isMobile: isMobileNow(),
            isUltrawide: isUltrawideNow(),
            isWide: isWideNow()
          })
        )
        const onResize = () => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: isUltrawideNow(),
              isWide: isWideNow()
            })
          )
        }
        window.addEventListener("resize", onResize)
        if (typeof window.matchMedia !== "function") {
          return () => {
            window.removeEventListener("resize", onResize)
          }
        }
        const mql = window.matchMedia("(max-width: 767px)")
        const onChange = (e: MediaQueryListEvent) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: e.matches,
              isUltrawide: isUltrawideNow()
            })
          )
        }
        mql.addEventListener("change", onChange)
        const ultrawideMql = window.matchMedia("(min-width: 1600px)")
        const onUltrawideChange = (e: MediaQueryListEvent) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: e.matches
            })
          )
        }
        ultrawideMql.addEventListener("change", onUltrawideChange)
        return () => {
          window.removeEventListener("resize", onResize)
          mql.removeEventListener("change", onChange)
          ultrawideMql.removeEventListener("change", onUltrawideChange)
        }
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const desktopBridgeEventsSubscription = Subscription.make(
  "openagents/DesktopBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isDesktopHost()) return undefined
        return subscribeDesktopEvents((ev) => {
          if (ev.topic === "window.fullscreenChanged" && typeof document !== "undefined") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            if (payload?.["fullscreen"] === true) {
              document.documentElement.setAttribute("data-desktop-fullscreen", "true")
            } else {
              document.documentElement.removeAttribute("data-desktop-fullscreen")
            }
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (
            ev.topic === "psionic.updated" ||
            ev.topic === "runs.listChanged" ||
            ev.topic === "workspace.folderChanged" ||
            ev.topic === "sessions.updated" ||
            ev.topic === "introspect.updated"
          ) {
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "account.changed") {
            Queue.offerUnsafe(queue, AppMessage.ChangedDesktopAccount())
            return
          }
          if (ev.topic === "usage.updated") {
            Queue.offerUnsafe(queue, AppMessage.RefreshedAuth())
            Queue.offerUnsafe(queue, AppMessage.RefreshedBalance())
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "menu.action") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            const action = typeof payload?.["action"] === "string" ? payload["action"] : ""
            if (action.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.ReceivedDesktopMenuAction({ action }))
            }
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

const mobileBridgeEventsSubscription = Subscription.make(
  "openagents/MobileBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isMobileHost()) return undefined
        return subscribeMobileEvents((ev) => {
          const payload =
            typeof ev.payload === "object" && ev.payload !== null
              ? (ev.payload as Record<string, unknown>)
              : null
          if (ev.topic === "mobile.openConversation") {
            const id = typeof payload?.["id"] === "string" ? payload["id"].trim() : ""
            if (id.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.SelectedConversation({ id }))
            }
            return
          }
          if (ev.topic === "mobile.newChat") {
            Queue.offerUnsafe(queue, AppMessage.StartedNewConversation({}))
            return
          }
          if (ev.topic === "mobile.prefillPrompt") {
            const text = typeof payload?.["text"] === "string" ? payload["text"] : ""
            if (text.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.EditedPrompt({ text }))
            }
            return
          }
          if (ev.topic === "mobile.accountChanged") {
            Queue.offerUnsafe(queue, AppMessage.RefreshedAuth())
            Queue.offerUnsafe(queue, AppMessage.RefreshedBalance())
            return
          }
          if (ev.topic === "mobile.openEnvironments") {
            Queue.offerUnsafe(queue, AppMessage.OpenedEnvironments())
            return
          }
          if (ev.topic === "mobile.openUsage") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "usage" }))
            return
          }
          if (ev.topic === "mobile.openNotifications") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "notifications" }))
            return
          }
          if (ev.topic === "mobile.openDeepLink") {
            const url = typeof payload?.["url"] === "string" ? payload["url"].trim() : ""
            if (url.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.OpenedDeepLink({ url }))
            }
            return
          }
          if (ev.topic === "mobile.openSettings") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "general" }))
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

const resolveWebFallbackAppVersion = (): string | null => {
  const env = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env
  const version =
    typeof env?.["VITE_OA_BUILD_VERSION"] === "string" &&
    env["VITE_OA_BUILD_VERSION"].trim().length > 0
      ? env["VITE_OA_BUILD_VERSION"].trim()
      : HOME_RELEASE_VERSION
  const commit =
    typeof env?.["VITE_OA_BUILD_COMMIT"] === "string" ? env["VITE_OA_BUILD_COMMIT"].trim() : ""
  const channel =
    typeof env?.["VITE_OA_BUILD_CHANNEL"] === "string" ? env["VITE_OA_BUILD_CHANNEL"].trim() : ""
  const isTestEnv = env?.["MODE"] === "test" || env?.["VITEST"] === true
  const isDevBuild =
    env?.["VITE_OA_IS_DEV_BUILD"] === "true" || (!isTestEnv && env?.["DEV"] === true)
  return formatAppVersionLabel({ version, channel, commit, isDevBuild })
}

const resolveProjectChatSessionId = (
  projects: ReadonlyArray<{
    readonly id: string
    readonly coordinatorConversationId?: string | null | undefined
  }>,
  conversations: ReadonlyArray<{
    readonly id: string
    readonly projectId?: string | null | undefined
    readonly archived?: boolean | undefined
  }>,
  projectId: string,
  preferredThreadId?: string | null | undefined
): { readonly sessionId: string; readonly minted: boolean } => {
  const cleanPreferred = preferredThreadId?.trim() ?? ""
  if (cleanPreferred.length > 0) {
    return { sessionId: cleanPreferred, minted: false }
  }
  const existingConv = conversations.find(
    (c) => !c.archived && (c.projectId?.trim() ?? "") === projectId && c.id.trim().length > 0
  )
  if (existingConv) {
    return { sessionId: existingConv.id, minted: false }
  }
  const proj = projects.find((p) => p.id === projectId)
  const coordId = proj?.coordinatorConversationId?.trim() ?? ""
  if (coordId.length > 0) {
    return { sessionId: coordId, minted: false }
  }
  return { sessionId: mintFreshSessionId(), minted: true }
}

const legacyRoutePrefillHint = (route: AppRoute): string | null =>
  isSettingsRoute(route) ? "/settings" : null

const legacyRouteAnnouncement = (route: AppRoute): string | null => {
  switch (route._tag) {
    case "Projects":
      return "Projects live in the sidebar and chat."
    case "Teams":
      return "Teams live in the account menu and chat."
    case "Environments":
      return "Environments can be managed directly in chat."
    case "Inbox":
      return "Approvals and asks now appear directly inside their chat threads."
    default:
      return null
  }
}

export const App = AppSpec.make({
  init: ($) => makeInitialAppModel($.props.route),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    hydrateBrowserQueriesSubscription,
    desktopBridgeEventsSubscription,
    mobileBridgeEventsSubscription,
    offlineOutboxSubscription,
    voiceEventsSubscription,
    HtmlSubscription.onDocument(
      "keydown",
      (ev) => matchAppDocumentKeydown(model, ev),
      { preventDefault: true }
    )
  ],
  update: {
    ...voiceUpdateHandlers,
    ...keybindingAndMruUpdateHandlers,
    ...sessionViewUpdateHandlers,
    ...settingsAndOverlaysUpdateHandlers,
    ...meshUpdateHandlers,

    ChangedRoute: ($, { route }) => {
      if (
        route._tag === "MeshTab" &&
        route.params.tab.trim().toLowerCase() === "wallet" &&
        !isDevWalletUiEnabled()
      ) {
        const creditsTarget = AppRoute.MeshTab({ params: { tab: "credits" } })
        return $.evolve({ route: creditsTarget }).run(
          Command.map(Router.replace(AppRoute, creditsTarget), () => Component.noop)
        )
      }
      if (isLegacyRetiredWorkspaceRoute(route)) {
        const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
        const acctKey = auth?.accountId ?? auth?.email ?? null
        const projects = AsyncResult.isSuccess($.queries.projects)
          ? $.queries.projects.value.projects
          : []
        const conversations =
          AsyncResult.isSuccess($.queries.mentionConversations) &&
          Array.isArray($.queries.mentionConversations.value?.conversations)
            ? $.queries.mentionConversations.value.conversations
            : []
        const projectId = route._tag === "ProjectWorkspace" ? route.params.id : null
        const routeTeamId = routeTeamIdOf(route)
        const teamChanged = routeTeamId !== undefined && routeTeamId !== $.model.activeTeamId
        let targetSessionId: string
        let minted: boolean
        if (projectId !== null) {
          const resolved = resolveProjectChatSessionId(
            projects,
            conversations,
            projectId,
            $.model.pendingDeepLinkThreadId
          )
          targetSessionId = resolved.sessionId
          minted = resolved.minted
        } else {
          minted = !($.model.sessionId && $.model.sessionId !== "demo")
          targetSessionId = minted ? mintFreshSessionId() : $.model.sessionId
        }
        const chatTarget = AppRoute.Conversation({ params: { id: targetSessionId } })
        const prefill = legacyRoutePrefillHint(route)
        const announcement = legacyRouteAnnouncement(route)
        const nextTeamId = teamChanged ? routeTeamId : $.model.activeTeamId
        const nextProjectId = teamChanged ? null : (projectId ?? $.model.activeProjectId)
        return $.evolve({
          route: chatTarget,
          sessionId: targetSessionId,
          ...(minted ? { unsavedDraftSessionId: targetSessionId } : {}),
          mruThreadIds: recordMruThread($.model.mruThreadIds, targetSessionId),
          activeTeamId: nextTeamId,
          ...(teamChanged ? { activeTeamVerified: true } : {}),
          activeProjectId: nextProjectId,
          ...(projectId !== null || teamChanged ? { activeEnvId: null } : {}),
          ...(teamChanged || projectId !== null
            ? {
                invalidations: invalidateQueryDomains($.model.invalidations, [
                  "projects",
                  "sidebar",
                  ...(teamChanged ? (["balance"] as const) : [])
                ])
              }
            : {}),
          ...(announcement !== null ? { announcerPolite: announcement } : {}),
          projectSettingsOpen: false,
          pendingDeepLinkThreadId: null,
          activeExternalSession: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(Router.replace(AppRoute, chatTarget), () => Component.noop),
          ...(projectId !== null || teamChanged
            ? [
                PersistWorkspaceContextCommand.make({
                  activeTeamId: nextTeamId,
                  activeProjectId: nextProjectId,
                  activeEnvId: null,
                  accountId: acctKey
                })
              ]
            : []),
          ...(prefill !== null ? [PrefillComposerCommand.make({ text: prefill })] : [])
        )
      }
      const nextSessionId = sessionIdFromRoute(route, $.model.sessionId)
      const nextMru =
        isChatRoute(route) && nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      return $.evolve({
        route,
        sessionId: nextSessionId,
        mruThreadIds: nextMru,
        projectSettingsOpen: false,
        pendingPrompt: nextSessionId === $.model.sessionId ? $.model.pendingPrompt : null,
        pendingSteers: nextSessionId === $.model.sessionId ? $.model.pendingSteers : [],
        dismissedWorkerError:
          nextSessionId === $.model.sessionId ? $.model.dismissedWorkerError : null,
        dismissedStreamError:
          nextSessionId === $.model.sessionId ? $.model.dismissedStreamError : null,
        composerHasError: nextSessionId === $.model.sessionId ? $.model.composerHasError : false,
        resolvedMcpElicitations:
          nextSessionId === $.model.sessionId ? $.model.resolvedMcpElicitations : {},
        submittingMcpElicitationKey:
          nextSessionId === $.model.sessionId ? $.model.submittingMcpElicitationKey : null,
        mcpElicitationErrors:
          nextSessionId === $.model.sessionId ? $.model.mcpElicitationErrors : {}
      })
    },
    HydratedBrowser: ($, { isMobile, isUltrawide, isWide }) => {
      const ultrawide = Boolean(isUltrawide)
      const nowMs = Date.now()
      if (isBrowserHydrated($.model.invalidations)) {
        return $.evolve({ isMobile, isUltrawide: ultrawide, isWide: Boolean(isWide), nowMs })
      }
      const savedCtx = readWorkspaceContextHint()
      const routeProjectId =
        $.model.route._tag === "ProjectWorkspace" ? $.model.route.params.id : null
      const routeTeamId = routeTeamIdOf($.model.route)
      const redirectedFromRetired = isLegacyRetiredWorkspaceRoute($.model.route)
      const redirectedFromDisabledWallet =
        $.model.route._tag === "MeshTab" &&
        $.model.route.params.tab.trim().toLowerCase() === "wallet" &&
        !isDevWalletUiEnabled()
      let nextSessionId = $.model.sessionId
      let mintedFresh = false
      if (
        ($.model.route._tag === "ChatIndex" ||
          $.model.route._tag === "Experimental" ||
          redirectedFromRetired) &&
        (!$.model.sessionId || $.model.sessionId === "demo")
      ) {
        nextSessionId = mintFreshSessionId()
        mintedFresh = true
      }
      const savedTheme = readStoredThemeMode()
      const hydratedMru =
        nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      const nextTeamId = routeTeamId ?? savedCtx.activeTeamId
      const nextProjectId =
        routeProjectId ?? (routeTeamId !== undefined ? null : savedCtx.activeProjectId)
      const prefill = redirectedFromRetired ? legacyRoutePrefillHint($.model.route) : null
      const announcement = redirectedFromRetired ? legacyRouteAnnouncement($.model.route) : null
      const evolved = $.evolve({
        ...(redirectedFromRetired
          ? { route: AppRoute.Conversation({ params: { id: nextSessionId } }) }
          : redirectedFromDisabledWallet
            ? { route: AppRoute.MeshTab({ params: { tab: "credits" } }) }
            : {}),
        ...(mintedFresh || routeProjectId !== null
          ? {
              sessionId: nextSessionId,
              ...(mintedFresh ? { unsavedDraftSessionId: nextSessionId } : {})
            }
          : {}),
        ...(savedTheme !== null ? { theme: savedTheme } : {}),
        ...(announcement !== null ? { announcerPolite: announcement } : {}),
        mruThreadIds: hydratedMru,
        invalidations: hydrateQueryInvalidations($.model.invalidations),
        nowMs,
        dispatchMode: readLocalDispatchMode(),
        stashEntries: [...readLocalPromptStash()],
        activityLogMode: readLocalActivityLogMode(),
        advancedProjectView: readLocalAdvancedProjectView(),
        announcerLevel: readLocalAnnouncerLevel(),
        keybindingOverrides: overridesRecordToArray(readLocalKeybindingOverrides()),
        activeTeamId: nextTeamId,
        activeTeamVerified: routeTeamId !== undefined || nextTeamId === null,
        activeProjectId: nextProjectId,
        activeEnvId:
          readSessionEnvHint(nextSessionId) ??
          (routeProjectId === null ? (savedCtx.activeEnvId ?? null) : null),
        isMobile,
        isUltrawide: ultrawide,
        isWide: Boolean(isWide),
        sidebarOpen: isMobile ? false : $.model.sidebarOpen,
        projectOverviewOpen: isMobile ? false : $.model.projectOverviewOpen,
        threadRightSidebarOpen: false
      })
      const withTheme =
        savedTheme !== null
          ? evolved.run(ApplyThemeCommand.make({ theme: savedTheme }))
          : evolved
      if (redirectedFromRetired) {
        return withTheme.run(
          Command.map(
            Router.replace(AppRoute, AppRoute.Conversation({ params: { id: nextSessionId } })),
            () => Component.noop
          ),
          ...(routeProjectId !== null || routeTeamId !== undefined
            ? [
                PersistWorkspaceContextCommand.make({
                  activeTeamId: nextTeamId,
                  activeProjectId: nextProjectId,
                  activeEnvId: null
                })
              ]
            : []),
          ...(prefill !== null ? [PrefillComposerCommand.make({ text: prefill })] : [])
        )
      }
      if (redirectedFromDisabledWallet) {
        return withTheme.run(
          Command.map(
            Router.replace(AppRoute, AppRoute.MeshTab({ params: { tab: "credits" } })),
            () => Component.noop
          )
        )
      }
      return mintedFresh
        ? withTheme.run(
            Command.map(
              Router.push(
                AppRoute,
                $.model.route._tag === "Experimental"
                  ? AppRoute.ExperimentalConversation({ params: { id: nextSessionId } })
                  : AppRoute.Conversation({ params: { id: nextSessionId } })
              ),
              () => Component.noop
            )
          )
        : withTheme
    },
    ChangedViewport: ($, { isMobile, isUltrawide, isWide }) =>
      $.evolve({
        isMobile,
        ...(isUltrawide !== undefined ? { isUltrawide } : {}),
        ...(isWide !== undefined ? { isWide } : {}),
        ...(isMobile && !$.model.isMobile
          ? { sidebarOpen: false, projectOverviewOpen: false, threadRightSidebarOpen: false }
          : {})
      }),
    SelectedModel: ($, { model, providerAccountId, harness }) => {
      const nextModel = model.trim().length > 0 ? model.trim() : "agent-q/agent-q"
      return $.evolve({
        model: nextModel,
        selectedRuntimeId: null,
        ...(providerAccountId !== undefined ? { providerAccountId } : {}),
        ...(harness !== undefined ? { harness } : {})
      })
    },
    SettledProviderSwitch: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
          })
        : $.model,
    LaunchedMultiModelSessions: ($, { sessions }) => {
      const first = sessions[0]
      if (!first) {
        return $.evolve({
          invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
        })
      }
      const nextRoute = AppRoute.Conversation({ params: { id: first.sessionId } })
      let nextMru = $.model.mruThreadIds
      for (let i = sessions.length - 1; i >= 0; i -= 1) {
        nextMru = recordMruThread(nextMru, sessions[i]!.sessionId)
      }
      return $.evolve({
        route: nextRoute,
        sessionId: first.sessionId,
        mruThreadIds: nextMru,
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
        pendingPrompt: null,
        pendingSteers: []
      }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
    },
    HandedOffSessionTarget: ($) =>
      $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }),
    SelectedEffort: ($, { effort }) => $.evolve({ effort }),
    SelectedMode: ($, { mode }) => {
      if (mode === "ask" || mode === "plan" || mode === "auto") {
        const fullAuto = mode === "auto"
        return $.evolve({
          executionMode: mode,
          gated: !fullAuto
        })
      }
      return $.model
    },
    ToggledGated: ($) => {
      const nextGated = !$.model.gated
      return $.evolve({
        gated: nextGated,
        executionMode: nextGated ? "ask" : "auto"
      })
    },
    ToggledSidebar: ($) =>
      $.evolve({
        sidebarOpen: !$.model.sidebarOpen,
        paletteOpen: false,
        paletteQuery: "",
        paletteActiveValue: null
      }),
    ClosedSidebar: ($) => $.evolve({ sidebarOpen: false }),
    OpenedChat: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        mruThreadIds: recordMruThread($.model.mruThreadIds, nextSessionId),
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    OpenedChatWithPrompt: ($, { prompt }) => {
      const nextSessionId = mintFreshSessionId()
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        unsavedDraftSessionId: nextSessionId,
        mruThreadIds: recordMruThread($.model.mruThreadIds, nextSessionId),
        paletteOpen: false,
        paletteQuery: "",
        paletteActiveValue: null,
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop),
        PrefillComposerCommand.make({ text: prompt }),
        FocusComposerCommand.make()
      )
    },
    OpenedEnvironments: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        invalidations: invalidateQueryDomains($.model.invalidations, ["environments"]),
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop),
        PrefillComposerCommand.make({ text: "List my environments" })
      )
    },
    OpenedTeams: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        invalidations: invalidateQueryDomains($.model.invalidations, ["teams"]),
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop),
        PrefillComposerCommand.make({ text: "Show my teams" })
      )
    },
    OpenedTeamDocs: ($, { teamId, docId }) => {
      const target = docId !== null ? AppRoute.TeamDoc({ params: { teamId, docId } }) : AppRoute.TeamDocs({ params: { teamId } })
      return $.evolve({
        route: target, activeTeamId: teamId, activeTeamVerified: true, teamDocTitle: "", teamDocSync: "idle", teamDocShareOpen: false,
        activeExternalSession: null, ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    ChangedTeamDocHeader: ($, { title, sync }) =>
      title === $.model.teamDocTitle && sync === $.model.teamDocSync ? $.model : $.evolve({ teamDocTitle: title, teamDocSync: sync }),
    SetTeamDocShare: ($, { open }) => $.evolve({ teamDocShareOpen: open }),
    RequestedCopyTeamDocLink: ($, { teamId, docId }) => $.run(CopyTeamDocLinkCmd.make({ teamId, docId })),
    RequestedArchiveTeamDoc: ($, { teamId, docId }) => {
      const target = AppRoute.TeamDocs({ params: { teamId } })
      return $.evolve({ route: target, teamDocTitle: "", teamDocSync: "idle", teamDocShareOpen: false }).run(
        Command.map(UpdateTeamDocCommand.make({ teamId, docId, archived: true }), () => Component.noop),
        Command.map(Router.push(AppRoute, target), () => Component.noop)
      )
    },
    OpenedProjects: ($) => {
      const target = AppRoute.Projects()
      return $.evolve({
        route: target,
        projectSettingsOpen: false,
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects"]),
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    OpenedInbox: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        projectSettingsOpen: false,
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    RequestedPickFolder: ($) =>
      $.run(
        Command.map(PickLocalFolderCommand.make({}), (result) =>
          AppMessage.SettledPickFolder({ result })
        )
      ),
    SettledPickFolder: ($, { result }) =>
      result._tag === "Picked"
        ? $.evolve({
            invalidations: invalidateQueryDomains($.model.invalidations, [
              "desktop",
              "environments",
              "sidebar"
            ])
          })
        : $.model,
    RequestedDesktopSignIn: ($) =>
      $.evolve({
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Login()), () => Component.noop)),
    SettledDesktopLogin: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        invalidations: invalidateAllCloudQueries($.model.invalidations)
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    SettledDesktopAction: ($) =>
      $.evolve({
        invalidations: invalidateAllCloudQueries($.model.invalidations)
      }),
    ChangedDesktopAccount: ($) =>
      $.run(
        Command.map(ResetCloudSyncCommand.make({}), () => AppMessage.CompletedResetCloudSync())
      ),
    RetriedCloudSync: ($) =>
      $.run(
        Command.map(ResetCloudSyncCommand.make({}), () => AppMessage.CompletedResetCloudSync())
      ),
    CompletedResetCloudSync: ($) =>
      $.evolve({
        invalidations: invalidateAllCloudQueries($.model.invalidations)
      }),
    RefreshedDesktopHost: ($) =>
      $.evolve({
        invalidations: invalidateDesktopHostQueries($.model.invalidations)
      }),
    ReceivedDesktopMenuAction: ($, { action }) => {
      switch (action) {
        case "new-chat":
          return $.run(
            Command.map(
              CreateConversationCommand.make({
                ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
                ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
              }),
              (result) => AppMessage.SettledNewConversation({ result })
            )
          )
        case "toggle-sidebar":
          return $.evolve({ sidebarOpen: !$.model.sidebarOpen })
        case "toggle-palette":
          return $.evolve({
            paletteOpen: !$.model.paletteOpen,
            paletteQuery: "",
            paletteActiveValue: null
          })
        case "open-login":
          return $.run(
            Command.map(Router.push(AppRoute, AppRoute.Login()), () => Component.noop)
          )
        case "open-settings":
          return $.evolve({
            invalidations: invalidateQueryDomains($.model.invalidations, ["balance"])
          }).run(Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop))
        case "pick-folder":
          return $.run(
            Command.map(PickLocalFolderCommand.make({}), (result) =>
              AppMessage.SettledPickFolder({ result })
            )
          )
        case "back-to-chat": {
          const minted = !$.model.sessionId || $.model.sessionId === "demo"
          const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
          const target = AppRoute.Conversation({ params: { id: nextSessionId } })
          return $.evolve({
            sessionId: nextSessionId,
            ...(minted ? { unsavedDraftSessionId: nextSessionId } : {})
          }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
        }
        default:
          return $.model
      }
    },
    OpenedProjectWorkspace: ($, { projectId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const target = AppRoute.ProjectWorkspace({ params: { id: projectId } })
      return $.evolve({
        route: target,
        activeProjectId: projectId,
        activeEnvId: null,
        projectSettingsOpen: false,
        pendingDeepLinkThreadId: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects", "sidebar"])
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: projectId,
          activeEnvId: null,
          accountId: acctKey
        }),
        Command.map(Router.push(AppRoute, target), () => Component.noop)
      )
    },
    OpenedDeepLink: ($, { url }) => {
      const parsed = parseOpenAgentsDeepLink(url)
      if (parsed.kind === "conversation") {
        return $.evolve({
          sessionId: parsed.conversationId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, parsed.conversationId),
          activeExternalSession: null,
          pendingDeepLinkThreadId: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.Conversation({ params: { id: parsed.conversationId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "project_thread") {
        const target = AppRoute.Conversation({ params: { id: parsed.conversationId } })
        return $.evolve({
          route: target,
          sessionId: parsed.conversationId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, parsed.conversationId),
          activeProjectId: parsed.projectId,
          projectSettingsOpen: false,
          pendingDeepLinkThreadId: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
      }
      if (parsed.kind === "project") {
        const projects = AsyncResult.isSuccess($.queries.projects)
          ? $.queries.projects.value.projects
          : []
        const conversations =
          AsyncResult.isSuccess($.queries.mentionConversations) &&
          Array.isArray($.queries.mentionConversations.value?.conversations)
            ? $.queries.mentionConversations.value.conversations
            : []
        const { sessionId: targetSessionId, minted } = resolveProjectChatSessionId(
          projects,
          conversations,
          parsed.projectId
        )
        const target = AppRoute.Conversation({ params: { id: targetSessionId } })
        return $.evolve({
          route: target,
          sessionId: targetSessionId,
          ...(minted ? { unsavedDraftSessionId: targetSessionId } : {}),
          mruThreadIds: recordMruThread($.model.mruThreadIds, targetSessionId),
          activeProjectId: parsed.projectId,
          pendingDeepLinkThreadId: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
      }
      if (parsed.kind === "settings") {
        const minted = !($.model.sessionId && $.model.sessionId !== "demo")
        const targetSessionId = minted ? mintFreshSessionId() : $.model.sessionId
        return $.evolve({
          sessionId: targetSessionId,
          ...(minted ? { unsavedDraftSessionId: targetSessionId } : {}),
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: targetSessionId } })),
            () => Component.noop
          ),
          PrefillComposerCommand.make({ text: "/settings" })
        )
      }
      if (parsed.kind === "environments" || parsed.kind === "machine" || parsed.kind === "pair") {
        const minted = !($.model.sessionId && $.model.sessionId !== "demo")
        const targetSessionId = minted ? mintFreshSessionId() : $.model.sessionId
        return $.evolve({
          sessionId: targetSessionId,
          ...(minted ? { unsavedDraftSessionId: targetSessionId } : {}),
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: targetSessionId } })),
            () => Component.noop
          ),
          PrefillComposerCommand.make({ text: "List my environments" })
        )
      }
      return $.model
    },
    ToggledProjectOverview: ($) =>
      $.evolve({ projectOverviewOpen: !$.model.projectOverviewOpen }),
    OpenedProjectOverview: ($) => $.evolve({ projectOverviewOpen: true }),
    ClosedProjectOverview: ($) => $.evolve({ projectOverviewOpen: false }),
    OpenedProjectSettings: ($) => $.evolve({ projectSettingsOpen: true }),
    ClosedProjectSettings: ($) => $.evolve({ projectSettingsOpen: false }),
    RequestedSignOut: ($) =>
      $.evolve({
        activeTeamId: null,
        activeTeamVerified: true,
        activeProjectId: null,
        activeEnvId: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: null,
          activeProjectId: null,
          activeEnvId: null,
          clear: true
        }),
        Command.map(LogoutCommand.make({}), (result) => AppMessage.SettledSignOut({ result }))
      ),
    SettledSignOut: ($, { result }) => {
      const platform = AsyncResult.isSuccess($.queries.platform)
        ? $.queries.platform.value
        : PlatformCapabilities.detect()
      if (platform.surface !== "web") {
        return $.evolve({
          invalidations: invalidateAllCloudQueries($.model.invalidations)
        })
      }
      return $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["auth"])
      }).run(
        Command.map(
          NavigateLocationCommand.make({
            href: result._tag === "Ok" ? "/" : "/api/auth/logout"
          }),
          () => Component.noop
        )
      )
    },
    SelectedEnvironment: ($, { id }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({ activeEnvId: id }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: $.model.activeProjectId,
          activeEnvId: id,
          sessionId: $.model.sessionId,
          accountId: acctKey
        })
      )
    },
    RefreshedEnvironments: ($, { selectId }) => {
      const hasSelect = Boolean(selectId && selectId.length > 0)
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const evolved = $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["environments"]),
        ...(hasSelect ? { activeEnvId: selectId! } : {})
      })
      return hasSelect
        ? evolved.run(
            PersistWorkspaceContextCommand.make({
              activeTeamId: $.model.activeTeamId,
              activeProjectId: $.model.activeProjectId,
              activeEnvId: selectId!,
              sessionId: $.model.sessionId,
              accountId: acctKey
            })
          )
        : evolved
    },
    SelectedDashboardNav: ($, { nav }) =>
      $.run(
        Command.map(
          Router.push(AppRoute, nav === "home" ? AppRoute.Home() : AppRoute.Projects()),
          () => Component.noop
        )
      ),
    SelectedTeam: ($, { teamId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
      const { patch, nextRoute } = computeTeamSwitchReset($.model, teamId, resolveDesiredTeamId($.model, snap))
      const evolved = $.evolve({
        activeTeamId: teamId, activeTeamVerified: true, activeProjectId: null, activeEnvId: null, ...patch,
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects", "sidebar", "balance", "environments"])
      })
      const persistCmd = PersistWorkspaceContextCommand.make({
        activeTeamId: teamId, activeProjectId: null, activeEnvId: null, accountId: auth?.accountId ?? auth?.email ?? null
      })
      return nextRoute !== null
        ? evolved.run(persistCmd, Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
        : evolved.run(persistCmd)
    },
    RefreshedTeams: ($, { selectTeamId }) => {
      if (selectTeamId === undefined) return $.evolve({ invalidations: invalidateQueryDomains($.model.invalidations, ["teams"]) })
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
      const { patch, nextRoute } = computeTeamSwitchReset($.model, selectTeamId, resolveDesiredTeamId($.model, snap))
      const evolved = $.evolve({
        activeTeamId: selectTeamId,
        activeTeamVerified: true,
        activeProjectId: null,
        activeEnvId: null,
        ...patch,
        invalidations: invalidateQueryDomains($.model.invalidations, ["teams", "projects", "sidebar", "balance"])
      })
      const persistCmd = PersistWorkspaceContextCommand.make({
        activeTeamId: selectTeamId,
        activeProjectId: null,
        activeEnvId: null,
        accountId: auth?.accountId ?? auth?.email ?? null
      })
      return nextRoute !== null
        ? evolved.run(persistCmd, Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
        : evolved.run(persistCmd)
    },
    ReconciledActiveTeam: ($, { validTeamIds }) => {
      const current = $.model.activeTeamId
      if (current === null || validTeamIds.includes(current)) {
        return $.model.activeTeamVerified === true
          ? $.model
          : $.evolve({ activeTeamVerified: true })
      }
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      return $.evolve({
        activeTeamId: null,
        activeTeamVerified: true,
        activeProjectId: null,
        invalidations: invalidateQueryDomains($.model.invalidations, [
          "projects",
          "sidebar",
          "balance",
          "environments"
        ])
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: null,
          activeProjectId: null,
          activeEnvId: $.model.activeEnvId,
          accountId: auth?.accountId ?? auth?.email ?? null
        })
      )
    },
    SelectedProject: ($, { projectId, defaultEnvironmentId, defaultModel }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const projects = AsyncResult.isSuccess($.queries.projects)
        ? $.queries.projects.value.projects
        : []
      const conversations =
        AsyncResult.isSuccess($.queries.mentionConversations) &&
        Array.isArray($.queries.mentionConversations.value?.conversations)
          ? $.queries.mentionConversations.value.conversations
          : []
      let nextSessionId = $.model.sessionId
      let minted = false
      if (projectId !== null) {
        const resolved = resolveProjectChatSessionId(projects, conversations, projectId)
        nextSessionId = resolved.sessionId
        minted = resolved.minted
      } else if (!isChatRoute($.model.route) && (!$.model.sessionId || $.model.sessionId === "demo")) {
        nextSessionId = mintFreshSessionId()
        minted = true
      }
      const nextRoute =
        projectId !== null || !isChatRoute($.model.route)
          ? AppRoute.Conversation({ params: { id: nextSessionId } })
          : null
      return $.evolve({
        ...(nextRoute !== null ? { route: nextRoute, sessionId: nextSessionId } : {}),
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        activeProjectId: projectId,
        activeEnvId: defaultEnvironmentId ?? null,
        ...(defaultModel ? { model: defaultModel } : {}),
        projectSettingsOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: projectId,
          activeEnvId: defaultEnvironmentId ?? null,
          accountId: acctKey
        }),
        ...(nextRoute !== null
          ? [Command.map(Router.push(AppRoute, nextRoute), () => Component.noop)]
          : [])
      )
    },
    RefreshedProjects: ($, { selectProjectId }) => {
      if (selectProjectId !== undefined) {
        const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
        const acctKey = auth?.accountId ?? auth?.email ?? null
        return $.evolve({
          activeProjectId: selectProjectId,
          activeEnvId: null,
          invalidations: invalidateQueryDomains($.model.invalidations, ["projects", "sidebar"])
        }).run(
          PersistWorkspaceContextCommand.make({
            activeTeamId: $.model.activeTeamId,
            activeProjectId: selectProjectId,
            activeEnvId: null,
            accountId: acctKey
          })
        )
      }
      return $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects"])
      })
    },
    ToggledInboxShelf: ($, { shelf }) => {
      const prev = $.model.collapsedInboxShelves ?? []
      const next = prev.includes(shelf) ? prev.filter((s) => s !== shelf) : [...prev, shelf]
      return $.evolve({ collapsedInboxShelves: next })
    },
    ToggledInboxPin: ($, { id, pinned }) =>
      $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }).run(
        UpdateConversationMetaCommand({ id, pinned: !pinned }),
        () => AppMessage.RefreshedProjects({})
      ),
    ToggledInboxSnooze: ($, { id, snoozed }) =>
      $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }).run(
        UpdateConversationMetaCommand({
          id,
          snoozedUntilMs: snoozed ? null : Date.now() + 2 * 60 * 60 * 1000
        }),
        () => AppMessage.RefreshedProjects({})
      ),
    ToggledInboxSettle: ($, { id, settled }) =>
      $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }).run(
        UpdateConversationMetaCommand({
          id,
          settledAtMs: settled ? null : Date.now()
        }),
        () => AppMessage.RefreshedProjects({})
      ),
    SelectedConversation: ($, { id, archived }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({
        sessionId: id,
        unsavedDraftSessionId: null,
        mruThreadIds: recordMruThread($.model.mruThreadIds, id),
        activeConversationArchived: Boolean(archived),
        activeEnvId: readSessionEnvHint(id, acctKey),
        activeExternalSession: null,
        findOpen: false,
        findQuery: "",
        findActiveIndex: 0,
        scrollToMessageIndex: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        pendingPrompt: null,
        pendingSteers: [],
        dismissedWorkerError: null,
        dismissedStreamError: null,
        composerHasError: false,
        resolvedMcpElicitations: {},
        submittingMcpElicitationKey: null,
        mcpElicitationErrors: {},
        invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
      }).run(
        Command.map(
          Router.push(
            AppRoute,
            isExperimentalRoute($.model.route)
              ? AppRoute.ExperimentalConversation({ params: { id } })
              : AppRoute.Conversation({ params: { id } })
          ),
          () => Component.noop
        ),
        ...($.model.isMobile || archived ? [] : [FocusComposerCommand.make()])
      )
    },
    SettledNewConversation: ($, { result }) => {
      if (result._tag === "Created") {
        return $.evolve({
          sessionId: result.id,
          unsavedDraftSessionId: null,
          mruThreadIds: recordMruThread($.model.mruThreadIds, result.id),
          activeExternalSession: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {}),
          pendingPrompt: null,
          pendingSteers: [],
          dismissedWorkerError: null,
          dismissedStreamError: null,
          composerHasError: false,
          resolvedMcpElicitations: {},
          submittingMcpElicitationKey: null,
          mcpElicitationErrors: {},
          invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"])
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              isExperimentalRoute($.model.route)
                ? AppRoute.ExperimentalConversation({ params: { id: result.id } })
                : AppRoute.Conversation({ params: { id: result.id } })
            ),
            () => Component.noop
          ),
          FocusComposerCommand.make()
        )
      }
      return $.model
    }
  },
  view: (h, model) => {
    const desktopHostResult = h.queries.desktopHost
    const desktopHost = AsyncResult.isSuccess(desktopHostResult) ? desktopHostResult.value : null
    const basePlatform = AsyncResult.isSuccess(h.queries.platform)
      ? h.queries.platform.value
      : PlatformCapabilities.detect()
    const platform = mergeDesktopHostCapabilities(basePlatform, desktopHost)
    const isDesktop = platform.surface === "desktop"
    const isMobileNative = platform.surface === "mobile"
    const inChat =
      isChatWorkspaceRoute(model.route) ||
      ((isDesktop || isMobileNative) && model.route._tag === "Home")

    const authResult = h.queries.auth
    const authStatus = AsyncResult.isSuccess(authResult) ? authResult.value : null

    const rawVerifiedTeamId = verifiedTeamIdForQueries(model)
    const preTeamsResult = h.queries.teams
    const verifiedTeamId =
      rawVerifiedTeamId !== null &&
      AsyncResult.isSuccess(preTeamsResult) &&
      preTeamsResult.value.confirmed !== false &&
      !preTeamsResult.value.teams.some((t) => t.id === rawVerifiedTeamId)
        ? null
        : rawVerifiedTeamId
    const earlyRouteView = renderEarlyPublicOrAuthRoute(h, model, {
      isDesktop,
      isMobileNative,
      inChat,
      platform,
      authStatus,
      effectiveActiveTeamId: verifiedTeamId
    })
    if (earlyRouteView !== null) {
      return earlyRouteView
    }

    const queryResult = h.queries.session
    const snapshot = AsyncResult.isSuccess(queryResult) ? queryResult.value : null
    const streamError = AsyncResult.isFailure(queryResult) ? String(queryResult.cause) : null

    const envResult = h.queries.environments
    const allEnvironments: ReadonlyArray<SandboxEnvironment> = ensureBuiltInEnvironments(
      AsyncResult.isSuccess(envResult) && envResult.value.environments.length > 0
        ? envResult.value.environments
        : FALLBACK_ENVIRONMENTS,
      0
    )
    const teamsResult = h.queries.teams
    const teams = AsyncResult.isSuccess(teamsResult) ? teamsResult.value.teams : []
    const teamContextResolved = isTeamContextResolved(model, teamsResult, queryResult)
    const desiredTeamId = resolveDesiredTeamId(model, snapshot)
    const activeTeam =
      desiredTeamId !== null
        ? (teams.find((t) => t.id === desiredTeamId) ?? null)
        : null
    const effectiveTeamId =
      activeTeam !== null
        ? activeTeam.id
        : AsyncResult.isSuccess(teamsResult)
          ? null
          : verifiedTeamId

    const projectsResult = h.queries.projects
    const projects = AsyncResult.isSuccess(projectsResult) ? projectsResult.value.projects : []
    const authChecked = authStatus?.checked === true
    const authSignedIn = authStatus?.signedIn === true
    const activeProject =
      model.activeProjectId !== null
        ? (projects.find((p) => p.id === model.activeProjectId) ?? null)
        : null
    const sessionProject = snapshot?.projectId
      ? (projects.find((p) => p.id === snapshot.projectId) ?? null)
      : null
    const sessionHasMessages =
      (snapshot?.messages.length ?? 0) > 0 ||
      (model.pendingPrompt !== null && model.pendingPrompt.sessionId === model.sessionId)
    const effectiveProject =
      activeProject ?? (sessionHasMessages && sessionProject !== null ? sessionProject : null)

    const authAcctKey = authStatus?.accountId ?? authStatus?.email ?? null
    const sessionEnvHint = readSessionEnvHint(model.sessionId, authAcctKey)
    const persistedWorkspaceEnvId =
      effectiveProject === null && effectiveTeamId === null
        ? (readWorkspaceContextHint(authAcctKey).activeEnvId ?? null)
        : null
    const preferredEnvId =
      model.activeEnvId ??
      (snapshot?.environmentId && snapshot.environmentId.trim().length > 0
        ? snapshot.environmentId.trim()
        : null) ??
      sessionEnvHint ??
      persistedWorkspaceEnvId ??
      null

    const activeEnv = resolveActiveEnvironment({
      environments: allEnvironments,
      activeEnvId: preferredEnvId,
      activeTeam,
      activeProject: effectiveProject,
      teams,
      projects
    })
    const envListSettled =
      isBrowserHydrated(model.invalidations) &&
      AsyncResult.isSuccess(envResult) &&
      !AsyncResult.isWaiting(envResult) &&
      (authStatus?.checked ?? false)
    const missingPreferredEnvWarning =
      !isDesktop &&
      envListSettled &&
      preferredEnvId !== null &&
      !isBuiltInEnvironmentId(preferredEnvId) &&
      activeEnv.id !== preferredEnvId
    const effectiveEnvRepos =
      effectiveProject && effectiveProject.repos.length > 0
        ? [...effectiveProject.repos]
        : [...activeEnv.repos]
    const effectiveEnvName =
      isDesktop && desktopHost
        ? desktopHost.folderLabel
        : effectiveProject &&
            !effectiveProject.defaultEnvironmentId &&
            effectiveProject.repos.length > 0 &&
            activeEnv.builtIn
          ? effectiveProject.name
          : activeEnv.name

    const balanceResult = h.queries.balance
    const accountBalance = AsyncResult.isSuccess(balanceResult) ? balanceResult.value.balance : null
    const usageResult = h.queries.usage
    const usageSummary = AsyncResult.isSuccess(usageResult) ? usageResult.value : null
    const introspectResult = h.queries.introspect
    const introspectData = AsyncResult.isSuccess(introspectResult) ? introspectResult.value : null
    const providerAccountsResult = h.queries.providerAccounts
    const providerAccounts =
      AsyncResult.isSuccess(providerAccountsResult) &&
      Array.isArray(providerAccountsResult.value?.accounts)
        ? providerAccountsResult.value.accounts
        : []
    const runtimesResult = h.queries.runtimes
    const connectedRuntimes =
      AsyncResult.isSuccess(runtimesResult) && Array.isArray(runtimesResult.value?.runtimes)
        ? runtimesResult.value.runtimes
        : []
    const composerRuntimes = connectedRuntimes.map(agentRuntimeToComposerOption)
    const activeRuntimeId = model.selectedRuntimeId ?? snapshot?.runtimeId ?? null
    const activeRuntimeRecord =
      activeRuntimeId !== null
        ? connectedRuntimes.find((r) => r.runtimeId === activeRuntimeId)
        : undefined
    const desktopHostsResult = h.queries.desktopHosts
    const desktopHosts =
      AsyncResult.isSuccess(desktopHostsResult) && Array.isArray(desktopHostsResult.value?.hosts)
        ? desktopHostsResult.value.hosts.map((dh) => ({
            id: dh.id,
            label: dh.label || dh.hostname || dh.id.slice(0, 12),
            platform: dh.platform,
            online: dh.online
          }))
        : []
    const activeProviderAccount =
      model.providerAccountId && model.providerAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
        ? providerAccounts.find((a) => a.providerAccountId === model.providerAccountId)
        : undefined
    const activeProviderLabel =
      snapshot?.providerLabel ??
      (activeProviderAccount ? providerDisplayName(activeProviderAccount.provider) : undefined)
    const resolvedCredits = resolveEffectiveCredits({
      accountBalance,
      usageSummary,
      nowMs: model.nowMs
    })
    const effectiveCreditsMicros = resolvedCredits.creditsMicros
    const usingManagedCloudCredits =
      !isDesktop &&
      activeRuntimeRecord === undefined &&
      (activeProviderAccount === undefined ||
        activeProviderAccount.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID)
    const creditsBalanceLoaded =
      isBrowserHydrated(model.invalidations) &&
      authChecked &&
      AsyncResult.isSuccess(balanceResult) &&
      AsyncResult.isSuccess(usageResult) &&
      !AsyncResult.isWaiting(usageResult) &&
      (accountBalance === null || !resolvedCredits.balanceExpired || usageSummary !== null)
    const paidMsat = accountBalance?.paidMsat ?? 0
    const showZeroCreditsBanner =
      authSignedIn &&
      usingManagedCloudCredits &&
      creditsBalanceLoaded &&
      effectiveCreditsMicros <= 0 &&
      paidMsat <= 0
    const creditsBadge =
      effectiveCreditsMicros > 0 ? formatUsdCredits(effectiveCreditsMicros) : null

    const baseMessages = snapshot?.messages ?? []
    const showOptimistic =
      model.pendingPrompt !== null &&
      model.pendingPrompt.sessionId === model.sessionId &&
      baseMessages.length <= model.pendingPrompt.minCount

    const optimisticBase: Array<ChatMessage> = showOptimistic
      ? [
          ...baseMessages,
          {
            id: `optimistic-user-${model.pendingPrompt!.minCount}`,
            role: "user",
            turn: (snapshot?.activeTurn ?? 0) + 1,
            thinking: "",
            text: model.pendingPrompt!.text,
            ...(model.pendingPrompt!.attachments !== undefined &&
            model.pendingPrompt!.attachments.length > 0
              ? { attachments: [...model.pendingPrompt!.attachments] }
              : {}),
            ...(model.pendingPrompt!.fileAttachments !== undefined &&
            model.pendingPrompt!.fileAttachments.length > 0
              ? { fileAttachments: [...model.pendingPrompt!.fileAttachments] }
              : {}),
            ...(model.pendingPrompt!.contextChips !== undefined &&
            model.pendingPrompt!.contextChips.length > 0
              ? { contextChips: [...model.pendingPrompt!.contextChips] }
              : {}),
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: `optimistic-asst-${model.pendingPrompt!.minCount}`,
            role: "assistant",
            turn: (snapshot?.activeTurn ?? 0) + 1,
            thinking: "",
            text: "",
            tools: [],
            ending: null,
            streaming: true
          }
        ]
      : [...baseMessages]

    const isActivelyRunning =
      showOptimistic || snapshot?.status === "running" || snapshot?.status === "waiting_approval"
    if (
      !showOptimistic &&
      isActivelyRunning &&
      optimisticBase.length > 0 &&
      optimisticBase[optimisticBase.length - 1]!.role === "user"
    ) {
      const lastUser = optimisticBase[optimisticBase.length - 1]!
      optimisticBase.push({
        id: `pending-asst-${lastUser.id}`,
        role: "assistant",
        turn: snapshot?.activeTurn || lastUser.turn,
        thinking: "",
        text: "",
        tools: [],
        ending: null,
        streaming: true
      })
    }
    const activePhase = showOptimistic ? "Starting" : (snapshot?.phase ?? undefined)
    const activePhaseDetail = showOptimistic ? undefined : (snapshot?.phaseDetail ?? undefined)
    const visiblePendingSteers = isActivelyRunning
      ? model.pendingSteers.filter((st) => {
          if (st.sessionId !== model.sessionId) return false
          const alreadyRendered = baseMessages
            .slice(Math.max(0, st.minCount - 1))
            .some((m) => m.role === "user" && m.text === st.text)
          return !alreadyRendered
        })
      : []

    const displayMessages: ReadonlyArray<ChatMessage> =
      visiblePendingSteers.length > 0
        ? [
            ...optimisticBase,
            ...visiblePendingSteers.map(
              (st, idx): ChatMessage => ({
                id: `optimistic-steer-${st.minCount}-${idx}`,
                role: "user",
                turn: snapshot?.activeTurn ?? 1,
                thinking: "",
                text: st.text,
                tools: [],
                ending: null,
                streaming: false
              })
            )
          ]
        : optimisticBase

    const status = showOptimistic ? "running" : (snapshot?.status ?? "starting")
    const running = status === "running" || status === "waiting_approval"
    const activeSessionRunning = showOptimistic
      ? true
      : snapshot !== null && snapshot.sessionId === model.sessionId
        ? running
        : null
    const stats = snapshot?.stats ?? null
    const sessionContextPct = estimateSessionContextPct(displayMessages, model.model)
    const mentionTreeRes = h.queries.mentionWorkspaceTree
    const mentionTreeEntries =
      AsyncResult.isSuccess(mentionTreeRes) && Array.isArray(mentionTreeRes.value?.entries)
        ? mentionTreeRes.value.entries
        : []
    const mentionFiles: ReadonlyArray<ComposerMentionFile> = mentionTreeEntries
      .filter((e) => e.kind === "file")
      .map((e) => ({
        path: e.path,
        name: e.name,
        kind: "file" as const,
        ...(e.size !== undefined ? { size: e.size } : {})
      }))
    const mentionProjRes = h.queries.mentionProjectWorkspace
    const mentionPrs: ReadonlyArray<ComposerMentionPr> =
      AsyncResult.isSuccess(mentionProjRes) &&
      mentionProjRes.value?.workspace !== null &&
      Array.isArray(mentionProjRes.value?.workspace?.pullRequests)
        ? mentionProjRes.value.workspace.pullRequests.map((pr) => ({
            id: pr.id,
            prNumber: pr.prNumber,
            title: pr.title,
            repoSlug: pr.repoSlug,
            ...(pr.branchName ? { branchName: pr.branchName } : {}),
            status: pr.status,
            ...(pr.url ? { url: pr.url } : {})
          }))
        : []
    const mentionConvsRes = h.queries.mentionConversations
    const mentionThreadItems: Array<ComposerMentionThread> = []
    if (
      AsyncResult.isSuccess(mentionConvsRes) &&
      Array.isArray(mentionConvsRes.value?.conversations)
    ) {
      for (const conv of mentionConvsRes.value.conversations.slice(0, 24)) {
        if (conv.id === model.sessionId) continue
        mentionThreadItems.push({
          id: conv.id,
          title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
          kind: "thread",
          detail: conv.workspace || "Conversation"
        })
      }
    }
    if (introspectData) {
      for (const ext of introspectData.sessions.slice(0, 16)) {
        mentionThreadItems.push({
          id: ext.id,
          title: ext.title || ext.id,
          kind: "session",
          detail: ext.harness || ext.cwd || "External session"
        })
      }
    }
    const promptHistory = buildPromptHistoryEntries(displayMessages)

    if (!inChat) {
      return renderUiShowcaseOrNotFoundView(h, model, authStatus)
    }

    const onChatScreen = true
    const isUnsavedDraft =
      model.unsavedDraftSessionId !== null && model.unsavedDraftSessionId === model.sessionId
    const isLoadingConversation =
      AsyncResult.isInitial(queryResult) && !showOptimistic && !isUnsavedDraft
    const isEmptyChat = !isLoadingConversation && displayMessages.length === 0
    const headerProject =
      !isEmptyChat && sessionProject !== null ? sessionProject : (activeProject ?? sessionProject)
    const rawSessionTitle = (snapshot?.title ?? "").trim()
    const firstUserMessageTitle = (() => {
      if (isEmptyChat) return ""
      const firstUser = displayMessages.find((m) => m.role === "user" && m.text.trim().length > 0)
      if (!firstUser) return ""
      const singleLine = firstUser.text.replace(/\s+/g, " ").trim()
      return singleLine.length > 48 ? `${singleLine.slice(0, 47).trimEnd()}…` : singleLine
    })()
    const sessionTitle =
      rawSessionTitle.length > 0 && rawSessionTitle.toLowerCase() !== "new chat"
        ? rawSessionTitle
        : firstUserMessageTitle.length > 0
          ? firstUserMessageTitle
          : !isEmptyChat
            ? "New Session"
            : ""
    const modelShortLabel = model.model.includes("/")
      ? model.model.slice(model.model.indexOf("/") + 1)
      : model.model || "agent-q"
    const fullChatCopyText =
      displayMessages.length > 0
        ? displayMessages
            .map((m) => `${m.role === "user" ? "User" : "OpenAgents"}:\n${m.text}`)
            .join("\n\n")
        : ""

    const chatCtx = {
      snapshot,
      streamError,
      baseMessages,
      displayMessages,
      running,
      isLoadingConversation,
      isEmptyChat,
      activePhase,
      activePhaseDetail,
      stats,
      modelShortLabel,
      activeProviderLabel,
      activeEnv,
      effectiveEnvRepos,
      effectiveEnvName,
      missingPreferredEnvWarning,
      effectiveProject,
      headerProject,
      effectiveTeamId,
      isDesktop,
      desktopHost,
      desktopHosts,
      platform,
      providerAccounts,
      composerRuntimes,
      activeRuntimeId,
      activeRuntimeRecord,
      mentionFiles,
      mentionPrs,
      mentionThreadItems,
      promptHistory,
      showZeroCreditsBanner,
      sessionTitle,
      sessionContextPct,
      signedIn: authSignedIn,
      accountId: authStatus?.accountId ?? null
    }

    if (isExperimentalRoute(model.route)) {
      const realComposerModels = buildComposerModelOptions(providerAccounts, composerRuntimes)
      const modelOptions = realComposerModels.map((m) => ({
        value: `${m.id}::${m.providerAccountId ?? ""}::${m.runtimeId ?? ""}`,
        modelId: m.id,
        label: m.label,
        provider: m.provider,
        ...(m.badge !== undefined ? { badge: m.badge } : {}),
        ...(m.disabled !== undefined ? { disabled: m.disabled } : {}),
        ...(m.providerAccountId !== undefined ? { providerAccountId: m.providerAccountId } : {}),
        ...(m.harness !== undefined ? { harness: m.harness } : {}),
        ...(m.runtimeId !== undefined ? { runtimeId: m.runtimeId } : {}),
        ...(m.runtimeKind !== undefined ? { runtimeKind: m.runtimeKind } : {}),
        ...(m.runtimeLabel !== undefined ? { runtimeLabel: m.runtimeLabel } : {})
      }))
      const selectedModelKey =
        modelOptions.find(
          (opt) =>
            opt.modelId === model.model &&
            (opt.providerAccountId ?? null) === (model.providerAccountId ?? opt.providerAccountId ?? null) &&
            (opt.runtimeId ?? null) === (activeRuntimeId ?? opt.runtimeId ?? null)
        )?.value ??
        modelOptions.find((opt) => opt.modelId === model.model)?.value ??
        model.model
      const expMode: "build" | "plan" | "ask" =
        model.executionMode === "plan"
          ? "plan"
          : model.executionMode === "ask"
            ? "ask"
            : "build"
      const visibleError =
        (snapshot?.lastError && model.dismissedWorkerError !== snapshot.lastError
          ? snapshot.lastError
          : null) ??
        (streamError && model.dismissedStreamError !== streamError ? streamError : null)

      const sidebarConvs =
        AsyncResult.isSuccess(mentionConvsRes) &&
        Array.isArray(mentionConvsRes.value?.conversations)
          ? mentionConvsRes.value.conversations.map((conv) => ({
              id: conv.id,
              title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
              ...(conv.workspace ? { workspace: conv.workspace } : {})
            }))
          : []
      const hasCurrentConv = sidebarConvs.some((c) => c.id === model.sessionId)
      const conversations = hasCurrentConv
        ? sidebarConvs
        : [{ id: model.sessionId, title: sessionTitle }, ...sidebarConvs]

      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
      }).children(
        ExperimentalLiveChatContainer(h, {
          key: "experimental-live-chat-container",
          props: {
            sessionId: model.sessionId,
            sessionTitle,
            envName: effectiveEnvName,
            environmentId: activeEnv.id,
            teamId: effectiveTeamId,
            projectId: effectiveProject?.id ?? null,
            repos: [...effectiveEnvRepos],
            setupCommand: activeEnv.setupCommand,
            sidebarOpen: model.sidebarOpen,
            conversations,
            messages: [...displayMessages],
            todos: [...(snapshot?.todos ?? [])],
            mentionFiles: mentionFiles.map((f) => f.path),
            promptHistory: promptHistory.map((p) => p.prompt),
            baseMessageCount: baseMessages.length,
            activeTurn: snapshot?.activeTurn ?? 1,
            running,
            phaseLabel: activePhase ?? null,
            lastError: visibleError,
            modelId: selectedModelKey,
            modelOptions,
            mode: expMode,
            effort: model.effort,
            gated: model.gated,
            contextPct: sessionContextPct,
            providerAccountId: model.providerAccountId,
            harness: model.harness,
            runtimeId: activeRuntimeId,
            runtimeKind: activeRuntimeRecord?.kind ?? null,
            runtimeLabel: activeRuntimeRecord?.label ?? null,
            pendingPermit: snapshot?.pendingPermit ?? null,
            creditsBadge: creditsBadge ?? null,
            userLabel: authStatus?.label || authStatus?.email || "",
            signedIn: authSignedIn,
            fullChatCopyText,
            showZeroCreditsBanner
          },
          onEmit: {
            SubmittedTask: ({ task, contextChips, messageCount }) =>
              AppMessage.SubmittedComposerTask({
                task,
                ...(contextChips !== undefined ? { contextChips } : {}),
                messageCount
              }),
            SubmittedSteer: ({ steer, messageCount }) =>
              AppMessage.SubmittedComposerSteer({ steer, messageCount }),
            ChangedModel: ({
              modelId,
              providerAccountId,
              harness,
              runtimeId,
              runtimeKind,
              runtimeLabel
            }) =>
              AppMessage.SelectedModel({
                model: modelId,
                ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                ...(harness !== undefined ? { harness } : {}),
                ...(runtimeId !== undefined ? { runtimeId } : {}),
                ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                hasMessages: baseMessages.length > 0
              }),
            ChangedMode: ({ mode }) => AppMessage.SelectedMode({ mode }),
            ChangedEffort: ({ effort }) => AppMessage.SelectedEffort({ effort }),
            ToggledGated: () => AppMessage.ToggledGated(),
            ToggledSidebar: () => AppMessage.ToggledSidebar(),
            SelectedConversation: ({ id }) => AppMessage.SelectedConversation({ id }),
            RequestedNewChat: () =>
              AppMessage.ExecutedSlashCommand({
                command: "clear",
                args: "",
                messageCount: baseMessages.length
              }),
            RequestedOpenEnvironments: () =>
              platform.local.localFilesystem && activeEnv.id === "local_mac"
                ? AppMessage.RequestedPickFolder()
                : AppMessage.OpenedEnvironments(),
            RequestedOpenSettings: () => AppMessage.OpenedSettings({ section: "general" }),
            RequestedSignOut: () => AppMessage.RequestedSignOut()
          }
        }),
        renderWorkspaceOverlays(h, model, {
          onChatScreen: true,
          running,
          snapshot
        })
      )
    }

    const teamDocs =
      model.route._tag === "TeamDoc"
        ? { teamId: model.route.params.teamId, docId: model.route.params.docId }
        : model.route._tag === "TeamDocs"
          ? { teamId: model.route.params.teamId, docId: null }
          : null
    const headerCtx: WorkspaceHeaderViewContext = {
      teamContextReady:
        isBrowserHydrated(model.invalidations) &&
        ((AsyncResult.isSuccess(teamsResult) && teamsResult.value.confirmed !== false) || AsyncResult.isFailure(teamsResult)) &&
        !AsyncResult.isWaiting(teamsResult) &&
        ((AsyncResult.isSuccess(projectsResult) && projectsResult.value.confirmed !== false) || AsyncResult.isFailure(projectsResult)) &&
        (teamDocs !== null || model.unsavedDraftSessionId === model.sessionId || AsyncResult.isSuccess(queryResult) || AsyncResult.isFailure(queryResult)),
      teamDocs, teamDocTitle: model.teamDocTitle, headerProject, sessionTitle, isEmptyChat, isLoadingConversation, isDesktop, authStatus, fullChatCopyText
    }
    const docsParts =
      teamDocs !== null ? renderTeamDocsWorkspaceParts(h, model, teamDocs) : null
    const chatParts =
      teamDocs === null ? renderActiveSessionChatMain(h, model, chatCtx) : null

    const teamSwitcher = SidebarTeamSwitcher(h, {
      key: "chat-team-switcher",
      teams: teams.map((t) => ({ id: t.id, label: t.name })),
      activeTeamId: effectiveTeamId,
      onPickTeam: (teamId) => AppMessage.SelectedTeam({ teamId }),
      onAction: (action: SidebarTeamAction) =>
        action === "teams"
          ? AppMessage.OpenedTeams()
          : action === "settings"
            ? AppMessage.OpenedSettings({ section: "general" })
            : AppMessage.RequestedSignOut(),
      testId: "dashboard-team-switcher"
    })

    const recoveryModalNode = renderSharedRecoveryModal(h, {
      key: "account-recovery-modal",
      open: model.recoveryModalOpen,
      accountId: authStatus?.accountId ?? accountBalance?.accountId ?? null,
      signedIn: authSignedIn,
      isDesktop,
      onClose: AppMessage.ClosedRecoveryModal()
    })

    const workspaceViewport = h.div
      .class("flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden")
      .attrs({
        "data-slot": "workspace-frame",
        "data-chat-shell": "unified",
        "data-platform": "web",
        "data-sidebar-open": model.sidebarOpen ? "true" : "false",
        "data-right-pane-mode": docsParts ? docsParts.rightPaneMode : chatParts!.rightPaneMode,
        "data-hydrated": isBrowserHydrated(model.invalidations) ? "true" : undefined
      })
      .children(
        renderWorkspaceHeader(h, model, {
          ...headerCtx,
          inDashboardShell: true
        }),
        h.div
          .class("flex flex-1 min-w-0 min-h-0 overflow-hidden")
          .children(
            docsParts ? docsParts.center : null,
            chatParts ? chatParts.center : null,
            docsParts ? docsParts.rightPanel : chatParts!.rightPanel
          )
      )

    const nowMs = Date.now()
    const projectNameById = new Map(projects.map((p) => [p.id, p.name] as const))
    const rawInboxConversations =
      AsyncResult.isSuccess(mentionConvsRes) && Array.isArray(mentionConvsRes.value?.conversations)
        ? mentionConvsRes.value.conversations
        : []
    const inboxThreads: Array<LiveInboxThreadItem<AppMessage>> = filterSidebarConversations(
      rawInboxConversations,
      { activeId: model.sessionId }
    ).map((conv) => {
        const isCurrent = conv.id === model.sessionId
        const isSnoozed = conv.snoozedUntilMs !== undefined && conv.snoozedUntilMs > nowMs
        const isSettled = conv.settledAtMs !== undefined
        const shelf = conv.pinned
          ? ("pinned" as const)
          : isSettled
            ? ("settled" as const)
            : isSnoozed
              ? ("snoozed" as const)
              : ("working" as const)
        const isWorking =
          conv.running === true ||
          (conv.activeTurnId !== undefined && conv.activeTurnId.length > 0) ||
          (isCurrent && running)
        const status = isWorking
          ? ("working" as const)
          : conv.blockedQuestion !== undefined && conv.blockedQuestion.length > 0
            ? ("waiting" as const)
            : ("idle" as const)
        const environmentKind =
          conv.executionTarget === "desktop"
            ? ("local" as const)
            : conv.executionTarget === "cloud"
              ? ("cloud" as const)
              : undefined
        const environment =
          environmentKind === "local"
            ? "Local"
            : environmentKind === "cloud"
              ? "Cloud"
              : null
        return {
          id: conv.id,
          title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
          current: isCurrent,
          unread: !isCurrent && conv.unread === true,
          status,
          shelf,
          timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, nowMs),
          projectName: conv.projectId ? (projectNameById.get(conv.projectId) ?? null) : null,
          environment,
          ...(environmentKind !== undefined ? { environmentKind } : {}),
          branch: conv.branchName ?? null,
          parentId: conv.parentSessionId ?? null,
          // PR / GitHub / issue / terminal / subagent badges stay commented until wired:
          // prNumber: null,
          // issueKey: null,
          // terminals: 0,
          // subagents: 0,
          onSelect: AppMessage.SelectedConversation({ id: conv.id }),
          onTogglePin: AppMessage.ToggledInboxPin({ id: conv.id, pinned: conv.pinned }),
          onToggleSnooze: AppMessage.ToggledInboxSnooze({ id: conv.id, snoozed: isSnoozed }),
          onToggleSettle: AppMessage.ToggledInboxSettle({ id: conv.id, settled: isSettled }),
          testId: `sidebar-conv-${conv.id}`
        }
      })

    const chatSidebarBody =
      inboxThreads.length > 0
        ? renderSidebarThreadList(h, {
            threads: inboxThreads,
            collapsedShelves: model.collapsedInboxShelves ?? [],
            onToggleShelf: (shelf) => AppMessage.ToggledInboxShelf({ shelf }),
            testId: "chat-sidebar-inbox"
          })
        : undefined

    return ThemeProvider(h, {
      theme: model.theme,
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      WorkspaceDashboard(h, {
        layout: "welcome",
        greetingLead: "",
        greetingName: "",
        summaryLead: "",
        summaryCountLine: "",
        sidebarOpen: model.sidebarOpen,
        activeNav: headerProject !== null || effectiveProject !== null ? "projects" : "home",
        queueItems: [],
        projects: [],
        ...(chatSidebarBody !== undefined ? { sidebarBody: chatSidebarBody } : {}),
        creditsLabel: formatUsdCredits(effectiveCreditsMicros),
        teamSwitcher,
        viewport: workspaceViewport,
        hideComposer: true,
        standalone: true,
        testId: "chat-workspace-dashboard",
        onToggleSidebar: AppMessage.ToggledSidebar(),
        onOpenCommandPalette: AppMessage.DispatchedKeybindingCommand({
          command: "commandPalette.toggle"
        }),
        onNewChat: AppMessage.StartedNewConversation({}),
        onSelectNav: (nav) => AppMessage.SelectedDashboardNav({ nav })
      }),
      recoveryModalNode,
      ...renderWorkspaceOverlays(h, model, {
        onChatScreen,
        running,
        snapshot
      })
    )
  }
})
