// Firm reason: 1 (Monochrome @effect/ui operations console for Slack Agent Phases S2-S8: Watches & Automations, Service Accounts & Workspace Snapshots, Active/Archived Scoped Memories + Restore, /code Analytics, and 18-Provider Catalog).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { formatUsdFromMicros } from "@openagentsinc/shared/slack-agent.ts"
import {
  Badge,
  Button,
  EmptyMessage,
  Input,
  SegmentedControl
} from "../primitives/index.ts"

export const SlackOpsAutomationSummary = Schema.Struct({
  automationId: Schema.String,
  title: Schema.String,
  triggerKind: Schema.String,
  instruction: Schema.String,
  destinationChannelId: Schema.String,
  credentialMode: Schema.String,
  status: Schema.String,
  revision: Schema.Number
})

export const SlackOpsWatchSummary = Schema.Struct({
  watchId: Schema.String,
  provider: Schema.String,
  resourceId: Schema.String,
  channelId: Schema.String,
  intent: Schema.String
})

export const SlackOpsServiceAccountSummary = Schema.Struct({
  pluginName: Schema.String,
  connectedByAdminEmail: Schema.String,
  keyVersion: Schema.String
})

export const SlackOpsWorkspaceRecipeSummary = Schema.Struct({
  workspaceId: Schema.String,
  name: Schema.String,
  vcpus: Schema.Number,
  profileHash: Schema.optional(Schema.String),
  snapshotId: Schema.optional(Schema.String)
})

export const SlackOpsMemorySummary = Schema.Struct({
  memoryId: Schema.String,
  subjectKey: Schema.String,
  text: Schema.String,
  learnedMode: Schema.String,
  archived: Schema.Boolean,
  archivedReason: Schema.optional(Schema.String)
})

export const SlackOpsRepoAnalyticsSummary = Schema.Struct({
  repo: Schema.String,
  totalPullRequests: Schema.Number,
  mergedPullRequests: Schema.Number,
  mergeRatePct: Schema.Number,
  medianMergeTimeMs: Schema.NullOr(Schema.Number),
  totalCostUsdMicros: Schema.Number
})

export const SlackOpsCodeAnalytics = Schema.Struct({
  totalPullRequests: Schema.Number,
  mergedPullRequests: Schema.Number,
  overallMergeRatePct: Schema.Number,
  overallMedianMergeTimeMs: Schema.NullOr(Schema.Number),
  totalCostUsdMicros: Schema.Number,
  byRepository: Schema.Array(SlackOpsRepoAnalyticsSummary)
})

export const SlackOpsProviderItem = Schema.Struct({
  pluginName: Schema.String,
  displayName: Schema.String,
  category: Schema.String,
  authModel: Schema.String,
  readOnlyByDefault: Schema.Boolean,
  summary: Schema.String
})

export const TeamSlackOperationsSnapshot = Schema.Struct({
  watches: Schema.Array(SlackOpsWatchSummary),
  automations: Schema.Array(SlackOpsAutomationSummary),
  serviceAccounts: Schema.Array(SlackOpsServiceAccountSummary),
  workspaceRecipes: Schema.Array(SlackOpsWorkspaceRecipeSummary),
  activeMemories: Schema.Array(SlackOpsMemorySummary),
  archivedMemories: Schema.Array(SlackOpsMemorySummary),
  codeAnalytics: SlackOpsCodeAnalytics,
  providerCatalog: Schema.Array(SlackOpsProviderItem)
})
export type TeamSlackOperationsSnapshot = typeof TeamSlackOperationsSnapshot.Type

export const TeamSlackOperationsSubpanelProps = Schema.Struct({
  canManage: Schema.Boolean,
  busy: Schema.Boolean,
  operations: Schema.NullOr(TeamSlackOperationsSnapshot)
})
export type TeamSlackOperationsSubpanelProps = typeof TeamSlackOperationsSubpanelProps.Type

const OpsTab = Schema.Literals([
  "automations",
  "snapshots",
  "memories",
  "code",
  "providers"
])
type OpsTab = typeof OpsTab.Type

export const TeamSlackOperationsSubpanelModel = Schema.Struct({
  activeTab: OpsTab,
  memoryView: Schema.Literals(["active", "archived"]),
  autoTitle: Schema.String,
  autoChannel: Schema.String,
  autoCron: Schema.String,
  autoInstruction: Schema.String,
  svcPlugin: Schema.String,
  svcToken: Schema.String,
  wsName: Schema.String,
  wsRepo: Schema.String,
  wsVcpus: Schema.String,
  memSubject: Schema.String,
  memText: Schema.String
})

export const TeamSlackOperationsSubpanelMessage = UiSchema.TaggedEnum({
  PickedTab: { tab: OpsTab },
  PickedMemoryView: { view: Schema.Literals(["active", "archived"]) },
  UpdatedAutoTitle: { value: Schema.String },
  UpdatedAutoChannel: { value: Schema.String },
  UpdatedAutoCron: { value: Schema.String },
  UpdatedAutoInstruction: { value: Schema.String },
  ClickedCreateAutomation: {},
  ClickedDeleteAutomation: { automationId: Schema.String },
  ClickedCancelWatch: { watchId: Schema.String },
  UpdatedSvcPlugin: { value: Schema.String },
  UpdatedSvcToken: { value: Schema.String },
  ClickedConnectServiceAccount: {},
  ClickedDisconnectServiceAccount: { pluginName: Schema.String },
  UpdatedWsName: { value: Schema.String },
  UpdatedWsRepo: { value: Schema.String },
  UpdatedWsVcpus: { value: Schema.String },
  ClickedCreateWorkspaceRecipe: {},
  UpdatedMemSubject: { value: Schema.String },
  UpdatedMemText: { value: Schema.String },
  ClickedStoreMemory: {},
  ClickedForgetMemory: { memoryId: Schema.String },
  ClickedRestoreMemory: { memoryId: Schema.String }
})

export const TeamSlackOperationsSubpanelEvents = UiSchema.TaggedEnum({
  RequestedCreateAutomation: {
    title: Schema.String,
    destinationChannelId: Schema.String,
    cronOrOnceSpec: Schema.String,
    instruction: Schema.String
  },
  RequestedDeleteAutomation: { automationId: Schema.String },
  RequestedCancelWatch: { watchId: Schema.String },
  RequestedConnectServiceAccount: { pluginName: Schema.String, accessToken: Schema.String },
  RequestedDisconnectServiceAccount: { pluginName: Schema.String },
  RequestedCreateWorkspaceRecipe: { name: Schema.String, repo: Schema.String, vcpus: Schema.Number },
  RequestedStoreMemory: { subjectKey: Schema.String, text: Schema.String },
  RequestedForgetMemory: { memoryId: Schema.String },
  RequestedRestoreMemory: { memoryId: Schema.String }
})

export const TeamSlackOperationsSubpanel = Html.component({
  name: "TeamSlackOperationsSubpanel",
  props: TeamSlackOperationsSubpanelProps,
  model: TeamSlackOperationsSubpanelModel,
  message: TeamSlackOperationsSubpanelMessage,
  events: TeamSlackOperationsSubpanelEvents
}).make({
  init: () => ({
    activeTab: "automations" as const,
    memoryView: "active" as const,
    autoTitle: "",
    autoChannel: "",
    autoCron: "0 9 * * 1",
    autoInstruction: "",
    svcPlugin: "linear",
    svcToken: "",
    wsName: "main-monorepo",
    wsRepo: "openagentsinc/openagents",
    wsVcpus: "4",
    memSubject: "",
    memText: ""
  }),

  update: {
    PickedTab: ($, { tab }) => $.evolve({ activeTab: tab }),
    PickedMemoryView: ($, { view }) => $.evolve({ memoryView: view }),
    UpdatedAutoTitle: ($, { value }) => $.evolve({ autoTitle: value }),
    UpdatedAutoChannel: ($, { value }) => $.evolve({ autoChannel: value }),
    UpdatedAutoCron: ($, { value }) => $.evolve({ autoCron: value }),
    UpdatedAutoInstruction: ($, { value }) => $.evolve({ autoInstruction: value }),
    ClickedCreateAutomation: ($) => {
      const title = $.model.autoTitle.trim()
      const destinationChannelId = $.model.autoChannel.trim()
      const instruction = $.model.autoInstruction.trim()
      if (!title || !destinationChannelId || !instruction) return $.model
      return $.evolve({ autoTitle: "", autoInstruction: "" }).emit(
        TeamSlackOperationsSubpanelEvents.RequestedCreateAutomation({
          title,
          destinationChannelId,
          cronOrOnceSpec: $.model.autoCron.trim() || "0 9 * * 1",
          instruction
        })
      )
    },
    ClickedDeleteAutomation: ($, { automationId }) =>
      $.emit(TeamSlackOperationsSubpanelEvents.RequestedDeleteAutomation({ automationId })),
    ClickedCancelWatch: ($, { watchId }) =>
      $.emit(TeamSlackOperationsSubpanelEvents.RequestedCancelWatch({ watchId })),
    UpdatedSvcPlugin: ($, { value }) => $.evolve({ svcPlugin: value }),
    UpdatedSvcToken: ($, { value }) => $.evolve({ svcToken: value }),
    ClickedConnectServiceAccount: ($) => {
      const pluginName = $.model.svcPlugin.trim()
      const accessToken = $.model.svcToken.trim()
      if (!pluginName || !accessToken) return $.model
      return $.evolve({ svcToken: "" }).emit(
        TeamSlackOperationsSubpanelEvents.RequestedConnectServiceAccount({
          pluginName,
          accessToken
        })
      )
    },
    ClickedDisconnectServiceAccount: ($, { pluginName }) =>
      $.emit(TeamSlackOperationsSubpanelEvents.RequestedDisconnectServiceAccount({ pluginName })),
    UpdatedWsName: ($, { value }) => $.evolve({ wsName: value }),
    UpdatedWsRepo: ($, { value }) => $.evolve({ wsRepo: value }),
    UpdatedWsVcpus: ($, { value }) => $.evolve({ wsVcpus: value }),
    ClickedCreateWorkspaceRecipe: ($) => {
      const name = $.model.wsName.trim()
      const repo = $.model.wsRepo.trim()
      const vcpus = Math.max(2, Number.parseInt($.model.wsVcpus, 10) || 4)
      if (!name || !repo) return $.model
      return $.emit(
        TeamSlackOperationsSubpanelEvents.RequestedCreateWorkspaceRecipe({
          name,
          repo,
          vcpus
        })
      )
    },
    UpdatedMemSubject: ($, { value }) => $.evolve({ memSubject: value }),
    UpdatedMemText: ($, { value }) => $.evolve({ memText: value }),
    ClickedStoreMemory: ($) => {
      const subjectKey = $.model.memSubject.trim()
      const text = $.model.memText.trim()
      if (!subjectKey || !text) return $.model
      return $.evolve({ memSubject: "", memText: "" }).emit(
        TeamSlackOperationsSubpanelEvents.RequestedStoreMemory({ subjectKey, text })
      )
    },
    ClickedForgetMemory: ($, { memoryId }) =>
      $.emit(TeamSlackOperationsSubpanelEvents.RequestedForgetMemory({ memoryId })),
    ClickedRestoreMemory: ($, { memoryId }) =>
      $.emit(TeamSlackOperationsSubpanelEvents.RequestedRestoreMemory({ memoryId }))
  },

  view: (h, model) => {
    const props = h.props
    const ops = props.operations
    if (!ops) return h.div()

    return h.div
      .attrs({ "data-testid": "slack-operations-subpanel" })
      .class("flex flex-col gap-4 rounded-xl border border-subtle bg-surface-secondary p-4")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex flex-col gap-0.5").children(
            h.span.class("text-xs font-semibold text-primary").children(
              "Autonomous Operations, Memory, Snapshots & Provider Catalog"
            ),
            h.span.class("text-xs text-tertiary").children(
              "Manage Watches & Automations, Zero-Secret Service Accounts, Prewarmed Workspace Snapshots, Scoped Memories, and Code ROI."
            )
          ),
          SegmentedControl(h, {
            key: "ops-tabs",
            value: model.activeTab,
            size: "sm",
            ariaLabel: "Slack operations tab",
            options: [
              { value: "automations", label: `Automations (${ops.automations.length})` },
              { value: "snapshots", label: `Snapshots (${ops.workspaceRecipes.length})` },
              { value: "memories", label: `Memories (${ops.activeMemories.length})` },
              { value: "code", label: "Code ROI" },
              { value: "providers", label: `Providers (${ops.providerCatalog.length})` }
            ],
            onChange: (raw) =>
              TeamSlackOperationsSubpanelMessage.PickedTab({
                tab:
                  raw === "snapshots" ||
                  raw === "memories" ||
                  raw === "code" ||
                  raw === "providers"
                    ? raw
                    : "automations"
              })
          })
        ),

        model.activeTab === "automations"
          ? h.div.class("flex flex-col gap-3").children(
              props.canManage
                ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-4").children(
                    Input(h, {
                      value: model.autoTitle,
                      placeholder: "Weekly sprint recap",
                      size: "sm",
                      ariaLabel: "Automation title",
                      testId: "slack-ops-auto-title",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedAutoTitle({ value })
                    }),
                    Input(h, {
                      value: model.autoChannel,
                      placeholder: "Channel ID (e.g. C07ENG)",
                      size: "sm",
                      ariaLabel: "Destination channel ID",
                      testId: "slack-ops-auto-channel",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedAutoChannel({ value })
                    }),
                    Input(h, {
                      value: model.autoCron,
                      placeholder: "0 9 * * 1",
                      size: "sm",
                      ariaLabel: "Cron schedule",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedAutoCron({ value })
                    }),
                    Input(h, {
                      value: model.autoInstruction,
                      placeholder: "Post merged PR highlights",
                      size: "sm",
                      ariaLabel: "Automation instruction",
                      testId: "slack-ops-auto-instruction",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedAutoInstruction({ value })
                    })
                  )
                : null,
              props.canManage
                ? h.div.class("flex items-center gap-2").children(
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: props.busy,
                      attrs: { "data-testid": "slack-ops-create-auto-btn" },
                      onClick: TeamSlackOperationsSubpanelMessage.ClickedCreateAutomation(),
                      children: "Save Scheduled Automation"
                    })
                  )
                : null,
              ops.automations.length === 0 && ops.watches.length === 0
                ? EmptyMessage(h, {
                    description: "No active automations or thread watches yet."
                  })
                : h.div.class("flex flex-col gap-1.5").children(
                    ...ops.automations.map((a) =>
                      h.div
                        .key(a.automationId)
                        .class(
                          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                        )
                        .children(
                          h.div.class("flex flex-wrap items-center gap-2").children(
                            Badge(h, {
                              color: a.status === "active" ? "success" : "warning",
                              variant: "soft",
                              size: "sm",
                              children: a.status
                            }),
                            h.span.class("font-medium text-primary").children(a.title),
                            h.span.class("text-secondary").children(`-> ${a.destinationChannelId}`),
                            h.span.class("text-tertiary").children(`(${a.credentialMode})`)
                          ),
                          props.canManage
                            ? Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                onClick: TeamSlackOperationsSubpanelMessage.ClickedDeleteAutomation({
                                  automationId: a.automationId
                                }),
                                children: "Delete"
                              })
                            : null
                        )
                    ),
                    ...ops.watches.map((w) =>
                      h.div
                        .key(w.watchId)
                        .class(
                          "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                        )
                        .children(
                          h.div.class("flex flex-wrap items-center gap-2").children(
                            Badge(h, {
                              color: "info",
                              variant: "soft",
                              size: "sm",
                              children: `watch:${w.provider}`
                            }),
                            h.span.class("font-medium text-primary").children(w.resourceId),
                            h.span.class("text-tertiary").children(w.intent)
                          ),
                          props.canManage
                            ? Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                onClick: TeamSlackOperationsSubpanelMessage.ClickedCancelWatch({
                                  watchId: w.watchId
                                }),
                                children: "Cancel Watch"
                              })
                            : null
                        )
                    )
                  )
            )
          : null,

        model.activeTab === "snapshots"
          ? h.div.class("flex flex-col gap-3").children(
              props.canManage
                ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-3").children(
                    Input(h, {
                      value: model.wsName,
                      placeholder: "Workspace recipe name",
                      size: "sm",
                      ariaLabel: "Workspace recipe name",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedWsName({ value })
                    }),
                    Input(h, {
                      value: model.wsRepo,
                      placeholder: "owner/repo",
                      size: "sm",
                      ariaLabel: "Repository identifier",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedWsRepo({ value })
                    }),
                    Input(h, {
                      value: model.wsVcpus,
                      placeholder: "vCPUs (2 GB RAM each)",
                      size: "sm",
                      ariaLabel: "Sandbox vCPUs",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedWsVcpus({ value })
                    })
                  )
                : null,
              props.canManage
                ? h.div.class("flex flex-wrap items-center gap-2").children(
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: props.busy,
                      attrs: { "data-testid": "slack-ops-create-snapshot-btn" },
                      onClick: TeamSlackOperationsSubpanelMessage.ClickedCreateWorkspaceRecipe(),
                      children: "Warm Zero-Secret Workspace Snapshot"
                    })
                  )
                : null,
              ...ops.workspaceRecipes.map((w) =>
                h.div
                  .key(w.workspaceId)
                  .class(
                    "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                  )
                  .children(
                    h.div.class("flex flex-wrap items-center gap-2").children(
                      h.span.class("font-medium text-primary").children(w.name),
                      Badge(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        children: `${w.vcpus} vCPU (${w.vcpus * 2} GB)`
                      }),
                      w.snapshotId
                        ? h.span.class("text-tertiary").children(
                            `snapshot ${w.snapshotId} · profile ${w.profileHash ?? ""}`
                          )
                        : null
                    )
                  )
              ),
              h.div.class("flex flex-col gap-2 pt-2").children(
                h.span.class("text-xs font-medium text-primary").children(
                  "Shared Service Accounts (Host-Only Token Injection)"
                ),
                props.canManage
                  ? h.div.class("flex flex-wrap items-center gap-2").children(
                      Input(h, {
                        value: model.svcPlugin,
                        placeholder: "Plugin (e.g. linear, notion)",
                        size: "sm",
                        ariaLabel: "Service account plugin",
                        onInput: (value) =>
                          TeamSlackOperationsSubpanelMessage.UpdatedSvcPlugin({ value })
                      }),
                      Input(h, {
                        type: "password",
                        value: model.svcToken,
                        placeholder: "Service account token",
                        size: "sm",
                        ariaLabel: "Service account token",
                        onInput: (value) =>
                          TeamSlackOperationsSubpanelMessage.UpdatedSvcToken({ value })
                      }),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        onClick: TeamSlackOperationsSubpanelMessage.ClickedConnectServiceAccount(),
                        children: "Connect Service Account"
                      })
                    )
                  : null,
                ...ops.serviceAccounts.map((sa) =>
                  h.div
                    .key(sa.pluginName)
                    .class(
                      "flex items-center justify-between rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                    )
                    .children(
                      h.span.class("text-primary").children(
                        `${sa.pluginName} · connected by ${sa.connectedByAdminEmail} (key ${sa.keyVersion})`
                      ),
                      props.canManage
                        ? Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            onClick:
                              TeamSlackOperationsSubpanelMessage.ClickedDisconnectServiceAccount({
                                pluginName: sa.pluginName
                              }),
                            children: "Disconnect"
                          })
                        : null
                    )
                )
              )
            )
          : null,

        model.activeTab === "memories"
          ? h.div.class("flex flex-col gap-3").children(
              h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                SegmentedControl(h, {
                  key: "memory-view",
                  value: model.memoryView,
                  size: "sm",
                  ariaLabel: "Memory lifecycle view",
                  options: [
                    { value: "active", label: `Active (${ops.activeMemories.length})` },
                    { value: "archived", label: `Archived (${ops.archivedMemories.length})` }
                  ],
                  onChange: (raw) =>
                    TeamSlackOperationsSubpanelMessage.PickedMemoryView({
                      view: raw === "archived" ? "archived" : "active"
                    })
                })
              ),
              props.canManage && model.memoryView === "active"
                ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-3").children(
                    Input(h, {
                      value: model.memSubject,
                      placeholder: "Topic key (e.g. summary-format)",
                      size: "sm",
                      ariaLabel: "Memory subject key",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedMemSubject({ value })
                    }),
                    Input(h, {
                      value: model.memText,
                      placeholder: "Fact or team preference",
                      size: "sm",
                      ariaLabel: "Memory text",
                      onInput: (value) =>
                        TeamSlackOperationsSubpanelMessage.UpdatedMemText({ value })
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: props.busy,
                      onClick: TeamSlackOperationsSubpanelMessage.ClickedStoreMemory(),
                      children: "Save & Retire Contradictions"
                    })
                  )
                : null,
              ...(model.memoryView === "active" ? ops.activeMemories : ops.archivedMemories).map(
                (m) =>
                  h.div
                    .key(m.memoryId)
                    .class(
                      "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                    )
                    .children(
                      h.div.class("flex flex-col gap-0.5").children(
                        h.span.class("font-medium text-primary").children(
                          `[${m.subjectKey}] ${m.text}`
                        ),
                        m.archivedReason
                          ? h.span.class("text-tertiary").children(
                              `Archived reason: ${m.archivedReason}`
                            )
                          : null
                      ),
                      props.canManage
                        ? m.archived
                          ? Button(h, {
                              color: "primary",
                              variant: "outline",
                              size: "xs",
                              onClick: TeamSlackOperationsSubpanelMessage.ClickedRestoreMemory({
                                memoryId: m.memoryId
                              }),
                              children: "Restore"
                            })
                          : Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              onClick: TeamSlackOperationsSubpanelMessage.ClickedForgetMemory({
                                memoryId: m.memoryId
                              }),
                              children: "Forget"
                            })
                        : null
                    )
              )
            )
          : null,

        model.activeTab === "code"
          ? h.div.class("flex flex-col gap-3").children(
              h.div.class("grid grid-cols-2 gap-3 sm:grid-cols-4").children(
                h.div.class("rounded-lg border border-subtle bg-surface-primary p-3").children(
                  h.span.class("text-xs text-tertiary").children("Pull Requests"),
                  h.div.class("text-sm font-semibold text-primary").children(
                    `${ops.codeAnalytics.mergedPullRequests} / ${ops.codeAnalytics.totalPullRequests} merged`
                  )
                ),
                h.div.class("rounded-lg border border-subtle bg-surface-primary p-3").children(
                  h.span.class("text-xs text-tertiary").children("Merge Rate"),
                  h.div.class("text-sm font-semibold text-primary").children(
                    `${ops.codeAnalytics.overallMergeRatePct}%`
                  )
                ),
                h.div.class("rounded-lg border border-subtle bg-surface-primary p-3").children(
                  h.span.class("text-xs text-tertiary").children("Median Merge Time"),
                  h.div.class("text-sm font-semibold text-primary").children(
                    ops.codeAnalytics.overallMedianMergeTimeMs !== null
                      ? `${Math.round(ops.codeAnalytics.overallMedianMergeTimeMs / 60_000)}m`
                      : "—"
                  )
                ),
                h.div.class("rounded-lg border border-subtle bg-surface-primary p-3").children(
                  h.span.class("text-xs text-tertiary").children("Code Change Spend"),
                  h.div.class("text-sm font-semibold text-primary").children(
                    formatUsdFromMicros(ops.codeAnalytics.totalCostUsdMicros)
                  )
                )
              ),
              ...ops.codeAnalytics.byRepository.map((r) =>
                h.div
                  .key(r.repo)
                  .class(
                    "flex items-center justify-between rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-xs"
                  )
                  .children(
                    h.span.class("font-medium text-primary").children(r.repo),
                    h.span.class("text-secondary").children(
                      `${r.mergedPullRequests}/${r.totalPullRequests} merged (${r.mergeRatePct}%) · ${formatUsdFromMicros(r.totalCostUsdMicros)}`
                    )
                  )
              )
            )
          : null,

        model.activeTab === "providers"
          ? h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
              ...ops.providerCatalog.map((p) =>
                h.div
                  .key(p.pluginName)
                  .class(
                    "flex flex-col gap-1 rounded-lg border border-subtle bg-surface-primary p-3 text-xs"
                  )
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("font-semibold text-primary").children(p.displayName),
                      Badge(h, {
                        color: p.readOnlyByDefault ? "success" : "secondary",
                        variant: "outline",
                        size: "sm",
                        children: p.readOnlyByDefault ? "read-only default" : p.authModel
                      })
                    ),
                    h.span.class("text-tertiary").children(p.summary)
                  )
              )
            )
          : null
      )
  }
})
