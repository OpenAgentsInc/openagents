// Firm reason: 6 (Focused @openagentsinc/ui Darklit inspector for project-scoped programmable substrate resources, USD spend cutoffs, and 24-bin telemetry, #14497).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Button } from "@openagentsinc/ui/primitives"

const ScheduleRow = Schema.Struct({
  schedule_id: Schema.String,
  name: Schema.String,
  rrule: Schema.String,
  timezone: Schema.String,
  paused: Schema.Boolean,
  revision: Schema.Number,
  fire_count: Schema.Number
})
type ScheduleRow = typeof ScheduleRow.Type

const FunctionRow = Schema.Struct({
  function_id: Schema.String,
  name: Schema.String,
  runtime: Schema.String,
  state: Schema.String,
  active_revision: Schema.NullOr(Schema.Number)
})
type FunctionRow = typeof FunctionRow.Type

const DatabaseRow = Schema.Struct({
  database_id: Schema.String,
  slug: Schema.String,
  schema_version: Schema.Number
})
type DatabaseRow = typeof DatabaseRow.Type

const MachineRow = Schema.Struct({
  machine_id: Schema.String,
  slug: Schema.String,
  backend_kind: Schema.String,
  state: Schema.String
})
type MachineRow = typeof MachineRow.Type

const WebsiteRow = Schema.Struct({
  website_id: Schema.String,
  slug: Schema.String,
  serve_path: Schema.String,
  route_count: Schema.Number
})
type WebsiteRow = typeof WebsiteRow.Type

const TagSpendRow = Schema.Struct({
  tag: Schema.String,
  month_spend_usd_micros: Schema.Number,
  cap_usd_micros: Schema.NullOr(Schema.Number),
  decision: Schema.String
})
type TagSpendRow = typeof TagSpendRow.Type

const SubstrateSnapshot = Schema.Struct({
  schedules: Schema.Array(ScheduleRow),
  functions: Schema.Array(FunctionRow),
  waitingWorkflows: Schema.Number,
  databases: Schema.Array(DatabaseRow),
  machines: Schema.Array(MachineRow),
  websites: Schema.Array(WebsiteRow),
  tagCount: Schema.Number,
  totalSpendUsdMicros: Schema.Number,
  tagSpends: Schema.Array(TagSpendRow),
  spanCount: Schema.Number,
  p50Ms: Schema.Number,
  p95Ms: Schema.Number,
  rate5xxBps: Schema.Number
})
type SubstrateSnapshot = typeof SubstrateSnapshot.Type

const emptySnapshot = (): SubstrateSnapshot => ({
  schedules: [],
  functions: [],
  waitingWorkflows: 0,
  databases: [],
  machines: [],
  websites: [],
  tagCount: 0,
  totalSpendUsdMicros: 0,
  tagSpends: [],
  spanCount: 0,
  p50Ms: 0,
  p95Ms: 0,
  rate5xxBps: 0
})

export const ProjectAutomationsInspectorProps = Schema.Struct({
  projectId: Schema.String
})
export type ProjectAutomationsInspectorProps = typeof ProjectAutomationsInspectorProps.Type

const ProjectAutomationsModel = Schema.Struct({
  loadedProjectId: Schema.String,
  loading: Schema.Boolean,
  busyId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  snapshot: SubstrateSnapshot
})

const ProjectAutomationsMessage = UiSchema.TaggedEnum({
  AutoLoad: { projectId: Schema.String },
  RequestedRefresh: {},
  SettledLoad: {
    snapshot: Schema.NullOr(SubstrateSnapshot),
    error: Schema.NullOr(Schema.String)
  },
  ToggledSchedule: {
    scheduleId: Schema.String,
    paused: Schema.Boolean,
    revision: Schema.Number
  },
  TriggeredSchedule: {
    scheduleId: Schema.String
  },
  SettledMutation: {
    error: Schema.NullOr(Schema.String)
  }
})
type ProjectAutomationsMessage = typeof ProjectAutomationsMessage.Type

const formatUsdMicros = (micros: number): string =>
  `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`

const parseOverviewPayload = (raw: Record<string, unknown>): SubstrateSnapshot => {
  const rawSchedules = Array.isArray(raw["schedules"]) ? raw["schedules"] : []
  const rawFunctions = Array.isArray(raw["functions"]) ? raw["functions"] : []
  const rawRuns = Array.isArray(raw["workflow_runs"]) ? raw["workflow_runs"] : []
  const rawDbs = Array.isArray(raw["databases"]) ? raw["databases"] : []
  const rawMachines = Array.isArray(raw["machines"]) ? raw["machines"] : []
  const rawSites = Array.isArray(raw["websites"]) ? raw["websites"] : []
  const rawTags = Array.isArray(raw["tags"]) ? raw["tags"] : []
  const billing =
    raw["billing"] && typeof raw["billing"] === "object"
      ? (raw["billing"] as Record<string, unknown>)
      : {}
  const telemetry =
    raw["telemetry"] && typeof raw["telemetry"] === "object"
      ? (raw["telemetry"] as Record<string, unknown>)
      : {}
  const rawTagSpends = Array.isArray(billing["tags"]) ? billing["tags"] : []

  return {
    schedules: rawSchedules.map((item: any) => ({
      schedule_id: String(item?.schedule_id ?? ""),
      name: String(item?.name ?? ""),
      rrule: String(item?.rrule ?? ""),
      timezone: String(item?.timezone ?? "UTC"),
      paused: Boolean(item?.paused),
      revision: typeof item?.revision === "number" ? item.revision : 1,
      fire_count: typeof item?.fire_count === "number" ? item.fire_count : 0
    })),
    functions: rawFunctions.map((item: any) => ({
      function_id: String(item?.function_id ?? ""),
      name: String(item?.name ?? ""),
      runtime: String(item?.runtime ?? "nodejs24"),
      state: String(item?.state ?? "created"),
      active_revision: typeof item?.active_revision === "number" ? item.active_revision : null
    })),
    waitingWorkflows: rawRuns.filter((r: any) => r?.status === "waiting").length,
    databases: rawDbs.map((item: any) => ({
      database_id: String(item?.database_id ?? ""),
      slug: String(item?.slug ?? ""),
      schema_version: typeof item?.schema_version === "number" ? item.schema_version : 0
    })),
    machines: rawMachines.map((item: any) => ({
      machine_id: String(item?.machine_id ?? ""),
      slug: String(item?.slug ?? ""),
      backend_kind: String(item?.backend_kind ?? "cloud_sandbox"),
      state: String(item?.state ?? "running")
    })),
    websites: rawSites.map((item: any) => ({
      website_id: String(item?.website_id ?? ""),
      slug: String(item?.slug ?? ""),
      serve_path: String(item?.serve_path ?? `/sites/${String(item?.slug ?? "")}`),
      route_count: Array.isArray(item?.routes) ? item.routes.length : 0
    })),
    tagCount: rawTags.length,
    totalSpendUsdMicros:
      typeof billing["total_month_spend_usd_micros"] === "number"
        ? billing["total_month_spend_usd_micros"]
        : 0,
    tagSpends: rawTagSpends.map((row: any) => ({
      tag: String(row?.tag ?? ""),
      month_spend_usd_micros:
        typeof row?.month_spend_usd_micros === "number" ? row.month_spend_usd_micros : 0,
      cap_usd_micros:
        typeof row?.tag_monthly_cap_usd_micros === "number"
          ? row.tag_monthly_cap_usd_micros
          : null,
      decision: String(row?.cutoff_decision ?? row?.decision ?? "ok")
    })),
    spanCount: typeof telemetry["total_count"] === "number" ? telemetry["total_count"] : 0,
    p50Ms: typeof telemetry["p50_ms"] === "number" ? telemetry["p50_ms"] : 0,
    p95Ms: typeof telemetry["p95_ms"] === "number" ? telemetry["p95_ms"] : 0,
    rate5xxBps: typeof telemetry["rate_5xx_bps"] === "number" ? telemetry["rate_5xx_bps"] : 0
  }
}

const LoadProjectSubstrateCommand = Command.make(
  "openagents/LoadProjectSubstrate",
  {
    args: { projectId: Schema.String },
    mode: "switch"
  },
  ({ projectId }) =>
    Effect.promise(async () => {
      if (typeof fetch !== "function") {
        return ProjectAutomationsMessage.SettledLoad({ snapshot: emptySnapshot(), error: null })
      }
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/substrate-overview`,
          {
            method: "GET",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!res.ok) {
          return ProjectAutomationsMessage.SettledLoad({
            snapshot: null,
            error: `Load failed (${res.status}).`
          })
        }
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        return ProjectAutomationsMessage.SettledLoad({
          snapshot: parseOverviewPayload(json),
          error: null
        })
      } catch (err) {
        return ProjectAutomationsMessage.SettledLoad({
          snapshot: null,
          error: err instanceof Error ? err.message : "Load failed."
        })
      }
    })
)

const MutateScheduleSubstrateCommand = Command.make(
  "openagents/MutateProjectScheduleSubstrate",
  {
    args: {
      projectId: Schema.String,
      action: Schema.String,
      inputJson: Schema.String
    },
    mode: "switch"
  },
  ({ action, inputJson, projectId }) =>
    Effect.promise(async () => {
      try {
        const parsedInput = JSON.parse(inputJson) as Record<string, unknown>
        const res = await fetch("/api/v1/invoke", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: projectId,
            input: parsedInput,
            options: { version: 1 }
          })
        })
        if (!res.ok) {
          return ProjectAutomationsMessage.SettledMutation({
            error: `Action failed (${res.status}).`
          })
        }
        return ProjectAutomationsMessage.SettledMutation({ error: null })
      } catch (err) {
        return ProjectAutomationsMessage.SettledMutation({
          error: err instanceof Error ? err.message : "Action failed."
        })
      }
    })
)

export const ProjectAutomationsInspector = Html.component({
  name: "ProjectAutomationsInspector",
  props: ProjectAutomationsInspectorProps,
  model: ProjectAutomationsModel,
  message: ProjectAutomationsMessage,
  restore: false
}).make({
  init: () => ({
    loadedProjectId: "",
    loading: false,
    busyId: null,
    error: null,
    snapshot: emptySnapshot()
  }),

  subscriptions: ({ model, props }) => {
    const pid = props.projectId.trim()
    if (!pid || model.loadedProjectId === pid || model.loading || typeof window === "undefined") {
      return []
    }
    return [
      Subscription.make(
        `openagents/ProjectAutomationsAutoLoad/${pid}`,
        Stream.callback<ProjectAutomationsMessage>((queue) =>
          Effect.sync(() => {
            Queue.offerUnsafe(queue, ProjectAutomationsMessage.AutoLoad({ projectId: pid }))
          })
        )
      )
    ]
  },

  update: {
    AutoLoad: ($, { projectId }) =>
      $.evolve({ loadedProjectId: projectId, loading: true, error: null }).run(
        LoadProjectSubstrateCommand.make({ projectId })
      ),

    RequestedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        LoadProjectSubstrateCommand.make({ projectId: $.props.projectId })
      ),

    SettledLoad: ($, { error, snapshot }) =>
      $.evolve({
        loading: false,
        busyId: null,
        error,
        ...(snapshot !== null ? { snapshot } : {})
      }),

    ToggledSchedule: ($, { paused, revision, scheduleId }) =>
      $.evolve({ busyId: scheduleId, error: null }).run(
        MutateScheduleSubstrateCommand.make({
          projectId: $.props.projectId,
          action: paused ? "openagents.schedule.resume" : "openagents.schedule.pause",
          inputJson: JSON.stringify({
            schedule_id: scheduleId,
            expected_revision: revision
          })
        })
      ),

    TriggeredSchedule: ($, { scheduleId }) =>
      $.evolve({ busyId: scheduleId, error: null }).run(
        MutateScheduleSubstrateCommand.make({
          projectId: $.props.projectId,
          action: "openagents.schedule.trigger_due",
          inputJson: JSON.stringify({ schedule_id: scheduleId })
        })
      ),

    SettledMutation: ($, { error }) =>
      error
        ? $.evolve({ busyId: null, error })
        : $.evolve({ loading: true, error: null }).run(
            LoadProjectSubstrateCommand.make({ projectId: $.props.projectId })
          )
  },

  view: (h, model) => {
    const snap = model.snapshot
    const fiveXxPct = (snap.rate5xxBps / 100).toFixed(1)

    return h.div
      .attrs({ "data-testid": "project-automations-inspector" })
      .class("mt-3 flex flex-col gap-2.5 border-t border-subtle pt-3")
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.span.class("text-xs font-medium text-secondary").children("Workspace substrate"),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            loading: model.loading,
            attrs: { "data-testid": "substrate-refresh-btn" },
            onClick: ProjectAutomationsMessage.RequestedRefresh(),
            children: [Icon(h, { name: "refresh", size: 14 }), h.span("Refresh")]
          })
        ),

        model.error
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : null,

        // Summary metrics strip (USD credits + 24-bin latency)
        h.div
          .attrs({ "data-testid": "substrate-metrics-strip" })
          .class("grid grid-cols-2 gap-1.5")
          .children(
            h.div
              .class("flex flex-col rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
              .children(
                h.span.class("text-tertiary").children("Monthly spend"),
                h.span
                  .attrs({ "data-testid": "substrate-usd-spend" })
                  .class("font-medium text-primary")
                  .children(formatUsdMicros(snap.totalSpendUsdMicros))
              ),
            h.div
              .class("flex flex-col rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
              .children(
                h.span.class("text-tertiary").children("Latency P95"),
                h.span
                  .attrs({ "data-testid": "substrate-p95-latency" })
                  .class("font-medium text-primary")
                  .children(`${snap.p95Ms}ms (${fiveXxPct}% 5xx)`)
              )
          ),

        // RRULE Schedules with 1-click Pause / Resume / Run
        snap.schedules.length > 0
          ? h.div.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs font-medium text-secondary").children("RRULE schedules"),
              ...snap.schedules.map((sc) =>
                h.div
                  .key(sc.schedule_id)
                  .attrs({ "data-testid": `substrate-schedule-${sc.schedule_id}` })
                  .class("flex flex-col gap-1.5 rounded-lg border border-subtle bg-surface-tertiary p-2.5 text-xs")
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("truncate font-medium text-primary").children(sc.name),
                      h.span
                        .attrs({ "data-testid": `substrate-schedule-state-${sc.schedule_id}` })
                        .class("text-tertiary")
                        .children(sc.paused ? "Paused" : `Runs: ${sc.fire_count}`)
                    ),
                    h.div.class("truncate text-tertiary").children(`${sc.rrule} (${sc.timezone})`),
                    h.div.class("flex items-center gap-1.5").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "2xs",
                        loading: model.busyId === sc.schedule_id,
                        attrs: { "data-testid": `substrate-schedule-toggle-${sc.schedule_id}` },
                        onClick: ProjectAutomationsMessage.ToggledSchedule({
                          scheduleId: sc.schedule_id,
                          paused: sc.paused,
                          revision: sc.revision
                        }),
                        children: sc.paused ? "Resume" : "Pause"
                      }),
                      !sc.paused
                        ? Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            disabled: model.busyId === sc.schedule_id,
                            attrs: { "data-testid": `substrate-schedule-run-${sc.schedule_id}` },
                            onClick: ProjectAutomationsMessage.TriggeredSchedule({
                              scheduleId: sc.schedule_id
                            }),
                            children: "Run"
                          })
                        : null
                    )
                  )
              )
            )
          : null,

        // Functions, SQL Databases, Machines & Websites compact inventory
        snap.functions.length > 0 ||
        snap.databases.length > 0 ||
        snap.machines.length > 0 ||
        snap.websites.length > 0 ||
        snap.waitingWorkflows > 0
          ? h.div
              .attrs({ "data-testid": "substrate-resource-list" })
              .class("flex flex-col gap-1 rounded-lg border border-subtle bg-surface-tertiary p-2.5 text-xs")
              .children(
                snap.waitingWorkflows > 0
                  ? h.div.class("flex justify-between text-secondary").children(
                      h.span("Waiting workflows"),
                      h.span.class("font-medium text-primary").children(String(snap.waitingWorkflows))
                    )
                  : null,
                ...snap.functions.map((fn) =>
                  h.div
                    .key(fn.function_id)
                    .class("flex items-center justify-between gap-2")
                    .children(
                      h.span.class("truncate text-primary").children(fn.name),
                      h.span.class("text-tertiary").children(`${fn.runtime} (${fn.state})`)
                    )
                ),
                ...snap.databases.map((db) =>
                  h.div
                    .key(db.database_id)
                    .class("flex items-center justify-between gap-2")
                    .children(
                      h.span.class("truncate text-primary").children(db.slug),
                      h.span.class("text-tertiary").children(`SQL v${db.schema_version}`)
                    )
                ),
                ...snap.machines.map((m) =>
                  h.div
                    .key(m.machine_id)
                    .class("flex items-center justify-between gap-2")
                    .children(
                      h.span.class("truncate text-primary").children(m.slug),
                      h.span.class("text-tertiary").children(m.state)
                    )
                ),
                ...snap.websites.map((w) =>
                  h.div
                    .key(w.website_id)
                    .class("flex items-center justify-between gap-2")
                    .children(
                      h.a
                        .attrs({ href: w.serve_path, target: "_blank", rel: "noreferrer" })
                        .class("truncate text-primary underline")
                        .children(w.serve_path),
                      h.span.class("text-tertiary").children(`${w.route_count} routes`)
                    )
                )
              )
          : null,

        // Tag USD spend caps
        snap.tagSpends.length > 0
          ? h.div.class("flex flex-col gap-1").children(
              ...snap.tagSpends.map((ts) =>
                h.div
                  .key(ts.tag)
                  .attrs({ "data-testid": `substrate-tag-spend-${ts.tag}` })
                  .class("flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-1.5 text-xs")
                  .children(
                    h.span.class("truncate text-primary").children(ts.tag),
                    h.span.class("text-tertiary").children(
                      ts.cap_usd_micros !== null
                        ? `${formatUsdMicros(ts.month_spend_usd_micros)} / ${formatUsdMicros(ts.cap_usd_micros)}`
                        : formatUsdMicros(ts.month_spend_usd_micros)
                    )
                  )
              )
            )
          : null
      )
  }
})
