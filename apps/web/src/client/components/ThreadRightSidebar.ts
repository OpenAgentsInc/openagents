// Firm reason: 6 (Approved @openagentsinc/ui Darklit right inspector rail for chat sessions: Environment, Context, Connectors, Outputs, Changes).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Button } from "@openagentsinc/ui/primitives"

export const ThreadRightSidebarOutputItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["image", "video", "code", "doc", "file"]),
  source: Schema.Literals(["diff", "message"])
})
export type ThreadRightSidebarOutputItem = typeof ThreadRightSidebarOutputItem.Type

export const ThreadRightSidebarConnectorItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  provider: Schema.String,
  connected: Schema.Boolean
})
export type ThreadRightSidebarConnectorItem = typeof ThreadRightSidebarConnectorItem.Type

export const ThreadRightSidebarProps = Schema.Struct({
  sessionId: Schema.String,
  signedIn: Schema.Boolean,
  isEmptyChat: Schema.Boolean,
  running: Schema.Boolean,
  workerStatus: Schema.optional(Schema.String),
  executionTarget: Schema.Literals(["cloud", "desktop"]),
  environmentName: Schema.String,
  repoSlug: Schema.NullOr(Schema.String),
  branchName: Schema.NullOr(Schema.String),
  contextPct: Schema.Number,
  outputTokens: Schema.NullOr(Schema.Number),
  messageCount: Schema.Number,
  projectId: Schema.NullOr(Schema.String),
  projectName: Schema.NullOr(Schema.String),
  messageOutputs: Schema.Array(ThreadRightSidebarOutputItem)
})
export type ThreadRightSidebarProps = typeof ThreadRightSidebarProps.Type

const RailTelemetryResult = Schema.Struct({
  connectors: Schema.Array(ThreadRightSidebarConnectorItem),
  diffFiles: Schema.Array(ThreadRightSidebarOutputItem),
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFileCount: Schema.Number,
  gitBranch: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  prNumber: Schema.NullOr(Schema.Number)
})
type RailTelemetryResult = typeof RailTelemetryResult.Type

const ThreadRightSidebarModel = Schema.Struct({
  loadedKey: Schema.String,
  connectorsOpen: Schema.Boolean,
  outputsExpanded: Schema.Boolean,
  connectors: Schema.Array(ThreadRightSidebarConnectorItem),
  diffFiles: Schema.Array(ThreadRightSidebarOutputItem),
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFileCount: Schema.Number,
  gitBranch: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  prNumber: Schema.NullOr(Schema.Number)
})

const ThreadRightSidebarMessage = UiSchema.TaggedEnum({
  AutoLoad: { key: Schema.String },
  SettledTelemetry: { result: RailTelemetryResult },
  ToggledConnectors: {},
  ToggledOutputsExpanded: {},
  ClickedOpenEnvironments: {},
  ClickedOpenSettings: {},
  ClickedOpenProject: { projectId: Schema.String },
  ClickedOpenFiles: {},
  ClickedOpenChanges: {},
  ClickedOpenPrUrl: { url: Schema.String }
})
type ThreadRightSidebarMessage = typeof ThreadRightSidebarMessage.Type

export const ThreadRightSidebarEvents = UiSchema.TaggedEnum({
  RequestedOpenEnvironments: {},
  RequestedOpenSettings: {},
  RequestedOpenProject: { projectId: Schema.String },
  RequestedOpenFiles: {},
  RequestedOpenChanges: {},
  RequestedOpenExternalUrl: { url: Schema.String }
})
export type ThreadRightSidebarEvents = typeof ThreadRightSidebarEvents.Type

const baseNameOf = (rawPath: string): string => {
  const cleaned = rawPath.trim().replace(/\/+$/, "")
  const parts = cleaned.split("/").filter((p) => p.length > 0)
  return parts.length > 0 ? parts[parts.length - 1]! : cleaned
}

export const inferOutputFileKind = (
  rawPath: string
): "image" | "video" | "code" | "doc" | "file" => {
  const lower = rawPath.trim().toLowerCase()
  if (/\.(png|jpe?g|webp|gif|svg|ico|bmp|avif)$/.test(lower)) return "image"
  if (/\.(mp4|webm|mov|m4v|mkv)$/.test(lower)) return "video"
  if (/\.(ts|tsx|js|jsx|mjs|cjs|coax|rs|py|go|java|kt|swift|c|cc|cpp|h|hpp|css|scss|html|json|yaml|yml|toml|sql|sh)$/.test(lower)) {
    return "code"
  }
  if (/\.(md|mdx|txt|pdf|docx?|xlsx?|pptx?|csv|rtf)$/.test(lower)) return "doc"
  return "file"
}

const iconForOutputKind = (kind: ThreadRightSidebarOutputItem["kind"]): IconName => {
  switch (kind) {
    case "image":
      return "image"
    case "video":
      return "play"
    case "code":
      return "file-code"
    case "doc":
    default:
      return "file-text"
  }
}

const iconForProvider = (provider: string): IconName => {
  const p = provider.toLowerCase()
  if (p.includes("drive") || p.includes("dropbox")) return "folder"
  if (p.includes("github") || p.includes("git")) return "git-branch"
  if (p.includes("slack")) return "message-square"
  return "plug"
}

const formatProviderDisplayName = (provider: string): string => {
  switch (provider) {
    case "google_drive":
      return "Google Drive"
    case "google_workspace":
      return "Google Workspace"
    case "dropbox":
      return "Dropbox"
    case "slack":
      return "Slack"
    case "notion":
      return "Notion"
    case "github":
      return "GitHub"
    case "linear":
      return "Linear"
    case "figma":
      return "Figma"
    case "jira":
      return "Jira"
    case "custom_mcp":
      return "Custom MCP"
    default:
      return provider.replace(/_/g, " ")
  }
}

const formatCompactCount = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return "0"
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return String(Math.round(n))
}

/**
 * Extracts deduplicated output files & attachments mentioned or created across
 * a thread's messages so the right sidebar Outputs section stays populated even
 * before or without a git diff.
 */
export const extractMessageOutputItems = (
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ThreadRightSidebarOutputItem> => {
  const seen = new Set<string>()
  const out: Array<ThreadRightSidebarOutputItem> = []
  const push = (rawPath: string, explicitKind?: ThreadRightSidebarOutputItem["kind"]) => {
    const trimmed = rawPath.trim()
    if (trimmed.length === 0 || trimmed.length > 260) return
    const name = baseNameOf(trimmed)
    if (name.length === 0 || name.startsWith(".")) return
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: `msg-out-${key}`,
      name,
      path: trimmed,
      kind: explicitKind ?? inferOutputFileKind(trimmed),
      source: "message"
    })
  }

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.attachments) {
      for (const att of msg.attachments) {
        if (att.name) push(att.name, "image")
      }
    }
    if (msg.fileAttachments) {
      for (const fa of msg.fileAttachments) {
        if (fa.name) push(fa.name)
      }
    }
    if (msg.mcpApps) {
      for (const app of msg.mcpApps) {
        if (app.title) push(app.title, "doc")
      }
    }
    for (const t of msg.tools) {
      if (t.path && t.path.includes(".") && t.kind === "command") {
        push(t.path)
      }
    }
    if (msg.activity) {
      for (const act of msg.activity) {
        if (act.path && act.path.includes(".") && act.kind === "command") {
          push(act.path)
        }
      }
    }
    if (out.length >= 20) break
  }

  return out
}

const LoadRailTelemetryCmd = Command.make(
  "openagents/ThreadRightSidebarLoad",
  {
    args: {
      sessionId: Schema.String,
      signedIn: Schema.Boolean,
      isEmptyChat: Schema.Boolean,
      projectId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ sessionId, signedIn, isEmptyChat, projectId }) =>
    Effect.promise(async (): Promise<ThreadRightSidebarMessage> => {
      const connectors: Array<ThreadRightSidebarConnectorItem> = []
      const seenConnectors = new Set<string>()
      const addConnector = (item: ThreadRightSidebarConnectorItem) => {
        const key = `${item.provider}:${item.name}`.toLowerCase()
        if (seenConnectors.has(key)) return
        seenConnectors.add(key)
        connectors.push(item)
      }

      let diffFiles: Array<ThreadRightSidebarOutputItem> = []
      let additions = 0
      let deletions = 0
      let changedFileCount = 0
      let gitBranch: string | null = null
      let prUrl: string | null = null
      let prNumber: number | null = null

      const tasks: Array<Promise<void>> = []

      if (signedIn) {
        tasks.push(
          (async () => {
            try {
              const res = await fetch("/api/oauth-connections", {
                credentials: "same-origin",
                cache: "no-store"
              })
              if (!res.ok) return
              const data = (await res.json()) as {
                connections?: ReadonlyArray<{
                  connectionId?: string
                  provider?: string
                  displayName?: string
                  accountLabel?: string
                  status?: string
                }>
              }
              for (const c of data.connections ?? []) {
                if (c.status !== "connected") continue
                const provider = c.provider ?? "custom_mcp"
                addConnector({
                  id: c.connectionId ?? `${provider}-${connectors.length}`,
                  name: c.displayName?.trim() || formatProviderDisplayName(provider),
                  provider,
                  connected: true
                })
              }
            } catch {
              // silently degrade
            }
          })()
        )
        if (projectId) {
          tasks.push(
            (async () => {
              try {
                const res = await fetch(
                  `/api/projects/${encodeURIComponent(projectId)}/mcp/connectors`,
                  { credentials: "same-origin", cache: "no-store" }
                )
                if (!res.ok) return
                const data = (await res.json()) as {
                  connectors?: ReadonlyArray<{
                    id?: string
                    name?: string
                    enabled?: boolean
                  }>
                }
                for (const mc of data.connectors ?? []) {
                  if (mc.enabled === false || !mc.name) continue
                  addConnector({
                    id: mc.id ?? `mcp-${connectors.length}`,
                    name: mc.name,
                    provider: "custom_mcp",
                    connected: true
                  })
                }
              } catch {
                // silently degrade
              }
            })()
          )
        }
      }

      if (!isEmptyChat && sessionId.trim().length > 0 && sessionId !== "demo") {
        tasks.push(
          (async () => {
            try {
              const res = await fetch(
                `/api/workspace/diff?sessionId=${encodeURIComponent(sessionId)}`,
                { credentials: "same-origin", cache: "no-store" }
              )
              if (!res.ok) return
              const data = (await res.json()) as {
                files?: ReadonlyArray<{
                  path?: string
                  additions?: number
                  deletions?: number
                }>
              }
              const files = Array.isArray(data.files) ? data.files : []
              changedFileCount = files.length
              const nextFiles: Array<ThreadRightSidebarOutputItem> = []
              for (const f of files) {
                additions += typeof f.additions === "number" ? f.additions : 0
                deletions += typeof f.deletions === "number" ? f.deletions : 0
                if (typeof f.path === "string" && f.path.trim().length > 0) {
                  nextFiles.push({
                    id: `diff-${f.path}`,
                    name: baseNameOf(f.path),
                    path: f.path,
                    kind: inferOutputFileKind(f.path),
                    source: "diff"
                  })
                }
              }
              diffFiles = nextFiles
            } catch {
              // silently degrade
            }
          })(),
          (async () => {
            try {
              const res = await fetch(
                `/api/workspace/git/status?sessionId=${encodeURIComponent(sessionId)}`,
                { credentials: "same-origin", cache: "no-store" }
              )
              if (!res.ok) return
              const data = (await res.json()) as {
                branch?: string
                prUrl?: string | null
                prNumber?: number | null
              }
              if (typeof data.branch === "string" && data.branch.trim().length > 0) {
                gitBranch = data.branch.trim()
              }
              if (typeof data.prUrl === "string" && data.prUrl.trim().length > 0) {
                prUrl = data.prUrl.trim()
              }
              if (typeof data.prNumber === "number") {
                prNumber = data.prNumber
              }
            } catch {
              // silently degrade
            }
          })()
        )
      }

      await Promise.all(tasks)
      return ThreadRightSidebarMessage.SettledTelemetry({
        result: {
          connectors,
          diffFiles,
          additions,
          deletions,
          changedFileCount,
          gitBranch,
          prUrl,
          prNumber
        }
      })
    })
)

const MAX_COLLAPSED_OUTPUTS = 5

export const ThreadRightSidebar = Html.component({
  name: "ThreadRightSidebar",
  props: ThreadRightSidebarProps,
  model: ThreadRightSidebarModel,
  message: ThreadRightSidebarMessage,
  events: ThreadRightSidebarEvents,
  restore: false
}).make({
  init: () => ({
    loadedKey: "",
    connectorsOpen: true,
    outputsExpanded: false,
    connectors: [],
    diffFiles: [],
    additions: 0,
    deletions: 0,
    changedFileCount: 0,
    gitBranch: null,
    prUrl: null,
    prNumber: null
  }),

  subscriptions: ({ props, model }) => {
    const key = `${props.sessionId}:${props.signedIn ? 1 : 0}:${props.isEmptyChat ? 1 : 0}:${props.messageCount}:${props.projectId ?? ""}`
    if (model.loadedKey === key) return []
    return [
      Subscription.make(
        `openagents/ThreadRightSidebarAutoLoad/${key}`,
        Stream.callback<ThreadRightSidebarMessage>((queue) =>
          Effect.sync(() => {
            Queue.offerUnsafe(queue, ThreadRightSidebarMessage.AutoLoad({ key }))
          })
        )
      )
    ]
  },

  update: {
    AutoLoad: ($, { key }) =>
      $.evolve({ loadedKey: key }).run(
        LoadRailTelemetryCmd.make({
          sessionId: $.props.sessionId,
          signedIn: $.props.signedIn,
          isEmptyChat: $.props.isEmptyChat,
          projectId: $.props.projectId
        })
      ),

    SettledTelemetry: ($, { result }) =>
      $.evolve({
        connectors: [...result.connectors],
        diffFiles: [...result.diffFiles],
        additions: result.additions,
        deletions: result.deletions,
        changedFileCount: result.changedFileCount,
        gitBranch: result.gitBranch,
        prUrl: result.prUrl,
        prNumber: result.prNumber
      }),

    ToggledConnectors: ($) => $.evolve({ connectorsOpen: !$.model.connectorsOpen }),
    ToggledOutputsExpanded: ($) => $.evolve({ outputsExpanded: !$.model.outputsExpanded }),

    ClickedOpenEnvironments: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenEnvironments()),
    ClickedOpenSettings: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenSettings()),
    ClickedOpenProject: ($, { projectId }) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenProject({ projectId })),
    ClickedOpenFiles: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenFiles()),
    ClickedOpenChanges: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenChanges()),
    ClickedOpenPrUrl: ($, { url }) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenExternalUrl({ url }))
  },

  view: (h, model) => {
    const props = h.props
    const effectiveBranch = model.gitBranch ?? props.branchName
    const envStatusLabel = props.running
      ? "Working"
      : props.workerStatus === "starting"
        ? "Connecting"
        : props.executionTarget === "desktop"
          ? "Local"
          : "Ready"

    // Combine workspace diff files + message outputs without duplicates
    const combinedOutputs: Array<ThreadRightSidebarOutputItem> = []
    const seenOutputs = new Set<string>()
    for (const item of [...model.diffFiles, ...props.messageOutputs]) {
      const k = item.name.toLowerCase()
      if (seenOutputs.has(k)) continue
      seenOutputs.add(k)
      combinedOutputs.push(item)
    }
    const visibleOutputs = model.outputsExpanded
      ? combinedOutputs
      : combinedOutputs.slice(0, MAX_COLLAPSED_OUTPUTS)
    const hasMoreOutputs = combinedOutputs.length > MAX_COLLAPSED_OUTPUTS
    const hasChanges = model.additions > 0 || model.deletions > 0 || model.changedFileCount > 0
    const clampedContextPct = Math.max(0, Math.min(100, Math.round(props.contextPct)))

    return h.aside
      .class("oa-thread-rail")
      .attrs({
        "aria-label": "Session sidebar",
        "data-testid": "thread-right-sidebar"
      })
      .children(
        // 1. Environment
        h.section
          .class("oa-thread-rail-section")
          .attrs({ "data-testid": "right-sidebar-environment" })
          .children(
            h.div.class("oa-thread-rail-heading").children(h.span("Environment")),
            // Environment row: icon + name | status + gear
            h.div.class("oa-thread-rail-row").children(
              h.div.class("oa-thread-rail-row-main").children(
                Icon(h, {
                  name: props.executionTarget === "desktop" ? "terminal" : "cloud",
                  size: 14,
                  className: "oa-thread-rail-icon"
                }),
                h.span
                  .class("oa-thread-rail-label")
                  .attrs({ title: props.environmentName })
                  .children(props.environmentName)
              ),
              h.div.class("oa-thread-rail-row-end").children(
                h.span
                  .class("oa-thread-rail-status")
                  .attrs({ "data-testid": "right-sidebar-env-status" })
                  .children(envStatusLabel),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  uniform: true,
                  attrs: {
                    "aria-label": "Environment settings",
                    title: "Environment settings",
                    "data-testid": "right-sidebar-env-settings-btn"
                  },
                  onClick: ThreadRightSidebarMessage.ClickedOpenEnvironments(),
                  children: Icon(h, { name: "settings", size: 14 })
                })
              )
            ),

            // Repo row: icon + slug | + button
            h.div.class("oa-thread-rail-row").children(
              h.div.class("oa-thread-rail-row-main").children(
                Icon(h, { name: "folder", size: 14, className: "oa-thread-rail-icon" }),
                h.span
                  .class(props.repoSlug ? "oa-thread-rail-label" : "oa-thread-rail-muted truncate")
                  .attrs({ title: props.repoSlug ?? "No repository linked" })
                  .children(props.repoSlug ?? "No repository")
              ),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                attrs: {
                  "aria-label": "Add or switch repository",
                  title: "Add or switch repository",
                  "data-testid": "right-sidebar-add-repo-btn"
                },
                onClick: ThreadRightSidebarMessage.ClickedOpenEnvironments(),
                children: Icon(h, { name: "plus", size: 14 })
              })
            ),

            // Branch row (shown whenever branch is known)
            effectiveBranch
              ? h.div
                  .class("oa-thread-rail-row")
                  .attrs({ "data-testid": "right-sidebar-branch-row" })
                  .children(
                    h.div.class("oa-thread-rail-row-main").children(
                      Icon(h, {
                        name: "git-branch",
                        size: 14,
                        className: "oa-thread-rail-icon"
                      }),
                      h.span
                        .class("oa-thread-rail-label font-mono")
                        .attrs({ title: effectiveBranch })
                        .children(effectiveBranch)
                    )
                  )
              : null
          ),

        // 2. Context
        h.section
          .class("oa-thread-rail-section")
          .attrs({ "data-testid": "right-sidebar-context" })
          .children(
            h.div.class("oa-thread-rail-heading").children(h.span("Context")),
            props.isEmptyChat
              ? h.p
                  .class("oa-thread-rail-muted")
                  .attrs({ "data-testid": "right-sidebar-context-empty" })
                  .children("Send a message to see context usage.")
              : h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("flex items-center justify-between gap-2 text-xs").children(
                    h.span
                      .class("oa-thread-rail-muted")
                      .attrs({ "data-testid": "right-sidebar-context-pct" })
                      .children(`${clampedContextPct}% context used`),
                    props.outputTokens !== null && props.outputTokens > 0
                      ? h.span
                          .class("oa-thread-rail-muted")
                          .children(`${formatCompactCount(props.outputTokens)} tokens`)
                      : null
                  ),
                  h.div.class("oa-thread-rail-context-track").children(
                    h.div
                      .class("oa-thread-rail-context-fill")
                      .attrs({ "data-warn": clampedContextPct >= 80 ? "true" : undefined })
                      .style({ width: `${Math.max(4, clampedContextPct)}%` })
                  )
                ),
            props.projectId && props.projectName
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  className: "w-full justify-start px-1.5 -mx-1.5",
                  attrs: { "data-testid": "right-sidebar-project-btn" },
                  onClick: ThreadRightSidebarMessage.ClickedOpenProject({
                    projectId: props.projectId
                  }),
                  children: [
                    Icon(h, { name: "layers", size: 14, className: "oa-thread-rail-icon" }),
                    h.span.class("truncate").children(props.projectName)
                  ]
                })
              : null
          ),

        h.div.class("oa-thread-rail-divider"),

        // 3. Connectors (collapsible)
        h.section
          .class("oa-thread-rail-section")
          .attrs({ "data-testid": "right-sidebar-connectors" })
          .children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              className: "w-full justify-start px-1.5 -mx-1.5 text-tertiary",
              attrs: {
                "aria-expanded": model.connectorsOpen ? "true" : "false",
                "data-testid": "right-sidebar-connectors-toggle"
              },
              onClick: ThreadRightSidebarMessage.ToggledConnectors(),
              children: [
                h.span.class("text-xs font-medium").children("Connectors"),
                Icon(h, {
                  name: model.connectorsOpen ? "chevron-down" : "chevron-right",
                  size: 12
                })
              ]
            }),
            model.connectorsOpen
              ? model.connectors.length > 0
                ? h.div.class("flex flex-col gap-0.5").children(
                    ...model.connectors.map((c) =>
                      Button(h, {
                        key: `rail-conn-${c.id}`,
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        className: "w-full justify-between px-1.5 -mx-1.5",
                        attrs: { "data-testid": `right-sidebar-connector-${c.id}` },
                        onClick: ThreadRightSidebarMessage.ClickedOpenSettings(),
                        children: [
                          h.span.class("oa-thread-rail-row-main").children(
                            Icon(h, {
                              name: iconForProvider(c.provider),
                              size: 14,
                              className: "oa-thread-rail-icon"
                            }),
                            h.span.class("oa-thread-rail-label").children(c.name)
                          ),
                          c.connected ? h.span.class("oa-thread-rail-dot") : null
                        ]
                      })
                    )
                  )
                : Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    className: "w-full justify-start px-1.5 -mx-1.5 text-tertiary",
                    attrs: { "data-testid": "right-sidebar-connect-tools-btn" },
                    onClick: ThreadRightSidebarMessage.ClickedOpenSettings(),
                    children: [
                      Icon(h, { name: "plus", size: 14, className: "oa-thread-rail-icon" }),
                      h.span.class("truncate text-xs").children("Connect tools")
                    ]
                  })
              : null
          ),

        // 4. Outputs
        h.section
          .class("oa-thread-rail-section")
          .attrs({ "data-testid": "right-sidebar-outputs" })
          .children(
            h.div.class("oa-thread-rail-heading").children(h.span("Outputs")),
            visibleOutputs.length === 0
              ? h.p.class("oa-thread-rail-muted").children("No outputs yet.")
              : h.div.class("flex flex-col gap-0.5").children(
                  ...visibleOutputs.map((item) =>
                    Button(h, {
                      key: item.id,
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      className: "w-full justify-start px-1.5 -mx-1.5",
                      attrs: {
                        title: item.path,
                        "data-testid": `right-sidebar-output-${item.name}`
                      },
                      onClick:
                        item.source === "diff"
                          ? ThreadRightSidebarMessage.ClickedOpenChanges()
                          : ThreadRightSidebarMessage.ClickedOpenFiles(),
                      children: [
                        Icon(h, {
                          name: iconForOutputKind(item.kind),
                          size: 14,
                          className: "oa-thread-rail-icon"
                        }),
                        h.span.class("oa-thread-rail-label").children(item.name)
                      ]
                    })
                  ),
                  hasMoreOutputs
                    ? Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "2xs",
                        className: "self-start px-1.5 -mx-1.5 text-tertiary",
                        attrs: { "data-testid": "right-sidebar-outputs-toggle" },
                        onClick: ThreadRightSidebarMessage.ToggledOutputsExpanded(),
                        children: model.outputsExpanded
                          ? "Show less"
                          : `Show more`
                      })
                    : null
                )
          ),

        // 5. Changes
        h.section
          .class("oa-thread-rail-section")
          .attrs({ "data-testid": "right-sidebar-changes" })
          .children(
            h.div.class("oa-thread-rail-heading").children(h.span("Changes")),
            h.div.class("oa-thread-rail-row").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                className: "min-w-0 justify-start px-1.5 -mx-1.5",
                attrs: { "data-testid": "right-sidebar-changes-summary" },
                onClick: ThreadRightSidebarMessage.ClickedOpenChanges(),
                children: hasChanges
                  ? [
                      Icon(h, { name: "diff", size: 14, className: "oa-thread-rail-icon" }),
                      h.span
                        .class("oa-thread-rail-diff-add")
                        .children(`+${model.additions.toLocaleString()}`),
                      h.span
                        .class("oa-thread-rail-diff-del")
                        .children(`-${model.deletions.toLocaleString()}`)
                    ]
                  : [
                      Icon(h, { name: "diff", size: 14, className: "oa-thread-rail-icon" }),
                      h.span.class("oa-thread-rail-muted").children("No changes")
                    ]
              }),
              model.prUrl
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    attrs: { "data-testid": "right-sidebar-view-pr-btn" },
                    onClick: ThreadRightSidebarMessage.ClickedOpenPrUrl({ url: model.prUrl }),
                    children: model.prNumber !== null ? `PR #${model.prNumber}` : "View PR"
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    disabled: props.isEmptyChat && !hasChanges,
                    attrs: { "data-testid": "right-sidebar-create-pr-btn" },
                    onClick: ThreadRightSidebarMessage.ClickedOpenChanges(),
                    children: [
                      h.span("Create PR"),
                      Icon(h, { name: "chevron-down", size: 12 })
                    ]
                  })
            )
          )
      )
  }
})
