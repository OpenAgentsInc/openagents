import { uiFetch } from "../dom/httpTransport.ts"
import { Command, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  buildMcpAppInitializeResponse,
  buildMcpAppToolResultNotification,
  McpAppCspConfigSchema,
  parseMcpAppBridgeMessage,
  prepareSandboxedMcpAppHtml,
  resolveBuiltInMcpAppHtml
} from "@openagentsinc/shared/mcp-apps.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Card } from "../Surface.ts"

/**
 * Pure monochrome `@effect/ui` sandboxed host frame for MCP Apps
 * (`io.modelcontextprotocol/ui`, `text/html;profile=mcp-app`).
 *
 * Security & interaction invariants:
 *  - Renders guest HTML strictly inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`
 *    (NEVER grants `allow-same-origin`, preventing parent DOM/cookie/storage access).
 *  - Injects strict default-deny CSP `<meta>` via `prepareSandboxedMcpAppHtml`.
 *  - Filters `window` `message` events strictly to `event.source === iframe.contentWindow`.
 *  - Gates guest `tools/call` invocations behind an inline monochrome confirmation
 *    prompt (exiting fullscreen so approvals stay visible above the app).
 *  - Supports fullscreen expand/collapse with inline height preservation and close/reopen.
 */

const MCP_APP_MIN_HEIGHT = 120
const MCP_APP_MAX_HEIGHT = 640
const MCP_APP_DEFAULT_HEIGHT = 220

const clampAppHeight = (raw: number): number =>
  Math.max(MCP_APP_MIN_HEIGHT, Math.min(MCP_APP_MAX_HEIGHT, Math.round(raw)))

export const PendingMcpAppToolCall = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  argumentsJson: Schema.String
})
export type PendingMcpAppToolCall = typeof PendingMcpAppToolCall.Type

export const McpAppFrameProps = Schema.Struct({
  title: Schema.String,
  serverName: Schema.optional(Schema.String),
  resourceUri: Schema.optional(Schema.String),
  fetchUrl: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  csp: Schema.optional(McpAppCspConfigSchema),
  toolResultJson: Schema.optional(Schema.String),
  prefersBorder: Schema.optional(Schema.Boolean),
  initialHeight: Schema.optional(Schema.Number),
  confirmToolCalls: Schema.optional(Schema.Boolean),
  showHeader: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})

export type McpAppFrameProps = typeof McpAppFrameProps.Type

export const McpAppFrameModel = Schema.Struct({
  height: Schema.Number,
  initialized: Schema.Boolean,
  displayMode: Schema.Literals(["inline", "fullscreen"]),
  closed: Schema.Boolean,
  pendingToolCall: Schema.NullOr(PendingMcpAppToolCall),
  loadedHtml: Schema.NullOr(Schema.String),
  loadState: Schema.Literals(["idle", "loading", "loaded", "failed"]),
  lastNotice: Schema.NullOr(Schema.String)
})
export type McpAppFrameModel = typeof McpAppFrameModel.Type

export const McpAppFrameMessage = UiSchema.TaggedEnum({
  InitializedBridge: {},
  ChangedAppHeight: { height: Schema.Number },
  RequestedDisplayMode: { mode: Schema.Literals(["inline", "fullscreen"]) },
  ClickedToggleFullscreen: {},
  ClickedExitFullscreen: {},
  ClickedCloseApp: {},
  ClickedReopenApp: {},
  ReceivedToolCallRequest: {
    id: Schema.optional(Schema.NullOr(Schema.String)),
    name: Schema.String,
    argumentsJson: Schema.String
  },
  ClickedAllowToolCall: {},
  ClickedDeclineToolCall: {},
  ReceivedOpenLinkRequest: { url: Schema.String },
  ReceivedAppMessage: { text: Schema.String },
  SettledFetchAppHtml: {
    ok: Schema.Boolean,
    html: Schema.NullOr(Schema.String)
  }
})
export type McpAppFrameMessage = typeof McpAppFrameMessage.Type

export const McpAppFrameEvents = UiSchema.TaggedEnum({
  RequestedToolCall: { name: Schema.String, argumentsJson: Schema.String },
  RequestedOpenLink: { url: Schema.String },
  SentAppMessage: { text: Schema.String }
})

export type McpAppFrameEvents = typeof McpAppFrameEvents.Type

const isSafeSameOriginFetchUrl = (url: string | undefined): url is string =>
  typeof url === "string" && url.startsWith("/api/") && !url.startsWith("//")

const FetchMcpAppResourceCommand = Command.make(
  "openagents/FetchMcpAppResource",
  { args: { fetchUrl: Schema.String }, mode: "switch" },
  ({ fetchUrl }) =>
    Effect.promise(async () => {
      if (!isSafeSameOriginFetchUrl(fetchUrl) || typeof fetch !== "function") {
        return McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
      }
      try {
        const res = await uiFetch(fetchUrl, {
          method: "GET",
          headers: { accept: "application/json" }
        })
        if (!res.ok) {
          return McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
        }
        const data = (await res.json().catch(() => null)) as { html?: unknown } | null
        const html = typeof data?.html === "string" && data.html.trim().length > 0 ? data.html : null
        return McpAppFrameMessage.SettledFetchAppHtml({ ok: html !== null, html })
      } catch {
        return McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
      }
    })
)

const formatToolArgumentsPreview = (rawJson: string): string => {
  try {
    const parsed = JSON.parse(rawJson) as unknown
    return JSON.stringify(parsed, null, 2)
  } catch {
    return rawJson
  }
}

const HostMcpAppBridge = Mount.makeStream(
  "HostMcpAppBridge",
  {
    args: {
      toolResultJson: Schema.optional(Schema.String)
    }
  },
  (node: HTMLIFrameElement, args) =>
    Stream.callback<typeof McpAppFrameMessage.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return null
          const handleMessage = (event: MessageEvent) => {
            if (!node.contentWindow || event.source !== node.contentWindow) return
            const msg = parseMcpAppBridgeMessage(event.data)
            if (!msg) return

            if (msg.method === "ui/initialize" && msg.id !== undefined) {
              node.contentWindow.postMessage(buildMcpAppInitializeResponse(msg.id), "*")
              if (args.toolResultJson) {
                try {
                  const parsed = JSON.parse(args.toolResultJson) as unknown
                  node.contentWindow.postMessage(buildMcpAppToolResultNotification(parsed), "*")
                } catch {
                  // ignore unparseable toolResultJson
                }
              }
              Queue.offerUnsafe(queue, McpAppFrameMessage.InitializedBridge())
              return
            }

            if (msg.method === "ui/size-changed") {
              const rawHeight = msg.params?.["height"]
              if (typeof rawHeight === "number" && Number.isFinite(rawHeight)) {
                Queue.offerUnsafe(
                  queue,
                  McpAppFrameMessage.ChangedAppHeight({ height: clampAppHeight(rawHeight) })
                )
              }
              return
            }

            if (msg.method === "ui/request-display-mode") {
              const rawMode = msg.params?.["mode"]
              if (rawMode === "inline" || rawMode === "fullscreen") {
                Queue.offerUnsafe(queue, McpAppFrameMessage.RequestedDisplayMode({ mode: rawMode }))
              }
              return
            }

            if (msg.method === "ui/request-teardown") {
              Queue.offerUnsafe(queue, McpAppFrameMessage.ClickedCloseApp())
              return
            }

            if (msg.method === "tools/call") {
              const name = typeof msg.params?.["name"] === "string" ? msg.params["name"] : ""
              if (name.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  McpAppFrameMessage.ReceivedToolCallRequest({
                    id: msg.id !== undefined ? String(msg.id) : null,
                    name,
                    argumentsJson: JSON.stringify(msg.params?.["arguments"] ?? {})
                  })
                )
              }
              return
            }

            if (msg.method === "ui/open-link") {
              const url = typeof msg.params?.["url"] === "string" ? msg.params["url"] : ""
              if (url.startsWith("https://")) {
                Queue.offerUnsafe(queue, McpAppFrameMessage.ReceivedOpenLinkRequest({ url }))
              }
              return
            }

            if (msg.method === "ui/message") {
              const text = typeof msg.params?.["text"] === "string" ? msg.params["text"] : ""
              if (text.length > 0) {
                Queue.offerUnsafe(queue, McpAppFrameMessage.ReceivedAppMessage({ text }))
              }
            }
          }

          window.addEventListener("message", handleMessage)
          return handleMessage
        }),
        (handleMessage) =>
          Effect.sync(() => {
            if (handleMessage && typeof window !== "undefined") {
              window.removeEventListener("message", handleMessage)
            }
          })
      )
    )
)

const resolveInitialHtml = (props: McpAppFrameProps): string | null => {
  if (props.html !== undefined && props.html.trim().length > 0) {
    return props.html
  }
  return resolveBuiltInMcpAppHtml(props.resourceUri)
}

export const McpAppFrame = Html.component({
  name: "McpAppFrame",
  props: McpAppFrameProps,
  model: McpAppFrameModel,
  message: McpAppFrameMessage,
  events: McpAppFrameEvents,
  restore: false
}).make({
  init: ($) => {
    const immediateHtml = resolveInitialHtml($.props)
    const shouldFetch = immediateHtml === null && isSafeSameOriginFetchUrl($.props.fetchUrl)
    const baseModel: McpAppFrameModel = {
      height: clampAppHeight($.props.initialHeight ?? MCP_APP_DEFAULT_HEIGHT),
      initialized: false,
      displayMode: "inline",
      closed: false,
      pendingToolCall: null,
      loadedHtml: null,
      loadState: immediateHtml !== null ? "loaded" : shouldFetch ? "loading" : "idle",
      lastNotice: null
    }
    if (shouldFetch && $.props.fetchUrl) {
      return $.set(baseModel).run(FetchMcpAppResourceCommand.make({ fetchUrl: $.props.fetchUrl }))
    }
    return baseModel
  },

  update: {
    InitializedBridge: ($) => $.evolve({ initialized: true }),

    ChangedAppHeight: ($, { height }) =>
      $.model.displayMode === "fullscreen"
        ? $.model
        : $.evolve({ height: clampAppHeight(height) }),

    RequestedDisplayMode: ($, { mode }) =>
      $.model.pendingToolCall !== null && mode === "fullscreen"
        ? $.model
        : $.evolve({ displayMode: mode }),

    ClickedToggleFullscreen: ($) =>
      $.evolve({
        displayMode: $.model.displayMode === "fullscreen" ? "inline" : "fullscreen"
      }),

    ClickedExitFullscreen: ($) => $.evolve({ displayMode: "inline" }),

    ClickedCloseApp: ($) =>
      $.model.displayMode === "fullscreen"
        ? $.evolve({ displayMode: "inline" })
        : $.evolve({ closed: true, pendingToolCall: null }),

    ClickedReopenApp: ($) => $.evolve({ closed: false, lastNotice: null }),

    ReceivedToolCallRequest: ($, { id, name, argumentsJson }) => {
      if ($.props.confirmToolCalls === false) {
        return $.emit(McpAppFrameEvents.RequestedToolCall({ name, argumentsJson }))
      }
      // Step out of fullscreen so the user approval prompt stays visible inline.
      return $.evolve({
        displayMode: "inline",
        pendingToolCall: {
          id: id ?? null,
          name,
          argumentsJson
        },
        lastNotice: null
      })
    },

    ClickedAllowToolCall: ($) => {
      const pending = $.model.pendingToolCall
      if (!pending) return $.model
      return $.evolve({
        pendingToolCall: null,
        lastNotice: `Allowed ${pending.name}`
      }).emit(
        McpAppFrameEvents.RequestedToolCall({
          name: pending.name,
          argumentsJson: pending.argumentsJson
        })
      )
    },

    ClickedDeclineToolCall: ($) => {
      const pending = $.model.pendingToolCall
      if (!pending) return $.model
      return $.evolve({
        pendingToolCall: null,
        lastNotice: `Declined ${pending.name}`
      })
    },

    ReceivedOpenLinkRequest: ($, { url }) =>
      $.emit(McpAppFrameEvents.RequestedOpenLink({ url })),

    ReceivedAppMessage: ($, { text }) =>
      $.emit(McpAppFrameEvents.SentAppMessage({ text })),

    SettledFetchAppHtml: ($, { ok, html }) =>
      $.evolve({
        loadedHtml: html,
        loadState: ok && html !== null ? "loaded" : "failed"
      })
  },

  view: (h, model) => {
    const props = h.props
    const serverLabel = props.serverName?.trim() || props.title
    const resolvedHtml = resolveInitialHtml(props) ?? model.loadedHtml
    const srcdoc =
      resolvedHtml !== null ? prepareSandboxedMcpAppHtml(resolvedHtml, props.csp) : null
    const fullscreen = model.displayMode === "fullscreen"
    const showHeader = props.showHeader !== false

    if (model.closed) {
      return h.div
        .attrs({
          "data-testid": props.testId ?? "mcp-app-frame",
          "data-mcp-app-closed": "true"
        })
        .class(
          "flex items-center justify-between gap-2 rounded-xl border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          h.span.class("truncate").children(`The ${serverLabel} app was closed`),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": "mcp-app-reopen" },
            onClick: McpAppFrameMessage.ClickedReopenApp(),
            children: "Show app"
          })
        )
    }

    const borderClass = fullscreen
      ? "fixed inset-0 z-50 m-0 flex h-dvh w-dvw flex-col border-0 bg-surface rounded-none"
      : props.prefersBorder === false
        ? "relative flex flex-col overflow-hidden rounded-lg bg-surface"
        : "relative flex flex-col overflow-hidden rounded-xl border border-subtle bg-surface"

    const frameContent = Card(h, {
      elevation: "surface",
      className: borderClass
    })
      .attrs({
        "data-testid": props.testId ?? "mcp-app-frame",
        "data-mcp-app-fullscreen": fullscreen ? "true" : undefined,
        ...(props.resourceUri !== undefined ? { "data-resource-uri": props.resourceUri } : {})
      })
      .children(
        fullscreen
          ? h.div
              .attrs({ "data-testid": "mcp-app-fullscreen-bar" })
              .class(
                "flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle bg-surface px-3 text-xs text-primary"
              )
              .children(
                h.span.class("truncate font-medium").children(serverLabel),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: {
                    "aria-label": "Exit full screen",
                    "data-testid": "mcp-app-exit-fullscreen"
                  },
                  onClick: McpAppFrameMessage.ClickedExitFullscreen(),
                  children: Icon(h, { name: "minimize-2", size: 14 })
                })
              )
          : showHeader
            ? h.div
                .attrs({ "data-testid": "mcp-app-header" })
                .class(
                  "flex items-center justify-between gap-2 border-b border-subtle bg-surface-secondary px-3 py-1.5 text-xs"
                )
                .children(
                  h.div.class("flex min-w-0 items-center gap-2").children(
                    h.span.class("truncate font-medium text-primary").children(props.title),
                    model.lastNotice !== null
                      ? h.span.class("truncate text-[11px] text-tertiary").children(`· ${model.lastNotice}`)
                      : null
                  ),
                  h.div.class("flex shrink-0 items-center gap-1").children(
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "2xs",
                      attrs: {
                        "aria-label": "Expand full screen",
                        "data-testid": "mcp-app-expand-fullscreen"
                      },
                      onClick: McpAppFrameMessage.ClickedToggleFullscreen(),
                      children: Icon(h, { name: "maximize-2", size: 12 })
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "2xs",
                      attrs: {
                        "aria-label": "Close app",
                        "data-testid": "mcp-app-close"
                      },
                      onClick: McpAppFrameMessage.ClickedCloseApp(),
                      children: Icon(h, { name: "x", size: 12 })
                    })
                  )
                )
            : null,

        model.pendingToolCall !== null
          ? h.div
              .attrs({
                role: "region",
                "aria-label": "Confirm app tool call",
                "data-testid": "mcp-app-tool-confirm"
              })
              .class(
                "flex flex-col gap-2 border-b border-subtle bg-surface-secondary px-3 py-2.5 text-xs"
              )
              .children(
                h.div.class("flex items-center gap-2 text-primary font-medium").children(
                  Icon(h, { name: "shield", size: 13, className: "shrink-0 text-secondary" }),
                  h.span(`Allow ${serverLabel} to run ${model.pendingToolCall.name}?`)
                ),
                h.pre
                  .class(
                    "max-h-32 overflow-auto rounded-md border border-subtle bg-surface px-2.5 py-1.5 font-mono text-[11px] text-secondary whitespace-pre-wrap"
                  )
                  .children(formatToolArgumentsPreview(model.pendingToolCall.argumentsJson)),
                h.div.class("flex items-center justify-end gap-1.5").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "mcp-app-tool-decline" },
                    onClick: McpAppFrameMessage.ClickedDeclineToolCall(),
                    children: "Decline"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "mcp-app-tool-allow" },
                    onClick: McpAppFrameMessage.ClickedAllowToolCall(),
                    children: "Allow"
                  })
                )
              )
          : null,

        srcdoc !== null
          ? h.iframe
              .class(
                fullscreen
                  ? "block min-h-0 w-full flex-1 border-0 bg-transparent"
                  : "block w-full border-0 bg-transparent"
              )
              .attrs({
                "data-testid": "mcp-app-iframe",
                title: props.title,
                sandbox: "allow-scripts",
                referrerpolicy: "no-referrer",
                srcdoc
              })
              .style(fullscreen ? {} : { height: `${model.height}px` })
              .onMount(
                HostMcpAppBridge({
                  ...(props.toolResultJson !== undefined
                    ? { toolResultJson: props.toolResultJson }
                    : {})
                })
              )
          : h.div
              .attrs({ "data-testid": "mcp-app-fallback" })
              .class("flex items-center justify-center px-3 py-6 text-xs text-tertiary")
              .style({ minHeight: `${MCP_APP_MIN_HEIGHT}px` })
              .children(
                model.loadState === "loading"
                  ? `Loading ${serverLabel} app…`
                  : `Unable to load the ${serverLabel} app`
              )
      )

    // Preserve inline row height while expanded fullscreen so the transcript does not jump.
    if (fullscreen) {
      return h.div.style({ height: `${model.height}px` }).children(frameContent)
    }

    return frameContent
  }
})
