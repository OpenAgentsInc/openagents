// Firm reason: 6 (Focused @openagentsinc/ui Darklit inspector for project-scoped programmable substrate resources, Architecture Atlas, Skills/MCP/Browser Recipes, USD spend cutoffs, and 24-bin telemetry, #14497, #14559).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Button } from "@openagentsinc/ui/primitives"
import { renderProjectArchitectureAtlasPanel } from "./ProjectArchitectureAtlasPanel.ts"
import { renderProjectCapabilitiesPanels } from "./ProjectCapabilitiesPanels.ts"
import {
  emptySnapshot,
  formatUsdMicros,
  parseOverviewPayload,
  SubstrateSnapshot
} from "./projectAutomationsTypes.ts"

export const ProjectAutomationsInspectorProps = Schema.Struct({
  projectId: Schema.String
})
export type ProjectAutomationsInspectorProps = typeof ProjectAutomationsInspectorProps.Type

const InspectorTabSchema = Schema.Literals(["overview", "atlas"])

const ProjectAutomationsModel = Schema.Struct({
  loadedProjectId: Schema.String,
  activeTab: InspectorTabSchema,
  selectedArchTag: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  busyId: Schema.NullOr(Schema.String),
  publishingBlueprint: Schema.Boolean,
  publishedBlueprintPath: Schema.NullOr(Schema.String),
  copiedPrompt: Schema.Boolean,
  replayStatusBySlug: Schema.Record(Schema.String, Schema.String),
  error: Schema.NullOr(Schema.String),
  snapshot: SubstrateSnapshot
})

const ProjectAutomationsMessage = UiSchema.TaggedEnum({
  AutoLoad: { projectId: Schema.String },
  SwitchedTab: { tab: InspectorTabSchema },
  SelectedArchTag: { tag: Schema.NullOr(Schema.String) },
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
  PublishedBlueprint: {},
  SettledPublishBlueprint: {
    publicPath: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  CopiedStarterPrompt: {},
  SettledCopyPrompt: {
    copied: Schema.Boolean
  },
  ReplayedBrowserRecipe: {
    recipeSlug: Schema.String
  },
  SettledReplayRecipe: {
    recipeSlug: Schema.String,
    statusText: Schema.String,
    error: Schema.NullOr(Schema.String)
  },
  SettledMutation: {
    error: Schema.NullOr(Schema.String)
  }
})
type ProjectAutomationsMessage = typeof ProjectAutomationsMessage.Type

const invokeSubstrateJson = async (url: string, init: RequestInit): Promise<{ readonly ok: boolean; readonly status: number; readonly body: Record<string, unknown> }> => {
  const res = await fetch(url, init)
  const body = (await res.json().catch((err) => {
    recordNonFatalError("ProjectAutomationsInspector.parseJson", err)
    return {}
  })) as Record<string, unknown>
  return { ok: res.ok, status: res.status, body }
}

const LoadProjectSubstrateCommand = Command.make(
  "openagents/LoadProjectSubstrate",
  {
    args: { projectId: Schema.String, archTag: Schema.NullOr(Schema.String) },
    mode: "switch"
  },
  ({ archTag, projectId }) =>
    Effect.promise(async () => {
      if (typeof fetch !== "function") {
        return ProjectAutomationsMessage.SettledLoad({ snapshot: emptySnapshot(), error: null })
      }
      try {
        const qs = archTag ? `?tag=${encodeURIComponent(archTag)}` : ""
        const out = await invokeSubstrateJson(
          `/api/projects/${encodeURIComponent(projectId)}/substrate-overview${qs}`,
          {
            method: "GET",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!out.ok) {
          return ProjectAutomationsMessage.SettledLoad({
            snapshot: null,
            error: `Load failed (${out.status}).`
          })
        }
        return ProjectAutomationsMessage.SettledLoad({
          snapshot: parseOverviewPayload(out.body),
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

const MutateSubstrateActionCommand = Command.make(
  "openagents/MutateProjectScheduleSubstrate",
  {
    args: {
      projectId: Schema.String,
      action: Schema.String,
      inputJson: Schema.String,
      kind: Schema.Literals(["schedule", "publish_blueprint", "replay_recipe"]),
      recipeSlug: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ action, inputJson, kind, projectId, recipeSlug }) =>
    Effect.promise(async () => {
      try {
        const parsedInput = JSON.parse(inputJson) as Record<string, unknown>
        const out = await invokeSubstrateJson("/api/v1/invoke", {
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
        if (!out.ok) {
          const errObj =
            out.body["error"] && typeof out.body["error"] === "object"
              ? (out.body["error"] as Record<string, unknown>)
              : null
          const errMsg =
            typeof errObj?.["message"] === "string"
              ? errObj["message"]
              : `Action failed (${out.status}).`
          if (kind === "publish_blueprint") {
            return ProjectAutomationsMessage.SettledPublishBlueprint({
              publicPath: null,
              error: errMsg
            })
          }
          if (kind === "replay_recipe") {
            return ProjectAutomationsMessage.SettledReplayRecipe({
              recipeSlug: recipeSlug ?? "",
              statusText: `Error (${out.status})`,
              error: errMsg
            })
          }
          return ProjectAutomationsMessage.SettledMutation({ error: errMsg })
        }

        const result =
          out.body["result"] && typeof out.body["result"] === "object"
            ? (out.body["result"] as Record<string, unknown>)
            : {}
        if (kind === "publish_blueprint") {
          const publicPath =
            typeof result["public_path"] === "string" ? result["public_path"] : null
          return ProjectAutomationsMessage.SettledPublishBlueprint({
            publicPath,
            error: null
          })
        }
        if (kind === "replay_recipe") {
          const status = String(result["status"] ?? "replay_ok")
          return ProjectAutomationsMessage.SettledReplayRecipe({
            recipeSlug: recipeSlug ?? "",
            statusText: status === "replay_ok" ? "$0.00 Replay OK" : status,
            error: null
          })
        }
        return ProjectAutomationsMessage.SettledMutation({ error: null })
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Action failed."
        if (kind === "publish_blueprint") {
          return ProjectAutomationsMessage.SettledPublishBlueprint({ publicPath: null, error: msg })
        }
        if (kind === "replay_recipe") {
          return ProjectAutomationsMessage.SettledReplayRecipe({
            recipeSlug: recipeSlug ?? "",
            statusText: "Failed",
            error: msg
          })
        }
        return ProjectAutomationsMessage.SettledMutation({ error: msg })
      }
    })
)

const CopyStarterPromptCommand = Command.make(
  "openagents/CopyArchitectureStarterPrompt",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.promise(async () => {
      try {
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === "function"
        ) {
          await navigator.clipboard.writeText(text)
        }
        return ProjectAutomationsMessage.SettledCopyPrompt({ copied: true })
      } catch (err) {
        recordNonFatalError("ProjectAutomationsInspector.copyPrompt", err)
        return ProjectAutomationsMessage.SettledCopyPrompt({ copied: false })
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
    activeTab: "overview" as const,
    selectedArchTag: null,
    loading: false,
    busyId: null,
    publishingBlueprint: false,
    publishedBlueprintPath: null,
    copiedPrompt: false,
    replayStatusBySlug: {},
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
        LoadProjectSubstrateCommand.make({ projectId, archTag: $.model.selectedArchTag })
      ),

    SwitchedTab: ($, { tab }) => $.evolve({ activeTab: tab, error: null }),

    SelectedArchTag: ($, { tag }) =>
      $.evolve({
        selectedArchTag: tag,
        loading: true,
        publishedBlueprintPath: null,
        copiedPrompt: false,
        error: null
      }).run(LoadProjectSubstrateCommand.make({ projectId: $.props.projectId, archTag: tag })),

    RequestedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        LoadProjectSubstrateCommand.make({
          projectId: $.props.projectId,
          archTag: $.model.selectedArchTag
        })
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
        MutateSubstrateActionCommand.make({
          projectId: $.props.projectId,
          action: paused ? "openagents.schedule.resume" : "openagents.schedule.pause",
          inputJson: JSON.stringify({
            schedule_id: scheduleId,
            expected_revision: revision
          }),
          kind: "schedule"
        })
      ),

    TriggeredSchedule: ($, { scheduleId }) =>
      $.evolve({ busyId: scheduleId, error: null }).run(
        MutateSubstrateActionCommand.make({
          projectId: $.props.projectId,
          action: "openagents.schedule.trigger_due",
          inputJson: JSON.stringify({ schedule_id: scheduleId }),
          kind: "schedule"
        })
      ),

    PublishedBlueprint: ($) =>
      $.evolve({ publishingBlueprint: true, error: null }).run(
        MutateSubstrateActionCommand.make({
          projectId: $.props.projectId,
          action: "openagents.arch.publish_blueprint",
          inputJson: JSON.stringify(
            $.model.selectedArchTag ? { tag: $.model.selectedArchTag } : {}
          ),
          kind: "publish_blueprint"
        })
      ),

    SettledPublishBlueprint: ($, { error, publicPath }) =>
      $.evolve({
        publishingBlueprint: false,
        publishedBlueprintPath: publicPath,
        error
      }),

    CopiedStarterPrompt: ($) =>
      $.evolve({ copiedPrompt: false }).run(
        CopyStarterPromptCommand.make({ text: $.model.snapshot.architecture.starter_prompt })
      ),

    SettledCopyPrompt: ($, { copied }) => $.evolve({ copiedPrompt: copied }),

    ReplayedBrowserRecipe: ($, { recipeSlug }) =>
      $.evolve({ busyId: `recipe:${recipeSlug}`, error: null }).run(
        MutateSubstrateActionCommand.make({
          projectId: $.props.projectId,
          action: "openagents.browser.replay_recipe",
          inputJson: JSON.stringify({ recipe_slug: recipeSlug }),
          kind: "replay_recipe",
          recipeSlug
        })
      ),

    SettledReplayRecipe: ($, { error, recipeSlug, statusText }) =>
      $.evolve({
        busyId: null,
        error,
        replayStatusBySlug: {
          ...$.model.replayStatusBySlug,
          [recipeSlug]: statusText
        }
      }),

    SettledMutation: ($, { error }) =>
      error
        ? $.evolve({ busyId: null, error })
        : $.evolve({ loading: true, error: null }).run(
            LoadProjectSubstrateCommand.make({
              projectId: $.props.projectId,
              archTag: $.model.selectedArchTag
            })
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
          h.div.class("flex items-center gap-1").children(
            Button(h, {
              color: model.activeTab === "overview" ? "primary" : "secondary",
              variant: model.activeTab === "overview" ? "soft" : "ghost",
              size: "2xs",
              attrs: { "data-testid": "substrate-tab-overview" },
              onClick: ProjectAutomationsMessage.SwitchedTab({ tab: "overview" }),
              children: "Resources"
            }),
            Button(h, {
              color: model.activeTab === "atlas" ? "primary" : "secondary",
              variant: model.activeTab === "atlas" ? "soft" : "ghost",
              size: "2xs",
              attrs: { "data-testid": "substrate-tab-atlas" },
              onClick: ProjectAutomationsMessage.SwitchedTab({ tab: "atlas" }),
              children: "Architecture Atlas"
            })
          ),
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

        model.activeTab === "atlas"
          ? renderProjectArchitectureAtlasPanel(h, {
              architecture: snap.architecture,
              tags: snap.tags,
              selectedTag: model.selectedArchTag,
              publishing: model.publishingBlueprint,
              publishedPath: model.publishedBlueprintPath,
              copiedPrompt: model.copiedPrompt,
              onSelectTag: (tag) => ProjectAutomationsMessage.SelectedArchTag({ tag }),
              onPublishBlueprint: () => ProjectAutomationsMessage.PublishedBlueprint(),
              onCopyPrompt: () => ProjectAutomationsMessage.CopiedStarterPrompt()
            })
          : h.div.class("flex flex-col gap-2.5").children(
              // Summary metrics strip (USD credits + 24-bin latency)
              h.div
                .attrs({ "data-testid": "substrate-metrics-strip" })
                .class("grid grid-cols-2 gap-1.5")
                .children(
                  h.div
                    .class("flex flex-col rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
                    .children(
                      h.span.class("text-tertiary").children("Spend"),
                      h.span
                        .attrs({ "data-testid": "substrate-usd-spend" })
                        .class("font-medium text-primary")
                        .children(formatUsdMicros(snap.totalSpendUsdMicros))
                    ),
                  h.div
                    .class("flex flex-col rounded-lg border border-subtle bg-surface-tertiary px-2.5 py-2 text-xs")
                    .children(
                      h.span.class("text-tertiary").children("P95"),
                      h.span
                        .attrs({ "data-testid": "substrate-p95-latency" })
                        .class("font-medium text-primary")
                        .children(`${snap.p95Ms}ms (${fiveXxPct}% 5xx)`)
                    )
                ),

              // RRULE Schedules with 1-click Pause / Resume / Run
              snap.schedules.length > 0
                ? h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Schedules"),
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
                            h.span("Waiting"),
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

              // Skills, Remote MCP & Browser Recipes panels
              renderProjectCapabilitiesPanels(h, {
                skills: snap.skills,
                mcpConnections: snap.mcpConnections,
                browserRecipes: snap.browserRecipes,
                busyId: model.busyId,
                replayStatusBySlug: model.replayStatusBySlug,
                onReplayRecipe: (recipeSlug) =>
                  ProjectAutomationsMessage.ReplayedBrowserRecipe({ recipeSlug })
              }),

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
      )
  }
})
