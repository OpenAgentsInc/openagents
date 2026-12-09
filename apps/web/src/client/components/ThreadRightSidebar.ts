// Firm reason: 6 (Approved @openagentsinc/ui Darklit right inspector rail for chat sessions backed by unified ChatInfoSidebar with inline diff/file drawer).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { ChatMessage } from "@openagentsinc/shared/wire.ts"
import {
  RsiChatInfoLoopSnapshot,
  RsiChatInfoSection,
  sanitizeRsiActionHref
} from "@openagentsinc/ui/rsi"
import {
  ChatInfoSidebar,
  type ChatInfoConnectorItem,
  type ChatInfoFileItem,
  type ChatInfoInlinePreview
} from "@openagentsinc/ui/workbench"
import {
  computeNextRaisedCapMicros,
  deriveConversationRsiLoopSnapshot,
  extractRsiLoopFromSessionSnapshotJson,
  mergeRsiLoopSnapshotWithOverride,
  RsiBusyAction,
  RsiClientLoopOverride
} from "./rsiSidebarBridge.ts"
import { RsiCardActionClient } from "../services/RsiCardActionClient.ts"

export const ThreadRightSidebarOutputItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["image", "video", "code", "doc", "file"]),
  source: Schema.Literals(["diff", "message"]),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  patch: Schema.optional(Schema.NullOr(Schema.String))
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
  modelLabel: Schema.optional(Schema.NullOr(Schema.String)),
  modeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  isMobile: Schema.optional(Schema.Boolean),
  messageOutputs: Schema.Array(ThreadRightSidebarOutputItem),
  rsiLoop: Schema.optional(Schema.NullOr(RsiChatInfoLoopSnapshot)),
  messages: Schema.optional(Schema.Array(ChatMessage))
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
  prNumber: Schema.NullOr(Schema.Number),
  rsiLoop: Schema.NullOr(RsiChatInfoLoopSnapshot)
})
type RailTelemetryResult = typeof RailTelemetryResult.Type

const InlinePreviewState = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  mode: Schema.Literals(["diff", "file"]),
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  patch: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean
})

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
  prNumber: Schema.NullOr(Schema.Number),
  preview: Schema.NullOr(InlinePreviewState),
  rsiLoop: Schema.NullOr(RsiChatInfoLoopSnapshot),
  rsiOutputsExpanded: Schema.Boolean,
  rsiStatusOverride: Schema.NullOr(Schema.Literals(["active", "paused_user"])),
  rsiCapOverride: Schema.NullOr(Schema.Number),
  rsiBusyAction: Schema.NullOr(RsiBusyAction)
})

const ThreadRightSidebarMessage = UiSchema.TaggedEnum({
  AutoLoad: { key: Schema.String },
  SettledTelemetry: { result: RailTelemetryResult },
  ToggledConnectors: {},
  ToggledOutputsExpanded: {},
  ClickedOpenEnvironments: {},
  ClickedOpenSettings: {},
  ClickedOpenProject: { projectId: Schema.String },
  ClickedOpenPrUrl: { url: Schema.String },
  ClickedClose: {},
  SelectedOutputItem: {
    path: Schema.String,
    name: Schema.String,
    source: Schema.Literals(["diff", "message"])
  },
  SwitchedPreviewMode: { mode: Schema.Literals(["diff", "file"]) },
  ClosedPreview: {},
    SettledFilePreview: {
      path: Schema.String,
      ok: Schema.Boolean,
      content: Schema.NullOr(Schema.String),
      truncated: Schema.Boolean,
      error: Schema.NullOr(Schema.String)
    },
    ToggledRsiOutputs: {},
    ToggledRsiPause: {
      action: Schema.Literals(["pause", "resume"]),
      loopId: Schema.String
    },
    ClickedRsiRaiseCap: {
      loopId: Schema.String,
      nextCapMicros: Schema.Number
    },
    SettledRsiRailAction: {
      ok: Schema.Boolean,
      override: Schema.NullOr(RsiClientLoopOverride)
    }
  })
type ThreadRightSidebarMessage = typeof ThreadRightSidebarMessage.Type

export const ThreadRightSidebarEvents = UiSchema.TaggedEnum({
  RequestedOpenEnvironments: {},
  RequestedOpenSettings: {},
  RequestedOpenProject: { projectId: Schema.String },
  RequestedOpenExternalUrl: { url: Schema.String },
  RequestedClose: {},
  RsiLoopMutated: { override: RsiClientLoopOverride }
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

/**
 * Extracts deduplicated output files & attachments mentioned or created across
 * a thread's messages so the right sidebar Files & Outputs section stays
 * populated even before or without a git diff.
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
      let rsiLoop: RsiChatInfoLoopSnapshot | null = null

      const tasks: Array<Promise<void>> = []

      if (signedIn) {
        tasks.push(
          (async () => {
            try {
              const res = await defaultApiHttpBoundary.fetch("/api/oauth-connections", {
                credentials: "same-origin",
                cache: "no-store",
                timeoutMs: 10_000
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
                const res = await defaultApiHttpBoundary.fetch(
                  `/api/projects/${encodeURIComponent(projectId)}/mcp/connectors`,
                  { credentials: "same-origin", cache: "no-store", timeoutMs: 10_000 }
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
              const res = await defaultApiHttpBoundary.fetch(
                `/api/workspace/diff?sessionId=${encodeURIComponent(sessionId)}`,
                { credentials: "same-origin", cache: "no-store", timeoutMs: 10_000 }
              )
              if (!res.ok) return
              const data = (await res.json()) as {
                files?: ReadonlyArray<{
                  path?: string
                  additions?: number
                  deletions?: number
                  patch?: string
                }>
              }
              const files = Array.isArray(data.files) ? data.files : []
              changedFileCount = files.length
              const nextFiles: Array<ThreadRightSidebarOutputItem> = []
              for (const f of files) {
                const add = typeof f.additions === "number" ? f.additions : 0
                const del = typeof f.deletions === "number" ? f.deletions : 0
                additions += add
                deletions += del
                if (typeof f.path === "string" && f.path.trim().length > 0) {
                  nextFiles.push({
                    id: `diff-${f.path}`,
                    name: baseNameOf(f.path),
                    path: f.path,
                    kind: inferOutputFileKind(f.path),
                    source: "diff",
                    additions: add,
                    deletions: del,
                    ...(typeof f.patch === "string" ? { patch: f.patch } : {})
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
              const res = await defaultApiHttpBoundary.fetch(
                `/api/workspace/git/status?sessionId=${encodeURIComponent(sessionId)}`,
                { credentials: "same-origin", cache: "no-store", timeoutMs: 10_000 }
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
          })(),
          (async () => {
            const res = await defaultApiHttpBoundary
              .fetch(`/api/sessions/${encodeURIComponent(sessionId)}/snapshot`, {
                credentials: "same-origin",
                cache: "no-store",
                timeoutMs: 10_000
              })
              .then(
                (r) => r,
                (err: unknown) => (err ? null : null)
              )
            if (!res || !res.ok) return
            const rawText = await res.text().then(
              (t) => t,
              (err: unknown) => (err ? "" : "")
            )
            if (rawText.length > 0) {
              rsiLoop = extractRsiLoopFromSessionSnapshotJson(rawText)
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
          prNumber,
          rsiLoop
        }
      })
    })
)

const LoadFilePreviewCmd = Command.make(
  "openagents/ThreadRightSidebarFilePreview",
  {
    args: {
      sessionId: Schema.String,
      path: Schema.String
    },
    mode: "switch"
  },
  ({ sessionId, path }) =>
    Effect.promise(async (): Promise<ThreadRightSidebarMessage> => {
      if (sessionId.trim().length === 0 || sessionId === "demo") {
        return ThreadRightSidebarMessage.SettledFilePreview({
          path,
          ok: false,
          content: null,
          truncated: false,
          error: "File preview unavailable."
        })
      }
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/workspace/file?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(path)}`,
          { credentials: "same-origin", cache: "no-store", timeoutMs: 10_000 }
        )
        if (!res.ok) {
          return ThreadRightSidebarMessage.SettledFilePreview({
            path,
            ok: false,
            content: null,
            truncated: false,
            error: "Couldn't load file preview."
          })
        }
        const data = (await res.json()) as {
          content?: string
          truncated?: boolean
        }
        return ThreadRightSidebarMessage.SettledFilePreview({
          path,
          ok: true,
          content: typeof data.content === "string" ? data.content : "",
          truncated: Boolean(data.truncated),
          error: null
        })
      } catch {
        return ThreadRightSidebarMessage.SettledFilePreview({
          path,
          ok: false,
          content: null,
          truncated: false,
          error: "Couldn't load file preview."
        })
      }
    })
)

const ExecuteRailRsiActionCmd = Command.make(
  "openagents/ThreadRightSidebarRsiAction",
  {
    args: {
      kind: Schema.Literals(["pause", "resume", "raise_cap"]),
      loopId: Schema.String,
      nextCapMicros: Schema.optional(Schema.Number),
      sessionId: Schema.String,
      baseSnapshot: Schema.NullOr(RsiChatInfoLoopSnapshot)
    },
    mode: "switch"
  },
  ({ kind, loopId, nextCapMicros, sessionId, baseSnapshot }) => {
    const reqOpts = {
      conversationId: sessionId,
      baseSnapshot
    }
    const effect =
      kind === "pause"
        ? RsiCardActionClient.pauseLoop(loopId, reqOpts)
        : kind === "resume"
          ? RsiCardActionClient.resumeLoop(loopId, reqOpts)
          : RsiCardActionClient.raiseCap(loopId, nextCapMicros ?? 50_000_000, reqOpts)
    return effect.pipe(
      Effect.map((res) =>
        ThreadRightSidebarMessage.SettledRsiRailAction({
          ok: true,
          override: {
            loopId: res.loopId,
            status: res.status,
            monthlyCapUsdMicros: res.monthlyCapUsdMicros,
            spentUsdMicros: res.spentUsdMicros,
            snapshot: res.snapshot,
            busyAction: null,
            selectingCapMicros: null,
            lastRpcLatencyMs: res.latencyMs
          }
        })
      ),
      Effect.catch(() =>
        Effect.succeed(
          ThreadRightSidebarMessage.SettledRsiRailAction({
            ok: false,
            override: null
          })
        )
      )
    )
  }
)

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
    prNumber: null,
    preview: null,
    rsiLoop: null,
    rsiOutputsExpanded: true,
    rsiStatusOverride: null,
    rsiCapOverride: null,
    rsiBusyAction: null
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
        prNumber: result.prNumber,
        rsiLoop: result.rsiLoop
      }),

    ToggledConnectors: ($) => $.evolve({ connectorsOpen: !$.model.connectorsOpen }),
    ToggledOutputsExpanded: ($) => $.evolve({ outputsExpanded: !$.model.outputsExpanded }),

    ClickedOpenEnvironments: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenEnvironments()),
    ClickedOpenSettings: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenSettings()),
    ClickedOpenProject: ($, { projectId }) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenProject({ projectId })),
    ClickedOpenPrUrl: ($, { url }) =>
      $.emit(ThreadRightSidebarEvents.RequestedOpenExternalUrl({ url })),
    ClickedClose: ($) =>
      $.emit(ThreadRightSidebarEvents.RequestedClose()),

    SelectedOutputItem: ($, { path, name, source }) => {
      if ($.model.preview !== null && $.model.preview.path === path) {
        return $.evolve({ preview: null })
      }
      const diffEntry = $.model.diffFiles.find((f) => f.path === path)
      if (source === "diff" && diffEntry !== undefined) {
        const patch = diffEntry.patch ?? null
        if (patch !== null && patch.length > 0) {
          return $.evolve({
            preview: {
              path,
              name,
              mode: "diff" as const,
              loading: false,
              error: null,
              ...(diffEntry.additions !== undefined ? { additions: diffEntry.additions } : {}),
              ...(diffEntry.deletions !== undefined ? { deletions: diffEntry.deletions } : {}),
              patch,
              content: null,
              truncated: false
            }
          })
        }
        return $.evolve({
          preview: {
            path,
            name,
            mode: "file" as const,
            loading: true,
            error: null,
            ...(diffEntry.additions !== undefined ? { additions: diffEntry.additions } : {}),
            ...(diffEntry.deletions !== undefined ? { deletions: diffEntry.deletions } : {}),
            patch: null,
            content: null,
            truncated: false
          }
        }).run(LoadFilePreviewCmd.make({ sessionId: $.props.sessionId, path }))
      }
      return $.evolve({
        preview: {
          path,
          name,
          mode: "file" as const,
          loading: true,
          error: null,
          patch: diffEntry?.patch ?? null,
          content: null,
          truncated: false
        }
      }).run(LoadFilePreviewCmd.make({ sessionId: $.props.sessionId, path }))
    },

    SwitchedPreviewMode: ($, { mode }) => {
      const current = $.model.preview
      if (current === null) return $.model
      if (mode === "diff") {
        return $.evolve({
          preview: { ...current, mode: "diff" as const, loading: false, error: null }
        })
      }
      if (current.content !== null) {
        return $.evolve({
          preview: { ...current, mode: "file" as const, loading: false, error: null }
        })
      }
      return $.evolve({
        preview: { ...current, mode: "file" as const, loading: true, error: null }
      }).run(LoadFilePreviewCmd.make({ sessionId: $.props.sessionId, path: current.path }))
    },

    ClosedPreview: ($) => $.evolve({ preview: null }),

    SettledFilePreview: ($, { path, ok, content, truncated, error }) => {
      if ($.model.preview === null || $.model.preview.path !== path) return $.model
      return $.evolve({
        preview: {
          ...$.model.preview,
          loading: false,
          content: ok ? content : null,
          truncated,
          error: ok ? null : error
        }
      })
    },

    ToggledRsiOutputs: ($) =>
      $.evolve({ rsiOutputsExpanded: !$.model.rsiOutputsExpanded }),

    ToggledRsiPause: ($, { action, loopId }) => {
      const baseSnap =
        $.props.rsiLoop !== undefined
          ? $.props.rsiLoop
          : (deriveConversationRsiLoopSnapshot({
              ...(($.props.messages !== undefined ? { messages: $.props.messages } : {})),
              includeClientStore: true
            }) ?? $.model.rsiLoop)
      return $.evolve({
        rsiStatusOverride: action === "pause" ? ("paused_user" as const) : ("active" as const),
        rsiBusyAction: action
      }).run(
        ExecuteRailRsiActionCmd.make({
          kind: action,
          loopId,
          sessionId: $.props.sessionId,
          baseSnapshot: baseSnap
        })
      )
    },

    ClickedRsiRaiseCap: ($, { loopId, nextCapMicros }) => {
      const baseSnap =
        $.props.rsiLoop !== undefined ? $.props.rsiLoop : $.model.rsiLoop
      return $.evolve({
        rsiStatusOverride: "active" as const,
        rsiCapOverride: nextCapMicros,
        rsiBusyAction: "raise_cap" as const
      }).run(
        ExecuteRailRsiActionCmd.make({
          kind: "raise_cap",
          loopId,
          nextCapMicros,
          sessionId: $.props.sessionId,
          baseSnapshot: baseSnap
        })
      )
    },

    SettledRsiRailAction: ($, { ok, override }) => {
      if (!ok || override === null) {
        return $.evolve({ rsiBusyAction: null })
      }
      const nextStatus =
        override.status === "paused_user" || override.status === "paused_cutoff"
          ? ("paused_user" as const)
          : ("active" as const)
      return $.evolve({
        rsiBusyAction: null,
        rsiStatusOverride: nextStatus,
        ...(override.monthlyCapUsdMicros !== undefined
          ? { rsiCapOverride: override.monthlyCapUsdMicros }
          : {}),
        ...(override.snapshot !== undefined && override.snapshot !== null
          ? { rsiLoop: override.snapshot }
          : {})
      }).emit(ThreadRightSidebarEvents.RsiLoopMutated({ override }))
    }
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

    const fileItems: ReadonlyArray<ChatInfoFileItem<ThreadRightSidebarMessage>> =
      combinedOutputs.map((item) => ({
        id: item.id,
        name: item.name,
        path: item.path,
        kind: item.kind,
        source: item.source,
        ...(item.additions !== undefined ? { additions: item.additions } : {}),
        ...(item.deletions !== undefined ? { deletions: item.deletions } : {}),
        active: model.preview?.path === item.path,
        onSelect: ThreadRightSidebarMessage.SelectedOutputItem({
          path: item.path,
          name: item.name,
          source: item.source
        })
      }))

    const connectorItems: ReadonlyArray<ChatInfoConnectorItem<ThreadRightSidebarMessage>> =
      model.connectors.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        connected: c.connected,
        onSelect: ThreadRightSidebarMessage.ClickedOpenSettings()
      }))

    const firstDiff = model.diffFiles[0]
    const hasChanges = model.additions > 0 || model.deletions > 0 || model.changedFileCount > 0

    const preview: ChatInfoInlinePreview<ThreadRightSidebarMessage> | undefined =
      model.preview !== null
        ? {
            path: model.preview.path,
            name: model.preview.name,
            mode: model.preview.mode,
            loading: model.preview.loading,
            error: model.preview.error,
            ...(model.preview.additions !== undefined ? { additions: model.preview.additions } : {}),
            ...(model.preview.deletions !== undefined ? { deletions: model.preview.deletions } : {}),
            patch: model.preview.patch,
            content: model.preview.content,
            truncated: model.preview.truncated,
            onClose: ThreadRightSidebarMessage.ClosedPreview(),
            ...(model.preview.patch !== null && model.preview.patch.length > 0
              ? {
                  onSwitchMode: ThreadRightSidebarMessage.SwitchedPreviewMode({
                    mode: model.preview.mode === "diff" ? "file" : "diff"
                  })
                }
              : {})
          }
        : undefined

    const showEnvironmentRow =
      props.repoSlug !== null ||
      effectiveBranch !== null ||
      props.projectName !== null ||
      props.executionTarget === "desktop" ||
      props.workerStatus === "starting" ||
      props.running ||
      (props.environmentName.trim().length > 0 && props.environmentName.trim() !== "Default")

    const propRsiLoop = deriveConversationRsiLoopSnapshot({
      ...(props.rsiLoop !== undefined ? { rsiLoop: props.rsiLoop } : {}),
      ...(props.messages !== undefined ? { messages: props.messages } : {}),
      includeClientStore: true
    })
    const baseRsiLoop =
      props.rsiLoop !== undefined ? props.rsiLoop : (propRsiLoop ?? model.rsiLoop)
    const effectiveRsiLoop = mergeRsiLoopSnapshotWithOverride(baseRsiLoop, {
      loopId: baseRsiLoop?.loopId ?? "rsi_loop",
      ...(model.rsiStatusOverride !== null ? { status: model.rsiStatusOverride } : {}),
      ...(model.rsiCapOverride !== null ? { monthlyCapUsdMicros: model.rsiCapOverride } : {})
    })
    const rsiSectionSlot = RsiChatInfoSection(h, {
      loop: effectiveRsiLoop,
      outputsExpanded: model.rsiOutputsExpanded,
      togglingPause: model.rsiBusyAction === "pause" || model.rsiBusyAction === "resume",
      raisingCap: model.rsiBusyAction === "raise_cap",
      onToggleOutputs: () => ThreadRightSidebarMessage.ToggledRsiOutputs(),
      onTogglePause: (nextAction, loopId) =>
        ThreadRightSidebarMessage.ToggledRsiPause({ action: nextAction, loopId }),
      onRaiseCap: (loopId) =>
        ThreadRightSidebarMessage.ClickedRsiRaiseCap({
          loopId,
          nextCapMicros: computeNextRaisedCapMicros(effectiveRsiLoop?.monthlyCapUsdMicros ?? 40_000_000)
        }),
      onOpenArtifact: (item) => {
        const safeHref = sanitizeRsiActionHref(item.href)
        if (safeHref !== undefined) {
          return ThreadRightSidebarMessage.ClickedOpenPrUrl({ url: safeHref })
        }
        return ThreadRightSidebarMessage.SelectedOutputItem({
          path: item.label,
          name: item.label,
          source: "message"
        })
      }
    })

    return ChatInfoSidebar(h, {
      testId: "thread-right-sidebar",
      ariaLabel: "Chat info",
      ...(props.isMobile ? { onClose: ThreadRightSidebarMessage.ClickedClose() } : {}),
      scope: {
        projectId: props.projectId,
        projectName: props.projectName,
        ...(props.projectId
          ? {
              onOpenProject: ThreadRightSidebarMessage.ClickedOpenProject({
                projectId: props.projectId
              })
            }
          : {}),
        repoSlug: props.repoSlug,
        branchName: effectiveBranch,
        ...(showEnvironmentRow
          ? {
              environmentName: props.environmentName,
              executionTarget: props.executionTarget,
              statusLabel: envStatusLabel,
              onOpenEnvironmentSettings: ThreadRightSidebarMessage.ClickedOpenEnvironments()
            }
          : {})
      },
      context: {
        isEmptyChat: props.isEmptyChat,
        contextPct: props.contextPct,
        outputTokens: props.outputTokens,
        ...(props.modelLabel !== undefined ? { modelLabel: props.modelLabel } : {}),
        ...(props.modeLabel !== undefined ? { modeLabel: props.modeLabel } : {})
      },
      files: fileItems,
      filesExpanded: model.outputsExpanded,
      onToggleFilesExpanded: ThreadRightSidebarMessage.ToggledOutputsExpanded(),
      ...(hasChanges
        ? {
            changes: {
              additions: model.additions,
              deletions: model.deletions,
              changedFileCount: model.changedFileCount,
              prUrl: model.prUrl,
              prNumber: model.prNumber,
              ...(model.prUrl
                ? {
                    onOpenPrUrl: ThreadRightSidebarMessage.ClickedOpenPrUrl({ url: model.prUrl })
                  }
                : {}),
              ...(firstDiff !== undefined
                ? {
                    onInspectChanges: ThreadRightSidebarMessage.SelectedOutputItem({
                      path: firstDiff.path,
                      name: firstDiff.name,
                      source: "diff"
                    })
                  }
                : {})
            }
          }
        : {}),
      ...(preview !== undefined ? { preview } : {}),
      connectors: connectorItems,
      connectorsOpen: model.connectorsOpen,
      onToggleConnectors: ThreadRightSidebarMessage.ToggledConnectors(),
      onConnectTools: ThreadRightSidebarMessage.ClickedOpenSettings(),
      extraSections: [rsiSectionSlot]
    })
  }
})
