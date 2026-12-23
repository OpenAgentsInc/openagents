import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  readStoredUsageTimeZonePreference,
  resolveActiveUsageTimeZone,
  writeStoredUsageTimeZonePreference
} from "@openagentsinc/shared/usage.ts"
import {
  API_CONSOLE_NAV_GROUPS,
  Button,
  ButtonLink,
  ConsoleHomeQuickstart,
  SettingsRow,
  SettingsSection,
  Switch,
  toggleSettingsAdvanced,
  WorkspaceSettingsShell,
  type SettingsNavId
} from "@openagentsinc/ui"
import { hasElectronIdeBridge } from "../app/bridge.ts"
import { DesktopMobilePairingSection } from "../components/DesktopMobilePairingSection.ts"
import { SettingsConsolePanel } from "../components/SettingsConsolePanels.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  HealthQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"

const ConnectGitHubOAuthCmd = Command.make(
  "settings/connect-github-oauth",
  { args: { returnTo: Schema.String }, mode: "switch" },
  ({ returnTo }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") {
        window.location.assign(`/api/auth/github/start?returnTo=${encodeURIComponent(returnTo)}`)
      }
      return Component.noop
    })
)

const SettingsNavSchema = Schema.Literals([
  "console",
  "playground",
  "general",
  "api-keys",
  "usage",
  "billing",
  "rate-limits",
  "members",
  "workspaces",
  "privacy",
  "accounts",
  "notifications",
  "extensions",
  "keybindings",
  "diagnostics"
])

export const settingsNavFromRoute = (route: AppRoute): SettingsNavId => {
  switch (route._tag) {
    case "Console":
      return "console"
    case "Playground":
      return "playground"
    case "SettingsApiKeys":
      return "api-keys"
    case "SettingsBilling":
      return "billing"
    case "SettingsRateLimits":
      return "rate-limits"
    case "SettingsMembers":
      return "members"
    case "SettingsWorkspaces":
      return "workspaces"
    case "SettingsPrivacy":
      return "privacy"
    case "SettingsAccounts":
      return "accounts"
    case "SettingsUsage":
      return "usage"
    case "SettingsNotifications":
      return "notifications"
    case "SettingsExtensions":
      return "extensions"
    case "SettingsKeybindings":
      return "keybindings"
    case "SettingsDiagnostics":
      return "diagnostics"
    default:
      return "general"
  }
}

export const routeForSettingsNav = (nav: SettingsNavId): AppRoute => {
  switch (nav) {
    case "console":
      return AppRoute.Console()
    case "playground":
      return AppRoute.Playground()
    case "api-keys":
      return AppRoute.SettingsApiKeys()
    case "billing":
      return AppRoute.SettingsBilling()
    case "rate-limits":
      return AppRoute.SettingsRateLimits()
    case "members":
      return AppRoute.SettingsMembers()
    case "workspaces":
      return AppRoute.SettingsWorkspaces()
    case "privacy":
      return AppRoute.SettingsPrivacy()
    case "accounts":
      return AppRoute.SettingsAccounts()
    case "usage":
      return AppRoute.SettingsUsage()
    case "notifications":
      return AppRoute.SettingsNotifications()
    case "extensions":
      return AppRoute.SettingsExtensions()
    case "keybindings":
      return AppRoute.SettingsKeybindings()
    case "diagnostics":
      return AppRoute.SettingsDiagnostics()
    default:
      return AppRoute.Settings()
  }
}

const PAGE_TITLES: Record<SettingsNavId, string> = {
  console: "Console",
  playground: "Playground",
  general: "Overview",
  "api-keys": "API keys",
  usage: "Usage",
  billing: "Billing",
  "rate-limits": "Rate limits",
  members: "Members",
  workspaces: "Workspaces",
  privacy: "Data & privacy",
  accounts: "Accounts",
  notifications: "Notifications",
  extensions: "Extensions",
  keybindings: "Shortcuts",
  diagnostics: "Diagnostics"
}

const isApiConsoleTab = (nav: SettingsNavId): boolean =>
  nav === "console" ||
  nav === "playground" ||
  nav === "general" ||
  nav === "api-keys" ||
  nav === "usage" ||
  nav === "billing" ||
  nav === "rate-limits" ||
  nav === "members" ||
  nav === "workspaces" ||
  nav === "privacy" ||
  nav === "accounts"

const isConsoleSection = (
  nav: SettingsNavId
): nav is
  | "general"
  | "billing"
  | "api-keys"
  | "usage"
  | "rate-limits"
  | "members"
  | "workspaces"
  | "privacy" =>
  nav === "general" ||
  nav === "billing" ||
  nav === "api-keys" ||
  nav === "usage" ||
  nav === "rate-limits" ||
  nav === "members" ||
  nav === "workspaces" ||
  nav === "privacy"

let nextUsageRefreshToken = 1

const SHORTCUT_ITEMS: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly keys: string
}> = [
  { id: "palette", label: "Command palette", keys: "⌘K" },
  { id: "sidebar", label: "Toggle sidebar", keys: "⌘B" },
  { id: "new-chat", label: "New chat", keys: "⌘N" },
  { id: "settings", label: "Settings", keys: "⌘," },
  { id: "extensions", label: "Extensions", keys: "⌃X P" },
  { id: "find", label: "Find in thread", keys: "⌘F" }
]

const EXTENSION_PACK_ITEMS: ReadonlyArray<{
  readonly id: string
  readonly primary: string
  readonly muted: string
}> = [
  { id: "psionic/core-persona", primary: "Persona", muted: "Base instructions" },
  { id: "psionic/core-filesystem", primary: "Filesystem", muted: "Read, write, edit" },
  { id: "psionic/core-shell", primary: "Shell", muted: "Sandboxed bash" },
  { id: "psionic/core-search", primary: "Search", muted: "Glob and grep" },
  { id: "psionic/core-subagents", primary: "Subagents", muted: "Delegated workers" },
  { id: "psionic/core-session-commands", primary: "Commands", muted: "Slash utilities" }
]

export const SettingsPageProps = Schema.Struct({
  activeNav: SettingsNavSchema,
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  apiConsoleOnly: Schema.optional(Schema.Boolean),
  apiConsoleLaunch: Schema.optional(Schema.Boolean),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean),
  githubLogin: Schema.optional(Schema.String)
})

const SettingsPageModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  openAdvancedIds: Schema.Array(Schema.String),
  notifyApprovals: Schema.Boolean,
  notifyCompleted: Schema.Boolean,
  notifyMentions: Schema.Boolean,
  bareModelMode: Schema.Boolean,
  disabledExtensionIds: Schema.Array(Schema.String),
  balanceRefresh: Schema.Number,
  connectingGithub: Schema.Boolean,
  timeZonePref: Schema.String
})

const SettingsPageMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedNav: { nav: SettingsNavSchema },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  ClickedBack: {},
  ClickedLogOut: {},
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  ToggledNotifyApprovals: { checked: Schema.Boolean },
  ToggledNotifyCompleted: { checked: Schema.Boolean },
  ToggledNotifyMentions: { checked: Schema.Boolean },
  ToggledBareModelMode: { checked: Schema.Boolean },
  ToggledExtensionPack: { id: Schema.String, enabled: Schema.Boolean },
  ResetExtensionDefaults: {},
  RefreshedBalance: {},
  ClickedConnectGitHub: {},
  ChangedTimeZone: { timeZone: Schema.String }
})

const SettingsPageEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  RequestedSignOut: {}
})

export const SettingsPage = Html.component({
  name: "SettingsPage",
  props: SettingsPageProps,
  model: SettingsPageModel,
  message: SettingsPageMessage,
  events: SettingsPageEmit,
  queries: {
    auth: {
      query: AuthStatusQuery,
      args: () => ({ refresh: 0 })
    },
    balance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) => ({
        refresh: model.balanceRefresh,
        teamId: props.activeTeamId ?? null
      })
    },
    personalBalance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) =>
        props.activeTeamId !== null && props.activeTeamId !== undefined
          ? { refresh: model.balanceRefresh, teamId: null }
          : undefined
    },
    teams: {
      query: TeamsQuery,
      args: ({ model }) => ({ refresh: model.balanceRefresh })
    },
    health: {
      query: HealthQuery,
      args: ({ props }) => (props.activeNav === "diagnostics" ? { refresh: 0 } : undefined)
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) => ({
        refresh: model.balanceRefresh,
        teamId: props.activeTeamId ?? null,
        timeZone: resolveActiveUsageTimeZone(model.timeZonePref)
      })
    },
    personalUsage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) =>
        props.activeTeamId !== null && props.activeTeamId !== undefined
          ? {
              refresh: model.balanceRefresh,
              teamId: null,
              timeZone: resolveActiveUsageTimeZone(model.timeZonePref)
            }
          : undefined
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    openAdvancedIds: [] as Array<string>,
    notifyApprovals: true,
    notifyCompleted: true,
    notifyMentions: true,
    bareModelMode: false,
    disabledExtensionIds: [] as Array<string>,
    balanceRefresh: 0,
    connectingGithub: false,
    timeZonePref: readStoredUsageTimeZonePreference()
  }),
  subscriptions: ({ model, props }) => {
    if (
      typeof window === "undefined" ||
      (props.activeNav !== "usage" && props.activeNav !== "billing")
    ) {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof SettingsPageMessage.Type>> = []
    if (model.balanceRefresh === 0) {
      subs.push(
        Subscription.make(
          "settings/console-mount-refresh",
          Stream.make(SettingsPageMessage.RefreshedBalance())
        )
      )
    }
    subs.push(
      Subscription.make(
        "settings/console-focus-refresh",
        Stream.callback<typeof SettingsPageMessage.Type>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const onWake = () => {
                if (typeof document !== "undefined" && document.visibilityState === "hidden") return
                Queue.offerUnsafe(queue, SettingsPageMessage.RefreshedBalance())
              }
              window.addEventListener("focus", onWake)
              document.addEventListener("visibilitychange", onWake)
              return () => {
                window.removeEventListener("focus", onWake)
                document.removeEventListener("visibilitychange", onWake)
              }
            }),
            (cleanup) => Effect.sync(cleanup)
          )
        )
      )
    )
    return subs
  },
  update: {
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(SettingsPageEmit.ToggledSidebar()),
    SelectedNav: ($, { nav }) =>
      (nav === "usage" || nav === "billing"
        ? $.evolve({ balanceRefresh: ++nextUsageRefreshToken })
        : $
      ).run(Command.map(Router.push(AppRoute, routeForSettingsNav(nav)), () => Component.noop)),
    SelectedTeam: ($, { teamId }) =>
      $.evolve({ balanceRefresh: ++nextUsageRefreshToken }).emit(
        SettingsPageEmit.SelectedTeam({ teamId })
      ),
    ClickedBack: ($) =>
      $.run(Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)),
    ClickedLogOut: ($) => $.emit(SettingsPageEmit.RequestedSignOut()),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ openAdvancedIds: toggleSettingsAdvanced($.model.openAdvancedIds, id, open) }),
    ToggledNotifyApprovals: ($, { checked }) => $.evolve({ notifyApprovals: checked }),
    ToggledNotifyCompleted: ($, { checked }) => $.evolve({ notifyCompleted: checked }),
    ToggledNotifyMentions: ($, { checked }) => $.evolve({ notifyMentions: checked }),
    ToggledBareModelMode: ($, { checked }) =>
      $.evolve({
        bareModelMode: checked,
        disabledExtensionIds: checked ? EXTENSION_PACK_ITEMS.map((item) => item.id) : []
      }),
    ToggledExtensionPack: ($, { id, enabled }) => {
      const nextSet = new Set($.model.disabledExtensionIds)
      if (enabled) nextSet.delete(id)
      else nextSet.add(id)
      const nextDisabled = [...nextSet]
      return $.evolve({
        disabledExtensionIds: nextDisabled,
        bareModelMode: nextDisabled.length >= EXTENSION_PACK_ITEMS.length
      })
    },
    ResetExtensionDefaults: ($) =>
      $.evolve({
        bareModelMode: false,
        disabledExtensionIds: []
      }),
    RefreshedBalance: ($) => $.evolve({ balanceRefresh: ++nextUsageRefreshToken }),
    ClickedConnectGitHub: ($) =>
      $.evolve({ connectingGithub: true }).run(
        ConnectGitHubOAuthCmd.make({ returnTo: "/settings/accounts" })
      ),
    ChangedTimeZone: ($, { timeZone }) => {
      const stored = writeStoredUsageTimeZonePreference(timeZone)
      return $.evolve({
        timeZonePref: stored,
        balanceRefresh: ++nextUsageRefreshToken
      })
    }
  },
  view: (h, model) => {
    const props = h.props
    const auth = AsyncResult.isSuccess(h.queries.auth) ? h.queries.auth.value : null
    const balance = AsyncResult.isSuccess(h.queries.balance) ? h.queries.balance.value.balance : null
    const personalBalance = AsyncResult.isSuccess(h.queries.personalBalance)
      ? h.queries.personalBalance.value.balance
      : null
    const teams = AsyncResult.isSuccess(h.queries.teams) ? h.queries.teams.value.teams : []
    const health = AsyncResult.isSuccess(h.queries.health) ? h.queries.health.value : null
    const teamOrActiveUsage = AsyncResult.isSuccess(h.queries.usage) ? h.queries.usage.value : null
    const personalUsage = AsyncResult.isSuccess(h.queries.personalUsage)
      ? h.queries.personalUsage.value
      : null

    const nowMs = Date.now()
    const { creditsMicros: teamOrActiveCreditsMicros } = resolveEffectiveCredits({
      accountBalance: balance,
      usageSummary: teamOrActiveUsage,
      nowMs
    })
    const { creditsMicros: personalCreditsMicros } = resolveEffectiveCredits({
      accountBalance: personalBalance,
      usageSummary: personalUsage,
      nowMs
    })
    const teamOrActiveTokens =
      teamOrActiveUsage?.lifetimeTokens ?? teamOrActiveUsage?.todayTokens ?? 0
    const personalTokens = personalUsage?.lifetimeTokens ?? personalUsage?.todayTokens ?? 0
    const usingPersonalBillingFallback =
      props.activeTeamId !== null &&
      props.activeTeamId !== undefined &&
      teamOrActiveCreditsMicros <= 0 &&
      teamOrActiveTokens === 0 &&
      (personalCreditsMicros > 0 || personalTokens > 0)

    const usage = usingPersonalBillingFallback ? personalUsage : teamOrActiveUsage
    const creditsMicros = usingPersonalBillingFallback
      ? personalCreditsMicros
      : teamOrActiveCreditsMicros
    const lifetimeTokens = usage?.lifetimeTokens ?? usage?.todayTokens ?? 0
    const lifetimeInputTokens = usage?.lifetimeInputTokens ?? usage?.todayInputTokens ?? 0
    const lifetimeOutputTokens = usage?.lifetimeOutputTokens ?? usage?.todayOutputTokens ?? 0
    const lifetimeReasoningTokens = Math.min(
      lifetimeOutputTokens,
      usage?.lifetimeReasoningTokens ?? usage?.todayReasoningTokens ?? 0
    )
    const lifetimeCachedTokens = usage?.lifetimeCachedTokens ?? usage?.todayCachedTokens ?? 0
    const lifetimeRequests = usage?.lifetimeRequests ?? 0
    const lifetimeUsdMicros = usage?.lifetimeUsdMicros ?? usage?.monthUsdMicros ?? 0
    const monthUsdMicros = usage?.monthUsdMicros ?? 0
    const creditsLabel = formatUsdCredits(creditsMicros)

    const rawName = (auth?.label || props.userName || "").trim()
    const displayName = rawName.length > 0 ? rawName : "Account"
    const displayEmail = auth?.email ?? props.userEmail ?? "—"
    const displayAccountId = auth?.accountId ?? props.accountId ?? "—"
    const githubConnected = auth?.checked ? auth.githubConnected : props.githubConnected === true
    const githubLogin = auth?.checked ? auth.githubLogin : (props.githubLogin ?? null)
    const activeTimeZone = resolveActiveUsageTimeZone(model.timeZonePref)
    const apiConsoleOnly = props.apiConsoleOnly === true || auth?.apiConsoleOnly === true
    const apiConsoleLaunch = props.apiConsoleLaunch === true || auth?.apiConsoleLaunch === true
    const useConsoleShell =
      props.activeNav === "console" ||
      apiConsoleOnly ||
      (apiConsoleLaunch && isApiConsoleTab(props.activeNav))

    const content =
      props.activeNav === "console"
        ? ConsoleHomeQuickstart(h, {
            planLabel:
              creditsMicros > 0 || (props.activeTeamId !== null && props.activeTeamId !== undefined)
                ? "Pro"
                : "Free / Local",
            creditsMicros,
            todayTokens: usage?.todayTokens ?? 0,
            todayUsdMicros: usage?.todayUsdMicros ?? 0
          })
        : isConsoleSection(props.activeNav)
      ? SettingsConsolePanel(h, {
          key: `settings-console-${props.activeNav}`,
          props: {
            section: props.activeNav,
            activeTeamId: props.activeTeamId ?? null,
            teams: teams.map((t) => ({
              id: t.id,
              name: t.name,
              plan: t.plan,
              memberCount: t.memberCount,
              role: t.role
            })),
            displayName,
            email: displayEmail,
            accountId: displayAccountId,
            balanceUsdMicros: creditsMicros,
            monthSpendUsdMicros: monthUsdMicros,
            timeZonePref: model.timeZonePref,
            activeTimeZone,
            openAdvancedIds: [...model.openAdvancedIds],
            usageHourlySeries: [...(usage?.hourlySeries ?? [])],
            usageDailySeries: [...(usage?.dailySeries ?? [])],
            usageByModel: [...(usage?.byModel ?? [])],
            lifetimeTokens,
            lifetimeInputTokens,
            lifetimeOutputTokens,
            lifetimeReasoningTokens,
            lifetimeCachedTokens,
            lifetimeRequests,
            lifetimeUsdMicros
          },
          onEmit: {
            ChangedTimeZone: ({ timeZone }) => SettingsPageMessage.ChangedTimeZone({ timeZone }),
            ToggledAdvanced: ({ id, open }) => SettingsPageMessage.ToggledAdvanced({ id, open }),
            RequestedRefreshBalance: () => SettingsPageMessage.RefreshedBalance(),
            RequestedNav: ({ nav }) => {
              const decoded = Schema.decodeUnknownOption(SettingsNavSchema)(nav)
              return SettingsPageMessage.SelectedNav({
                nav: decoded._tag === "Some" ? decoded.value : "general"
              })
            },
            SelectedTeam: ({ teamId }) => SettingsPageMessage.SelectedTeam({ teamId }),
            RequestedSignOut: () => SettingsPageMessage.ClickedLogOut()
          }
        })
      : props.activeNav === "accounts"
          ? h.div.class("oa-settings-stack").children(
              SettingsSection(h, {
                key: "connected-accounts",
                title: "Connected accounts",
                rows: [
                  SettingsRow(h, {
                    key: "github",
                    icon: "git-branch",
                    pair: {
                      primary: "GitHub",
                      muted: githubConnected
                        ? githubLogin
                          ? `@${githubLogin}`
                          : "Connected"
                        : "Not connected"
                    },
                    control: Button(h, {
                      variant: githubConnected ? "ghost" : "outline",
                      color: "secondary",
                      size: "xs",
                      loading: model.connectingGithub,
                      disabled: model.connectingGithub,
                      attrs: { "data-testid": "settings-accounts-github-connect" },
                      onClick: SettingsPageMessage.ClickedConnectGitHub(),
                      children: model.connectingGithub
                        ? "Connecting…"
                        : githubConnected
                          ? "Reconnect"
                          : "Connect"
                    })
                  }),
                  ...(!apiConsoleOnly
                    ? [
                        SettingsRow(h, {
                          key: "desktop",
                          icon: "laptop",
                          pair: {
                            primary: "Local runtime",
                            muted: "Desktop app"
                          },
                          control: ButtonLink(h, {
                            href: "/download",
                            variant: "outline",
                            color: "secondary",
                            size: "xs",
                            children: "Download"
                          })
                        })
                      ]
                    : [])
                ]
              }),
              hasElectronIdeBridge()
                ? DesktopMobilePairingSection(h, {
                    key: "settings-desktop-mobile-pairing",
                    props: {}
                  })
                : null
            )
          : props.activeNav === "notifications"
            ? h.div.class("oa-settings-stack").children(
                SettingsSection(h, {
                  key: "notifications-prefs",
                  title: "Alerts",
                  rows: [
                    SettingsRow(h, {
                      key: "approvals",
                      pair: { primary: "Approvals", muted: "Needs your ok" },
                      control: Switch(h, {
                        checked: model.notifyApprovals,
                        ariaLabel: "Approval alerts",
                        onCheckedChange: (checked) =>
                          SettingsPageMessage.ToggledNotifyApprovals({ checked })
                      })
                    }),
                    SettingsRow(h, {
                      key: "completed",
                      pair: { primary: "Completed runs", muted: "When agents finish" },
                      control: Switch(h, {
                        checked: model.notifyCompleted,
                        ariaLabel: "Completed run alerts",
                        onCheckedChange: (checked) =>
                          SettingsPageMessage.ToggledNotifyCompleted({ checked })
                      })
                    }),
                    SettingsRow(h, {
                      key: "mentions",
                      pair: { primary: "Mentions", muted: "Team threads" },
                      control: Switch(h, {
                        checked: model.notifyMentions,
                        ariaLabel: "Mention alerts",
                        onCheckedChange: (checked) =>
                          SettingsPageMessage.ToggledNotifyMentions({ checked })
                      })
                    })
                  ]
                })
              )
            : props.activeNav === "extensions"
              ? h.div.class("oa-settings-stack").children(
                  SettingsSection(h, {
                    key: "extensions-mode",
                    title: "Mode",
                    rows: [
                      SettingsRow(h, {
                        key: "bare-model",
                        pair: {
                          primary: "Bare model",
                          muted: model.bareModelMode ? "Zero prompts" : "Standard packs"
                        },
                        control: Switch(h, {
                          checked: model.bareModelMode,
                          ariaLabel: "Bare model mode",
                          onCheckedChange: (checked) =>
                            SettingsPageMessage.ToggledBareModelMode({ checked })
                        })
                      }),
                      SettingsRow(h, {
                        key: "reset-defaults",
                        pair: {
                          primary: "Defaults",
                          muted: "Restore standard"
                        },
                        control: Button(h, {
                          variant: "outline",
                          color: "secondary",
                          size: "xs",
                          attrs: { "data-testid": "settings-extensions-reset" },
                          onClick: SettingsPageMessage.ResetExtensionDefaults(),
                          children: "Reset"
                        })
                      })
                    ]
                  }),
                  SettingsSection(h, {
                    key: "extensions-packs",
                    title: "Packs",
                    rows: EXTENSION_PACK_ITEMS.map((item) => {
                      const enabled = !model.disabledExtensionIds.includes(item.id)
                      return SettingsRow(h, {
                        key: item.id,
                        pair: { primary: item.primary, muted: item.muted },
                        control: Switch(h, {
                          checked: enabled,
                          ariaLabel: item.primary,
                          onCheckedChange: (checked) =>
                            SettingsPageMessage.ToggledExtensionPack({
                              id: item.id,
                              enabled: checked
                            })
                        })
                      })
                    })
                  })
                )
              : props.activeNav === "keybindings"
              ? h.div.class("oa-settings-stack").children(
                  SettingsSection(h, {
                    key: "shortcuts-list",
                    title: "Keyboard",
                    rows: SHORTCUT_ITEMS.map((item) =>
                      SettingsRow(h, {
                        key: item.id,
                        label: item.label,
                        control: h.kbd.class("oa-kbd").children(item.keys)
                      })
                    )
                  })
                )
              : h.div.class("oa-settings-stack").children(
                  SettingsSection(h, {
                    key: "diagnostics-health",
                    title: "Control plane",
                    rows: [
                      SettingsRow(h, {
                        key: "status",
                        ring: {
                          state: health?.ok ? "semantic" : "working",
                          ...(health?.ok ? { tone: "ok" as const } : {}),
                          size: 10
                        },
                        pair: {
                          primary: "Status",
                          muted: health?.ok ? "Online" : "Checking"
                        }
                      }),
                      SettingsRow(h, {
                        key: "storage",
                        pair: {
                          primary: "Storage",
                          muted: health?.storageMode ?? "—"
                        }
                      }),
                      SettingsRow(h, {
                        key: "runtime",
                        pair: {
                          primary: "Runtime",
                          muted: health?.workerLabel ?? "—"
                        }
                      })
                    ]
                  })
                )

    const isWide =
      props.activeNav === "console" ||
      props.activeNav === "billing" ||
      props.activeNav === "api-keys" ||
      props.activeNav === "usage"

    return WorkspaceSettingsShell(h, {
      activeNav: props.activeNav,
      pageTitle: PAGE_TITLES[props.activeNav],
      sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
      ...(useConsoleShell
        ? {
            brandLabel: "API Console",
            navGroups: API_CONSOLE_NAV_GROUPS,
            hideBackLink: true
          }
        : {}),
      wide: isWide,
      creditsLabel,
      standalone: true,
      onBack: SettingsPageMessage.ClickedBack(),
      onToggleSidebar: SettingsPageMessage.ToggledSidebar(),
      onSelectNav: (nav) => SettingsPageMessage.SelectedNav({ nav }),
      onLogOut: SettingsPageMessage.ClickedLogOut(),
      children: content
    })
  }
})
