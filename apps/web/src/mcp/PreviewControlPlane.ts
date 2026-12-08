import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { PreviewService, type PreviewRoutingContext } from "../server/PreviewService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  formatHtmlRenderBlock,
  PreviewError,
  type PreviewActionRequest
} from "@openagentsinc/shared/preview.ts"
import {
  DiscoveredPreviewServerSchema,
  HtmlRenderArtifactSchema,
  PickedElementInfoSchema,
  PreviewConsoleEntrySchema,
  PreviewFrameSnapshotSchema,
  PreviewNetworkEntrySchema,
  PreviewSessionSnapshotSchema,
  PreviewViewportModeSchema
} from "@openagentsinc/shared/preview-schema.ts"
import { McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * MCP `2026-07-28` Live App Preview & Inline `html_render` Control Plane Surface (#35):
 *  - `preview_discover_servers`: auto-discover listening loopback dev servers
 *  - `preview_navigate`: open/navigate preview tab (strict loopback SSRF + control-port guard)
 *  - `preview_screenshot`: capture preview screenshot & dimensions
 *  - `preview_click`: move visible agent cursor & click coordinates or selector (respects human control)
 *  - `preview_type`: type text / submit key into focused element or selector (respects human control)
 *  - `preview_console`: inspect captured console & network logs
 *  - `preview_pick`: inspect DOM element at coordinates or selector
 *  - `preview_control`: check or release/take human-agent preview control handoff
 *  - `html_render`: verify & publish strict-CSP monochrome inline visual HTML reply
 */

export const PREVIEW_MCP_TOOL_NAMES = [
  "preview_discover_servers",
  "preview_navigate",
  "preview_screenshot",
  "preview_click",
  "preview_type",
  "preview_console",
  "preview_pick",
  "preview_control",
  "html_render"
] as const

export const PREVIEW_MCP_WRITE_TOOLS = new Set<string>([
  "preview_navigate",
  "preview_click",
  "preview_type",
  "preview_control",
  "html_render"
])

const PreviewDiscoverServersTool = Tool.make("preview_discover_servers", {
  description:
    "Discover running localhost dev-server ports inside the current cloud sandbox, local workstation, or dev environment (control-plane & infrastructure ports excluded).",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    plane: Schema.String,
    servers: Schema.Array(DiscoveredPreviewServerSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const PreviewNavigateTool = Tool.make("preview_navigate", {
  description:
    "Open a new live app preview session or navigate an existing preview tab to a loopback URL (localhost / 127.0.0.1 / [::1]). Non-loopback SSRF targets and control ports are strictly blocked.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.optional(Schema.String),
    url: Schema.String,
    viewport_mode: Schema.optional(PreviewViewportModeSchema),
    width: Schema.optional(Schema.Number),
    height: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    session: PreviewSessionSnapshotSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const PreviewScreenshotTool = Tool.make("preview_screenshot", {
  description:
    "Capture the current live app preview frame (base64 PNG/JPEG) and viewport metadata.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String
  }),
  success: Schema.Struct({
    previewId: Schema.String,
    url: Schema.String,
    title: Schema.String,
    screenshot: PreviewFrameSnapshotSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const PreviewClickTool = Tool.make("preview_click", {
  description:
    "Move the visible agent cursor and click a coordinate (x, y) or CSS selector inside a live app preview. Refused if a human currently holds Take control.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String,
    x: Schema.optional(Schema.Number),
    y: Schema.optional(Schema.Number),
    selector: Schema.optional(Schema.String),
    button: Schema.optional(Schema.Literals(["left", "middle", "right"]))
  }),
  success: Schema.Struct({
    session: PreviewSessionSnapshotSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const PreviewTypeTool = Tool.make("preview_type", {
  description:
    "Type text into the focused element or target CSS selector in a live app preview (optionally pressing Enter). Refused if a human currently holds Take control.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String,
    text: Schema.String,
    selector: Schema.optional(Schema.String),
    submit: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    session: PreviewSessionSnapshotSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const PreviewConsoleTool = Tool.make("preview_console", {
  description:
    "Read captured browser console messages (log/info/warning/error) and network requests from a live app preview session.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String,
    level: Schema.optional(Schema.Literals(["all", "log", "info", "warning", "error"]))
  }),
  success: Schema.Struct({
    previewId: Schema.String,
    url: Schema.String,
    consoleLogs: Schema.Array(PreviewConsoleEntrySchema),
    networkLogs: Schema.Array(PreviewNetworkEntrySchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const PreviewPickTool = Tool.make("preview_pick", {
  description:
    "Inspect a DOM element at coordinates (x, y) or CSS selector inside a live app preview, returning its canonical selector, tag, text preview, and bounding box.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String,
    x: Schema.optional(Schema.Number),
    y: Schema.optional(Schema.Number),
    selector: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    previewId: Schema.String,
    picked: PickedElementInfoSchema
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const PreviewControlTool = Tool.make("preview_control", {
  description:
    "Inspect or transition human/agent control handoff (Take control / Release control) for a live app preview session.",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    preview_id: Schema.String,
    action: Schema.Literals(["status", "take_control", "release_control"]),
    controller_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    previewId: Schema.String,
    controlOwner: Schema.Literals(["agent", "human"]),
    controllerId: Schema.NullOr(Schema.String),
    controlGeneration: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const HtmlRenderTool = Tool.make("html_render", {
  description:
    "Validate, verify in headless Chromium (when available), and publish a strict-CSP sandboxed monochrome HTML visual reply for inline rendering in chat. Confines local image assets to the session workspace and rejects viewport height units (vh).",
  parameters: Schema.Struct({
    session_id: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    html: Schema.String,
    height: Schema.optional(Schema.Number),
    width: Schema.optional(Schema.Number),
    theme: Schema.optional(Schema.Literals(["dark", "light"])),
    assets: Schema.optional(Schema.Array(Schema.String))
  }),
  success: Schema.Struct({
    artifact: HtmlRenderArtifactSchema,
    markdownBlock: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

export const PreviewMcpToolkit = Toolkit.make(
  PreviewDiscoverServersTool,
  PreviewNavigateTool,
  PreviewScreenshotTool,
  PreviewClickTool,
  PreviewTypeTool,
  PreviewConsoleTool,
  PreviewPickTool,
  PreviewControlTool,
  HtmlRenderTool
)

export const makePreviewToolkitHandlers = (deps: {
  readonly previewService: PreviewService["Service"]
  readonly store: SessionEventStore["Service"]
  readonly backend?: WorkerBackend["Service"] | undefined
  readonly defaultAllowedRootDir?: string | undefined
}) => {
  const resolveRoutingCtx = (
    accountId: string,
    rawSessionId: string | undefined
  ): Effect.Effect<PreviewRoutingContext, PreviewError> =>
    Effect.gen(function*() {
      const sid = (rawSessionId ?? "").trim() || "default"
      let convWorkspace: string | undefined
      if (sid !== "default") {
        const conv = yield* deps.store
          .getConversation(accountId, sid)
          .pipe(Effect.orElseSucceed(() => null))
        if (conv && conv.account !== accountId) {
          return yield* Effect.fail(
            new PreviewError(`Session '${sid}' is not accessible by this account.`, 403, "forbidden")
          )
        }
        if (conv?.workspace && conv.workspace.trim().length > 0) {
          convWorkspace = conv.workspace.trim()
        }
        if (conv?.executionTarget === "desktop" || conv?.desktopHostId) {
          return {
            accountId,
            sessionId: sid,
            plane: "desktop_host" as const,
            ...(conv.desktopHostId ? { hostId: conv.desktopHostId } : {}),
            ...(convWorkspace ?? deps.defaultAllowedRootDir
              ? { allowedRootDir: convWorkspace ?? deps.defaultAllowedRootDir }
              : {})
          }
        }
      }
      if (deps.backend?.mode === "remote_sandbox" && deps.backend.preview) {
        return { accountId, sessionId: sid, plane: "cloud_sandbox" as const }
      }
      const allowedRoot = convWorkspace ?? deps.defaultAllowedRootDir
      return {
        accountId,
        sessionId: sid,
        plane: "local" as const,
        ...(allowedRoot ? { allowedRootDir: allowedRoot } : {})
      }
    })

  const resolveCtx = (accountId: string, rawSessionId: string | undefined) =>
    resolveRoutingCtx(accountId, rawSessionId).pipe(Effect.mapError((err) => err.message))

  return PreviewMcpToolkit.toLayer({
    preview_discover_servers: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const servers = yield* deps.previewService
          .discoverServers(ctx)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { plane: ctx.plane, servers: [...servers] }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_discover_servers" })),

    preview_navigate: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        if (params.preview_id && params.preview_id.trim().length > 0) {
          const res = yield* deps.previewService
            .performAction(ctx, params.preview_id.trim(), {
              type: "navigate",
              url: params.url,
              actor: "agent"
            })
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          return { session: res.session }
        }
        const opened = yield* deps.previewService
          .openSession(ctx, {
            url: params.url,
            ...(params.viewport_mode !== undefined || params.width !== undefined || params.height !== undefined
              ? {
                  viewport: {
                    ...(params.viewport_mode !== undefined ? { mode: params.viewport_mode } : {}),
                    ...(params.width !== undefined ? { width: params.width } : {}),
                    ...(params.height !== undefined ? { height: params.height } : {})
                  }
                }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { session: opened }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_navigate" })),

    preview_screenshot: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const res = yield* deps.previewService
          .performAction(ctx, params.preview_id.trim(), { type: "screenshot" })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (!res.screenshot) {
          return yield* Effect.fail("Preview screenshot unavailable.")
        }
        return {
          previewId: res.session.id,
          url: res.session.url,
          title: res.session.title,
          screenshot: res.screenshot
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_screenshot" })),

    preview_click: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const action: PreviewActionRequest = {
          type: "click",
          actor: "agent",
          ...(params.x !== undefined ? { x: params.x } : {}),
          ...(params.y !== undefined ? { y: params.y } : {}),
          ...(params.selector !== undefined ? { selector: params.selector } : {}),
          ...(params.button !== undefined ? { button: params.button } : {})
        }
        const res = yield* deps.previewService
          .performAction(ctx, params.preview_id.trim(), action)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { session: res.session }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_click" })),

    preview_type: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const res = yield* deps.previewService
          .performAction(ctx, params.preview_id.trim(), {
            type: "type",
            actor: "agent",
            text: params.text,
            ...(params.selector !== undefined ? { selector: params.selector } : {}),
            ...(params.submit !== undefined ? { submit: params.submit } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { session: res.session }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_type" })),

    preview_console: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const session = yield* deps.previewService
          .getSession(ctx, params.preview_id.trim())
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (!session) {
          return yield* Effect.fail(`preview_not_found: Preview '${params.preview_id}' not found.`)
        }
        const level = params.level ?? "all"
        const logs =
          level === "all"
            ? session.consoleLogs
            : session.consoleLogs.filter((l) => l.level === level)
        return {
          previewId: session.id,
          url: session.url,
          consoleLogs: [...logs],
          networkLogs: [...session.networkLogs]
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_console" })),

    preview_pick: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const res = yield* deps.previewService
          .performAction(ctx, params.preview_id.trim(), {
            type: "pick",
            ...(params.x !== undefined ? { x: params.x } : {}),
            ...(params.y !== undefined ? { y: params.y } : {}),
            ...(params.selector !== undefined ? { selector: params.selector } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (!res.picked) {
          return yield* Effect.fail("No element found at target coordinates/selector.")
        }
        return { previewId: res.session.id, picked: res.picked }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_pick" })),

    preview_control: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const pid = params.preview_id.trim()
        if (params.action === "status") {
          const found = yield* deps.previewService
            .getSession(ctx, pid)
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          if (!found) {
            return yield* Effect.fail(`preview_not_found: Preview '${pid}' not found.`)
          }
          return {
            previewId: found.id,
            controlOwner: found.controlOwner,
            controllerId: found.controllerId,
            controlGeneration: found.controlGeneration
          }
        }
        const res = yield* deps.previewService
          .performAction(ctx, pid, {
            type: params.action,
            ...(params.controller_id !== undefined ? { controllerId: params.controller_id } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          previewId: res.session.id,
          controlOwner: res.session.controlOwner,
          controllerId: res.session.controllerId,
          controlGeneration: res.session.controlGeneration
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "preview_control" })),

    html_render: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const ctx = yield* resolveCtx(account.accountId, params.session_id)
        const artifact = yield* deps.previewService
          .renderHtml(ctx, {
            html: params.html,
            ...(params.title !== undefined ? { title: params.title } : {}),
            ...(params.height !== undefined ? { height: params.height } : {}),
            ...(params.width !== undefined ? { width: params.width } : {}),
            ...(params.theme !== undefined ? { theme: params.theme } : {}),
            ...(params.assets !== undefined ? { assets: [...params.assets] } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          artifact,
          markdownBlock: formatHtmlRenderBlock(artifact)
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "html_render" }))
  })
}

export const makePreviewControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const backendOpt = yield* Effect.serviceOption(WorkerBackend)
      const backend = backendOpt._tag === "Some" ? backendOpt.value : undefined
      const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const desktopHub = desktopHubOpt._tag === "Some" ? desktopHubOpt.value : undefined
      const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
      const defaultAllowedRootDir =
        workspaceOpt._tag === "Some" ? workspaceOpt.value.root : process.cwd()
      const previewOpt = yield* Effect.serviceOption(PreviewService)
      const previewService =
        previewOpt._tag === "Some"
          ? previewOpt.value
          : PreviewService.make({
              ...(backend?.preview ? { remotePreview: backend.preview } : {}),
              ...(desktopHub ? { desktopHub } : {}),
              defaultAllowedRootDir
            })

      const handlers = makePreviewToolkitHandlers({
        previewService,
        store,
        backend,
        defaultAllowedRootDir
      })

      return McpServer.toolkit(PreviewMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
