import { RingGlyph } from "@openagentsinc/ui"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import { Command, Component, Router, Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import type { PreviewSessionSnapshotSchema } from "@openagentsinc/shared/preview-schema.ts"
import type { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type {
  ProjectRecord,
  TeamInvitationSummary,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { ThreadActivityAnnouncer } from "@openagentsinc/ui/ai"
import { dispatchComposerPrefill } from "@openagentsinc/ui/composer/prosemirror"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  ButtonLink,
  Dialog,
  Input,
  UndoToast
} from "@openagentsinc/ui/primitives"
import { PanelHeader } from "@openagentsinc/ui"
import {
  UiComposerPage,
  UiDesktopKitPage,
  UiMultiplayerRoomShowcase,
  UiShowcase,
  UiSidebarShowcase
} from "@openagentsinc/ui/showcase"
import { LibraryShell } from "@openagentsinc/ui/library"
import { resolveTheme, ThemeProvider } from "@openagentsinc/ui/tokens"
import {
  getAccountInitials,
  MruThreadSwitcher,
  PreviewMiniPlayer,
} from "@openagentsinc/ui/workbench"
import { CommandPalette } from "../components/CommandPalette.ts"
import { ExternalSessionView } from "../components/ExternalSessionView.ts"
import { AttentionInboxPage } from "../pages/AttentionInboxPage.ts"
import { ActivateDevicePage } from "../pages/ActivateDevicePage.ts"
import { EnvironmentsPage } from "../pages/EnvironmentsPage.ts"
import { HomePage } from "../pages/HomePage.ts"
import { LoginPage } from "../pages/LoginPage.ts"
import { ProjectsPage } from "../pages/ProjectsPage.ts"
import { ProjectWorkspacePage } from "../pages/ProjectWorkspacePage.ts"
import { renderPublicRouteIfMatched } from "../app/views/publicRouteViews.ts"
import { SettingsPage, type SettingsSection } from "../pages/SettingsPage.ts"
import { TeamDocsPage } from "../pages/TeamDocsPage.ts"
import { TeamsPage } from "../pages/TeamsPage.ts"
import type {
  AccountBalanceSummary,
  AuthStatusResult,
  CloudAccessState,
  CloudConnectionStatus
} from "../queries/WorkspaceQueries.ts"
import type { PlatformCapabilitiesInfo } from "../services/PlatformCapabilities.ts"
import { askWebBtwInference } from "../services/WebIdeBridge.ts"
import { startWebUpdateWatcher } from "../services/WebUpdateWatcher.ts"
import {
  AppMessage,
  type AppModel,
  type AppViewH,
  authRedirectPathForRoute,
  defineAppUpdateHandlers,
  type DesktopHostSelectSummary,
  invalidateQueryDomains,
  isLibraryRoute,
  isUiShowcaseRoute,
  libraryPropsFromRoute,
  routeForSettingsSection
} from "./AppTypes.ts"
import { buildMruSwitcherItems } from "./KeybindingAndMruSlice.ts"

export const ToggleMiniPlayerControlCommand = Command.make(
  "openagents/ToggleMiniPlayerControl",
  {
    args: {
      sessionId: Schema.String,
      previewId: Schema.String,
      takeControl: Schema.Boolean
    },
    mode: "switch"
  },
  ({ sessionId, previewId, takeControl }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/preview/sessions/${encodeURIComponent(previewId)}/action`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              sessionId,
              action: takeControl
                ? { type: "take_control", controllerId: "ui" }
                : { type: "release_control", controllerId: "ui" }
            })
          }
        )
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (res.ok && json["session"] && typeof json["session"] === "object") {
          return AppMessage.UpdatedPreviewSession({
            session: json["session"] as typeof PreviewSessionSnapshotSchema.Type
          })
        }
      } catch {
        // best-effort live sync
      }
      return Component.noop
    })
)

export const AskWebBtwCmd = Command.make(
  "openagents/AskWebBtw",
  { args: { question: Schema.String, model: Schema.String }, mode: "switch" },
  ({ question, model }) =>
    Effect.promise(async () => {
      const res = await askWebBtwInference(question, model)
      return res.ok
        ? AppMessage.SettledBtw({ ok: true, answer: res.answer, error: "" })
        : AppMessage.SettledBtw({ ok: false, answer: "", error: res.error })
    })
)

export const webUpdateWatcherSubscription = Subscription.make(
  "openagents/WebUpdateWatcher",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const handle = startWebUpdateWatcher((state) => {
          Queue.offerUnsafe(queue, AppMessage.WebUpdateChanged({ state }))
        })
        return () => handle.stop()
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

export const RedirectToLogin = Html.component({
  name: "RedirectToLogin",
  props: Schema.Struct({ nextPath: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  subscriptions: ({ props }) => [
    Subscription.make(
      `openagents/RedirectToLogin:${props.nextPath}`,
      Stream.callback<never>(() =>
        Effect.sync(() => {
          if (typeof window !== "undefined") {
            const target = `/login?next=${encodeURIComponent(props.nextPath || "/chat")}`
            window.location.replace(target)
          }
        })
      )
    )
  ],
  update: ($) => $.model,
  view: (h) =>
    h.main
      .class("lw-page")
      .attrs({ "data-testid": "auth-redirect-screen" })
      .children(h.p.class("lw-sub").children("Redirecting to log in…"))
})

export const settingsAndOverlaysUpdateHandlers = defineAppUpdateHandlers({
  ToggledFloatingPreview: ($, { floating, session }) =>
    $.evolve({
      previewMiniPlayerOpen: floating && session !== null,
      previewSession: session
    }),
  UpdatedPreviewSession: ($, { session }) =>
    $.evolve({
      previewSession: session,
      ...(session === null ? { previewMiniPlayerOpen: false } : {})
    }),
  ClosedMiniPlayer: ($) => $.evolve({ previewMiniPlayerOpen: false }),
  ToggledMiniPlayerControl: ($) => {
    const current = $.model.previewSession
    if (!current) return $.model
    const takeControl = current.controlOwner !== "human"
    const optimistic: typeof PreviewSessionSnapshotSchema.Type = {
      ...current,
      controlOwner: takeControl ? "human" : "agent",
      controllerId: takeControl ? "ui" : null,
      controlGeneration: current.controlGeneration + 1,
      updatedAtMs: Date.now()
    }
    return $.evolve({ previewSession: optimistic }).run(
      ToggleMiniPlayerControlCommand.make({
        sessionId: $.model.sessionId,
        previewId: current.id,
        takeControl
      })
    )
  },
  OpenedPalette: ($) =>
    $.evolve({
      paletteOpen: true,
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }),
  ClosedPalette: ($) => $.evolve({ paletteOpen: false }),
  ToggledPalette: ($) =>
    $.evolve({
      paletteOpen: !$.model.paletteOpen,
      ...(!$.model.paletteOpen && $.model.isMobile ? { sidebarOpen: false } : {})
    }),
  OpenedSettings: ($, { section }) =>
    $.evolve({
      paletteOpen: false,
      invalidations: invalidateQueryDomains($.model.invalidations, ["balance"]),
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }).run(
      Command.map(
        Router.push(AppRoute, routeForSettingsSection(section)),
        () => Component.noop
      )
    ),
  RefreshedBalance: ($) =>
    $.evolve({
      invalidations: invalidateQueryDomains($.model.invalidations, ["balance"]),
      nowMs: Date.now()
    }),
  SyncedBalanceClock: ($) =>
    typeof window === "undefined" ? $.model : $.evolve({ nowMs: Date.now() }),
  RefreshedIntrospect: ($) =>
    $.evolve({
      invalidations: invalidateQueryDomains($.model.invalidations, ["introspect"])
    }),
  RefreshedAuth: ($) =>
    $.evolve({
      invalidations: invalidateQueryDomains($.model.invalidations, ["auth"])
    }),
  OpenedExternalSession: ($, { session }) =>
    $.evolve({
      activeExternalSession: session,
      paletteOpen: false,
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }),
  ClosedExternalSession: ($) => $.evolve({ activeExternalSession: null }),
  WebUpdateChanged: ($, { state }) => $.evolve({ webUpdate: state }),
  ReloadedForWebUpdate: ($) => {
    if (typeof window !== "undefined") {
      window.location.reload()
    }
    return $.model
  },
  OpenedBtw: ($) =>
    $.evolve({ paletteOpen: false, btwOpen: true, btwError: "" }),
  ClosedBtw: ($) =>
    $.evolve({ btwOpen: false, btwLoading: false }),
  ChangedBtwQuestion: ($, { value }) =>
    $.evolve({ btwQuestion: value, btwError: "" }),
  RequestedSubmitBtw: ($) => {
    const q = $.model.btwQuestion.trim()
    if (!q || $.model.btwLoading) return $.model
    return $.evolve({ btwLoading: true, btwError: "" }).run(
      AskWebBtwCmd.make({
        question: q,
        model: $.model.model || "google/gemini-4-neon"
      })
    )
  },
  SettledBtw: ($, { ok, answer, error }) =>
    $.evolve({
      btwLoading: false,
      btwAnswer: ok ? answer : $.model.btwAnswer,
      btwError: ok ? "" : error
    }),
  InsertedBtwAnswer: ($) => {
    const ans = $.model.btwAnswer.trim()
    if (!ans) return $.model
    dispatchComposerPrefill(`${ans}\n`, true)
    return $.evolve({ btwOpen: false, announcerPolite: "Inserted side answer into composer." })
  },
  SettledSessionUtility: ($, { ok, message }) =>
    ok
      ? $.evolve({ announcerPolite: message })
      : $.evolve({ announcerAssertive: message }),
  AnnouncedPolite: ($, { text }) => $.evolve({ announcerPolite: text }),
  AnnouncedAssertive: ($, { text }) => $.evolve({ announcerAssertive: text })
})

export const renderEarlyPublicOrAuthRoute = (
  h: AppViewH,
  model: AppModel,
  opts: {
    readonly isDesktop: boolean
    readonly isMobileNative: boolean
    readonly inChat: boolean
    readonly platform: PlatformCapabilitiesInfo
    readonly authStatus: AuthStatusResult | null
  }
) => {
  const showCountdownHome =
    model.route._tag === "Home" && !opts.isDesktop && !opts.isMobileNative
  if (showCountdownHome) {
    return ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface"
    }).children(HomePage(h, { key: "countdown-home", props: {} }))
  }

  const publicRouteView = renderPublicRouteIfMatched(h, model.route)
  if (publicRouteView !== null) {
    return publicRouteView
  }

  if (model.route._tag === "Login") {
    const initialNextPath = model.route.search.next ?? model.route.search.return_to
    const initialError = model.route.search.error
    return ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface"
    }).children(
      LoginPage(h, {
        key: "login-page",
        props: {
          ...(opts.isDesktop ? { isDesktop: true } : {}),
          ...(initialNextPath !== undefined ? { initialNextPath } : {}),
          ...(initialError !== undefined ? { initialError } : {})
        },
        onEmit: {
          RequestedBack: () => AppMessage.OpenedChat(),
          SignedIn: () => AppMessage.SettledDesktopLogin()
        }
      })
    )
  }

  // The starter credits offer is over, so `/claim` has no page: it goes to log in.
  if (model.route._tag === "Claim") {
    return ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface"
    }).children(RedirectToLogin(h, { key: "claim-redirect", props: { nextPath: "/chat" } }))
  }

  if (model.route._tag === "Activate") {
    const activateNextPath = AppRoute.print(model.route)
    if (
      opts.authStatus !== null &&
      opts.authStatus.checked &&
      opts.authStatus.authRequired &&
      !opts.authStatus.authenticated
    ) {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        RedirectToLogin(h, {
          key: `activate-auth-redirect-${activateNextPath}`,
          props: { nextPath: activateNextPath }
        })
      )
    }
    return ThemeProvider(h, {
      theme: model.theme,
      className: "min-h-screen bg-surface"
    }).children(
      ActivateDevicePage(h, {
        key: `activate-device-${model.route.search.code ?? ""}`,
        props: {
          initialCode: model.route.search.code ?? "",
          ...(model.route.search.team !== undefined
            ? { initialTeamHint: model.route.search.team }
            : {})
        }
      })
    )
  }

  const isAdmin = Boolean(opts.authStatus?.isAdmin || isAdminEmail(opts.authStatus?.email))
  const uiRouteBlocked =
    opts.authStatus !== null &&
    opts.authStatus.checked &&
    opts.authStatus.authRequired &&
    !isAdmin

  const isLocalhostDev =
    typeof window !== "undefined"
      ? window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
      : Boolean(import.meta.env?.DEV)

  if (model.route._tag === "UiMultiplayer" && isLocalhostDev) {
    return UiMultiplayerRoomShowcase(h, {
      key: "ui-multiplayer-room-showcase",
      props: { theme: model.theme }
    })
  }

  // The component library: the same route check as the showcase. Darklit is the
  // only theme, and the shell is a fixed viewport, so the page never scrolls.
  if (isLibraryRoute(model.route) && !uiRouteBlocked) {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 overflow-hidden overscroll-none"
    }).children(
      LibraryShell(h, {
        key: "library-shell",
        props: libraryPropsFromRoute(model.route)
      })
    )
  }

  if (model.route._tag === "UiSidebar" && !uiRouteBlocked) {
    return ThemeProvider(h, {
      theme: model.theme,
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      UiSidebarShowcase(h, {
        key: "ui-sidebar-showcase",
        props: { theme: model.theme }
      })
    )
  }

  if (
    opts.inChat &&
    !opts.platform.local.offlineLocalChat &&
    !opts.platform.local.nativeMobileBridge &&
    opts.authStatus !== null &&
    opts.authStatus.checked &&
    opts.authStatus.authRequired &&
    !opts.authStatus.authenticated
  ) {
    const nextPath = authRedirectPathForRoute(model.route)
    return ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface"
    }).children(RedirectToLogin(h, { key: `auth-redirect-${nextPath}`, props: { nextPath } }))
  }

  return null
}

export const renderUiShowcaseOrNotFoundView = (
  h: AppViewH,
  model: AppModel,
  authStatus: AuthStatusResult | null
) => {
  const isAdmin = Boolean(authStatus?.isAdmin || isAdminEmail(authStatus?.email))
  const uiRouteBlocked =
    authStatus !== null && authStatus.checked && authStatus.authRequired && !isAdmin
  const isUiRoute = model.route._tag === "Ui" && !uiRouteBlocked
  const isUiComposerRoute = model.route._tag === "UiComposer" && !uiRouteBlocked
  const isUiDesktopKitRoute = model.route._tag === "UiDesktopKit" && !uiRouteBlocked
  const isNotFound =
    model.route._tag === "NotFound" || (isUiShowcaseRoute(model.route) && uiRouteBlocked)
  const isScrollableUiShowcase = isUiRoute || isUiComposerRoute || isUiDesktopKitRoute

  // 404: the public header and footer around one ring, two words and one link.
  if (isNotFound) {
    return ThemeProvider(h, { theme: "dark", className: "oa-lp-shell" }).children(
      SiteHeader(h, ""),
      h.main.class("oa-lp-main oa-lp-notfound").attrs({ "data-testid": "not-found" }).children(
        h.h1.class("oa-lp-notfound-line").children(
          RingGlyph(h, { state: "idle", size: 12 }),
          h.span("Not found")
        ),
        ButtonLink(h, {
          href: AppRoute.print(AppRoute.Home()),
          native: true,
          color: "primary",
          variant: "solid",
          size: "md",
          attrs: { "data-native-nav": "true" },
          children: "Home"
        })
      ),
      SiteFooter(h, "")
    )
  }

  return ThemeProvider(h, {
    theme: model.theme,
    className: isScrollableUiShowcase ? "flex min-h-screen flex-col" : "flex h-screen flex-col"
  }).children(
    h.header
      .class(
        "flex h-12 shrink-0 items-center justify-between gap-2 border-b border-default bg-surface px-3"
      )
      .children(
        h.div.class("flex items-center gap-2 min-w-0").children(
          Icon(h, { name: isScrollableUiShowcase ? "palette" : "terminal", size: 16 }),
          h.h1.class("truncate text-sm font-medium text-primary").children("OpenAgents")
        ),
        h.div.class("flex items-center gap-1.5").children(
          isScrollableUiShowcase
            ? ButtonLink(h, {
                href: AppRoute.print(AppRoute.UiDesktopKit()),
                color: "secondary",
                variant: isUiDesktopKitRoute ? "soft" : "ghost",
                size: "xs",
                pill: true,
                children: [Icon(h, { name: "monitor", size: 14 }), h.span("Desktop Kit")]
              })
            : null,
          isScrollableUiShowcase
            ? ButtonLink(h, {
                href: AppRoute.print(AppRoute.UiSidebar()),
                color: "secondary",
                variant: "ghost",
                size: "xs",
                pill: true,
                children: [Icon(h, { name: "panel-left", size: 14 }), h.span("Sidebar")]
              })
            : null,
          ButtonLink(h, {
            href: AppRoute.print(AppRoute.ChatIndex()),
            color: "secondary",
            variant: "soft",
            size: "xs",
            pill: true,
            attrs: { "data-testid": "nav-chat-link" },
            children: [Icon(h, { name: "terminal", size: 14 }), h.span("Chat")]
          })
        )
      ),
    isUiRoute
      ? UiShowcase(h, {
          key: "ui-showcase",
          props: { theme: model.theme }
        })
      : isUiComposerRoute
        ? UiComposerPage(h, {
            key: "ui-composer-page",
            props: { theme: model.theme }
          })
        : isUiDesktopKitRoute
          ? UiDesktopKitPage(h, {
              key: "ui-desktop-kit-page",
              props: { theme: model.theme }
            })
          : null
  )
}

export interface DomainWorkspaceScreenContext {
  readonly onTeamsScreen: boolean
  /** The team whose docs are open, and the open doc, or null. */
  readonly teamDocs: { readonly teamId: string; readonly docId: string | null } | null
  readonly onProjectsScreen: boolean
  readonly onInboxScreen: boolean
  readonly onProjectWorkspaceScreen: boolean
  readonly onEnvironmentsScreen: boolean
  readonly onSettingsScreen: boolean
  readonly settingsSection: SettingsSection | null
  readonly workspaceProjectId: string | null
  readonly effectiveTeamId: string | null
  readonly activeTeam: TeamSummary | null
  readonly teams: ReadonlyArray<TeamSummary>
  readonly pendingInvitations: ReadonlyArray<TeamInvitationSummary>
  readonly activeProject: ProjectRecord | null
  readonly projects: ReadonlyArray<ProjectRecord>
  readonly allEnvironments: ReadonlyArray<SandboxEnvironment>
  readonly scopedEnvironments: ReadonlyArray<SandboxEnvironment>
  readonly activeEnv: SandboxEnvironment
  readonly cachedRepos: ReadonlyArray<string>
  readonly providerAccounts: ReadonlyArray<ProviderAccountPublic>
  readonly desktopHosts: ReadonlyArray<DesktopHostSelectSummary>
  readonly authStatus: AuthStatusResult | null
  readonly authSignedIn: boolean
  readonly authChecked: boolean
  readonly authCloudStatus: CloudConnectionStatus | undefined
  readonly isDesktop: boolean
  readonly accountBalance: AccountBalanceSummary | null
  readonly usageSummary: UsageSummary | null
  readonly sessionContextPct: number
  readonly teamsCloud: { readonly state: CloudAccessState; readonly error: string | null }
  readonly projectsCloud: { readonly state: CloudAccessState; readonly error: string | null }
  readonly envCloud: { readonly state: CloudAccessState; readonly error: string | null }
  readonly teamsLoading?: boolean | undefined
  readonly projectsLoading?: boolean | undefined
}

export const renderDomainWorkspaceScreen = (
  h: AppViewH,
  model: AppModel,
  ctx: DomainWorkspaceScreenContext
) => {
  if (ctx.onTeamsScreen) {
    return TeamsPage(h, {
      key: "teams-page",
      props: {
        activeTeamId: ctx.effectiveTeamId,
        teams: [...ctx.teams],
        pendingInvitations: [...ctx.pendingInvitations],
        environments: [...ctx.allEnvironments],
        currentAccountEmail: ctx.authStatus?.email ?? null,
        isDesktop: ctx.isDesktop,
        ...(ctx.teamsLoading !== undefined ? { loading: ctx.teamsLoading } : {}),
        cloudState: ctx.teamsCloud.state,
        cloudError: ctx.teamsCloud.error
      },
      onEmit: {
        SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
        ChangedTeams: ({ selectTeamId }) => AppMessage.RefreshedTeams({ selectTeamId }),
        RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
        RequestedRetry: () => AppMessage.RetriedCloudSync()
      }
    })
  }

  if (ctx.teamDocs !== null) {
    const { teamId, docId } = ctx.teamDocs
    return TeamDocsPage(h, {
      key: `team-docs-${teamId}-${docId ?? "list"}`,
      props: { teamId, docId, shareOpen: model.teamDocShareOpen },
      onEmit: {
        OpenedDoc: (opened) => AppMessage.OpenedTeamDocs({ teamId, docId: opened.docId }),
        ChangedHeader: ({ title, sync }) => AppMessage.ChangedTeamDocHeader({ title, sync }),
        ClosedShare: () => AppMessage.SetTeamDocShare({ open: false })
      }
    })
  }

  if (ctx.onInboxScreen) {
    return AttentionInboxPage(h, {
      key: "attention-inbox-page",
      props: {
        projects: [...ctx.projects]
      },
      onEmit: {
        OpenedProject: ({ projectId }) => AppMessage.OpenedProjectWorkspace({ projectId })
      }
    })
  }

  if (ctx.onProjectsScreen) {
    return ProjectsPage(h, {
      key: "projects-page",
      props: {
        activeTeamId: ctx.effectiveTeamId,
        activeTeamName: ctx.activeTeam?.name ?? null,
        activeProjectId: model.activeProjectId,
        projects: [...ctx.projects],
        environments: [...ctx.scopedEnvironments],
        cachedRepos: [...ctx.cachedRepos],
        ...(ctx.projectsLoading !== undefined ? { loading: ctx.projectsLoading } : {}),
        cloudState: ctx.projectsCloud.state,
        cloudError: ctx.projectsCloud.error
      },
      onEmit: {
        SelectedProject: ({ projectId }) => {
          const picked = projectId ? ctx.projects.find((p) => p.id === projectId) : undefined
          return AppMessage.SelectedProject({
            projectId,
            defaultEnvironmentId: picked?.defaultEnvironmentId ?? null,
            defaultModel: picked?.defaultModel ?? null
          })
        },
        ChangedProjects: ({ selectProjectId }) =>
          AppMessage.RefreshedProjects({ selectProjectId }),
        RequestedOpenTeams: () => AppMessage.OpenedTeams(),
        RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
        RequestedRetry: () => AppMessage.RetriedCloudSync()
      }
    })
  }

  if (ctx.onProjectWorkspaceScreen && ctx.workspaceProjectId !== null) {
    return ProjectWorkspacePage(h, {
      key: `project-workspace-${ctx.workspaceProjectId}`,
      props: {
        projectId: ctx.workspaceProjectId,
        environments: [...ctx.allEnvironments],
        teams: [...ctx.teams],
        providerAccounts: [...ctx.providerAccounts],
        desktopHosts: [...ctx.desktopHosts],
        cachedRepos: [...ctx.cachedRepos],
        defaultModel: model.model,
        defaultEffort: model.effort,
        gated: model.gated,
        executionMode: model.executionMode,
        voiceState: model.voiceState,
        voiceDuplexActive: model.voiceDuplexActive,
        voiceLevel: model.voiceLevel,
        voicePartial: model.voicePartial,
        voiceError: model.voiceError,
        speakingMessageId: model.speakingMessageId,
        overviewOpen: model.projectOverviewOpen,
        settingsOpen: model.projectSettingsOpen,
        isMobile: model.isMobile,
        ...(model.pendingDeepLinkThreadId !== null
          ? { initialSelectedThreadId: model.pendingDeepLinkThreadId }
          : {}),
        signedIn: ctx.authSignedIn,
        authChecked: ctx.authChecked,
        isDesktop: ctx.isDesktop,
        ...(ctx.authCloudStatus !== undefined ? { cloudStatus: ctx.authCloudStatus } : {})
      },
      onEmit: {
        RequestedOpenSession: ({ conversationId }) =>
          AppMessage.SelectedConversation({ id: conversationId }),
        RequestedOpenOverview: () => AppMessage.OpenedProjectOverview(),
        RequestedCloseOverview: () => AppMessage.ClosedProjectOverview(),
        RequestedOpenSettings: () => AppMessage.OpenedProjectSettings(),
        RequestedCloseSettings: () => AppMessage.ClosedProjectSettings(),
        ChangedProjects: () => AppMessage.RefreshedProjects({}),
        DeletedProject: () => AppMessage.OpenedProjects(),
        RequestedToggleDictation: () => AppMessage.ToggledDictation(),
        RequestedToggleLiveVoice: () => AppMessage.ToggledLiveVoice(),
        RequestedStopVoice: () => AppMessage.StoppedVoice(),
        RequestedToggleSpeakMessage: ({ messageId, text }) =>
          AppMessage.ToggledSpeakMessage({ messageId, text }),
        RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
        RequestedRetry: () => AppMessage.RetriedCloudSync()
      }
    })
  }

  if (ctx.onEnvironmentsScreen) {
    return EnvironmentsPage(h, {
      key: `environments-page-${ctx.effectiveTeamId ?? "personal"}`,
      props: {
        activeEnvId: ctx.activeEnv.id,
        environments: [...ctx.scopedEnvironments],
        cachedRepos: [...ctx.cachedRepos],
        activeTeamId: ctx.effectiveTeamId,
        activeTeamName: ctx.activeTeam?.name ?? null,
        teams: [...ctx.teams],
        activeProjectName: ctx.activeProject?.name ?? null,
        activeProjectRepos: ctx.activeProject ? [...ctx.activeProject.repos] : [],
        workosEnabled: ctx.authStatus?.workosEnabled ?? false,
        signedIn: ctx.authSignedIn,
        userLabel: ctx.authStatus?.label ?? "",
        githubConnected: ctx.authStatus?.githubConnected ?? false,
        githubNeedsReauth: ctx.authStatus?.githubNeedsReauth ?? false,
        githubLogin: ctx.authStatus?.githubLogin ?? null,
        githubScopes: [...(ctx.authStatus?.githubScopes ?? [])],
        isDesktop: ctx.isDesktop,
        authChecked: ctx.authChecked,
        cloudState: ctx.envCloud.state,
        cloudError: ctx.envCloud.error
      },
      onEmit: {
        SelectedEnvironment: ({ id }) => AppMessage.SelectedEnvironment({ id }),
        ChangedEnvironments: ({ selectId }) =>
          AppMessage.RefreshedEnvironments({ selectId }),
        ChangedAuth: () => AppMessage.RefreshedAuth(),
        RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
        RequestedRetry: () => AppMessage.RetriedCloudSync()
      }
    })
  }

  if (ctx.onSettingsScreen && ctx.settingsSection !== null) {
    return SettingsPage(h, {
      key: "settings-page",
      props: {
        section: ctx.settingsSection,
        executionMode: model.executionMode,
        sessionId: model.sessionId,
        userLabel: ctx.authStatus?.label ?? "",
        userEmail: ctx.authStatus?.email ?? null,
        initials: getAccountInitials(
          ctx.authStatus?.label || ctx.authStatus?.email || "Account"
        ),
        signedIn: ctx.authSignedIn,
        workosEnabled: ctx.authStatus?.workosEnabled ?? false,
        githubConnected: ctx.authStatus?.githubConnected ?? false,
        githubNeedsReauth: ctx.authStatus?.githubNeedsReauth ?? false,
        githubLogin: ctx.authStatus?.githubLogin ?? null,
        githubScopes: ctx.authStatus?.githubScopes ?? [],
        balance: ctx.accountBalance,
        usageSummary: ctx.usageSummary,
        activeTeamName: ctx.activeTeam?.name ?? null,
        activeTeamId: ctx.effectiveTeamId ?? ctx.activeTeam?.id ?? null,
        nowMs: model.nowMs,
        sessionContextPct: ctx.sessionContextPct,
        voiceAutoSpeak: model.voiceAutoSpeak,
        voiceSpeechRate: model.voiceSpeechRate,
        voiceVadSilenceMs: model.voiceVadSilenceMs,
        voiceMicrophoneDeviceId: model.voiceMicrophoneDeviceId,
        voiceSilenceFiltering: model.voiceSilenceFiltering,
        voiceRemoveFillerWords: model.voiceRemoveFillerWords,
        voiceCustomDictionary: [...model.voiceCustomDictionary],
        activityLogMode: model.activityLogMode,
        advancedProjectView: model.advancedProjectView,
        autoSettleInactiveDays: model.autoSettleInactiveDays,
        announcerLevel: model.announcerLevel,
        keybindingOverrides: [...model.keybindingOverrides],
        sidebarOpen: model.sidebarOpen && !model.isMobile,
        isDesktop: ctx.isDesktop,
        authChecked: ctx.authChecked
      },
      onEmit: {
        SelectedSection: ({ section }) => AppMessage.OpenedSettings({ section }),
        SelectedMode: ({ mode }) => AppMessage.SelectedMode({ mode }),
        ChangedActivityLogMode: ({ mode }) => AppMessage.ChangedActivityLogMode({ mode }),
        ChangedAdvancedProjectView: ({ enabled }) =>
          AppMessage.ChangedAdvancedProjectView({ enabled }),
        ChangedAutoSettleDays: ({ days }) => AppMessage.ChangedAutoSettleDays({ days }),
        ChangedAnnouncerLevel: ({ level }) => AppMessage.ChangedAnnouncerLevel({ level }),
        RequestedRunAutoSettle: () => AppMessage.RequestedRunAutoSettle(),
        UpdatedKeybindingOverride: ({ command, key }) =>
          AppMessage.UpdatedKeybindingOverride({ command, key }),
        ResetKeybindingCommand: ({ command }) =>
          AppMessage.ResetKeybindingCommand({ command }),
        ResetAllKeybindings: () => AppMessage.ResetAllKeybindings(),
        ChangedVoiceSettings: (patch) => AppMessage.UpdatedVoiceSettings(patch),
        RequestedOpenEnvironments: () => AppMessage.OpenedEnvironments(),
        RequestedOpenTeams: () => AppMessage.OpenedTeams(),
        ChangedAuth: () => AppMessage.RefreshedAuth(),
        RequestedRefreshBalance: () => AppMessage.RefreshedBalance(),
        RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
        RequestedSignOut: () => AppMessage.RequestedSignOut(),
        RequestedConnectRuntime: ({ prompt }) => AppMessage.OpenedChatWithPrompt({ prompt })
      }
    })
  }

  if (model.activeExternalSession !== null) {
    return ExternalSessionView(h, {
      key: `external-session-${model.activeExternalSession.id}`,
      props: { session: model.activeExternalSession },
      onEmit: {
        RequestedClose: () => AppMessage.ClosedExternalSession(),
        UpdatedSessions: () => AppMessage.RefreshedDesktopHost()
      }
    })
  }

  return null
}

export const renderWorkspaceOverlays = (
  h: AppViewH,
  model: AppModel,
  opts: {
    readonly onChatScreen: boolean
    readonly running: boolean
    readonly snapshot: SessionSnapshot | null
    readonly isDesktop: boolean
    readonly canPickLocalFolder: boolean
  }
) => {
  const mentionConvsRes = h.queries.mentionConversations
  return [
    opts.onChatScreen && model.previewMiniPlayerOpen && model.previewSession !== null
      ? PreviewMiniPlayer(h, {
          key: `preview-mini-player-${model.previewSession.id}`,
          props: {
            session: model.previewSession
          },
          onEmit: {
            RequestedExpand: () => AppMessage.ClosedMiniPlayer(),
            RequestedClose: () => AppMessage.ClosedMiniPlayer(),
            RequestedToggleControl: () => AppMessage.ToggledMiniPlayerControl()
          }
        })
      : null,

    UndoToast(h, {
      key: "thread-undo-toast",
      props: {
        toast: model.undoToast,
        busy: model.undoBusy
      },
      onEmit: {
        RequestedUndo: ({ toastId }) => AppMessage.TriggeredUndoToast({ toastId }),
        RequestedDismiss: ({ toastId }) => AppMessage.DismissedUndoToast({ toastId })
      }
    }),

    ThreadActivityAnnouncer(h, {
      key: "thread-activity-announcer",
      props: {
        politeText:
          model.announcerPolite ||
          (opts.running
            ? "Agent is working."
            : opts.snapshot?.pendingPermit
              ? "Approval requested."
              : ""),
        assertiveText:
          model.announcerAssertive ||
          (opts.snapshot?.pendingPermit
            ? `Approval required: ${opts.snapshot.pendingPermit.title || "Confirm tool action"}`
            : opts.snapshot?.lastError
              ? `Error: ${opts.snapshot.lastError}`
              : "")
      }
    }),

    Dialog(h, {
      key: "web-btw-dialog",
      open: model.btwOpen,
      onClose: AppMessage.ClosedBtw(),
      title: "Side question",
      hideHeader: true,
      size: "md",
      testId: "web-btw-dialog",
      children: h.div.class("flex flex-col gap-3").children(
        PanelHeader(h, {
          icon: "message-square",
          title: "Question",
          onClose: AppMessage.ClosedBtw(),
          testId: "web-btw-header"
        }),
        h.div.class("flex items-center gap-2").children(
          Input(h, {
            value: model.btwQuestion,
            placeholder: "Ask anything",
            size: "md",
            className: "flex-1",
            ariaLabel: "Side question",
            testId: "web-btw-input",
            onInput: (value) => AppMessage.ChangedBtwQuestion({ value }),
            onKeyDown: (evt) =>
              evt.key === "Enter" && !evt.composing ? AppMessage.RequestedSubmitBtw() : undefined
          }),
          Button(h, {
            size: "md",
            variant: "solid",
            color: "primary",
            loading: model.btwLoading,
            attrs: { "data-testid": "web-btw-ask" },
            onClick: AppMessage.RequestedSubmitBtw(),
            children: "Ask"
          })
        ),
        model.btwError
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: model.btwError,
              attrs: { "data-testid": "web-btw-error" }
            })
          : null,
        model.btwAnswer
          ? h.div.class("flex flex-col gap-2").children(
              h.pre.class("oa-ide-btw-answer").children(model.btwAnswer),
              h.div.class("flex justify-end").children(
                Button(h, {
                  size: "xs",
                  variant: "soft",
                  color: "secondary",
                  onClick: AppMessage.InsertedBtwAnswer(),
                  children: "Insert"
                })
              )
            )
          : null
      )
    }),

    CommandPalette(h, {
      key: "command-palette",
      props: {
        open: model.paletteOpen,
        theme: resolveTheme(model.theme),
        sidebarOpen: model.sidebarOpen,
        executionMode: model.executionMode,
        activityLogMode: model.activityLogMode,
        isDesktop: opts.isDesktop,
        canPickLocalFolder: opts.canPickLocalFolder
      },
      onEmit: {
        SelectedAction: ({ action }) => AppMessage.ExecutedPaletteAction({ action }),
        SelectedConversationHit: ({ conversationId, archived }) =>
          AppMessage.SelectedConversation({
            id: conversationId,
            ...(archived !== undefined ? { archived } : {})
          }),
        SelectedProjectHit: ({ projectId }) => AppMessage.SelectedProject({ projectId }),
        SelectedSettingHit: ({ section }) => AppMessage.SelectedPaletteSetting({ section }),
        RequestedClose: () => AppMessage.ClosedPalette()
      }
    }),

    model.mruSwitcherOpen
      ? MruThreadSwitcher(h, {
          key: "mru-thread-switcher",
          props: {
            open: true,
            items: buildMruSwitcherItems(
              model.mruThreadIds,
              model.sessionId,
              AsyncResult.isSuccess(mentionConvsRes) &&
                Array.isArray(mentionConvsRes.value?.conversations)
                ? mentionConvsRes.value.conversations
                : []
            ),
            highlightedIndex: model.mruSwitcherIndex
          },
          onEmit: {
            CommittedThread: ({ id }) => AppMessage.CommittedMruSwitcher({ id }),
            HighlightedIndex: ({ index }) => AppMessage.HighlightedMruIndex({ index }),
            Cancelled: () => AppMessage.CancelledMruSwitcher()
          }
        })
      : null
  ]
}
