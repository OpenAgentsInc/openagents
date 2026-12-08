import { Command, Component, Mount, Router, Subscription } from "effect/ui"
import { HtmlSubscription } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { UpdateTeamDocCommand } from "./queries/TeamDocsQueries.ts"
import { copyTextToClipboard } from "./services/WebIdeBridge.ts"
import { AsyncResult } from "effect/reactivity"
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
  DEFAULT_PREBAKED_REPOS,
  ensureBuiltInEnvironments,
  filterEnvironmentsForContext,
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
import {
  readLocalActivityLogMode,
  readLocalAdvancedProjectView,
  readLocalAnnouncerLevel,
  readLocalAutoSettleDays,
} from "@openagentsinc/shared/thread-hygiene.ts"
import { resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { estimateSessionContextPct } from "@openagentsinc/shared/usage.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  isWebExtendedWorkspaceUiEnabled
} from "@openagentsinc/shared/workspace-flags.ts"
import { agentRuntimeToComposerOption } from "@openagentsinc/ui/composer"
import {
  ApplyThemeCommand,
  readStoredThemeMode,
  resolveTheme,
  ThemeProvider
} from "@openagentsinc/ui/tokens"
import { SidebarBackdrop } from "@openagentsinc/ui/workbench"
import {
  CreateConversationCommand,
  FocusComposerCommand,
  LogoutCommand,
  NavigateLocationCommand,
  PersistWorkspaceContextCommand,
  PrefillComposerCommand,
  ResetCloudSyncCommand
} from "./commands/SessionCommands.ts"
import { Sidebar } from "./components/Sidebar.ts"
import { HOME_RELEASE_VERSION } from "./pages/HomePage.ts"
import { formatUsdMicros, type SettingsSection } from "./pages/SettingsPage.ts"
import { PickLocalFolderCommand } from "./queries/DesktopQueries.ts"
import {
  classifyWorkspaceQueryFailure,
  type ClassifiedWorkspaceFailure,
  type CloudAccessState
} from "./queries/WorkspaceQueries.ts"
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
  isTeamContextResolved,
  makeInitialAppModel,
  mintFreshSessionId,
  QueryInvalidations,
  resolveDesiredTeamId,
  routeForSettingsSection,
  routeTeamIdOf,
  sessionIdFromRoute,
  settingsSectionFromRoute
} from "./slices/AppTypes.ts"
import {
  keybindingAndMruUpdateHandlers,
  matchAppDocumentKeydown,
  mruControlReleaseSubscription,
  overridesRecordToArray
} from "./slices/KeybindingAndMruSlice.ts"
import { renderActiveSessionChatMain } from "./slices/SessionChatViewSlice.ts"
import {
  AttachSidebarResize,
  offlineOutboxSubscription,
  renderWorkspaceHeader,
  renderWorkspaceNavTree,
  sessionViewUpdateHandlers,
  type WorkspaceHeaderViewContext
} from "./slices/SessionViewSlice.ts"
import { threadViewsUpdateHandlers } from "./slices/ThreadViewsSlice.ts"
import {
  renderDomainWorkspaceScreen,
  renderEarlyPublicOrAuthRoute,
  renderUiShowcaseOrNotFoundView,
  renderWorkspaceOverlays,
  settingsAndOverlaysUpdateHandlers,
  webUpdateWatcherSubscription
} from "./slices/SettingsAndOverlaysSlice.ts"
import {
  voiceEventsSubscription,
  voiceUpdateHandlers
} from "./slices/VoiceSlice.ts"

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
            Queue.offerUnsafe(queue, AppMessage.ExecutedPaletteAction({ action: "new-chat" }))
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

/** Copies the address of a team doc. It opens the doc only for people who can see it. */
const CopyTeamDocLinkCmd = Command.make(
  "openagents/CopyTeamDocLink",
  { args: { teamId: Schema.String, docId: Schema.String }, mode: "switch" },
  ({ teamId, docId }) =>
    Effect.promise(async () => {
      const path = `/teams/${encodeURIComponent(teamId)}/docs/${encodeURIComponent(docId)}`
      const origin = typeof window !== "undefined" ? window.location.origin : ""
      const copied = await copyTextToClipboard(`${origin}${path}`)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied ? "Copied the link." : "Clipboard permission unavailable."
      })
    })
)

export const App = AppSpec.make({
  init: ($) => makeInitialAppModel($.props.route),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    hydrateBrowserQueriesSubscription,
    desktopBridgeEventsSubscription,
    mobileBridgeEventsSubscription,
    offlineOutboxSubscription,
    voiceEventsSubscription,
    webUpdateWatcherSubscription,
    ...(model.mruSwitcherOpen ? [mruControlReleaseSubscription] : []),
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
    ...threadViewsUpdateHandlers,
    ...settingsAndOverlaysUpdateHandlers,

    ChangedRoute: ($, { route }) => {
      const nextSessionId = sessionIdFromRoute(route, $.model.sessionId)
      const nextProjectId =
        route._tag === "ProjectWorkspace" ? route.params.id : $.model.activeProjectId
      const routeTeamId = routeTeamIdOf(route)
      const teamChanged = routeTeamId !== undefined && routeTeamId !== $.model.activeTeamId
      const projectChanged = nextProjectId !== $.model.activeProjectId
      const nextMru =
        isChatRoute(route) && nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      return $.evolve({
        route,
        sessionId: nextSessionId,
        mruThreadIds: nextMru,
        ...(nextSessionId === $.model.splitThreadId ? { splitThreadId: null } : {}),
        activeTeamId: teamChanged ? routeTeamId : $.model.activeTeamId,
        activeProjectId: teamChanged ? null : nextProjectId,
        ...(teamChanged || projectChanged ? { activeEnvId: null } : {}),
        ...(teamChanged
          ? { invalidations: invalidateQueryDomains($.model.invalidations, ["projects", "sidebar", "balance"]) }
          : {}),
        projectSettingsOpen:
          route._tag === "ProjectWorkspace" ? $.model.projectSettingsOpen : false,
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
      const needsFreshChatId =
        $.model.route._tag === "ChatIndex" &&
        (!$.model.sessionId || $.model.sessionId === "demo")
      const nextSessionId = needsFreshChatId ? mintFreshSessionId() : $.model.sessionId
      const savedTheme = readStoredThemeMode()
      const hydratedMru =
        nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      const evolved = $.evolve({
        ...(needsFreshChatId
          ? { sessionId: nextSessionId, unsavedDraftSessionId: nextSessionId }
          : {}),
        ...(savedTheme !== null ? { theme: savedTheme } : {}),
        mruThreadIds: hydratedMru,
        invalidations: hydrateQueryInvalidations($.model.invalidations),
        nowMs,
        dispatchMode: readLocalDispatchMode(),
        stashEntries: [...readLocalPromptStash()],
        activityLogMode: readLocalActivityLogMode(),
        advancedProjectView: readLocalAdvancedProjectView(),
        autoSettleInactiveDays: readLocalAutoSettleDays(),
        announcerLevel: readLocalAnnouncerLevel(),
        keybindingOverrides: overridesRecordToArray(readLocalKeybindingOverrides()),
        activeTeamId: routeTeamIdOf($.model.route) ?? savedCtx.activeTeamId,
        activeProjectId: routeProjectId ?? savedCtx.activeProjectId,
        activeEnvId:
          readSessionEnvHint(nextSessionId) ??
          (routeProjectId === null ? (savedCtx.activeEnvId ?? null) : null),
        isMobile,
        isUltrawide: ultrawide,
        isWide: Boolean(isWide),
        sidebarOpen: isMobile ? false : $.model.sidebarOpen,
        projectOverviewOpen: isMobile ? false : $.model.projectOverviewOpen
      })
      const withTheme =
        savedTheme !== null
          ? evolved.run(ApplyThemeCommand.make({ theme: savedTheme }))
          : evolved
      return needsFreshChatId
        ? withTheme.run(
            Command.map(
              Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextSessionId } })),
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
          ? { sidebarOpen: false, projectOverviewOpen: false }
          : {})
      }),
    SelectedModel: ($, { model, providerAccountId, harness }) => {
      // Agent Q only mode (#14457): keep Agent Q selected and ignore non-Agent-Q switches.
      const nextModel = "agent-q/agent-q"
      if (model.trim().length > 0 && !model.trim().toLowerCase().startsWith("agent-q")) {
        return $.model.model === nextModel ? $.model : $.evolve({ model: nextModel, selectedRuntimeId: null })
      }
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
      const second = sessions[1]
      const nextRoute = AppRoute.Conversation({ params: { id: first.sessionId } })
      let nextMru = $.model.mruThreadIds
      for (let i = sessions.length - 1; i >= 0; i -= 1) {
        nextMru = recordMruThread(nextMru, sessions[i]!.sessionId)
      }
      return $.evolve({
        route: nextRoute,
        sessionId: first.sessionId,
        mruThreadIds: nextMru,
        ...(second && $.model.isUltrawide ? { splitThreadId: second.sessionId } : {}),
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
        sidebarOpen: !$.model.sidebarOpen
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
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    OpenedChatWithPrompt: ($, { prompt }) => {
      const target = AppRoute.ChatIndex()
      return $.evolve({
        activeExternalSession: null,
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop),
        PrefillComposerCommand.make({ text: prompt })
      )
    },
    OpenedEnvironments: ($) =>
      $.evolve({
        paletteOpen: false,
        invalidations: invalidateQueryDomains($.model.invalidations, ["environments"]),
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop)),
    OpenedTeams: ($) =>
      $.evolve({
        paletteOpen: false,
        invalidations: invalidateQueryDomains($.model.invalidations, ["teams"]),
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop)),
    OpenedTeamDocs: ($, { teamId, docId }) =>
      $.evolve({
        paletteOpen: false,
        teamDocTitle: "",
        teamDocSync: "idle",
        teamDocShareOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(
          Router.push(
            AppRoute,
            docId === null
              ? AppRoute.TeamDocs({ params: { teamId } })
              : AppRoute.TeamDoc({ params: { teamId, docId } })
          ),
          () => Component.noop
        )
      ),
    ChangedTeamDocHeader: ($, { title, sync }) =>
      title === $.model.teamDocTitle && sync === $.model.teamDocSync
        ? $.model
        : $.evolve({ teamDocTitle: title, teamDocSync: sync }),
    SetTeamDocShare: ($, { open }) => $.evolve({ teamDocShareOpen: open }),
    RequestedCopyTeamDocLink: ($, { teamId, docId }) =>
      $.run(CopyTeamDocLinkCmd.make({ teamId, docId })),
    RequestedArchiveTeamDoc: ($, { teamId, docId }) =>
      $.run(
        Command.map(
          UpdateTeamDocCommand.make({ teamId, docId, archived: true }),
          (result) =>
            result._tag === "Ok"
              ? AppMessage.OpenedTeamDocs({ teamId, docId: null })
              : AppMessage.SettledSessionUtility({ ok: false, message: result.message })
        )
      ),
    OpenedProjects: ($) =>
      $.evolve({
        paletteOpen: false,
        projectSettingsOpen: false,
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects"]),
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)),
    OpenedInbox: ($) =>
      $.evolve({
        paletteOpen: false,
        projectSettingsOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Inbox()), () => Component.noop)),
    RequestedPickFolder: ($) =>
      $.evolve({ paletteOpen: false }).run(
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
        paletteOpen: false,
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
          return $.evolve({ paletteOpen: false }).run(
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
          return $.evolve({ paletteOpen: !$.model.paletteOpen })
        case "open-login":
          return $.evolve({ paletteOpen: false }).run(
            Command.map(Router.push(AppRoute, AppRoute.Login()), () => Component.noop)
          )
        case "open-settings":
          return $.evolve({
            paletteOpen: false,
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
            ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
            paletteOpen: false
          }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
        }
        default:
          return $.model
      }
    },
    OpenedProjectWorkspace: ($, { projectId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({
        activeProjectId: projectId,
        activeEnvId: null,
        paletteOpen: false,
        projectSettingsOpen: false,
        pendingDeepLinkThreadId: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: projectId,
          activeEnvId: null,
          accountId: acctKey
        }),
        Command.map(
          Router.push(AppRoute, AppRoute.ProjectWorkspace({ params: { id: projectId } })),
          () => Component.noop
        )
      )
    },
    OpenedDeepLink: ($, { url }) => {
      const parsed = parseOpenAgentsDeepLink(url)
      if (parsed.kind === "conversation") {
        return $.evolve({
          sessionId: parsed.conversationId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, parsed.conversationId),
          activeExternalSession: null,
          paletteOpen: false,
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
        return $.evolve({
          activeProjectId: parsed.projectId,
          projectSettingsOpen: false,
          pendingDeepLinkThreadId: parsed.conversationId,
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.ProjectWorkspace({ params: { id: parsed.projectId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "project") {
        return $.evolve({
          activeProjectId: parsed.projectId,
          pendingDeepLinkThreadId: null,
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.ProjectWorkspace({ params: { id: parsed.projectId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "settings") {
        const sec: SettingsSection =
          parsed.section === "accounts" ||
          parsed.section === "notifications" ||
          parsed.section === "voice" ||
          parsed.section === "usage"
            ? parsed.section
            : "general"
        return $.evolve({
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(Router.push(AppRoute, routeForSettingsSection(sec)), () => Component.noop)
        )
      }
      if (parsed.kind === "environments" || parsed.kind === "machine" || parsed.kind === "pair") {
        return $.evolve({
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop))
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
        activeProjectId: null,
        activeEnvId: null,
        paletteOpen: false,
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
    SelectedTeam: ($, { teamId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const { patch, nextRoute } = computeTeamSwitchReset($.model, teamId)
      const evolved = $.evolve({
        activeTeamId: teamId,
        activeProjectId: null,
        activeEnvId: null,
        ...patch,
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects", "sidebar", "balance"])
      })
      const persistCmd = PersistWorkspaceContextCommand.make({
        activeTeamId: teamId,
        activeProjectId: null,
        activeEnvId: null,
        accountId: auth?.accountId ?? auth?.email ?? null
      })
      return nextRoute !== null
        ? evolved.run(persistCmd, Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
        : evolved.run(persistCmd)
    },
    RefreshedTeams: ($, { selectTeamId }) => {
      if (selectTeamId === undefined) {
        return $.evolve({ invalidations: invalidateQueryDomains($.model.invalidations, ["teams"]) })
      }
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const { patch, nextRoute } = computeTeamSwitchReset($.model, selectTeamId)
      const evolved = $.evolve({
        activeTeamId: selectTeamId,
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
    SelectedProject: ($, { projectId, defaultEnvironmentId, defaultModel }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const leavingNonChatForAllSessions = projectId === null && !isChatRoute($.model.route)
      const needsFreshChatId =
        leavingNonChatForAllSessions && (!$.model.sessionId || $.model.sessionId === "demo")
      const nextSessionId = needsFreshChatId ? mintFreshSessionId() : $.model.sessionId
      const nextRoute =
        projectId !== null
          ? AppRoute.ProjectWorkspace({ params: { id: projectId } })
          : leavingNonChatForAllSessions
            ? AppRoute.Conversation({ params: { id: nextSessionId } })
            : null
      return $.evolve({
        ...(needsFreshChatId
          ? { sessionId: nextSessionId, unsavedDraftSessionId: nextSessionId }
          : {}),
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
          }),
          ...(selectProjectId !== null && $.model.route._tag === "Projects"
            ? [
                Command.map(
                  Router.push(
                    AppRoute,
                    AppRoute.ProjectWorkspace({ params: { id: selectProjectId } })
                  ),
                  () => Component.noop
                )
              ]
            : [])
        )
      }
      return $.evolve({
        invalidations: invalidateQueryDomains($.model.invalidations, ["projects"])
      })
    },
    SelectedConversation: ($, { id, archived }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({
        sessionId: id,
        unsavedDraftSessionId: null,
        mruThreadIds: recordMruThread($.model.mruThreadIds, id),
        ...(id === $.model.splitThreadId ? { splitThreadId: null } : {}),
        activeConversationArchived: Boolean(archived),
        activeEnvId: readSessionEnvHint(id, acctKey),
        activeExternalSession: null,
        paletteOpen: false,
        mruSwitcherOpen: false,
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
          Router.push(AppRoute, AppRoute.Conversation({ params: { id } })),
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
          paletteOpen: false,
          mruSwitcherOpen: false,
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
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: result.id } })),
            () => Component.noop
          ),
          FocusComposerCommand.make()
        )
      }
      return $.evolve({ paletteOpen: false })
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

    const earlyRouteView = renderEarlyPublicOrAuthRoute(h, model, {
      isDesktop,
      isMobileNative,
      inChat,
      platform,
      authStatus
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
    const cachedRepos: ReadonlyArray<string> = AsyncResult.isSuccess(envResult)
      ? envResult.value.cachedRepos
      : DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
    const teamsResult = h.queries.teams
    const teams = AsyncResult.isSuccess(teamsResult) ? teamsResult.value.teams : []
    const pendingInvitations = AsyncResult.isSuccess(teamsResult)
      ? teamsResult.value.pendingInvitations
      : []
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
          : desiredTeamId

    const projectsResult = h.queries.projects
    const projects = AsyncResult.isSuccess(projectsResult) ? projectsResult.value.projects : []
    const authChecked = authStatus?.checked === true
    const authSignedIn = authStatus?.signedIn === true
    const authCloudStatus = authStatus?.cloudStatus
    const desktopCloudSignedOut =
      (platform.surface === "desktop" && authChecked && !authSignedIn) ||
      authCloudStatus === "sign_in_required"
    const desktopCloudOffline = authCloudStatus === "offline"

    const deriveCloudPageState = (
      queryFailure: ClassifiedWorkspaceFailure | null
    ): { readonly state: CloudAccessState; readonly error: string | null } => {
      if (desktopCloudSignedOut || queryFailure?.kind === "unauthenticated") {
        return {
          state: "unauthenticated",
          error:
            queryFailure?.message ??
            "Log in to your OpenAgents account to sync cloud workspaces."
        }
      }
      if (desktopCloudOffline || queryFailure?.kind === "offline") {
        return {
          state: "offline",
          error:
            queryFailure?.message ??
            "Unable to reach OpenAgents Cloud. Check your connection and try again."
        }
      }
      return { state: "ready", error: null }
    }

    const teamsCloud = deriveCloudPageState(
      AsyncResult.isFailure(teamsResult) ? classifyWorkspaceQueryFailure(teamsResult.cause) : null
    )
    const projectsCloud = deriveCloudPageState(
      AsyncResult.isFailure(projectsResult)
        ? classifyWorkspaceQueryFailure(projectsResult.cause)
        : null
    )
    const envCloud = deriveCloudPageState(
      AsyncResult.isFailure(envResult) ? classifyWorkspaceQueryFailure(envResult.cause) : null
    )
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

    const scopedEnvironments = filterEnvironmentsForContext({
      environments: allEnvironments,
      activeTeamId: effectiveTeamId,
      teams,
      projects,
      includeEnvId:
        effectiveProject?.defaultEnvironmentId ?? activeTeam?.defaultEnvironmentId ?? null
    })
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
    const creditsExpiresAtMs = resolvedCredits.expiresAtMs
    const usingManagedCloudCredits =
      !isDesktop &&
      activeRuntimeRecord === undefined &&
      (activeProviderAccount === undefined ||
        activeProviderAccount.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID)
    const creditsBalanceLoaded =
      isBrowserHydrated(model.invalidations) &&
      authChecked &&
      AsyncResult.isSuccess(balanceResult) &&
      !AsyncResult.isWaiting(balanceResult) &&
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
      effectiveCreditsMicros > 0 ? formatUsdMicros(effectiveCreditsMicros) : null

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

    const extendedUi = isWebExtendedWorkspaceUiEnabled()
    const teamsProjectsUi = ENABLE_TEAMS_AND_PROJECTS_UI || extendedUi
    const onProjectsScreen = teamsProjectsUi && model.route._tag === "Projects"
    const onProjectWorkspaceScreen = teamsProjectsUi && model.route._tag === "ProjectWorkspace"
    const onInboxScreen = teamsProjectsUi && model.route._tag === "Inbox"
    const onTeamsScreen = teamsProjectsUi && model.route._tag === "Teams"
    const teamDocs = !teamsProjectsUi
      ? null
      : model.route._tag === "TeamDocs"
      ? { teamId: model.route.params.teamId, docId: null }
      : model.route._tag === "TeamDoc"
      ? { teamId: model.route.params.teamId, docId: model.route.params.docId }
      : null
    const onEnvironmentsScreen = model.route._tag === "Environments"
    const rawSettingsSection = settingsSectionFromRoute(model.route)
    const settingsSection =
      rawSettingsSection === null
        ? null
        : extendedUi || rawSettingsSection === "general" || rawSettingsSection === "usage"
          ? rawSettingsSection
          : ("general" as const)
    const onSettingsScreen = settingsSection !== null
    const onChatScreen =
      !onProjectsScreen &&
      !onProjectWorkspaceScreen &&
      !onInboxScreen &&
      !onTeamsScreen &&
      teamDocs === null &&
      !onEnvironmentsScreen &&
      !onSettingsScreen
    const workspaceProjectId =
      model.route._tag === "ProjectWorkspace" ? model.route.params.id : null
    const workspaceProject =
      workspaceProjectId !== null
        ? (projects.find((p) => p.id === workspaceProjectId) ?? null)
        : null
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
      sessionTitle
    }

    const domainScreenView = renderDomainWorkspaceScreen(h, model, {
      onTeamsScreen,
      teamDocs,
      onProjectsScreen,
      onInboxScreen,
      onProjectWorkspaceScreen,
      onEnvironmentsScreen,
      onSettingsScreen,
      settingsSection,
      workspaceProjectId,
      effectiveTeamId,
      activeTeam,
      teams,
      pendingInvitations,
      activeProject,
      projects,
      allEnvironments,
      scopedEnvironments,
      activeEnv,
      cachedRepos,
      providerAccounts,
      desktopHosts,
      authStatus,
      authSignedIn,
      authChecked,
      authCloudStatus,
      isDesktop,
      accountBalance,
      usageSummary,
      sessionContextPct,
      teamsCloud,
      projectsCloud,
      envCloud,
      teamsLoading:
        !isBrowserHydrated(model.invalidations) ||
        !authChecked ||
        AsyncResult.isInitial(teamsResult) ||
        AsyncResult.isWaiting(teamsResult) ||
        (AsyncResult.isSuccess(teamsResult) && teamsResult.value.confirmed === false),
      projectsLoading:
        !isBrowserHydrated(model.invalidations) ||
        !authChecked ||
        AsyncResult.isInitial(projectsResult) ||
        AsyncResult.isWaiting(projectsResult) ||
        (AsyncResult.isSuccess(projectsResult) && projectsResult.value.confirmed === false)
    })

    return ThemeProvider(h, {
      theme: model.theme,
      className: "fixed inset-x-0 flex w-full flex-col overflow-hidden overscroll-none"
    })
      .attr("data-slot", "app-viewport")
      .children(
      h.div
        .attrs({
          "data-slot": "workspace-shell",
          "data-sidebar-open": model.sidebarOpen ? "true" : "false",
          "data-hydrated": isBrowserHydrated(model.invalidations) ? "true" : undefined
        })
        .children(
          model.sidebarOpen ? SidebarBackdrop(h, { onClose: AppMessage.ClosedSidebar() }) : null,
          // Always present, so it can slide. CSS hides it when closed.
            Sidebar(h, {
                key: "workspace-sidebar",
                props: {
                  activeSessionId: model.sessionId,
                  activeSessionRunning,
                  activeSessionTitle: sessionTitle,
                  activeSessionHasMessages: !isEmptyChat,
                  activeSessionTeamId:
                    snapshot?.teamId && snapshot.teamId.trim().length > 0
                      ? snapshot.teamId.trim()
                      : (sessionProject?.teamId ?? null),
                  activeConversationArchived: model.activeConversationArchived,
                  activeRouteTag: model.route._tag,
                  refreshNonce: invalidationToken(model.invalidations, "sidebar"),
                  activeTeamId: effectiveTeamId,
                  teamContextResolved,
                  activeProjectId: model.activeProjectId,
                  teams: [...teams],
                  projects: [...projects],
                  pendingInvitationCount: pendingInvitations.length,
                  envCount: scopedEnvironments.length,
                  workosEnabled: authStatus?.workosEnabled ?? false,
                  authChecked: authStatus?.checked ?? false,
                  userLabel: authStatus?.label ?? "",
                  userEmail: authStatus?.email ?? null,
                  signedIn: authStatus?.signedIn ?? false,
                  theme: resolveTheme(model.theme),
                  creditsBadge,
                  appVersion:
                    formatAppVersionLabel({ version: platform.appVersion }) ??
                    (model.webUpdate !== null
                      ? formatAppVersionLabel({
                          version: model.webUpdate.currentVersion,
                          channel: model.webUpdate.channel,
                          commit: model.webUpdate.currentCommit
                        })
                      : null) ??
                    resolveWebFallbackAppVersion(),
                  usageSummary,
                  sessionContextPct,
                  creditsMicros: effectiveCreditsMicros,
                  creditsLoaded: creditsBalanceLoaded,
                  creditsExpiresAtMs,
                  introspect: introspectData,
                  activeExternalSessionId: model.activeExternalSession?.id ?? null,
                  isDesktop,
                  canPickLocalFolder: platform.local.localFilesystem,
                  showProjects: teamsProjectsUi && platform.cloud.projectsV2,
                  showTeams: teamsProjectsUi && platform.cloud.teams,
                  showEnvironments: platform.cloud.environments,
                  extendedWorkspaceUi: extendedUi,
                  webUpdate: model.webUpdate,
                  ...(desktopHost
                    ? {
                        localFolderLabel: desktopHost.folderLabel,
                        localBranch: desktopHost.gitBranch
                      }
                    : {})
                },
                onEmit: {
                  SelectedConversation: ({ id, archived }) =>
                    AppMessage.SelectedConversation({
                      id,
                      ...(archived !== undefined ? { archived } : {})
                    }),
                  PerformedUndoableAction: ({ toast }) => AppMessage.ShownUndoToast({ toast }),
                  RequestedNewConversation: () =>
                    AppMessage.ExecutedPaletteAction({ action: "new-chat" }),
                  SelectedExternalSession: ({ session }) =>
                    AppMessage.OpenedExternalSession({ session }),
                  SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
                  SelectedProject: ({ projectId }) => {
                    const picked = projectId
                      ? projects.find((p) => p.id === projectId)
                      : undefined
                    return AppMessage.SelectedProject({
                      projectId,
                      defaultEnvironmentId: picked?.defaultEnvironmentId ?? null,
                      defaultModel: picked?.defaultModel ?? null
                    })
                  },
                  RequestedOpenPalette: () => AppMessage.OpenedPalette(),
                  RequestedOpenHome: () => AppMessage.RequestedOpenPath({ url: "/" }),
                  RequestedOpenEnvironments: () => AppMessage.OpenedEnvironments(),
                  RequestedOpenTeams: () => AppMessage.OpenedTeams(),
                  RequestedOpenDocs: () =>
                    effectiveTeamId !== null
                      ? AppMessage.OpenedTeamDocs({ teamId: effectiveTeamId, docId: null })
                      : AppMessage.OpenedTeams(),
                  RequestedOpenProjects: () => AppMessage.OpenedProjects(),
                  RequestedOpenInbox: () => AppMessage.OpenedInbox(),
                  RequestedPickFolder: () => AppMessage.RequestedPickFolder(),
                  RequestedDesktopSignIn: () => AppMessage.RequestedDesktopSignIn(),
                  RequestedOpenSettings: () => AppMessage.OpenedSettings({ section: "general" }),
                  RequestedOpenCredits: () => AppMessage.OpenedSettings({ section: "usage" }),
                  RequestedRefreshUsage: () => AppMessage.RefreshedBalance(),
                  RequestedReloadForWebUpdate: () => AppMessage.ReloadedForWebUpdate(),
                  RequestedRefreshIntrospect: () => AppMessage.RefreshedIntrospect(),
                  RequestedSignOut: () => AppMessage.RequestedSignOut(),
                  RequestedTalkToBriefing: ({ prompt }) =>
                    AppMessage.OpenedChatWithPrompt({ prompt }),
                  RequestedFiveVersionsBriefing: ({ prompt }) =>
                    AppMessage.OpenedChatWithPrompt({ prompt }),
                  RequestedClose: () => AppMessage.ClosedSidebar()
                }
              }),

          model.sidebarOpen
            ? h.div
                .attrs({
                  "data-slot": "sidebar-resize-handle",
                  "data-testid": "sidebar-resize-handle",
                  role: "separator",
                  "aria-orientation": "vertical",
                  "aria-label": "Resize sidebar or drag left to collapse",
                  title: "Drag to resize or double-click to reset"
                })
                .onMount(
                  AttachSidebarResize({}).pipe(Mount.map(() => AppMessage.ClosedSidebar()))
                )
            : null,

          h.div.attrs({ "data-slot": "workspace-frame" }).children(
            ...(() => {
              const headerCtx: WorkspaceHeaderViewContext = {
              extendedUi,
              teamsProjectsUi,
              teamContextReady:
                isBrowserHydrated(model.invalidations) &&
                ((AsyncResult.isSuccess(teamsResult) && teamsResult.value.confirmed !== false) ||
                  AsyncResult.isFailure(teamsResult)) &&
                !AsyncResult.isWaiting(teamsResult) &&
                ((AsyncResult.isSuccess(projectsResult) &&
                  projectsResult.value.confirmed !== false) ||
                  AsyncResult.isFailure(projectsResult)) &&
                !AsyncResult.isWaiting(projectsResult) &&
                (!onChatScreen ||
                  model.unsavedDraftSessionId === model.sessionId ||
                  AsyncResult.isSuccess(queryResult) ||
                  AsyncResult.isFailure(queryResult)),
              activeTeamId: effectiveTeamId,
              teams: [...teams],
              projects: [...projects],
              onChatScreen,
              onProjectsScreen,
      onInboxScreen,
              onProjectWorkspaceScreen,
              onTeamsScreen,
              teamDocs,
              onEnvironmentsScreen,
              onSettingsScreen,
              settingsSection,
              workspaceProject,
              headerProject,
              sessionTitle,
              teamDocTitle: model.teamDocTitle,
              status,
              isEmptyChat,
              isLoadingConversation,
              isDesktop,
              authStatus,
              fullChatCopyText,
              effectiveCreditsMicros,
              usageSummary,
              sessionContextPct
              }
              return [
                renderWorkspaceHeader(h, model, headerCtx),
                renderWorkspaceNavTree(h, model, headerCtx)
              ]
            })(),
            domainScreenView ?? renderActiveSessionChatMain(h, model, chatCtx)
          )
        ),

      ...renderWorkspaceOverlays(h, model, {
        onChatScreen,
        running,
        snapshot,
        isDesktop,
        canPickLocalFolder: platform.local.localFilesystem
      })
    )
  }
})
