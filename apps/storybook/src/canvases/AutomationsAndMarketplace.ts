import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon, type IconName } from "@openagentsinc/ui"
import {
  type BadgeTone,
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type Suite5Screen = "automations" | "marketplace"
export type RruleCadence = "daily" | "weekdays" | "weekly" | "cron"
export type InboxFilter = "unread" | "needs_approval" | "completed"
export type MarketplaceShelf =
  | "Featured"
  | "Code & Git"
  | "Cloud & Infra"
  | "Workspace & Docs"
  | "Security"
export type ToolPolicy = "allow" | "ask" | "deny"

const DAY_SPECS: ReadonlyArray<{ readonly code: string; readonly short: string }> = [
  { code: "MO", short: "M" },
  { code: "TU", short: "T" },
  { code: "WE", short: "W" },
  { code: "TH", short: "T" },
  { code: "FR", short: "F" },
  { code: "SA", short: "S" },
  { code: "SU", short: "S" }
]

const TriageRunSchema = Schema.Struct({
  id: Schema.String,
  routineTitle: Schema.String,
  status: Schema.Literals(["unread", "needs_approval", "completed"]),
  startedAt: Schema.String,
  duration: Schema.String,
  worktree: Schema.String,
  summary: Schema.String,
  logLines: Schema.Array(Schema.String)
})
type TriageRun = typeof TriageRunSchema.Type

const INITIAL_RUNS: ReadonlyArray<TriageRun> = [
  {
    id: "run-409",
    routineTitle: "Morning Canary p99 Regression Sweep",
    status: "unread",
    startedAt: "09:00 CST",
    duration: "18.4s",
    worktree: "openagents/main",
    summary: "Audited 8x H100 shards: warm TTFT 11.8ms p50 (-2.1ms vs yesterday). 0 alerts.",
    logLines: [
      "[09:00:01] schedule=RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9 tz=America/Chicago",
      "[09:00:04] lease=wt-auto-409 skill=@psionic/canary-audit branch=main",
      "[09:00:11] queried 12,400 prefix-cache spans -> hit_ratio=0.946 p50=11.8ms p99=24.1ms",
      "[09:00:19] status=OK summary posted to Triage Inbox (unread)"
    ]
  },
  {
    id: "run-408",
    routineTitle: "Nightly Stale Dependency & Lockfile Audit",
    status: "unread",
    startedAt: "06:00 CST",
    duration: "34.1s",
    worktree: "openagents/wt/storybook-parity",
    summary: "Verified catalog versions across 19 workspace packages; 1 minor patch advisory noted.",
    logLines: [
      "[06:00:02] lease=wt-auto-408 skill=@psionic/dep-hygiene",
      "[06:00:18] scanned pnpm-lock.yaml (1,482 resolved tarballs)",
      "[06:00:36] 0 critical CVEs · 1 optional bump (@storybook/addon-a11y -> latest verified)"
    ]
  },
  {
    id: "run-407",
    routineTitle: "Auto-Draft SQLite WAL Index Migration PR",
    status: "needs_approval",
    startedAt: "Yesterday 21:00",
    duration: "41.8s",
    worktree: "openagents/wt/sqlite-idx",
    summary: "Prepared branch `auto/idx-worktree-heartbeat` (+38 -4). Waiting approval to open GitHub PR.",
    logLines: [
      "[21:00:03] lease=wt-auto-407 skill=@psionic/sqlite-drift-scan",
      "[21:00:22] detected sequential scan on worktree_leases(heartbeat_epoch_ms) above 50k rows",
      "[21:00:39] generated migration 0048_worktree_leases.sql and passed `pnpm test` (42/42)",
      "[21:00:44] PAUSED_FOR_APPROVAL: tool `github.create_pull_request` policy is `ask`"
    ]
  },
  {
    id: "run-406",
    routineTitle: "Weekly Zero-Secret Proxy Policy Attestation",
    status: "completed",
    startedAt: "Mon 09:00",
    duration: "12.0s",
    worktree: "openagents/main",
    summary: "Attested 0 plaintext secrets across 14 active worktrees and 6 MCP connectors.",
    logLines: [
      "[09:00:01] lease=wt-auto-406 skill=@psionic/secret-attestation",
      "[09:00:13] verified host edge vault boundaries (14/14 sandboxes clean) -> COMPLETED"
    ]
  }
]

const McpToolRuleSchema = Schema.Struct({
  toolName: Schema.String,
  description: Schema.String,
  risk: Schema.Literals(["read", "write", "destructive"]),
  policy: Schema.Literals(["allow", "ask", "deny"])
})

const MarketplaceEntrySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["MCP Connector", "Skill Bundle", "Plugin"]),
  shelf: Schema.Literals([
    "Featured",
    "Code & Git",
    "Cloud & Infra",
    "Workspace & Docs",
    "Security"
  ]),
  icon: Schema.String,
  installed: Schema.Boolean,
  enabled: Schema.Boolean,
  oauthIdentity: Schema.NullOr(Schema.String),
  scopes: Schema.Array(Schema.String),
  description: Schema.String,
  tools: Schema.Array(McpToolRuleSchema)
})
type MarketplaceEntry = typeof MarketplaceEntrySchema.Type

const INITIAL_MARKETPLACE: ReadonlyArray<MarketplaceEntry> = [
  {
    id: "mkt-github",
    name: "GitHub App Zero-Secret Connector",
    kind: "MCP Connector",
    shelf: "Code & Git",
    icon: "git-pull-request",
    installed: true,
    enabled: true,
    oauthIdentity: "org:OpenAgentsInc (App #89412)",
    scopes: ["repo:read", "pull_requests:write", "checks:read"],
    description: "Read PR diffs, post inline review comments, and open draft PRs via host-proxied installation tokens.",
    tools: [
      {
        toolName: "github.list_pull_requests",
        description: "List open & draft pull requests with CI check rollups",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "github.get_pull_request_diff",
        description: "Stream unified hunks for a PR head commit",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "github.create_pull_request",
        description: "Open a new draft pull request from an isolated worktree branch",
        risk: "write",
        policy: "ask"
      },
      {
        toolName: "github.merge_pull_request",
        description: "Squash or merge an approved PR into default branch",
        risk: "destructive",
        policy: "deny"
      }
    ]
  },
  {
    id: "mkt-linear",
    name: "Linear Triage & Issue Graph",
    kind: "MCP Connector",
    shelf: "Featured",
    icon: "list-checks",
    installed: true,
    enabled: true,
    oauthIdentity: "workspace:openagents",
    scopes: ["issues:read", "issues:write", "cycles:read"],
    description: "Sync engineering issues, link PRs automatically, and file structured action items from meeting transcripts.",
    tools: [
      {
        toolName: "linear.search_issues",
        description: "Query issues by cycle, assignee, priority, or label",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "linear.create_issue",
        description: "Create a triaged engineering issue with markdown acceptance criteria",
        risk: "write",
        policy: "ask"
      },
      {
        toolName: "linear.archive_project",
        description: "Archive an entire Linear project roadmap",
        risk: "destructive",
        policy: "deny"
      }
    ]
  },
  {
    id: "mkt-cloudflare",
    name: "Cloudflare Workers, KV & D1",
    kind: "MCP Connector",
    shelf: "Cloud & Infra",
    icon: "cloud",
    installed: true,
    enabled: true,
    oauthIdentity: "account:oa-edge-prod",
    scopes: ["workers:read", "d1:read", "workers_tail:read"],
    description: "Tail live edge worker traces, inspect D1 schemas, and stage preview deployments.",
    tools: [
      {
        toolName: "cf.tail_worker_logs",
        description: "Stream structured invocation traces from edge PoPs",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "cf.deploy_preview_worker",
        description: "Publish isolated preview worker alias",
        risk: "write",
        policy: "ask"
      },
      {
        toolName: "cf.drop_d1_table",
        description: "Execute destructive DDL on production D1 database",
        risk: "destructive",
        policy: "deny"
      }
    ]
  },
  {
    id: "mkt-gdocs",
    name: "Google Docs & Drive Sync",
    kind: "Plugin",
    shelf: "Workspace & Docs",
    icon: "file-text",
    installed: true,
    enabled: false,
    oauthIdentity: "christopher@openagents.com",
    scopes: ["drive.readonly", "documents.write"],
    description: "Bidirectional SpacePage <-> Google Docs markdown import/export and comment sync.",
    tools: [
      {
        toolName: "gdocs.export_markdown",
        description: "Export Google Doc tabs cleanly into SpacePage blocks",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "gdocs.apply_batch_update",
        description: "Write tracked edits back to shared Google Doc",
        risk: "write",
        policy: "ask"
      }
    ]
  },
  {
    id: "mkt-semgrep",
    name: "Semgrep & Secret Attestation",
    kind: "Skill Bundle",
    shelf: "Security",
    icon: "shield",
    installed: false,
    enabled: false,
    oauthIdentity: null,
    scopes: ["local_ast:read"],
    description: "Deterministic AST taint rules, zero-secret boundary checks, and supply-chain lockfile verification.",
    tools: [
      {
        toolName: "semgrep.scan_worktree",
        description: "Run offline AST security ruleset on modified files",
        risk: "read",
        policy: "allow"
      }
    ]
  },
  {
    id: "mkt-postgres",
    name: "PostgreSQL Read-Replica Inspector",
    kind: "MCP Connector",
    shelf: "Featured",
    icon: "database",
    installed: true,
    enabled: true,
    oauthIdentity: "role:oa_readonly_analytics",
    scopes: ["pg_catalog:read", "explain_analyze:read"],
    description: "Inspect query plans (`EXPLAIN ANALYZE`) and table cardinality with enforced read-only transactions.",
    tools: [
      {
        toolName: "pg.explain_query",
        description: "Run read-only EXPLAIN (ANALYZE, BUFFERS) inside rolled-back tx",
        risk: "read",
        policy: "allow"
      },
      {
        toolName: "pg.mutate_rows",
        description: "Execute INSERT/UPDATE/DELETE statements",
        risk: "destructive",
        policy: "deny"
      }
    ]
  }
]

export const AutomationsAndMarketplaceProps = Schema.Struct({
  screen: Schema.Literals(["automations", "marketplace"]),
  cadence: Schema.Literals(["daily", "weekdays", "weekly", "cron"]),
  drawerOpen: Schema.Boolean,
  selectedConnectorId: Schema.String
})
export type AutomationsAndMarketplaceProps = typeof AutomationsAndMarketplaceProps.Type

const AutomationsAndMarketplaceModel = Schema.Struct({
  syncedKey: Schema.String,
  screen: Schema.Literals(["automations", "marketplace"]),
  // Automations builder state
  routineName: Schema.String,
  cadence: Schema.Literals(["daily", "weekdays", "weekly", "cron"]),
  activeDays: Schema.Array(Schema.String),
  hour: Schema.Number,
  timezone: Schema.String,
  targetWorktree: Schema.String,
  attachedSkill: Schema.String,
  inboxFilter: Schema.Literals(["unread", "needs_approval", "completed"]),
  selectedRunId: Schema.String,
  runs: Schema.Array(TriageRunSchema),
  // Marketplace + MCP permission drawer state
  searchQuery: Schema.String,
  activeShelf: Schema.Literals([
    "all",
    "Featured",
    "Code & Git",
    "Cloud & Infra",
    "Workspace & Docs",
    "Security"
  ]),
  selectedConnectorId: Schema.String,
  drawerOpen: Schema.Boolean,
  entries: Schema.Array(MarketplaceEntrySchema)
})

const AutomationsAndMarketplaceMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    screen: Schema.Literals(["automations", "marketplace"]),
    cadence: Schema.Literals(["daily", "weekdays", "weekly", "cron"]),
    drawerOpen: Schema.Boolean,
    selectedConnectorId: Schema.String
  },
  SetScreen: { screen: Schema.Literals(["automations", "marketplace"]) },
  SetCadence: { cadence: Schema.Literals(["daily", "weekdays", "weekly", "cron"]) },
  ToggleDay: { dayCode: Schema.String },
  SetHour: { hour: Schema.Number },
  SetTimezone: { tz: Schema.String },
  CycleWorktree: {},
  CycleSkill: {},
  TriggerDryRun: {},
  SetInboxFilter: { filter: Schema.Literals(["unread", "needs_approval", "completed"]) },
  SelectRun: { id: Schema.String },
  ApproveRun: { id: Schema.String },
  MarkRunCompleted: { id: Schema.String },
  UpdateSearch: { value: Schema.String },
  SetShelf: {
    shelf: Schema.Literals([
      "all",
      "Featured",
      "Code & Git",
      "Cloud & Infra",
      "Workspace & Docs",
      "Security"
    ])
  },
  ToggleInstallEntry: { id: Schema.String },
  ToggleEnableEntry: { id: Schema.String },
  OpenPermissionDrawer: { id: Schema.String },
  ClosePermissionDrawer: {},
  ToggleOauthConnection: { id: Schema.String },
  SetToolPolicy: {
    connectorId: Schema.String,
    toolName: Schema.String,
    policy: Schema.Literals(["allow", "ask", "deny"])
  }
})

const buildRruleString = (
  cadence: RruleCadence,
  days: ReadonlyArray<string>,
  hour: number
): string => {
  if (cadence === "daily") {
    return `RRULE:FREQ=DAILY;BYHOUR=${hour};BYMINUTE=0`
  }
  if (cadence === "weekdays") {
    return `RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=${hour}`
  }
  const orderedDays = DAY_SPECS.map((d) => d.code).filter((c) => days.includes(c))
  const byDay = orderedDays.length > 0 ? orderedDays.join(",") : "MO"
  if (cadence === "cron") {
    return `CRON:0 ${hour} * * ${byDay} (RRULE:FREQ=WEEKLY;BYDAY=${byDay};BYHOUR=${hour})`
  }
  return `RRULE:FREQ=WEEKLY;BYDAY=${byDay};BYHOUR=${hour}`
}

const WORKTREE_CHOICES = [
  "openagents/main",
  "openagents/wt/storybook-parity",
  "psionic-code/wt/canary"
] as const

const SKILL_CHOICES = [
  "@psionic/canary-audit",
  "@psionic/pr-triage",
  "@psionic/sqlite-drift-scan"
] as const

export const AutomationsAndMarketplace = Html.component({
  name: "AutomationsAndMarketplace",
  props: AutomationsAndMarketplaceProps,
  model: AutomationsAndMarketplaceModel,
  message: AutomationsAndMarketplaceMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    screen: $.props.screen,
    routineName: "Morning Canary p99 Regression Sweep",
    cadence: $.props.cadence,
    activeDays: ["MO", "TU", "WE", "TH", "FR"],
    hour: 9,
    timezone: "America/Chicago",
    targetWorktree: "openagents/main",
    attachedSkill: "@psionic/canary-audit",
    inboxFilter: "unread",
    selectedRunId: "run-409",
    runs: [...INITIAL_RUNS],
    searchQuery: "",
    activeShelf: "all",
    selectedConnectorId: $.props.selectedConnectorId,
    drawerOpen: $.props.drawerOpen,
    entries: [...INITIAL_MARKETPLACE]
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-automations-mkt-props", [nextKey], ([key]) =>
          Stream.make(
            AutomationsAndMarketplaceMsg.SyncProps({
              syncedKey: key,
              screen: props.screen,
              cadence: props.cadence,
              drawerOpen: props.drawerOpen,
              selectedConnectorId: props.selectedConnectorId
            })
          )
        )
    ]
  },
  update: {
    SyncProps: ($, p) =>
      $.evolve({
        syncedKey: p.syncedKey,
        screen: p.screen,
        cadence: p.cadence,
        drawerOpen: p.drawerOpen,
        selectedConnectorId: p.selectedConnectorId
      }),

    SetScreen: ($, { screen }) => $.evolve({ screen }),

    SetCadence: ($, { cadence }) =>
      $.evolve({
        cadence,
        activeDays:
          cadence === "weekdays"
            ? ["MO", "TU", "WE", "TH", "FR"]
            : cadence === "daily"
              ? ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
              : $.model.activeDays
      }),

    ToggleDay: ($, { dayCode }) => {
      const exists = $.model.activeDays.includes(dayCode)
      const next = exists
        ? $.model.activeDays.filter((d) => d !== dayCode)
        : [...$.model.activeDays, dayCode]
      return $.evolve({
        cadence: "weekly",
        activeDays: next.length > 0 ? next : [dayCode]
      })
    },

    SetHour: ($, { hour }) => $.evolve({ hour }),

    SetTimezone: ($, { tz }) => $.evolve({ timezone: tz }),

    CycleWorktree: ($) => {
      const idx = WORKTREE_CHOICES.indexOf(
        $.model.targetWorktree as (typeof WORKTREE_CHOICES)[number]
      )
      const next = WORKTREE_CHOICES[(idx + 1) % WORKTREE_CHOICES.length] ?? WORKTREE_CHOICES[0]
      return $.evolve({ targetWorktree: next })
    },

    CycleSkill: ($) => {
      const idx = SKILL_CHOICES.indexOf($.model.attachedSkill as (typeof SKILL_CHOICES)[number])
      const next = SKILL_CHOICES[(idx + 1) % SKILL_CHOICES.length] ?? SKILL_CHOICES[0]
      return $.evolve({ attachedSkill: next })
    },

    TriggerDryRun: ($) => {
      const newId = `run-${410 + $.model.runs.length - INITIAL_RUNS.length}`
      const rrule = buildRruleString($.model.cadence, $.model.activeDays, $.model.hour)
      const created: TriageRun = {
        id: newId,
        routineTitle: `${$.model.routineName} (Dry Run)`,
        status: "unread",
        startedAt: "Just now",
        duration: "9.2s",
        worktree: $.model.targetWorktree,
        summary: `Executed ${$.model.attachedSkill} against ${$.model.targetWorktree} · All checks green.`,
        logLines: [
          `[now] schedule=${rrule} tz=${$.model.timezone}`,
          `[now] worktree=${$.model.targetWorktree} skill=${$.model.attachedSkill}`,
          `[now] dry-run verification completed in 9.2s -> 0 regressions`
        ]
      }
      return $.evolve({
        runs: [created, ...$.model.runs],
        inboxFilter: "unread",
        selectedRunId: newId
      })
    },

    SetInboxFilter: ($, { filter }) => {
      const firstMatch = $.model.runs.find((r) => r.status === filter)
      return $.evolve({
        inboxFilter: filter,
        selectedRunId: firstMatch ? firstMatch.id : $.model.selectedRunId
      })
    },

    SelectRun: ($, { id }) => $.evolve({ selectedRunId: id }),

    ApproveRun: ($, { id }) =>
      $.evolve({
        runs: $.model.runs.map((r) =>
          r.id === id
            ? {
                ...r,
                status: "completed" as const,
                logLines: [
                  ...r.logLines,
                  "[approved] User granted `github.create_pull_request` -> Opened Draft PR #14939"
                ]
              }
            : r
        ),
        inboxFilter: "completed"
      }),

    MarkRunCompleted: ($, { id }) =>
      $.evolve({
        runs: $.model.runs.map((r) =>
          r.id === id ? { ...r, status: "completed" as const } : r
        )
      }),

    UpdateSearch: ($, { value }) => $.evolve({ searchQuery: value }),

    SetShelf: ($, { shelf }) => $.evolve({ activeShelf: shelf }),

    ToggleInstallEntry: ($, { id }) =>
      $.evolve({
        entries: $.model.entries.map((e) =>
          e.id === id
            ? { ...e, installed: !e.installed, enabled: !e.installed }
            : e
        )
      }),

    ToggleEnableEntry: ($, { id }) =>
      $.evolve({
        entries: $.model.entries.map((e) =>
          e.id === id ? { ...e, installed: true, enabled: !e.enabled } : e
        )
      }),

    OpenPermissionDrawer: ($, { id }) =>
      $.evolve({ selectedConnectorId: id, drawerOpen: true }),

    ClosePermissionDrawer: ($) => $.evolve({ drawerOpen: false }),

    ToggleOauthConnection: ($, { id }) =>
      $.evolve({
        entries: $.model.entries.map((e) =>
          e.id === id
            ? {
                ...e,
                oauthIdentity: e.oauthIdentity ? null : "org:OpenAgentsInc (Verified OAuth)"
              }
            : e
        )
      }),

    SetToolPolicy: ($, { connectorId, toolName, policy }) =>
      $.evolve({
        entries: $.model.entries.map((e) =>
          e.id === connectorId
            ? {
                ...e,
                tools: e.tools.map((t) =>
                  t.toolName === toolName ? { ...t, policy } : t
                )
              }
            : e
        )
      })
  },
  view: (h, model) =>
    CanvasShell(
      h,
      { testId: "automations-and-marketplace-screen", minHeight: "760px" },
      // Top Product Screen Bar
      h.div
        .style({
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "11px 16px",
          background: DL.surface0,
          borderBottom: `1px solid ${DL.hairline}`
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" })
            .children(
              ToneBadge(h, {
                label:
                  model.screen === "automations"
                    ? "Automations · RRULE"
                    : "Skills & MCP Marketplace",
                tone: model.screen === "automations" ? "ok" : "violet",
                icon: model.screen === "automations" ? "clock" : "sliders"
              }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children(
                  model.screen === "automations"
                    ? "Scheduled Background Routines & Triage Inbox"
                    : "Skills, Plugins & Zero-Secret MCP Connectors"
                )
            ),
          SegmentedGroup(h, {
            value: model.screen,
            onSelect: (screen) => AutomationsAndMarketplaceMsg.SetScreen({ screen }),
            testIdPrefix: "suite5-screen",
            items: [
              { value: "automations", label: "Automations & Inbox", icon: "calendar" },
              { value: "marketplace", label: "Skills & MCP Marketplace", icon: "layers" }
            ]
          })
        ),

      model.screen === "automations"
        ? renderAutomationsBuilderScreen(h, model)
        : renderMarketplaceScreen(h, model)
    )
})

const renderAutomationsBuilderScreen = (
  h: Html.H<typeof AutomationsAndMarketplaceMsg.Type>,
  model: typeof AutomationsAndMarketplaceModel.Type
) => {
  const rruleString = buildRruleString(model.cadence, model.activeDays, model.hour)
  const unreadCount = model.runs.filter((r) => r.status === "unread").length
  const approvalCount = model.runs.filter((r) => r.status === "needs_approval").length
  const completedCount = model.runs.filter((r) => r.status === "completed").length
  const filteredRuns = model.runs.filter((r) => r.status === model.inboxFilter)
  const activeRun =
    model.runs.find((r) => r.id === model.selectedRunId) ??
    filteredRuns[0] ??
    model.runs[0]!

  return h.div
    .attrs({ "data-testid": "automations-builder-view" })
    .style({
      display: "grid",
      gridTemplateColumns: "minmax(340px, 430px) minmax(0, 1fr)",
      flex: "1",
      minHeight: "690px"
    })
    .children(
      // Left Column: Visual RRULE Schedule Chip Picker & Worktree/Skill Config
      h.section
        .style({
          padding: "18px",
          background: DL.surface0,
          borderRight: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "15px"
        })
        .children(
          SectionEyebrow(
            h,
            "Routine Schedule Builder",
            ToneBadge(h, { label: "Active", tone: "ok", icon: "check-circle" })
          ),
          h.div
            .style({
              padding: "11px 12px",
              borderRadius: "9px",
              background: DL.void,
              border: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "4px"
            })
            .children(
              h.span.style({ fontSize: "11px", color: DL.inkMuted }).children("Routine Title"),
              h.span
                .style({ fontSize: "13.5px", fontWeight: "600", color: DL.inkPrimary })
                .children(model.routineName)
            ),

          // Cadence Selector
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "6px" })
            .children(
              SectionEyebrow(h, "Cadence"),
              SegmentedGroup(h, {
                value: model.cadence,
                onSelect: (cadence) => AutomationsAndMarketplaceMsg.SetCadence({ cadence }),
                testIdPrefix: "rrule-cadence",
                items: [
                  { value: "daily", label: "Daily" },
                  { value: "weekdays", label: "Weekdays" },
                  { value: "weekly", label: "Weekly" },
                  { value: "cron", label: "Cron" }
                ]
              })
            ),

          // Interactive M T W T F S S Day Pills
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "6px" })
            .children(
              SectionEyebrow(h, "Days of Week (BYDAY)"),
              h.div
                .style({ display: "flex", gap: "6px" })
                .children(
                  ...DAY_SPECS.map((day) => {
                    const active = model.activeDays.includes(day.code)
                    return h.button
                      .key(day.code)
                      .attrs({
                        type: "button",
                        "aria-label": day.code,
                        "aria-pressed": `${active}`,
                        "data-testid": `rrule-day-${day.code}`
                      })
                      .on(
                        "click",
                        AutomationsAndMarketplaceMsg.ToggleDay({ dayCode: day.code })
                      )
                      .style({
                        width: "38px",
                        height: "34px",
                        borderRadius: "8px",
                        background: active ? DL.okBg : DL.void,
                        border: `1px solid ${active ? DL.okBorder : DL.hairline}`,
                        color: active ? DL.ok : DL.inkMuted,
                        fontFamily: DL.fontMono,
                        fontSize: "12px",
                        fontWeight: "700",
                        cursor: "pointer"
                      })
                      .children(day.short)
                  })
                )
            ),

          // Time & Timezone Selectors
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "6px" })
            .children(
              SectionEyebrow(h, "Execution Window & Timezone"),
              h.div
                .style({ display: "flex", gap: "6px", flexWrap: "wrap" })
                .children(
                  ...[6, 9, 14, 21].map((hr) =>
                    PillButton(h, {
                      label: `${String(hr).padStart(2, "0")}:00`,
                      compact: true,
                      mono: true,
                      active: model.hour === hr,
                      onClick: AutomationsAndMarketplaceMsg.SetHour({ hour: hr })
                    })
                  )
                ),
              h.div
                .style({ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "2px" })
                .children(
                  ...["America/Chicago", "America/Los_Angeles", "UTC"].map((tz) =>
                    PillButton(h, {
                      label: tz,
                      compact: true,
                      mono: true,
                      active: model.timezone === tz,
                      onClick: AutomationsAndMarketplaceMsg.SetTimezone({ tz })
                    })
                  )
                )
            ),

          // Live Generated RRULE Readout
          h.div
            .attrs({ "data-testid": "rrule-live-readout" })
            .style({
              padding: "10px 12px",
              borderRadius: "8px",
              background: DL.void,
              border: `1px solid ${DL.okBorder}`,
              fontFamily: DL.fontMono,
              fontSize: "11.5px",
              color: DL.ok,
              wordBreak: "break-all"
            })
            .children(rruleString),

          // Target Repo/Worktree & Skill Selector
          h.div
            .style({
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "12px",
              borderRadius: "9px",
              background: DL.void,
              border: `1px solid ${DL.hairline}`
            })
            .children(
              SectionEyebrow(h, "Worktree Lease & Skill Binding"),
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px"
                })
                .children(
                  h.span
                    .style({ fontFamily: DL.fontMono, fontSize: "12px", color: DL.inkPrimary })
                    .children(model.targetWorktree),
                  PillButton(h, {
                    label: "Switch Repo/WT",
                    compact: true,
                    icon: "git-branch",
                    onClick: AutomationsAndMarketplaceMsg.CycleWorktree()
                  })
                ),
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px"
                })
                .children(
                  ToneBadge(h, { label: model.attachedSkill, tone: "violet", mono: true }),
                  PillButton(h, {
                    label: "Switch Skill",
                    compact: true,
                    icon: "sparkles",
                    onClick: AutomationsAndMarketplaceMsg.CycleSkill()
                  })
                )
            ),

          PillButton(h, {
            label: "Run Routine Now (Dry Run)",
            primary: true,
            icon: "zap",
            testId: "trigger-dry-run-btn",
            onClick: AutomationsAndMarketplaceMsg.TriggerDryRun()
          })
        ),

      // Right Column: Execution Triage Inbox + Selected Run Output Log
      h.section
        .style({
          padding: "18px 20px",
          background: DL.void,
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap"
            })
            .children(
              SectionEyebrow(h, "Execution Triage Inbox"),
              SegmentedGroup(h, {
                value: model.inboxFilter,
                onSelect: (filter) => AutomationsAndMarketplaceMsg.SetInboxFilter({ filter }),
                testIdPrefix: "triage-filter",
                items: [
                  { value: "unread", label: "Unread", badge: String(unreadCount) },
                  { value: "needs_approval", label: "Needs Approval", badge: String(approvalCount) },
                  { value: "completed", label: "Completed", badge: String(completedCount) }
                ]
              })
            ),

          // Inbox Cards List
          h.div
            .style({ display: "flex", flexDirection: "column", gap: "8px" })
            .children(
              ...(filteredRuns.length > 0 ? filteredRuns : model.runs).map((run) => {
                const selected = run.id === activeRun.id
                const tone: BadgeTone =
                  run.status === "needs_approval"
                    ? "warn"
                    : run.status === "unread"
                      ? "info"
                      : "ok"
                return h.div
                  .key(run.id)
                  .attrs({
                    role: "button",
                    tabindex: "0",
                    "data-testid": `triage-run-${run.id}`
                  })
                  .on("click", AutomationsAndMarketplaceMsg.SelectRun({ id: run.id }))
                  .style({
                    padding: "12px 14px",
                    borderRadius: "9px",
                    background: selected ? DL.surface1 : DL.surface0,
                    border: `1px solid ${selected ? DL.hairlineStrong : DL.hairline}`,
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px"
                      })
                      .children(
                        h.span
                          .style({ fontSize: "13px", fontWeight: "600", color: DL.inkPrimary })
                          .children(run.routineTitle),
                        ToneBadge(h, {
                          label:
                            run.status === "needs_approval"
                              ? "Needs Approval"
                              : run.status === "unread"
                                ? "Unread"
                                : "Completed",
                          tone,
                          mono: true
                        })
                      ),
                    h.div
                      .style({ fontSize: "12px", color: DL.inkBody })
                      .children(run.summary),
                    h.div
                      .style({
                        display: "flex",
                        gap: "12px",
                        fontFamily: DL.fontMono,
                        fontSize: "11px",
                        color: DL.inkMuted
                      })
                      .children(
                        h.span(run.worktree),
                        h.span(`${run.startedAt} · ${run.duration}`)
                      )
                  )
              })
            ),

          // Selected Run Output Log Panel
          h.div
            .attrs({ "data-testid": "triage-run-output-log" })
            .style({
              marginTop: "auto",
              padding: "14px 16px",
              borderRadius: "10px",
              background: DL.surface0,
              border: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  SectionEyebrow(h, `Selected Run Output · ${activeRun.id}`),
                  h.div
                    .style({ display: "flex", gap: "6px" })
                    .children(
                      activeRun.status === "needs_approval"
                        ? PillButton(h, {
                            label: "Approve PR Creation",
                            compact: true,
                            tone: "ok",
                            icon: "check",
                            testId: "approve-run-btn",
                            onClick: AutomationsAndMarketplaceMsg.ApproveRun({
                              id: activeRun.id
                            })
                          })
                        : null,
                      activeRun.status === "unread"
                        ? PillButton(h, {
                            label: "Mark Read",
                            compact: true,
                            icon: "check-circle",
                            onClick: AutomationsAndMarketplaceMsg.MarkRunCompleted({
                              id: activeRun.id
                            })
                          })
                        : null
                    )
                ),
              h.pre
                .style({
                  margin: "0",
                  padding: "11px 13px",
                  borderRadius: "8px",
                  background: DL.void,
                  border: `1px solid ${DL.hairline}`,
                  fontFamily: DL.fontMono,
                  fontSize: "11.5px",
                  lineHeight: "1.6",
                  color: "#d4d4dc",
                  overflowX: "auto",
                  whiteSpace: "pre-wrap"
                })
                .children(activeRun.logLines.join("\n"))
            )
        )
    )
}

const renderMarketplaceScreen = (
  h: Html.H<typeof AutomationsAndMarketplaceMsg.Type>,
  model: typeof AutomationsAndMarketplaceModel.Type
) => {
  const q = model.searchQuery.trim().toLowerCase()
  const visibleEntries = model.entries.filter((e) => {
    const matchesShelf = model.activeShelf === "all" || e.shelf === model.activeShelf
    const matchesSearch =
      q.length === 0 ||
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.shelf.toLowerCase().includes(q)
    return matchesShelf && matchesSearch
  })

  const selectedConnector =
    model.entries.find((e) => e.id === model.selectedConnectorId) ?? model.entries[0]!

  const shelves: ReadonlyArray<
    "all" | MarketplaceShelf
  > = ["all", "Featured", "Code & Git", "Cloud & Infra", "Workspace & Docs", "Security"]

  return h.div
    .attrs({ "data-testid": "marketplace-view" })
    .style({
      display: "grid",
      gridTemplateColumns: model.drawerOpen
        ? "minmax(0, 1fr) minmax(360px, 430px)"
        : "minmax(0, 1fr)",
      flex: "1",
      minHeight: "690px"
    })
    .children(
      // Left Catalog Grid + Search + Shelves
      h.section
        .style({
          padding: "18px 20px",
          background: DL.void,
          display: "flex",
          flexDirection: "column",
          gap: "14px"
        })
        .children(
          // Search + Category Shelves Row
          h.div
            .style({
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "6px 11px",
                  borderRadius: "8px",
                  background: DL.surface0,
                  border: `1px solid ${DL.hairline}`,
                  minWidth: "260px",
                  flex: "1",
                  maxWidth: "360px"
                })
                .children(
                  Icon(h, { name: "search", size: 14 }),
                  h.input
                    .attrs({
                      type: "text",
                      "aria-label": "Search skills, plugins, and MCP connectors",
                      placeholder: "Search skills, plugins, MCP connectors…"
                    })
                    .value(model.searchQuery)
                    .on("input", ({ value }) =>
                      AutomationsAndMarketplaceMsg.UpdateSearch({ value })
                    )
                    .style({
                      flex: "1",
                      background: "transparent",
                      border: "0",
                      color: DL.inkPrimary,
                      fontSize: "12.5px",
                      fontFamily: DL.fontSans,
                      outline: "none"
                    })
                ),
              h.div
                .style({ display: "flex", gap: "5px", flexWrap: "wrap" })
                .children(
                  ...shelves.map((shelf) =>
                    PillButton(h, {
                      label: shelf === "all" ? "All Shelves" : shelf,
                      compact: true,
                      active: model.activeShelf === shelf,
                      onClick: AutomationsAndMarketplaceMsg.SetShelf({ shelf })
                    })
                  )
                )
            ),

          // Cards Grid
          h.div
            .style({
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(275px, 1fr))",
              gap: "12px"
            })
            .children(
              ...visibleEntries.map((entry) => {
                const isSelected = model.drawerOpen && entry.id === selectedConnector.id
                return h.div
                  .key(entry.id)
                  .attrs({ "data-testid": `marketplace-card-${entry.id}` })
                  .style({
                    padding: "14px",
                    borderRadius: "10px",
                    background: isSelected ? DL.surface1 : DL.surface0,
                    border: `1px solid ${isSelected ? DL.violetBorder : DL.hairline}`,
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "12px"
                  })
                  .children(
                    h.div
                      .style({ display: "flex", flexDirection: "column", gap: "7px" })
                      .children(
                        h.div
                          .style({
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "6px"
                          })
                          .children(
                            ToneBadge(h, {
                              label: entry.kind,
                              tone:
                                entry.kind === "MCP Connector"
                                  ? "violet"
                                  : entry.kind === "Plugin"
                                    ? "info"
                                    : "cyan",
                              icon: entry.icon as IconName
                            }),
                            ToneBadge(h, { label: entry.shelf, tone: "neutral" })
                          ),
                        h.div
                          .style({ fontSize: "14px", fontWeight: "600", color: DL.inkPrimary })
                          .children(entry.name),
                        h.div
                          .style({ fontSize: "12px", color: DL.inkBody, lineHeight: "1.5" })
                          .children(entry.description)
                      ),
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                        paddingTop: "9px",
                        borderTop: `1px solid ${DL.hairlineSubtle}`
                      })
                      .children(
                        entry.installed
                          ? PillButton(h, {
                              label: entry.enabled ? "Enabled" : "Disabled",
                              compact: true,
                              tone: entry.enabled ? "ok" : "neutral",
                              icon: entry.enabled ? "check-circle" : "circle",
                              onClick: AutomationsAndMarketplaceMsg.ToggleEnableEntry({
                                id: entry.id
                              })
                            })
                          : PillButton(h, {
                              label: "Install",
                              compact: true,
                              primary: true,
                              icon: "plus",
                              onClick: AutomationsAndMarketplaceMsg.ToggleInstallEntry({
                                id: entry.id
                              })
                            }),
                        PillButton(h, {
                          label: `Permissions (${entry.tools.length})`,
                          compact: true,
                          icon: "sliders",
                          active: isSelected,
                          testId: `open-perms-${entry.id}`,
                          onClick: AutomationsAndMarketplaceMsg.OpenPermissionDrawer({
                            id: entry.id
                          })
                        })
                      )
                  )
              })
            )
        ),

      // Right Interactive OAuth / MCP Connection & Tool Permission Drawer
      model.drawerOpen
        ? h.aside
            .class("oa-sb-enter")
            .attrs({ "data-testid": "mcp-permission-drawer" })
            .style({
              padding: "18px",
              background: DL.surface0,
              borderLeft: `1px solid ${DL.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "14px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px"
                })
                .children(
                  ToneBadge(h, {
                    label: "OAuth & Tool Policy",
                    tone: "violet",
                    icon: "lock"
                  }),
                  PillButton(h, {
                    label: "Close",
                    compact: true,
                    icon: "x",
                    onClick: AutomationsAndMarketplaceMsg.ClosePermissionDrawer()
                  })
                ),
              h.div.children(
                h.div
                  .style({ fontSize: "15px", fontWeight: "600", color: DL.inkPrimary })
                  .children(selectedConnector.name),
                h.div
                  .style({ fontSize: "12px", color: DL.inkMuted, marginTop: "2px" })
                  .children("Zero-Secret Edge Proxy · Credentials never enter agent worktree env.")
              ),

              // OAuth Connection Card
              h.div
                .style({
                  padding: "12px",
                  borderRadius: "9px",
                  background: DL.void,
                  border: `1px solid ${DL.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px"
                    })
                    .children(
                      ToneBadge(h, {
                        label: selectedConnector.oauthIdentity
                          ? `Connected · ${selectedConnector.oauthIdentity}`
                          : "Disconnected",
                        tone: selectedConnector.oauthIdentity ? "ok" : "warn",
                        mono: true
                      }),
                      PillButton(h, {
                        label: selectedConnector.oauthIdentity ? "Disconnect" : "Connect OAuth",
                        compact: true,
                        onClick: AutomationsAndMarketplaceMsg.ToggleOauthConnection({
                          id: selectedConnector.id
                        })
                      })
                    ),
                  h.div
                    .style({ display: "flex", gap: "5px", flexWrap: "wrap" })
                    .children(
                      ...selectedConnector.scopes.map((scope) =>
                        ToneBadge(h, { label: scope, tone: "neutral", mono: true })
                      )
                    )
                ),

              SectionEyebrow(
                h,
                `Per-Tool Execution Policy (${selectedConnector.tools.length} Tools)`
              ),

              // Per-Tool Allow | Ask | Deny Segmented Controls
              h.div
                .style({ display: "flex", flexDirection: "column", gap: "9px" })
                .children(
                  ...selectedConnector.tools.map((tool) =>
                    h.div
                      .key(tool.toolName)
                      .attrs({ "data-testid": `mcp-tool-row-${tool.toolName}` })
                      .style({
                        padding: "11px 12px",
                        borderRadius: "9px",
                        background: DL.void,
                        border: `1px solid ${DL.hairline}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px"
                      })
                      .children(
                        h.div
                          .style({
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "6px"
                          })
                          .children(
                            h.span
                              .style({
                                fontFamily: DL.fontMono,
                                fontSize: "12px",
                                fontWeight: "600",
                                color: DL.inkPrimary
                              })
                              .children(tool.toolName),
                            ToneBadge(h, {
                              label: tool.risk,
                              tone:
                                tool.risk === "destructive"
                                  ? "alert"
                                  : tool.risk === "write"
                                    ? "warn"
                                    : "ok",
                              mono: true
                            })
                          ),
                        h.div
                          .style({ fontSize: "11.5px", color: DL.inkMuted })
                          .children(tool.description),
                        SegmentedGroup<typeof AutomationsAndMarketplaceMsg.Type, ToolPolicy>(h, {
                          value: tool.policy,
                          mono: true,
                          testIdPrefix: `policy-${tool.toolName}`,
                          onSelect: (policy) =>
                            AutomationsAndMarketplaceMsg.SetToolPolicy({
                              connectorId: selectedConnector.id,
                              toolName: tool.toolName,
                              policy
                            }),
                          items: [
                            { value: "allow", label: "Allow" },
                            { value: "ask", label: "Ask" },
                            { value: "deny", label: "Deny" }
                          ]
                        })
                      )
                  )
                )
            )
        : null
    )
}

export interface AutomationsAndMarketplaceStoryArgs {
  readonly screen: Suite5Screen
  readonly cadence: RruleCadence
  readonly drawerOpen: boolean
  readonly selectedConnectorId: string
}

export const makeAutomationsAndMarketplaceStoryTarget = (
  fixed?: Partial<AutomationsAndMarketplaceStoryArgs>
): EffectStoryTarget<AutomationsAndMarketplaceStoryArgs> => ({
  kind: "component",
  component: AutomationsAndMarketplace,
  propsFromArgs: (args) => ({
    screen: fixed?.screen ?? args.screen ?? "automations",
    cadence: fixed?.cadence ?? args.cadence ?? "weekdays",
    drawerOpen: fixed?.drawerOpen ?? args.drawerOpen ?? true,
    selectedConnectorId:
      fixed?.selectedConnectorId ?? args.selectedConnectorId ?? "mkt-github"
  })
})
