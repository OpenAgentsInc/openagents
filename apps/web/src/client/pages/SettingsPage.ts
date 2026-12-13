import { Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { CONNECTOR_CATALOG } from "@openagentsinc/shared/project-connectors.ts"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  Button,
  ButtonLink,
  type IconName,
  SettingsAdvanced,
  SettingsRow,
  SettingsSection,
  Switch,
  toggleSettingsAdvanced,
  WorkspaceSettingsShell,
  type SettingsNavId
} from "@openagentsinc/ui"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  HealthQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"

const SettingsNavSchema = Schema.Literals([
  "general",
  "accounts",
  "connectors",
  "usage",
  "notifications",
  "keybindings",
  "diagnostics"
])

export const settingsNavFromRoute = (route: AppRoute): SettingsNavId => {
  switch (route._tag) {
    case "SettingsAccounts":
      return "accounts"
    case "SettingsConnectors":
      return "connectors"
    case "SettingsUsage":
      return "usage"
    case "SettingsNotifications":
      return "notifications"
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
    case "accounts":
      return AppRoute.SettingsAccounts()
    case "connectors":
      return AppRoute.SettingsConnectors()
    case "usage":
      return AppRoute.SettingsUsage()
    case "notifications":
      return AppRoute.SettingsNotifications()
    case "keybindings":
      return AppRoute.SettingsKeybindings()
    case "diagnostics":
      return AppRoute.SettingsDiagnostics()
    default:
      return AppRoute.Settings()
  }
}

const PAGE_TITLES: Record<SettingsNavId, string> = {
  general: "General",
  accounts: "Accounts",
  connectors: "Connectors",
  usage: "Usage",
  notifications: "Notifications",
  keybindings: "Shortcuts",
  diagnostics: "Diagnostics"
}

let nextUsageRefreshToken = 1

const formatCompactTokens = (count: number): string => {
  const safe = Math.max(0, Math.trunc(count))
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(2)}B`
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M`
  if (safe >= 10_000) return `${(safe / 1_000).toFixed(1)}K`
  return safe.toLocaleString()
}

const connectorIconName = (raw: string): IconName => {
  switch (raw) {
    case "folder":
    case "activity":
    case "git-branch":
    case "layers":
    case "zap":
    case "cloud":
    case "database":
    case "palette":
    case "message-square":
    case "file-text":
    case "globe":
    case "bell":
    case "plug":
      return raw
    case "check-square":
      return "check"
    default:
      return "plug"
  }
}

const SHORTCUT_ITEMS: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly keys: string
}> = [
  { id: "palette", label: "Command palette", keys: "⌘K" },
  { id: "sidebar", label: "Toggle sidebar", keys: "⌘B" },
  { id: "new-chat", label: "New chat", keys: "⌘N" },
  { id: "settings", label: "Settings", keys: "⌘," },
  { id: "find", label: "Find in thread", keys: "⌘F" }
]

export const SettingsPageProps = Schema.Struct({
  activeNav: SettingsNavSchema,
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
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
  balanceRefresh: Schema.Number
})

const SettingsPageMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedNav: { nav: SettingsNavSchema },
  ClickedBack: {},
  ClickedLogOut: {},
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  ToggledNotifyApprovals: { checked: Schema.Boolean },
  ToggledNotifyCompleted: { checked: Schema.Boolean },
  ToggledNotifyMentions: { checked: Schema.Boolean },
  RefreshedBalance: {}
})

const SettingsPageEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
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
    teams: {
      query: TeamsQuery,
      args: () => ({ refresh: 0 })
    },
    health: {
      query: HealthQuery,
      args: ({ props }) => (props.activeNav === "diagnostics" ? { refresh: 0 } : undefined)
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) =>
        props.activeNav === "usage"
          ? { refresh: model.balanceRefresh, teamId: props.activeTeamId ?? null }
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
    balanceRefresh: 0
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined" || props.activeNav !== "usage" || model.balanceRefresh > 0) {
      return []
    }
    return [
      Subscription.make(
        "settings/usage-mount-refresh",
        Stream.make(SettingsPageMessage.RefreshedBalance())
      )
    ]
  },
  update: {
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(SettingsPageEmit.ToggledSidebar()),
    SelectedNav: ($, { nav }) =>
      (nav === "usage" ? $.evolve({ balanceRefresh: ++nextUsageRefreshToken }) : $).run(
        Command.map(Router.push(AppRoute, routeForSettingsNav(nav)), () => Component.noop)
      ),
    ClickedBack: ($) =>
      $.run(Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)),
    ClickedLogOut: ($) => $.emit(SettingsPageEmit.RequestedSignOut()),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ openAdvancedIds: toggleSettingsAdvanced($.model.openAdvancedIds, id, open) }),
    ToggledNotifyApprovals: ($, { checked }) => $.evolve({ notifyApprovals: checked }),
    ToggledNotifyCompleted: ($, { checked }) => $.evolve({ notifyCompleted: checked }),
    ToggledNotifyMentions: ($, { checked }) => $.evolve({ notifyMentions: checked }),
    RefreshedBalance: ($) => $.evolve({ balanceRefresh: ++nextUsageRefreshToken })
  },
  view: (h, model) => {
    const props = h.props
    const auth = AsyncResult.isSuccess(h.queries.auth) ? h.queries.auth.value : null
    const balance = AsyncResult.isSuccess(h.queries.balance) ? h.queries.balance.value.balance : null
    const teams = AsyncResult.isSuccess(h.queries.teams) ? h.queries.teams.value.teams : []
    const health = AsyncResult.isSuccess(h.queries.health) ? h.queries.health.value : null
    const usage = AsyncResult.isSuccess(h.queries.usage) ? h.queries.usage.value : null

    const { creditsMicros } = resolveEffectiveCredits({
      accountBalance: balance,
      usageSummary: usage,
      nowMs: Date.now()
    })
    const lifetimeTokens = usage?.lifetimeTokens ?? usage?.todayTokens ?? 0
    const lifetimeInputTokens = usage?.lifetimeInputTokens ?? usage?.todayInputTokens ?? 0
    const lifetimeOutputTokens = usage?.lifetimeOutputTokens ?? usage?.todayOutputTokens ?? 0
    const lifetimeReasoningTokens = Math.min(
      lifetimeOutputTokens,
      usage?.lifetimeReasoningTokens ?? usage?.todayReasoningTokens ?? 0
    )
    const lifetimeVisibleOutputTokens = Math.max(0, lifetimeOutputTokens - lifetimeReasoningTokens)
    const lifetimeCachedTokens = usage?.lifetimeCachedTokens ?? usage?.todayCachedTokens ?? 0
    const lifetimeRequests = usage?.lifetimeRequests ?? 0
    const lifetimeUsdMicros = usage?.lifetimeUsdMicros ?? usage?.monthUsdMicros ?? 0
    const todayTokens = usage?.todayTokens ?? 0
    const todayUsdMicros = usage?.todayUsdMicros ?? 0
    const monthUsdMicros = usage?.monthUsdMicros ?? 0
    const activeRuns = usage?.activeRuns ?? 0
    const cacheHitPct =
      lifetimeInputTokens > 0
        ? Math.min(100, Math.round((lifetimeCachedTokens / lifetimeInputTokens) * 100))
        : null
    const thinkingPct =
      lifetimeOutputTokens > 0 && lifetimeReasoningTokens > 0
        ? Math.min(100, Math.round((lifetimeReasoningTokens / lifetimeOutputTokens) * 100))
        : null
    const creditsLabel = formatUsdCredits(creditsMicros)
    const activeTeam =
      props.activeTeamId !== null && props.activeTeamId !== undefined
        ? (teams.find((t) => t.id === props.activeTeamId) ?? null)
        : null
    const workspaceName = activeTeam?.name ?? "Personal"
    const rawName = (auth?.label || props.userName || "").trim()
    const displayName = rawName.length > 0 ? rawName : "Account"
    const displayEmail = auth?.email ?? props.userEmail ?? "—"
    const displayAccountId = auth?.accountId ?? props.accountId ?? "—"
    const githubConnected = auth?.checked ? auth.githubConnected : props.githubConnected === true
    const githubLogin = auth?.checked ? auth.githubLogin : (props.githubLogin ?? null)

    const content =
      props.activeNav === "connectors"
        ? h.div
            .class("oa-settings-stack")
            .attrs({ "data-testid": "settings-connectors-page" })
            .children(
              SettingsSection(h, {
                key: "connectors-native",
                title: "Connected",
                rows: [
                  SettingsRow(h, {
                    key: "connector-github",
                    icon: "git-branch",
                    pair: {
                      primary: "GitHub",
                      muted: githubConnected
                        ? githubLogin
                          ? `@${githubLogin}`
                          : "Connected"
                        : "Not connected"
                    },
                    control: ButtonLink(h, {
                      href: "/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors",
                      variant: githubConnected ? "ghost" : "outline",
                      color: "secondary",
                      size: "xs",
                      children: githubConnected ? "Reconnect" : "Connect"
                    })
                  })
                ]
              }),
              SettingsSection(h, {
                key: "connectors-catalog",
                title: "Available connectors",
                rows: CONNECTOR_CATALOG.filter((entry) => entry.slug !== "github").map((entry) =>
                  SettingsRow(h, {
                    key: `connector-${entry.slug}`,
                    icon: connectorIconName(entry.icon),
                    pair: {
                      primary: entry.name,
                      muted: entry.category
                    },
                    control: ButtonLink(h, {
                      href: "/projects",
                      variant: "outline",
                      color: "secondary",
                      size: "xs",
                      children: "Configure"
                    })
                  })
                )
              })
            )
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
                    muted:
                      githubConnected
                        ? githubLogin
                          ? `@${githubLogin}`
                          : "Connected"
                        : "Not connected"
                  },
                  control: ButtonLink(h, {
                    href: "/api/auth/github/connect?return_to=%2Fsettings%2Faccounts",
                    variant: githubConnected ? "ghost" : "outline",
                    color: "secondary",
                    size: "xs",
                    children: githubConnected ? "Reconnect" : "Connect"
                  })
                }),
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
            })
          )
        : props.activeNav === "usage"
          ? h.div
              .class("oa-settings-stack")
              .attrs({ "data-testid": "settings-usage-page" })
              .children(
                h.div.class("oa-usage-stats").children(
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Lifetime tokens"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "usage-lifetime-tokens" })
                      .children(lifetimeTokens.toLocaleString()),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(
                        lifetimeReasoningTokens > 0
                          ? `${formatCompactTokens(lifetimeInputTokens)} in, ${formatCompactTokens(lifetimeVisibleOutputTokens)} out, ${formatCompactTokens(lifetimeReasoningTokens)} thinking`
                          : `${formatCompactTokens(lifetimeInputTokens)} in · ${formatCompactTokens(lifetimeOutputTokens)} out`
                      )
                  ),
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Today"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "usage-today-tokens" })
                      .children(todayTokens.toLocaleString()),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(`${formatUsdCredits(todayUsdMicros)} spent`)
                  ),
                  h.div.class("oa-usage-stat-card").children(
                    h.span.class("oa-usage-stat-label").children("Credits"),
                    h.span
                      .class("oa-usage-stat-value")
                      .attrs({ "data-testid": "usage-credits-balance" })
                      .children(creditsLabel),
                    h.span
                      .class("oa-usage-stat-sub")
                      .children(`${formatUsdCredits(monthUsdMicros)} this month`)
                  )
                ),
                SettingsSection(h, {
                  key: "usage-lifetime",
                  title: "Lifetime",
                  rows: [
                    SettingsRow(h, {
                      key: "lifetime-total",
                      icon: "gauge",
                      pair: {
                        primary: "Total tokens",
                        muted: lifetimeTokens.toLocaleString()
                      }
                    }),
                    SettingsRow(h, {
                      key: "lifetime-input",
                      pair: {
                        primary: "Input tokens",
                        muted: lifetimeInputTokens.toLocaleString()
                      }
                    }),
                    SettingsRow(h, {
                      key: "lifetime-output",
                      pair: {
                        primary: "Output tokens",
                        muted: lifetimeVisibleOutputTokens.toLocaleString()
                      }
                    }),
                    SettingsRow(h, {
                      key: "lifetime-thinking",
                      pair: {
                        primary: "Thinking tokens",
                        muted:
                          thinkingPct !== null
                            ? `${lifetimeReasoningTokens.toLocaleString()} (${thinkingPct}% of output)`
                            : lifetimeReasoningTokens.toLocaleString()
                      },
                      control: h.span.class("oa-usage-stat-sub").children("Billed as output")
                    }),
                    SettingsRow(h, {
                      key: "lifetime-cached",
                      pair: {
                        primary: "Cached tokens",
                        muted:
                          cacheHitPct !== null
                            ? `${lifetimeCachedTokens.toLocaleString()} (${cacheHitPct}% hit)`
                            : lifetimeCachedTokens.toLocaleString()
                      }
                    }),
                    SettingsRow(h, {
                      key: "lifetime-requests",
                      pair: {
                        primary: "Requests",
                        muted: lifetimeRequests.toLocaleString()
                      }
                    }),
                    SettingsRow(h, {
                      key: "lifetime-spend",
                      pair: {
                        primary: "Lifetime spend",
                        muted: formatUsdCredits(lifetimeUsdMicros)
                      }
                    })
                  ]
                }),
                SettingsSection(h, {
                  key: "credits-balance",
                  title: "Billing",
                  rows: [
                    SettingsRow(h, {
                      key: "balance",
                      icon: "credit-card",
                      pair: {
                        primary: "Available credits",
                        muted: creditsLabel
                      },
                      control: ButtonLink(h, {
                        href: "/pricing",
                        variant: "solid",
                        color: "primary",
                        size: "xs",
                        children: "Add credits"
                      })
                    }),
                    SettingsRow(h, {
                      key: "active-runs",
                      pair: {
                        primary: "Active runs",
                        muted: String(activeRuns)
                      },
                      control: Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        onClick: SettingsPageMessage.RefreshedBalance(),
                        children: "Refresh"
                      })
                    }),
                    SettingsRow(h, {
                      key: "workspace-billing",
                      pair: {
                        primary: "Workspace",
                        muted: workspaceName
                      }
                    })
                  ]
                })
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
              : props.activeNav === "diagnostics"
                ? h.div.class("oa-settings-stack").children(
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
                : h.div.class("oa-settings-stack").children(
                    SettingsSection(h, {
                      key: "profile",
                      title: "Profile",
                      rows: [
                        SettingsRow(h, {
                          key: "name",
                          ring: { state: "person", size: 12 },
                          pair: { primary: "Name", muted: displayName }
                        }),
                        SettingsRow(h, {
                          key: "email",
                          pair: { primary: "Email", muted: displayEmail }
                        }),
                        SettingsRow(h, {
                          key: "workspace",
                          pair: { primary: "Workspace", muted: workspaceName }
                        }),
                        SettingsRow(h, {
                          key: "session",
                          pair: { primary: "Session", muted: "Signed in" },
                          control: Button(h, {
                            variant: "outline",
                            color: "secondary",
                            size: "xs",
                            onClick: SettingsPageMessage.ClickedLogOut(),
                            children: "Log out"
                          })
                        })
                      ],
                      after: [
                        SettingsAdvanced(h, {
                          id: "account-meta",
                          openIds: model.openAdvancedIds,
                          onToggle: (id, open) => SettingsPageMessage.ToggledAdvanced({ id, open }),
                          rows: [
                            SettingsRow(h, {
                              key: "account-id",
                              pair: {
                                primary: "Account ID",
                                muted: displayAccountId
                              }
                            })
                          ]
                        })
                      ]
                    })
                  )

    return WorkspaceSettingsShell(h, {
      activeNav: props.activeNav,
      pageTitle: PAGE_TITLES[props.activeNav],
      sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
      creditsLabel,
      standalone: true,
      testId: "settings-page",
      onBack: SettingsPageMessage.ClickedBack(),
      onToggleSidebar: SettingsPageMessage.ToggledSidebar(),
      onSelectNav: (nav) => SettingsPageMessage.SelectedNav({ nav }),
      onLogOut: SettingsPageMessage.ClickedLogOut(),
      children: content
    })
  }
})
