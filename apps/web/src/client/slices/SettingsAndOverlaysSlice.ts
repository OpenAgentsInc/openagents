import { CommandDialog, type CommandGroup, type CommandItem, RingGlyph } from "@openagentsinc/ui"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import { Command, Component, Router, Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { CONNECTOR_CATALOG } from "@openagentsinc/shared/project-connectors.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { ThreadActivityAnnouncer } from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  ButtonLink,
  UndoToast
} from "@openagentsinc/ui/primitives"
import {
  UiComposerPage,
  UiDesktopKitPage,
  UiGpuTopiaShowcase,
  UiMultiplayerRoomShowcase,
  UiShowcase,
  UiSidebarShowcase
} from "@openagentsinc/ui/showcase"
import { ExperimentalChatPage } from "@openagentsinc/ui/experimental"
import { LibraryShell } from "@openagentsinc/ui/library"
import { ThemeProvider } from "@openagentsinc/ui/tokens"
import { ActivateDevicePage } from "../pages/ActivateDevicePage.ts"
import { DashboardPage } from "../pages/DashboardPage.ts"
import { HomePage } from "../pages/HomePage.ts"
import { ProjectWorkspacePage } from "../pages/ProjectWorkspacePage.ts"
import { ProjectsPage } from "../pages/ProjectsPage.ts"
import { LoginPage } from "../pages/LoginPage.ts"
import { MeshPage } from "../pages/MeshPage.ts"
import {
  routeForSettingsNav,
  SettingsPage,
  settingsNavFromRoute
} from "../pages/SettingsPage.ts"
import { SwarmShowcasePage } from "../pages/SwarmShowcasePage.ts"
import { buildPlaygroundDeepLink, isMeshPlaygroundAlias } from "./MeshSlice.ts"
import { renderPublicRouteIfMatched } from "../app/views/publicRouteViews.ts"
import type { AuthStatusResult } from "../queries/WorkspaceQueries.ts"
import type { PlatformCapabilitiesInfo } from "../services/PlatformCapabilities.ts"
import { startWebUpdateWatcher } from "../services/WebUpdateWatcher.ts"
import {
  AppMessage,
  type AppModel,
  type AppViewH,
  authRedirectPathForRoute,
  defineAppUpdateHandlers,
  invalidateQueryDomains,
  isLibraryRoute,
  isMeshRoute,
  isSettingsRoute,
  isUiShowcaseRoute,
  libraryPropsFromRoute
} from "./AppTypes.ts"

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

export const RedirectToPlayground = Html.component({
  name: "RedirectToPlayground",
  props: Schema.Struct({ targetHref: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  subscriptions: ({ props }) => [
    Subscription.make(
      `openagents/RedirectToPlayground:${props.targetHref}`,
      Stream.callback<never>(() =>
        Effect.sync(() => {
          if (typeof window !== "undefined") {
            const target = buildPlaygroundDeepLink({ currentSearch: window.location.search })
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
      .attrs({ "data-testid": "mesh-playground-redirect" })
      .children(h.p.class("lw-sub").children("Opening Playground…"))
})

export const settingsAndOverlaysUpdateHandlers = defineAppUpdateHandlers({
  OpenedSettings: ($, { section }) => {
    const nav =
      section === "accounts" ||
      section === "connectors" ||
      section === "usage" ||
      section === "notifications" ||
      section === "keybindings" ||
      section === "diagnostics"
        ? section
        : "general"
    const target = routeForSettingsNav(nav)
    return $.evolve({
      paletteOpen: false,
      paletteQuery: "",
      paletteActiveValue: null,
      invalidations: invalidateQueryDomains($.model.invalidations, ["balance"]),
      activeExternalSession: null,
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
  },
  OpenedRecoveryModal: ($) =>
    $.evolve({
      recoveryModalOpen: true,
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }),
  ClosedRecoveryModal: ($) => $.evolve({ recoveryModalOpen: false }),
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
  OpenedExternalSession: ($) => $.model,
  ClosedExternalSession: ($) => $.evolve({ activeExternalSession: null }),
  WebUpdateChanged: ($, { state }) => $.evolve({ webUpdate: state }),
  ReloadedForWebUpdate: ($) => {
    if (typeof window !== "undefined") {
      window.location.reload()
    }
    return $.model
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
    readonly effectiveActiveTeamId: string | null
  }
) => {
  const isWebHome = model.route._tag === "Home" && !opts.isDesktop && !opts.isMobileNative

  if (isWebHome) {
    if (opts.authStatus === null || !opts.authStatus.checked) {
      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 flex h-dvh w-full items-center justify-center bg-surface"
      }).children(
        h.div
          .attrs({
            role: "status",
            "aria-label": "Loading workspace",
            "data-testid": "home-auth-loading"
          })
          .children(RingGlyph(h, { state: "working", size: 14 }))
      )
    }
    if (opts.authStatus.signedIn) {
      return ThemeProvider(h, {
        theme: "dark",
        className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
      }).children(
        DashboardPage(h, {
          key: `home-dashboard-page-${model.dashboardResetNonce ?? 0}`,
          props: {
            signedIn: true,
            sidebarOpen: model.sidebarOpen,
            activeTeamId: opts.effectiveActiveTeamId,
            ...(opts.authStatus.label.length > 0 ? { userName: opts.authStatus.label } : {}),
            ...(opts.authStatus.email !== null ? { userEmail: opts.authStatus.email } : {}),
            githubConnected: opts.authStatus.githubConnected,
            githubLogin: opts.authStatus.githubLogin
          },
          onEmit: {
            ToggledSidebar: () => AppMessage.ToggledSidebar(),
            OpenedCommandPalette: () =>
              AppMessage.DispatchedKeybindingCommand({ command: "commandPalette.toggle" }),
            SubmittedPrompt: ({ prompt }) => AppMessage.OpenedChatWithPrompt({ prompt }),
            SelectedConversation: ({ id }) => AppMessage.SelectedConversation({ id }),
            SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
            OpenedTeams: () => AppMessage.OpenedTeams(),
            OpenedSettings: () => AppMessage.OpenedSettings({ section: "general" }),
            RequestedSignOut: () => AppMessage.RequestedSignOut()
          }
        }),
        renderCommandPaletteOverlay(h, model, {
          onChatScreen: false,
          githubConnected: opts.authStatus.githubConnected
        })
      )
    }
    return ThemeProvider(h, {
      theme: "dark",
      className: "min-h-screen bg-surface"
    }).children(HomePage(h, { key: "countdown-home", props: {} }))
  }

  const publicRouteView = renderPublicRouteIfMatched(h, model.route)
  if (publicRouteView !== null) {
    return publicRouteView
  }

  if (model.route._tag === "Projects") {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      ProjectsPage(h, {
        key: "workspace-projects-page",
        props: {
          signedIn: opts.authStatus?.signedIn === true,
          sidebarOpen: model.sidebarOpen,
          activeTeamId: opts.effectiveActiveTeamId,
          ...(opts.authStatus !== null && opts.authStatus.label.length > 0
            ? { userName: opts.authStatus.label }
            : {}),
          ...(opts.authStatus !== null && opts.authStatus.email !== null
            ? { userEmail: opts.authStatus.email }
            : {})
        },
        onEmit: {
          ToggledSidebar: () => AppMessage.ToggledSidebar(),
          OpenedCommandPalette: () =>
            AppMessage.DispatchedKeybindingCommand({ command: "commandPalette.toggle" }),
          SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
          OpenedTeams: () => AppMessage.OpenedTeams(),
          OpenedSettings: () => AppMessage.OpenedSettings({ section: "general" }),
          RequestedSignOut: () => AppMessage.RequestedSignOut()
        }
      }),
      renderCommandPaletteOverlay(h, model, {
        onChatScreen: false,
        githubConnected: opts.authStatus?.githubConnected === true
      })
    )
  }

  if (model.route._tag === "ProjectWorkspace") {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      ProjectWorkspacePage(h, {
        key: `project-workspace-page-${model.route.params.id}`,
        props: {
          projectId: model.route.params.id,
          signedIn: opts.authStatus?.signedIn === true,
          sidebarOpen: model.sidebarOpen,
          activeTeamId: opts.effectiveActiveTeamId,
          ...(opts.authStatus !== null && opts.authStatus.label.length > 0
            ? { userName: opts.authStatus.label }
            : {}),
          ...(opts.authStatus !== null && opts.authStatus.email !== null
            ? { userEmail: opts.authStatus.email }
            : {})
        },
        onEmit: {
          ToggledSidebar: () => AppMessage.ToggledSidebar(),
          OpenedCommandPalette: () =>
            AppMessage.DispatchedKeybindingCommand({ command: "commandPalette.toggle" }),
          SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
          OpenedTeams: () => AppMessage.OpenedTeams(),
          OpenedSettings: () => AppMessage.OpenedSettings({ section: "general" }),
          RequestedSignOut: () => AppMessage.RequestedSignOut()
        }
      }),
      renderCommandPaletteOverlay(h, model, {
        onChatScreen: false,
        githubConnected: opts.authStatus?.githubConnected === true
      })
    )
  }

  if (isSettingsRoute(model.route)) {
    const activeNav = settingsNavFromRoute(model.route)
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      SettingsPage(h, {
        key: "workspace-settings-page",
        props: {
          activeNav,
          sidebarOpen: model.sidebarOpen,
          activeTeamId: opts.effectiveActiveTeamId,
          ...(opts.authStatus !== null && opts.authStatus.label.length > 0
            ? { userName: opts.authStatus.label }
            : {}),
          ...(opts.authStatus !== null && opts.authStatus.email !== null
            ? { userEmail: opts.authStatus.email }
            : {}),
          ...(opts.authStatus?.accountId ? { accountId: opts.authStatus.accountId } : {}),
          githubConnected: opts.authStatus?.githubConnected === true,
          ...(opts.authStatus?.githubLogin ? { githubLogin: opts.authStatus.githubLogin } : {})
        },
        onEmit: {
          ToggledSidebar: () => AppMessage.ToggledSidebar(),
          RequestedSignOut: () => AppMessage.RequestedSignOut()
        }
      }),
      renderCommandPaletteOverlay(h, model, {
        onChatScreen: false,
        githubConnected: opts.authStatus?.githubConnected === true
      })
    )
  }

  if (model.route._tag === "Dashboard") {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      DashboardPage(h, {
        key: "dashboard-page",
        props: {
          signedIn: opts.authStatus?.signedIn === true,
          sidebarOpen: model.sidebarOpen,
          activeTeamId: opts.effectiveActiveTeamId,
          userName:
            opts.authStatus !== null && opts.authStatus.signedIn && opts.authStatus.label.length > 0
              ? opts.authStatus.label
              : "Chris",
          ...(opts.authStatus !== null && opts.authStatus.email !== null
            ? { userEmail: opts.authStatus.email }
            : {}),
          githubConnected: opts.authStatus?.githubConnected === true
        },
        onEmit: {
          ToggledSidebar: () => AppMessage.ToggledSidebar(),
          OpenedCommandPalette: () =>
            AppMessage.DispatchedKeybindingCommand({ command: "commandPalette.toggle" }),
          SubmittedPrompt: ({ prompt }) => AppMessage.OpenedChatWithPrompt({ prompt }),
          SelectedConversation: ({ id }) => AppMessage.SelectedConversation({ id }),
          SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
          OpenedTeams: () => AppMessage.OpenedTeams(),
          OpenedSettings: () => AppMessage.OpenedSettings({ section: "general" }),
          RequestedSignOut: () => AppMessage.RequestedSignOut()
        }
      }),
      renderCommandPaletteOverlay(h, model, {
        onChatScreen: false,
        githubConnected: opts.authStatus?.githubConnected === true
      })
    )
  }

  if (model.route._tag === "ExperimentalMock") {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(ExperimentalChatPage(h, { key: "experimental-mock-chat-page" }))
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

  if (isMeshRoute(model.route)) {
    const rawTab = model.route._tag === "MeshTab" ? model.route.params.tab : "earn"
    if (isMeshPlaygroundAlias(rawTab)) {
      const targetHref = buildPlaygroundDeepLink({
        currentSearch: typeof window !== "undefined" ? window.location.search : ""
      })
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        RedirectToPlayground(h, {
          key: `mesh-playground-redirect:${targetHref}`,
          props: { targetHref }
        })
      )
    }
    const authChecked = opts.authStatus?.checked === true
    const authenticated =
      authChecked && Boolean(opts.authStatus?.authenticated || opts.authStatus?.signedIn)
    if (!authenticated) {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        SwarmShowcasePage(h, {
          key: "mesh-unauthenticated-swarm-showcase",
          props: {}
        })
      )
    }
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      MeshPage(h, {
        key: "mesh-workspace-page",
        props: {
          routeTab: rawTab,
          authenticated,
          authChecked,
          isDesktop: opts.isDesktop
        }
      })
    )
  }

  const isAdmin = Boolean(opts.authStatus?.isAdmin || isAdminEmail(opts.authStatus?.email))
  const uiRouteBlocked =
    !import.meta.env.DEV ||
    (opts.authStatus !== null &&
      opts.authStatus.checked &&
      opts.authStatus.authRequired &&
      !isAdmin)

  const isLocalhostDev =
    import.meta.env.DEV &&
    (typeof window !== "undefined"
      ? window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
      : true)

  if (import.meta.env.DEV && model.route._tag === "UiMultiplayer" && isLocalhostDev) {
    return UiMultiplayerRoomShowcase(h, {
      key: "ui-multiplayer-room-showcase",
      props: { theme: model.theme }
    })
  }

  if (import.meta.env.DEV && model.route._tag === "UiGpuTopia" && !uiRouteBlocked) {
    return ThemeProvider(h, {
      theme: "dark",
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      UiGpuTopiaShowcase(h, {
        key: "ui-gputopia-showcase",
        props: { theme: "dark" }
      })
    )
  }

  // The component library: dev-only route, kept out of production bundles.
  if (import.meta.env.DEV && isLibraryRoute(model.route) && !uiRouteBlocked) {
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

  if (import.meta.env.DEV && model.route._tag === "UiSidebar" && !uiRouteBlocked) {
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
    !import.meta.env.DEV ||
    (authStatus !== null && authStatus.checked && authStatus.authRequired && !isAdmin)
  const isUiRoute = import.meta.env.DEV && model.route._tag === "Ui" && !uiRouteBlocked
  const isUiComposerRoute = import.meta.env.DEV && model.route._tag === "UiComposer" && !uiRouteBlocked
  const isUiDesktopKitRoute = import.meta.env.DEV && model.route._tag === "UiDesktopKit" && !uiRouteBlocked
  const isNotFound =
    !import.meta.env.DEV ||
    model.route._tag === "NotFound" ||
    (isUiShowcaseRoute(model.route) && uiRouteBlocked)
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
    import.meta.env.DEV && isUiRoute
      ? UiShowcase(h, {
          key: "ui-showcase",
          props: { theme: model.theme }
        })
      : import.meta.env.DEV && isUiComposerRoute
        ? UiComposerPage(h, {
            key: "ui-composer-page",
            props: { theme: model.theme }
          })
        : import.meta.env.DEV && isUiDesktopKitRoute
          ? UiDesktopKitPage(h, {
              key: "ui-desktop-kit-page",
              props: { theme: model.theme }
            })
          : null
  )
}

export const renderCommandPaletteOverlay = (
  h: AppViewH,
  model: AppModel,
  opts: {
    readonly onChatScreen: boolean
    readonly githubConnected?: boolean | undefined
  }
) => {
  if (!model.paletteOpen) return null
  const connectorKeywords = [
    "connectors",
    "connector",
    "integrations",
    "tools",
    "mcp",
    "oauth",
    "repo",
    "repository",
    "git",
    "channels",
    ...CONNECTOR_CATALOG.flatMap((entry) => [
      entry.name,
      entry.slug,
      entry.provider,
      entry.category
    ])
  ]
  const paletteGroups: ReadonlyArray<CommandGroup> = opts.onChatScreen
    ? [{ id: "actions", heading: "Actions" }]
    : [
        { id: "setup", heading: "Setup" },
        { id: "actions", heading: "Actions" }
      ]
  const paletteItems: ReadonlyArray<CommandItem> = [
    ...(!opts.onChatScreen
      ? [
          {
            value: "setup:connectors",
            label: "Manage connectors",
            group: "setup",
            icon: "plug" as const,
            keywords: connectorKeywords,
            testId: "command-manage-connectors"
          },
          {
            value: "setup:local",
            label: "Run locally",
            group: "setup",
            icon: "laptop" as const,
            keywords: ["desktop", "local", "download", "mac", "app"]
          },
          {
            value: "setup:credits",
            label: "Add credits",
            group: "setup",
            icon: "plus" as const,
            keywords: ["billing", "pricing", "credits", "pay"]
          }
        ]
      : [
          {
            value: "action:connectors",
            label: "Manage connectors",
            group: "actions",
            icon: "plug" as const,
            keywords: connectorKeywords,
            testId: "command-manage-connectors"
          }
        ]),
    {
      value: "action:new-chat",
      label: "New chat",
      group: "actions",
      icon: "plus",
      shortcut: "⌘N",
      keywords: ["create", "thread", "conversation"]
    },
    ...(opts.onChatScreen
      ? [
          {
            value: "action:sidebar-search",
            label: "Search threads",
            group: "actions",
            icon: "search" as const,
            keywords: ["filter", "sidebar", "find"]
          },
          {
            value: "action:find-in-thread",
            label: "Find in thread",
            group: "actions",
            icon: "search" as const,
            shortcut: "⌘F",
            keywords: ["search", "messages"]
          }
        ]
      : [
          {
            value: "action:teams",
            label: "Manage teams",
            group: "actions",
            icon: "users" as const,
            keywords: ["team", "organization", "members"]
          }
        ]),
    {
      value: "action:toggle-sidebar",
      label: model.sidebarOpen ? "Hide sidebar" : "Show sidebar",
      group: "actions",
      icon: "panel-left",
      shortcut: "⌘B",
      keywords: ["sidebar", "navigation"]
    },
    {
      value: "action:settings",
      label: "Settings",
      group: "actions",
      icon: "settings",
      shortcut: "⌘,",
      keywords: ["preferences", "account", "credits"]
    }
  ]

  return CommandDialog(h, {
    key: "workspace-command-palette",
    open: model.paletteOpen,
    onClose: AppMessage.ClosedCommandPalette(),
    items: paletteItems,
    groups: paletteGroups,
    query: model.paletteQuery,
    value: model.paletteActiveValue,
    label: "Command menu",
    placeholder: "Search commands",
    shortcutHint: "⌘K",
    testId: "command-palette",
    onQueryChange: (query) => AppMessage.UpdatedCommandPaletteQuery({ query }),
    onValueChange: (value) => AppMessage.ChangedCommandPaletteActive({ value }),
    onSelect: (item) => {
      if (item.value === "setup:connectors" || item.value === "action:connectors") {
        return AppMessage.OpenedSettings({ section: "connectors" })
      }
      if (item.value === "setup:local") {
        return AppMessage.RequestedOpenPath({ url: "/download" })
      }
      if (item.value === "setup:credits") {
        return AppMessage.RequestedOpenPath({ url: "/pricing" })
      }
      if (item.value === "action:new-chat") {
        return AppMessage.StartedNewConversation({})
      }
      if (item.value === "action:sidebar-search") {
        return AppMessage.FocusedSidebarSearch()
      }
      if (item.value === "action:find-in-thread") {
        return AppMessage.DispatchedKeybindingCommand({ command: "chat.find" })
      }
      if (item.value === "action:teams") {
        return AppMessage.OpenedTeams()
      }
      if (item.value === "action:toggle-sidebar") {
        return AppMessage.ToggledSidebar()
      }
      if (item.value === "action:settings") {
        return AppMessage.OpenedSettings({ section: "general" })
      }
      return AppMessage.ClosedCommandPalette()
    }
  })
}

export const renderWorkspaceOverlays = (
  h: AppViewH,
  model: AppModel,
  opts: {
    readonly onChatScreen: boolean
    readonly running: boolean
    readonly snapshot: SessionSnapshot | null
  }
) => {
  const paletteOverlay = renderCommandPaletteOverlay(h, model, {
    onChatScreen: opts.onChatScreen
  })

  return [
    ...(paletteOverlay !== null ? [paletteOverlay] : []),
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
    })
  ]
}
