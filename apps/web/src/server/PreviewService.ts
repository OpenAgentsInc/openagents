import { randomBytes } from "node:crypto"
import { Context, Effect, Layer, Queue, Stream } from "effect"
import {
  createPreviewManager,
  SandboxPreviewError,
  type SandboxPreviewManager
} from "../sandbox/preview-manager.ts"
import {
  DEFAULT_PREVIEW_VIEWPORT,
  PREVIEW_MAX_NETWORK_LOGS,
  PreviewError,
  resolvePreviewViewport,
  rotatePreviewViewport,
  validatePreviewTargetUrl,
  validateTunnelTarget,
  type DesktopPreviewHttpProxyResult,
  type DiscoveredPreviewServer,
  type HtmlRenderArtifact,
  type PickedElementInfo,
  type PreviewActionRequest,
  type PreviewActionResult,
  type PreviewSessionSnapshot,
  type PreviewTargetPlane,
  type PreviewViewport
} from "@openagentsinc/shared/preview.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { WorkerBackend, type RemotePreviewClient } from "./SandboxBridge.ts"
import { WorkspaceService } from "./WorkspaceService.ts"

export { PreviewError }

export interface PreviewRoutingContext {
  readonly accountId: string
  readonly sessionId: string
  readonly plane: PreviewTargetPlane
  readonly hostId?: string | undefined
  readonly allowedRootDir?: string | undefined
}

export interface PreviewServiceApi {
  readonly discoverServers: (
    ctx: PreviewRoutingContext
  ) => Effect.Effect<ReadonlyArray<DiscoveredPreviewServer>, PreviewError>
  readonly openSession: (
    ctx: PreviewRoutingContext,
    input: { readonly url: string; readonly viewport?: Partial<PreviewViewport> | undefined }
  ) => Effect.Effect<PreviewSessionSnapshot, PreviewError>
  readonly listSessions: (
    ctx: PreviewRoutingContext
  ) => Effect.Effect<ReadonlyArray<PreviewSessionSnapshot>, PreviewError>
  readonly getSession: (
    ctx: PreviewRoutingContext,
    previewId: string
  ) => Effect.Effect<PreviewSessionSnapshot | null, PreviewError>
  readonly performAction: (
    ctx: PreviewRoutingContext,
    previewId: string,
    action: PreviewActionRequest
  ) => Effect.Effect<PreviewActionResult, PreviewError>
  readonly closeSession: (
    ctx: PreviewRoutingContext,
    previewId: string
  ) => Effect.Effect<boolean, PreviewError>
  readonly subscribeSession: (
    ctx: PreviewRoutingContext,
    previewId: string
  ) => Stream.Stream<PreviewSessionSnapshot, PreviewError>
  readonly proxyTunnel: (
    ctx: PreviewRoutingContext,
    input: {
      readonly host?: string | undefined
      readonly port: number
      readonly path: string
      readonly method?: "GET" | "HEAD" | "POST" | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
      readonly bodyBase64?: string | undefined
    }
  ) => Effect.Effect<DesktopPreviewHttpProxyResult, PreviewError>
  readonly renderHtml: (
    ctx: PreviewRoutingContext,
    input: {
      readonly html: string
      readonly title?: string | undefined
      readonly height?: number | undefined
      readonly width?: number | undefined
      readonly theme?: "dark" | "light" | undefined
      readonly assets?: ReadonlyArray<string> | undefined
    }
  ) => Effect.Effect<HtmlRenderArtifact, PreviewError>
  readonly getHtmlRender: (
    accountId: string,
    renderId: string
  ) => Effect.Effect<HtmlRenderArtifact | null>
  readonly listHtmlRenders: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<HtmlRenderArtifact>>
  readonly dispose: () => Effect.Effect<void>
}

interface StoredHtmlRender {
  readonly accountId: string
  readonly artifact: HtmlRenderArtifact
}

interface DesktopTunnelSession {
  readonly id: string
  readonly sessionId: string
  readonly accountId: string
  readonly hostId: string | undefined
  url: string
  title: string
  status: PreviewSessionSnapshot["status"]
  error?: string | undefined
  history: Array<string>
  historyIndex: number
  viewport: PreviewViewport
  controlOwner: "agent" | "human"
  controllerId: string | null
  controlGeneration: number
  agentCursor: PreviewSessionSnapshot["agentCursor"]
  cursorSeq: number
  lastHtml: string
  networkLogs: Array<PreviewSessionSnapshot["networkLogs"][number]>
  updatedAtMs: number
  readonly listeners: Set<(snapshot: PreviewSessionSnapshot) => void>
}

const mapSandboxErr = (err: unknown): PreviewError => {
  if (err instanceof PreviewError) return err
  if (err instanceof SandboxPreviewError) {
    return new PreviewError(err.message, err.status, err.code)
  }
  return new PreviewError(err instanceof Error ? err.message : String(err), 500, "upstream_error")
}

const parseDesktopTunnelSnapshot = (s: DesktopTunnelSession): PreviewSessionSnapshot => ({
  id: s.id,
  sessionId: s.sessionId,
  url: s.url,
  title: s.title,
  status: s.status,
  ...(s.error !== undefined ? { error: s.error } : {}),
  canGoBack: s.historyIndex > 0,
  canGoForward: s.historyIndex >= 0 && s.historyIndex < s.history.length - 1,
  viewport: s.viewport,
  controlOwner: s.controlOwner,
  controllerId: s.controllerId,
  controlGeneration: s.controlGeneration,
  agentCursor: s.agentCursor,
  backend: "tunnel",
  frame: null,
  consoleLogs: [],
  networkLogs: [...s.networkLogs],
  updatedAtMs: s.updatedAtMs
})

const pickFromHtmlSimple = (html: string, url: string, selector?: string): PickedElementInfo => {
  const m = /<(h1|h2|button|a|main|div)\b([^>]*)>([\s\S]{0,180}?)<\/\1>/i.exec(html)
  const tag = m?.[1]?.toLowerCase() ?? "body"
  const attrs = m?.[2] ?? ""
  const idAttr = /\bid=["']([^"']+)["']/i.exec(attrs)?.[1]
  const testIdAttr = /data-testid=["']([^"']+)["']/i.exec(attrs)?.[1]
  const resolvedSelector =
    selector && selector.trim().length > 0
      ? selector.trim()
      : testIdAttr
        ? `[data-testid="${testIdAttr}"]`
        : idAttr
          ? `#${idAttr}`
          : tag
  const textPreview = (m?.[3] ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180)
  return {
    selector: resolvedSelector,
    tagName: tag,
    ...(idAttr ? { id: idAttr } : {}),
    classes: [],
    textPreview: textPreview || url,
    rect: { x: 16, y: 16, width: 320, height: 48 },
    ...(m ? { outerHtmlSnippet: m[0].slice(0, 320) } : {}),
    url
  }
}

export class PreviewService extends Context.Service<PreviewService, PreviewServiceApi>()(
  "openagents/PreviewService"
) {
  static readonly make = (deps: {
    readonly localManager?: SandboxPreviewManager | undefined
    readonly remotePreview?: RemotePreviewClient | undefined
    readonly desktopHub?: DesktopHostHub["Service"] | undefined
    readonly defaultAllowedRootDir?: string | undefined
  } = {}): PreviewServiceApi => {
    const localManager =
      deps.localManager ??
      createPreviewManager({
        source: "local",
        allowLoopbackOnly: true
      })
    const htmlRenders = new Map<string, StoredHtmlRender>()
    const desktopSessions = new Map<string, DesktopTunnelSession>()
    const desktopKey = (accountId: string, sessionId: string, previewId: string) =>
      `${accountId}\u0000${sessionId}\u0000${previewId}`

    const notifyDesktop = (s: DesktopTunnelSession) => {
      s.updatedAtMs = Date.now()
      const snap = parseDesktopTunnelSnapshot(s)
      for (const fn of s.listeners) {
        try {
          fn(snap)
        } catch {
          // isolate
        }
      }
    }

    const fetchDesktopSnapshotIntoSession = (
      s: DesktopTunnelSession,
      rawUrl: string
    ): Effect.Effect<void, PreviewError> =>
      Effect.gen(function*() {
        if (!deps.desktopHub) {
          return yield* Effect.fail(
            new PreviewError("Desktop host relay is unavailable.", 503, "desktop_host_offline")
          )
        }
        const check = validatePreviewTargetUrl(rawUrl, { allowLoopbackOnly: true })
        if (!check.ok) {
          return yield* Effect.fail(new PreviewError(check.error, check.status, check.code))
        }
        const parsed = new URL(check.url)
        const pathWithQuery = `${parsed.pathname}${parsed.search}` || "/"
        const res = yield* deps.desktopHub
          .invokePreview(s.accountId, {
            hostId: s.hostId,
            request: {
              action: "snapshot",
              threadId: s.sessionId,
              host: parsed.hostname,
              port: check.port,
              path: pathWithQuery,
              width: s.viewport.width,
              height: s.viewport.height
            }
          })
          .pipe(
            Effect.mapError((err) =>
              new PreviewError(err.message, err.status, err.code)
            )
          )
        if (!res.ok || res.action !== "snapshot") {
          return yield* Effect.fail(
            new PreviewError(
              !res.ok ? res.error : "Unexpected desktop preview snapshot response",
              !res.ok ? res.status : 502,
              !res.ok ? res.code : "upstream_error"
            )
          )
        }
        s.url = check.url
        s.title = res.data.title || check.url
        s.lastHtml = res.data.htmlExcerpt
        s.status = res.data.status >= 400 ? "error" : "ready"
        s.error = res.data.status >= 400 ? `HTTP ${res.data.status}` : undefined
        s.networkLogs.push({
          id: `net_${randomBytes(4).toString("hex")}`,
          method: "GET",
          url: check.url,
          status: res.data.status,
          resourceType: "Document",
          failed: res.data.status >= 400,
          timestampMs: Date.now()
        })
        if (s.networkLogs.length > PREVIEW_MAX_NETWORK_LOGS) {
          s.networkLogs.splice(0, s.networkLogs.length - PREVIEW_MAX_NETWORK_LOGS)
        }
        notifyDesktop(s)
      })

    const storeRender = (accountId: string, artifact: HtmlRenderArtifact): HtmlRenderArtifact => {
      if (htmlRenders.size >= 500) {
        const oldestKey = htmlRenders.keys().next().value
        if (oldestKey !== undefined) htmlRenders.delete(oldestKey)
      }
      htmlRenders.set(artifact.id, { accountId, artifact })
      return artifact
    }

    return PreviewService.of({
      discoverServers: (ctx) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.discoverServers(ctx.sessionId)
        }
        if (ctx.plane === "desktop_host") {
          if (!deps.desktopHub) {
            return Effect.fail(
              new PreviewError("Desktop host relay is unavailable.", 503, "desktop_host_offline")
            )
          }
          return deps.desktopHub
            .invokePreview(ctx.accountId, {
              hostId: ctx.hostId,
              request: { action: "discover_ports", threadId: ctx.sessionId }
            })
            .pipe(
              Effect.flatMap((res) =>
                res.ok && res.action === "discover_ports"
                  ? Effect.succeed(res.servers)
                  : Effect.fail(
                      new PreviewError(
                        !res.ok ? res.error : "Unexpected desktop port discovery payload",
                        !res.ok ? res.status : 502,
                        !res.ok ? res.code : "upstream_error"
                      )
                    )
              )
            )
        }
        return Effect.tryPromise({
          try: () => localManager.discoverServers(),
          catch: mapSandboxErr
        })
      },

      openSession: (ctx, input) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.openSession(ctx.sessionId, input)
        }
        if (ctx.plane === "desktop_host") {
          return Effect.gen(function*() {
            const check = validatePreviewTargetUrl(input.url, { allowLoopbackOnly: true })
            if (!check.ok) {
              return yield* Effect.fail(new PreviewError(check.error, check.status, check.code))
            }
            const id = `prv_${randomBytes(6).toString("hex")}`
            const viewport = resolvePreviewViewport(input.viewport ?? DEFAULT_PREVIEW_VIEWPORT)
            const session: DesktopTunnelSession = {
              id,
              sessionId: ctx.sessionId,
              accountId: ctx.accountId,
              hostId: ctx.hostId,
              url: check.url,
              title: check.url,
              status: "loading",
              history: [check.url],
              historyIndex: 0,
              viewport,
              controlOwner: "agent",
              controllerId: null,
              controlGeneration: 0,
              agentCursor: null,
              cursorSeq: 0,
              lastHtml: "",
              networkLogs: [],
              updatedAtMs: Date.now(),
              listeners: new Set()
            }
            desktopSessions.set(desktopKey(ctx.accountId, ctx.sessionId, id), session)
            yield* fetchDesktopSnapshotIntoSession(session, check.url)
            return parseDesktopTunnelSnapshot(session)
          })
        }
        return Effect.tryPromise({
          try: () =>
            localManager.openSession({
              sessionId: ctx.sessionId,
              url: input.url,
              ...(input.viewport ? { viewport: input.viewport } : {})
            }),
          catch: mapSandboxErr
        })
      },

      listSessions: (ctx) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.listSessions(ctx.sessionId)
        }
        if (ctx.plane === "desktop_host") {
          const out: Array<PreviewSessionSnapshot> = []
          for (const s of desktopSessions.values()) {
            if (s.accountId === ctx.accountId && s.sessionId === ctx.sessionId) {
              out.push(parseDesktopTunnelSnapshot(s))
            }
          }
          return Effect.succeed(out.sort((a, b) => b.updatedAtMs - a.updatedAtMs))
        }
        return Effect.sync(() => localManager.listSessions(ctx.sessionId))
      },

      getSession: (ctx, previewId) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.getSession(ctx.sessionId, previewId)
        }
        if (ctx.plane === "desktop_host") {
          const found = desktopSessions.get(desktopKey(ctx.accountId, ctx.sessionId, previewId))
          return Effect.succeed(found ? parseDesktopTunnelSnapshot(found) : null)
        }
        return Effect.sync(() => localManager.getSession(ctx.sessionId, previewId))
      },

      performAction: (ctx, previewId, action) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.performAction(ctx.sessionId, previewId, action)
        }
        if (ctx.plane === "desktop_host") {
          return Effect.gen(function*() {
            const s = desktopSessions.get(desktopKey(ctx.accountId, ctx.sessionId, previewId))
            if (!s) {
              return yield* Effect.fail(
                new PreviewError("Preview session not found.", 404, "preview_not_found")
              )
            }
            if ("actor" in action && action.actor === "agent" && s.controlOwner === "human") {
              return yield* Effect.fail(
                new PreviewError(
                  "Human user currently controls this preview session.",
                  409,
                  "human_control_active"
                )
              )
            }
            switch (action.type) {
              case "take_control":
                s.controlOwner = "human"
                s.controllerId = action.controllerId?.trim() || "viewer"
                s.controlGeneration += 1
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "release_control":
                s.controlOwner = "agent"
                s.controllerId = null
                s.controlGeneration += 1
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "navigate": {
                const check = validatePreviewTargetUrl(action.url, { allowLoopbackOnly: true })
                if (!check.ok) {
                  return yield* Effect.fail(new PreviewError(check.error, check.status, check.code))
                }
                s.history = [...s.history.slice(0, s.historyIndex + 1), check.url]
                s.historyIndex = s.history.length - 1
                yield* fetchDesktopSnapshotIntoSession(s, check.url)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              }
              case "back":
                if (s.historyIndex > 0) {
                  s.historyIndex -= 1
                  yield* fetchDesktopSnapshotIntoSession(s, s.history[s.historyIndex]!)
                }
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "forward":
                if (s.historyIndex < s.history.length - 1) {
                  s.historyIndex += 1
                  yield* fetchDesktopSnapshotIntoSession(s, s.history[s.historyIndex]!)
                }
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "reload":
                yield* fetchDesktopSnapshotIntoSession(s, s.url)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "viewport":
                s.viewport = resolvePreviewViewport({
                  mode: action.mode,
                  ...(action.width !== undefined ? { width: action.width } : {}),
                  ...(action.height !== undefined ? { height: action.height } : {}),
                  ...(action.rotated !== undefined ? { rotated: action.rotated } : {})
                })
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "rotate":
                s.viewport = rotatePreviewViewport(s.viewport)
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              case "pick": {
                const picked = pickFromHtmlSimple(s.lastHtml, s.url, action.selector)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s), picked }
              }
              case "click":
              case "move": {
                if (action.actor === "agent") {
                  s.cursorSeq += 1
                  s.agentCursor = {
                    x: Math.round(action.x ?? s.viewport.width / 2),
                    y: Math.round(action.y ?? s.viewport.height / 2),
                    phase: action.type === "click" ? "click" : "move",
                    ...("selector" in action && action.selector ? { label: action.selector } : {}),
                    sequence: s.cursorSeq,
                    updatedAtMs: Date.now()
                  }
                }
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
              }
              default:
                notifyDesktop(s)
                return { ok: true as const, session: parseDesktopTunnelSnapshot(s) }
            }
          })
        }
        return Effect.tryPromise({
          try: () => localManager.performAction(ctx.sessionId, previewId, action),
          catch: mapSandboxErr
        })
      },

      closeSession: (ctx, previewId) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview.closeSession(ctx.sessionId, previewId)
        }
        if (ctx.plane === "desktop_host") {
          const key = desktopKey(ctx.accountId, ctx.sessionId, previewId)
          const found = desktopSessions.get(key)
          if (!found) return Effect.succeed(false)
          desktopSessions.delete(key)
          found.status = "closed"
          notifyDesktop(found)
          found.listeners.clear()
          return Effect.succeed(true)
        }
        return Effect.tryPromise({
          try: () => localManager.closeSession(ctx.sessionId, previewId),
          catch: mapSandboxErr
        })
      },

      subscribeSession: (ctx, previewId) => {
        if (ctx.plane === "desktop_host") {
          const s = desktopSessions.get(desktopKey(ctx.accountId, ctx.sessionId, previewId))
          if (!s) {
            return Stream.fail(
              new PreviewError("Preview session not found.", 404, "preview_not_found")
            )
          }
          return Stream.callback<PreviewSessionSnapshot>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                Queue.offerUnsafe(queue, parseDesktopTunnelSnapshot(s))
                const listener = (snap: PreviewSessionSnapshot) => {
                  Queue.offerUnsafe(queue, snap)
                }
                s.listeners.add(listener)
                return () => {
                  s.listeners.delete(listener)
                }
              }),
              (cleanup) => Effect.sync(cleanup)
            )
          )
        }
        const initial = localManager.getSession(ctx.sessionId, previewId)
        if (!initial) {
          return Stream.fail(
            new PreviewError("Preview session not found.", 404, "preview_not_found")
          )
        }
        return Stream.callback<PreviewSessionSnapshot>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              Queue.offerUnsafe(queue, initial)
              return localManager.subscribe(ctx.sessionId, previewId, (snap) => {
                Queue.offerUnsafe(queue, snap)
              })
            }),
            (unsub) => Effect.sync(unsub)
          )
        )
      },

      proxyTunnel: (ctx, input) =>
        Effect.gen(function*() {
          const target = validateTunnelTarget({
            host: input.host,
            port: input.port,
            path: input.path,
            blockedPorts: localManager.getBlockedPorts()
          })
          if (!target.ok) {
            return yield* Effect.fail(new PreviewError(target.error, target.status, target.code))
          }
          if (ctx.plane === "desktop_host") {
            if (!deps.desktopHub) {
              return yield* Effect.fail(
                new PreviewError("Desktop host relay is unavailable.", 503, "desktop_host_offline")
              )
            }
            const res = yield* deps.desktopHub.invokePreview(ctx.accountId, {
              hostId: ctx.hostId,
              request: {
                action: "proxy_http",
                threadId: ctx.sessionId,
                host: target.host,
                port: target.port,
                path: target.path,
                ...(input.method ? { method: input.method } : {}),
                ...(input.headers ? { headers: input.headers } : {}),
                ...(input.bodyBase64 ? { bodyBase64: input.bodyBase64 } : {})
              }
            })
            if (!res.ok || res.action !== "proxy_http") {
              return yield* Effect.fail(
                new PreviewError(
                  !res.ok ? res.error : "Unexpected desktop tunnel proxy response",
                  !res.ok ? res.status : 502,
                  !res.ok ? res.code : "upstream_error"
                )
              )
            }
            return res.data
          }

          return yield* Effect.tryPromise({
            try: async (): Promise<DesktopPreviewHttpProxyResult> => {
              const controller = new AbortController()
              const timer = setTimeout(() => controller.abort(), 8_000)
              try {
                const method = input.method ?? "GET"
                const res = await fetch(target.url, {
                  method,
                  redirect: "manual",
                  signal: controller.signal,
                  ...(method === "POST" && input.bodyBase64
                    ? { body: Buffer.from(input.bodyBase64, "base64") }
                    : {})
                })
                const rawBuf = Buffer.from(await res.arrayBuffer())
                const maxBytes = 160 * 1024
                const truncated = rawBuf.byteLength > maxBytes
                const bounded = truncated ? rawBuf.subarray(0, maxBytes) : rawBuf
                const headers: Record<string, string> = {}
                res.headers.forEach((v, k) => {
                  if (k.toLowerCase() !== "set-cookie") headers[k] = v
                })
                return {
                  status: res.status,
                  contentType: res.headers.get("content-type") ?? "application/octet-stream",
                  headers,
                  bodyBase64: bounded.toString("base64"),
                  truncated,
                  url: target.url
                }
              } finally {
                clearTimeout(timer)
              }
            },
            catch: (err) =>
              new PreviewError(
                `Loopback tunnel request failed: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "navigation_failed"
              )
          })
        }),

      renderHtml: (ctx, input) => {
        if (ctx.plane === "cloud_sandbox" && deps.remotePreview) {
          return deps.remotePreview
            .renderHtml(ctx.sessionId, input)
            .pipe(Effect.map((artifact) => storeRender(ctx.accountId, artifact)))
        }
        return Effect.tryPromise({
          try: () =>
            localManager.verifyHtmlRender({
              html: input.html,
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.height !== undefined ? { height: input.height } : {}),
              ...(input.width !== undefined ? { width: input.width } : {}),
              ...(input.theme !== undefined ? { theme: input.theme } : {}),
              allowedRootDir: ctx.allowedRootDir ?? deps.defaultAllowedRootDir,
              ...(input.assets !== undefined ? { assets: input.assets } : {})
            }),
          catch: mapSandboxErr
        }).pipe(Effect.map((artifact) => storeRender(ctx.accountId, artifact)))
      },

      getHtmlRender: (accountId, renderId) =>
        Effect.sync(() => {
          const entry = htmlRenders.get(renderId)
          if (!entry || entry.accountId !== accountId) return null
          return entry.artifact
        }),

      listHtmlRenders: (accountId) =>
        Effect.sync(() => {
          const out: Array<HtmlRenderArtifact> = []
          for (const entry of htmlRenders.values()) {
            if (entry.accountId === accountId) out.push(entry.artifact)
          }
          return out.sort((a, b) => b.createdAtMs - a.createdAtMs)
        }),

      dispose: () =>
        Effect.promise(() => localManager.dispose())
    })
  }

  static readonly makeMemory = (opts?: {
    readonly allowedRootDir?: string | undefined
    readonly localManager?: SandboxPreviewManager | undefined
  }) =>
    PreviewService.make({
      ...(opts?.localManager ? { localManager: opts.localManager } : {}),
      ...(opts?.allowedRootDir ? { defaultAllowedRootDir: opts.allowedRootDir } : {})
    })

  static readonly layerFromEnv = Layer.effect(
    PreviewService,
    Effect.gen(function*() {
      const backendOpt = yield* Effect.serviceOption(WorkerBackend)
      const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
      const remotePreview =
        backendOpt._tag === "Some" ? backendOpt.value.preview : undefined
      const desktopHub =
        desktopHubOpt._tag === "Some" ? desktopHubOpt.value : undefined
      const defaultAllowedRootDir =
        workspaceOpt._tag === "Some" ? workspaceOpt.value.root : process.cwd()
      return PreviewService.make({
        ...(remotePreview ? { remotePreview } : {}),
        ...(desktopHub ? { desktopHub } : {}),
        defaultAllowedRootDir
      })
    })
  )
}
