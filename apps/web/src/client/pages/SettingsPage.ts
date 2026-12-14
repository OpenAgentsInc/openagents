import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  readStoredUsageTimeZonePreference,
  resolveActiveUsageTimeZone,
  USAGE_TIME_ZONE_OPTIONS,
  writeStoredUsageTimeZonePreference
} from "@openagentsinc/shared/usage.ts"
import {
  Button,
  ButtonLink,
  SettingsAdvanced,
  SettingsRow,
  SettingsSection,
  Switch,
  toggleSettingsAdvanced,
  UsageTimeChart,
  WorkspaceSettingsShell,
  type SettingsNavId
} from "@openagentsinc/ui"
import { ConnectGitHubOAuthCmd } from "../commands/settingsConnectorsCommands.ts"
import { SettingsConnectorsPanel } from "../components/SettingsConnectorsPanel.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  HealthQuery,
  ProjectsQuery,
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

const UsageChartPeriodSchema = Schema.Literals(["24h", "7d", "30d", "90d"])
const UsageChartMetricSchema = Schema.Literals(["tokens", "spend", "requests"])

const SettingsPageModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  openAdvancedIds: Schema.Array(Schema.String),
  notifyApprovals: Schema.Boolean,
  notifyCompleted: Schema.Boolean,
  notifyMentions: Schema.Boolean,
  balanceRefresh: Schema.Number,
  connectingGithub: Schema.Boolean,
  usageChartPeriod: UsageChartPeriodSchema,
  usageChartMetric: UsageChartMetricSchema,
  selectedUsageBucketMs: Schema.NullOr(Schema.Number),
  timeZonePref: Schema.String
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
  RefreshedBalance: {},
  ClickedConnectGitHub: {},
  SelectedUsagePeriod: { period: UsageChartPeriodSchema },
  SelectedUsageMetric: { metric: UsageChartMetricSchema },
  SelectedUsageBucket: { bucketStartMs: Schema.NullOr(Schema.Number) },
  ChangedTimeZone: { timeZone: Schema.String }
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
    personalBalance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) =>
        props.activeTeamId !== null && props.activeTeamId !== undefined
          ? { refresh: model.balanceRefresh, teamId: null }
          : undefined
    },
    teams: {
      query: TeamsQuery,
      args: () => ({ refresh: 0 })
    },
    projects: {
      query: ProjectsQuery,
      args: ({ props }) =>
        props.activeNav === "connectors"
          ? { refresh: 0, teamId: props.activeTeamId ?? null }
          : undefined
    },
    health: {
      query: HealthQuery,
      args: ({ props }) => (props.activeNav === "diagnostics" ? { refresh: 0 } : undefined)
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) =>
        props.activeNav === "usage"
          ? {
              refresh: model.balanceRefresh,
              teamId: props.activeTeamId ?? null,
              timeZone: resolveActiveUsageTimeZone(model.timeZonePref)
            }
          : undefined
    },
    personalUsage: {
      query: UsageSummaryQuery,
      args: ({ model, props }) =>
        props.activeNav === "usage" &&
        props.activeTeamId !== null &&
        props.activeTeamId !== undefined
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
    balanceRefresh: 0,
    connectingGithub: false,
    usageChartPeriod: "7d" as const,
    usageChartMetric: "tokens" as const,
    selectedUsageBucketMs: null,
    timeZonePref: readStoredUsageTimeZonePreference()
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined" || props.activeNav !== "usage") {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof SettingsPageMessage.Type>> = []
    if (model.balanceRefresh === 0) {
      subs.push(
        Subscription.make(
          "settings/usage-mount-refresh",
          Stream.make(SettingsPageMessage.RefreshedBalance())
        )
      )
    }
    subs.push(
      Subscription.make(
        "settings/usage-focus-refresh",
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
    RefreshedBalance: ($) => $.evolve({ balanceRefresh: ++nextUsageRefreshToken }),
    ClickedConnectGitHub: ($) =>
      $.evolve({ connectingGithub: true }).run(
        ConnectGitHubOAuthCmd.make({ returnTo: "/settings/accounts" })
      ),
    SelectedUsagePeriod: ($, { period }) =>
      $.evolve({ usageChartPeriod: period, selectedUsageBucketMs: null }),
    SelectedUsageMetric: ($, { metric }) =>
      $.evolve({ usageChartMetric: metric }),
    SelectedUsageBucket: ($, { bucketStartMs }) =>
      $.evolve({ selectedUsageBucketMs: bucketStartMs }),
    ChangedTimeZone: ($, { timeZone }) => {
      const stored = writeStoredUsageTimeZonePreference(timeZone)
      return $.evolve({
        timeZonePref: stored,
        selectedUsageBucketMs: null,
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
    const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value.projects : []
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

    const activeTimeZone = resolveActiveUsageTimeZone(model.timeZonePref)
    const timeZoneSelectOptions = USAGE_TIME_ZONE_OPTIONS.some(
      (opt) => opt.value === model.timeZonePref
    )
      ? USAGE_TIME_ZONE_OPTIONS
      : [
          ...USAGE_TIME_ZONE_OPTIONS,
          { value: model.timeZonePref, label: model.timeZonePref }
        ]
    const renderTimeZoneControl = (testId: string) =>
      h.select
        .class("oa-usage-tz-select")
        .attrs({
          "aria-label": "Timezone",
          "data-testid": testId,
          value: model.timeZonePref
        })
        .on("change", (ev) =>
          SettingsPageMessage.ChangedTimeZone({ timeZone: ev.value || "auto" })
        )
        .children(
          ...timeZoneSelectOptions.map((opt) =>
            h.option
              .key(opt.value)
              .attrs({
                value: opt.value,
                selected: model.timeZonePref === opt.value ? "true" : undefined
              })
              .children(
                opt.value === "auto" ? `Auto (${activeTimeZone})` : opt.label
              )
          )
        )

    const content =
      props.activeNav === "connectors"
        ? SettingsConnectorsPanel(h, {
            key: "settings-connectors-panel",
            props: {
              accountId: auth?.accountId ?? props.accountId ?? null,
              activeTeamId: props.activeTeamId ?? null,
              teams: teams.map((t) => ({ id: t.id, name: t.name })),
              projects: projects.map((p) => ({
                id: p.id,
                name: p.name,
                teamId: p.teamId ?? null
              })),
              githubConnected,
              githubLogin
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
                    muted:
                      githubConnected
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
                UsageTimeChart(h, {
                  hourlySeries: usage?.hourlySeries ?? [],
                  dailySeries: usage?.dailySeries ?? [],
                  period: model.usageChartPeriod,
                  metric: model.usageChartMetric,
                  timeZone: activeTimeZone,
                  selectedBucketMs: model.selectedUsageBucketMs,
                  onSelectPeriod: (period) => SettingsPageMessage.SelectedUsagePeriod({ period }),
                  onSelectMetric: (metric) => SettingsPageMessage.SelectedUsageMetric({ metric }),
                  onSelectBucket: (bucketStartMs) =>
                    SettingsPageMessage.SelectedUsageBucket({ bucketStartMs })
                }),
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
                      key: "usage-timezone",
                      pair: {
                        primary: "Timezone",
                        muted: activeTimeZone
                      },
                      control: renderTimeZoneControl("settings-usage-timezone-select")
                    }),
                    SettingsRow(h, {
                      key: "workspace-billing",
                      pair: {
                        primary: "Workspace",
                        muted: workspaceName
                      }
                    }),
                    ...(usingPersonalBillingFallback
                      ? [
                          SettingsRow(h, {
                            key: "billing-account",
                            pair: {
                              primary: "Billed to",
                              muted: "Personal"
                            }
                          })
                        ]
                      : [])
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
                          key: "timezone",
                          pair: { primary: "Timezone", muted: activeTimeZone },
                          control: renderTimeZoneControl("settings-timezone-select")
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
