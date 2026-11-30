/**
 * OpenAgents OpenCode v2 Effect Engine (`web/src/opencode/OpenAgentsEngine.ts`).
 *
 * Built natively on `@opencode/sdk/effect` (`OpenCode.create`, `OpenCode.layer`,
 * `OpenCode.Service`, Effect `Stream`, `Scope`, `ManagedRuntime`) and
 * `@opencode/plugin/effect` (`openagents.provider.neon` + `openagents.convex-sync`),
 * using OpenCode's native security and permission handling directly.
 *
 * Shared by:
 *   - OpenAgents Electron Desktop (`apps/desktop/src/main/`)
 *   - OpenAgents Cloud Control Plane (`web/src/server/OpenCodeWorkerProcess.ts` -> Web + iOS)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Plugin } from "@opencode/plugin/effect"
import { AbsolutePath, Location, OpenCode } from "@opencode/sdk/effect"
import { Model, Permission, PermissionSaved, Provider, Session, SessionMessage } from "@opencode/schema"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope, Stream } from "effect"
import {
  createConvexSyncPlugin,
  type ConvexTurnProjection
} from "./convexSyncPlugin.ts"
import {
  createNeonProviderPlugin,
  DEFAULT_NEON_MODEL_ID,
  OPENAGENTS_PROVIDER_ID
} from "./neonProviderPlugin.ts"
import {
  createPsionicProviderPlugin,
  DEFAULT_PSIONIC_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  type PsionicProviderPluginOptions
} from "./psionicProviderPlugin.ts"
import {
  createEmptyHarnessDiagnostics,
  resolveOaWorkerHarnessConfig,
  type OaHarnessDiagnostics,
  type OaWorkerHarnessConfig
} from "./oaHarnessCore.ts"
import { createOaWorkerHarnessPlugin } from "./oaWorkerHarnessPlugin.ts"

export interface EngineImageAttachment {
  readonly mimeType: string
  readonly data: string
  readonly name?: string | undefined
}

export interface EngineRecallPair {
  readonly task: string
  readonly reply: string
}

export interface EngineUsageSnapshot {
  readonly sessionId: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
}

export interface EngineDiagnosticsSnapshot {
  readonly cwd: string
  readonly model: string
  readonly activeConversationId: string
  readonly activeSessionId: string | null
  readonly turnActive: boolean
  readonly usage: EngineUsageSnapshot
  readonly recentTools: ReadonlyArray<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }>
  readonly harness: OaHarnessDiagnostics
}

export type OpenAgentsEngineEvent =
  | { readonly kind: "ready" }
  | { readonly kind: "thought"; readonly text: string; readonly conversationId?: string | undefined }
  | { readonly kind: "ask"; readonly command: string; readonly ticket: number; readonly conversationId?: string | undefined }
  | {
      readonly kind: "command"
      readonly command: string
      readonly exit: number
      readonly timed_out: boolean
      readonly output: string
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "view"; readonly path: string; readonly found: boolean; readonly conversationId?: string | undefined }
  | { readonly kind: "reply"; readonly text: string; readonly conversationId?: string | undefined }
  | { readonly kind: "ended"; readonly ending: string; readonly text: string; readonly conversationId?: string | undefined }
  | {
      readonly kind: "permission_asked"
      readonly id: string
      readonly sessionId: string
      readonly action: string
      readonly resources: ReadonlyArray<string>
      readonly message: string
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "permission_replied"
      readonly id: string
      readonly sessionId: string
      readonly reply: "once" | "always" | "reject"
      readonly conversationId?: string | undefined
    }
  | ({ readonly kind: "usage"; readonly conversationId?: string | undefined } & EngineUsageSnapshot)

export interface OpenAgentsEngineOptions {
  /** Initial workspace working directory. */
  readonly cwd: string
  /** OpenAgents API origin (default: `https://openagents.com`). */
  readonly apiOrigin?: string | undefined
  /** Explicit inference URL override (for local tests or loopback proxies). */
  readonly inferenceUrl?: string | undefined
  /** SQLite DB path (defaults to `~/.config/openagents/opencode.db`; pass `:memory:` for tests). */
  readonly databasePath?: string | undefined
  /** Isolated OpenCode config directory (defaults to `~/.config/openagents/opencode`). */
  readonly configDir?: string | undefined
  /** Require a non-empty auth header before running inference (default: true). */
  readonly requireAuth?: boolean | undefined
  /** Initial authorization header value (`Bearer oa_at_...` or `Nostr ...`). */
  readonly initialAuthHeader?: string | null | undefined
  /** Event sink receiving normalized OpenAgents turn/tool/streaming events. */
  readonly onEvent?: ((event: OpenAgentsEngineEvent) => void) | undefined
  /** Optional terminal turn hook for Convex persistence. */
  readonly onTurnComplete?: ((turn: ConvexTurnProjection) => Promise<void> | void) | undefined
  /** Optional streaming delta hook for Convex live sync. */
  readonly onStreamDelta?: ((delta: {
    readonly conversationId: string
    readonly sessionId: string
    readonly kind: "text" | "reasoning"
    readonly text: string
  }) => void) | undefined
  /** Optional extra OpenCode Effect plugins (e.g. MCP, custom tools, providers). */
  readonly extraPlugins?: ReadonlyArray<Plugin.Plugin> | undefined
  /** Optional local Psionic inference provider plugin configuration (opt-in). */
  readonly psionic?: PsionicProviderPluginOptions | undefined
  /** Optional hillclimbed `oa-worker` harness feature flags (default: all validated mechanisms enabled). */
  readonly harness?: Partial<OaWorkerHarnessConfig> | undefined
}

interface TrackedToolCall {
  readonly id: string
  readonly name: string
  readonly ticket: number
  command: string
  filePath: string
}

const MAX_TOOL_OUTPUT_CHARS = 32_768

const defaultConfigBaseDir = (): string => {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

const canonicalDir = (raw: string): string => {
  const resolved = path.resolve(raw)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

const formatToolCommandLabel = (name: string, input: Record<string, unknown>): {
  readonly command: string
  readonly filePath: string
} => {
  const str = (key: string): string => {
    const val = input[key]
    return typeof val === "string" ? val.trim() : ""
  }
  if (name === "shell" || name === "bash") {
    const cmd = str("command")
    return { command: cmd || "shell", filePath: "" }
  }
  const fp = str("filePath") || str("file_path") || str("path") || str("directory")
  if (name === "read") return { command: fp ? `Read ${fp}` : "Read", filePath: fp }
  if (name === "edit") return { command: fp ? `Edit ${fp}` : "Edit", filePath: fp }
  if (name === "write") return { command: fp ? `Write ${fp}` : "Write", filePath: fp }
  if (name === "patch") return { command: fp ? `Patch ${fp}` : "Apply patch", filePath: fp }
  if (name === "glob") {
    const pat = str("pattern")
    return { command: pat ? `Glob ${pat}` : "Glob", filePath: fp }
  }
  if (name === "grep") {
    const pat = str("pattern")
    return { command: pat ? `Grep ${pat}` : "Grep", filePath: fp }
  }
  const summary = fp || str("query") || str("url") || str("description")
  return { command: summary ? `${name} ${summary}` : name, filePath: fp }
}

const extractToolContentText = (content: unknown): string => {
  if (!Array.isArray(content)) return ""
  const chunks: Array<string> = []
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue
    const rec = part as Record<string, unknown>
    if (rec["type"] === "text" && typeof rec["text"] === "string") {
      chunks.push(rec["text"])
    }
  }
  const joined = chunks.join("\n")
  return joined.length > MAX_TOOL_OUTPUT_CHARS
    ? `${joined.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…(truncated)`
    : joined
}

export const parseModelRef = (
  rawModel?: string | undefined
): Model.Ref => {
  const clean = rawModel?.trim() ?? ""
  const lower = clean.toLowerCase()
  if (
    lower === "local" ||
    lower === "oa:local" ||
    lower === "inkling" ||
    lower === DEFAULT_PSIONIC_MODEL_ID ||
    lower.startsWith(`${DEFAULT_PSIONIC_MODEL_ID}-`) ||
    lower.startsWith(`${PSIONIC_PROVIDER_ID}/`)
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_PSIONIC_MODEL_ID)
    })
  }
  if (
    clean.length === 0 ||
    clean === "default" ||
    clean === "auto" ||
    clean === "cloud" ||
    clean === "neon" ||
    clean === "gemini-4-neon" ||
    clean === "oa:gemini-4-neon" ||
    clean === "google/gemini-4-neon" ||
    clean === "openagents/google/gemini-4-neon"
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_NEON_MODEL_ID)
    })
  }
  if (clean.startsWith(`${OPENAGENTS_PROVIDER_ID}/`)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean.slice(OPENAGENTS_PROVIDER_ID.length + 1))
    })
  }
  if (clean.startsWith("google/gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean)
    })
  }
  if (clean.startsWith("gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(`google/${clean}`)
    })
  }
  const slash = clean.indexOf("/")
  if (slash > 0 && slash < clean.length - 1) {
    return Model.Ref.make({
      providerID: Provider.ID.make(clean.slice(0, slash)),
      id: Model.ID.make(clean.slice(slash + 1))
    })
  }
  return Model.Ref.make({
    providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
    id: Model.ID.make(clean)
  })
}

const normalizeBase64ForAttachment = (raw: string): string => {
  let cleaned = raw.trim()
  if (cleaned.startsWith("data:")) {
    const comma = cleaned.indexOf(",")
    if (comma >= 0) cleaned = cleaned.slice(comma + 1)
  }
  cleaned = cleaned.replace(/\s+/g, "")
  const rem = cleaned.length % 4
  if (rem > 0) cleaned += "=".repeat(4 - rem)
  return cleaned
}

/**
 * Creates a scoped Effect `Layer` providing `OpenCode.Service` preconfigured with
 * OpenAgents' Neon provider and Convex sync Effect plugins (zero custom sandbox overlays;
 * uses OpenCode's native security and permission handling).
 */
export const makeOpenAgentsOpenCodeLayer = (
  options: OpenAgentsEngineOptions & {
    readonly resolveConversationId: (sessionId: string) => string | null
    readonly getAuthHeader: () => string | null
    readonly getCwd?: ((sessionID?: string) => string) | undefined
    readonly getPinnedContext?: (() => string) | undefined
    readonly harnessDiagnostics?: OaHarnessDiagnostics | undefined
  }
) => {
  const baseCfg = defaultConfigBaseDir()
  const databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
  const configDir = options.configDir ?? path.join(baseCfg, "opencode")
  const apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")

  fs.mkdirSync(configDir, { recursive: true })
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  }

  const resolvedHarness = resolveOaWorkerHarnessConfig(options.harness)

  const neonPlugin = createNeonProviderPlugin({
    getApiOrigin: () => apiOrigin,
    ...(options.inferenceUrl !== undefined ? { getInferenceUrl: () => options.inferenceUrl ?? "" } : {}),
    getAuthHeader: options.getAuthHeader,
    requireAuth: options.requireAuth,
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    includeDefaultSystemNotice: !resolvedHarness.enabled
  })

  const harnessPlugin = createOaWorkerHarnessPlugin({
    getCwd: options.getCwd ?? (() => options.cwd),
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    config: resolvedHarness,
    ...(options.harnessDiagnostics !== undefined ? { diagnostics: options.harnessDiagnostics } : {})
  })

  const convexPlugin = createConvexSyncPlugin({
    resolveConversationId: options.resolveConversationId,
    ...(options.onStreamDelta !== undefined ? { onStreamDelta: options.onStreamDelta } : {}),
    ...(options.onTurnComplete !== undefined ? { onTurnComplete: options.onTurnComplete } : {})
  })

  const psionicPlugins = options.psionic
    ? [createPsionicProviderPlugin(options.psionic)]
    : []

  return OpenCode.layer({
    app: { name: "openagents", version: "1.0.0" },
    database: { path: databasePath },
    config: {
      directory: configDir,
      project: false,
      claude: false,
      content: JSON.stringify({
        model: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`
      })
    },
    instructions: { claude: false },
    fs: { filewatcher: false, fff: false },
    plugins: [neonPlugin, ...psionicPlugins, harnessPlugin, convexPlugin, ...(options.extraPlugins ?? [])]
  })
}

export class OpenAgentsEngine {
  private readonly options: OpenAgentsEngineOptions
  private readonly apiOrigin: string
  private readonly databasePath: string
  private readonly configDir: string
  private readonly requireAuth: boolean

  private cwd: string
  private selectedModel: string = DEFAULT_NEON_MODEL_ID
  private lastRequestedModel: string = DEFAULT_NEON_MODEL_ID
  private authHeader: string | null
  private pinnedContext = ""

  private hostScope: Scope.Closeable | null = null
  private opencode: OpenCode.Interface | null = null
  private bootPromise: Promise<OpenCode.Interface> | null = null
  private closed = false

  private activeConversationId = ""
  private activeSessionId: Session.ID | null = null
  private nextTicket = 1

  private readonly managedSessions = new Set<string>()
  private readonly activeSessions = new Set<string>()
  private readonly activeTurnDoneBySession = new Map<
    string,
    { readonly promise: Promise<void>; readonly resolve: () => void }
  >()
  private readonly convToSession = new Map<string, Session.ID>()
  private readonly sessionToConv = new Map<string, string>()
  private readonly sessionCwd = new Map<string, string>()
  private readonly sessionModel = new Map<string, string>()
  private readonly seededRecallConversations = new Set<string>()
  private readonly trackedToolsBySession = new Map<string, Map<string, TrackedToolCall>>()
  private readonly recentTools: Array<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }> = []
  private readonly harnessDiagnostics: OaHarnessDiagnostics = createEmptyHarnessDiagnostics()
  private usage: EngineUsageSnapshot = {
    sessionId: "",
    model: DEFAULT_NEON_MODEL_ID,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }

  constructor(options: OpenAgentsEngineOptions) {
    this.options = options
    const baseCfg = defaultConfigBaseDir()
    this.cwd = options.cwd.trim().length > 0 ? canonicalDir(options.cwd) : process.cwd()
    this.apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")
    this.databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
    this.configDir = options.configDir ?? path.join(baseCfg, "opencode")
    this.requireAuth = options.requireAuth !== false
    this.authHeader = options.initialAuthHeader?.trim() || null
  }

  getCwd(): string {
    return this.cwd
  }

  getModel(): string {
    return this.selectedModel
  }

  setModel(model: string): void {
    const clean = model.trim()
    if (clean.length > 0) {
      this.selectedModel = clean
      this.usage = { ...this.usage, model: clean }
    }
  }

  getDiagnostics(): EngineDiagnosticsSnapshot {
    return {
      cwd: this.cwd,
      model: this.selectedModel,
      activeConversationId: this.activeConversationId,
      activeSessionId: this.activeSessionId,
      turnActive: this.activeSessionId
        ? this.activeSessions.has(this.activeSessionId)
        : this.activeSessions.size > 0,
      usage: this.usage,
      recentTools: [...this.recentTools],
      harness: { ...this.harnessDiagnostics }
    }
  }

  getHarnessDiagnostics(): OaHarnessDiagnostics {
    return { ...this.harnessDiagnostics }
  }

  isTurnActive(conversationId?: string): boolean {
    if (conversationId !== undefined) {
      const clean = conversationId.trim()
      if (clean.length === 0) return false
      const sid = this.convToSession.get(clean)
      return sid !== undefined && this.activeSessions.has(sid)
    }
    return this.activeSessions.size > 0
  }

  setAuthHeader(header: string | null): void {
    const clean = header?.trim() ?? ""
    this.authHeader = clean.length > 0 ? clean : null
  }

  setAccessToken(token: string | null): void {
    const clean = token?.trim() ?? ""
    this.authHeader = clean.length > 0 ? `Bearer ${clean}` : null
  }

  setPinnedContext(pinned: string): void {
    this.pinnedContext = pinned
  }

  setCwd(nextCwd: string): boolean {
    if (this.activeSessionId && this.activeSessions.has(this.activeSessionId)) return false
    const trimmed = nextCwd.trim()
    if (trimmed.length === 0) return false
    const canonical = canonicalDir(trimmed)
    try {
      if (!fs.statSync(canonical).isDirectory()) return false
    } catch {
      return false
    }
    if (canonical === this.cwd) return true
    this.cwd = canonical
    if (this.activeConversationId.length === 0) {
      this.activeSessionId = null
    }
    return true
  }

  setConversation(conversationId: string): void {
    const clean = conversationId.trim()
    this.activeConversationId = clean
    this.activeSessionId = clean.length > 0 ? (this.convToSession.get(clean) ?? null) : null
  }

  private emit(event: OpenAgentsEngineEvent): void {
    this.options.onEvent?.(event)
  }

  /** Effect-native start using `@opencode/sdk/effect` `OpenCode.create` inside an owned `Scope`. */
  readonly startEffect: Effect.Effect<OpenCode.Interface, Error> = Effect.tryPromise({
    try: () => this.start(),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
  })

  async start(): Promise<OpenCode.Interface> {
    if (this.closed) throw new Error("OpenAgentsEngine is closed.")
    if (this.opencode) return this.opencode
    if (this.bootPromise) return this.bootPromise

    this.bootPromise = Effect.runPromise(this.bootEffect())
    try {
      const oc = await this.bootPromise
      this.opencode = oc
      this.emit({ kind: "ready" })
      return oc
    } catch (err) {
      this.bootPromise = null
      throw err
    }
  }

  private bootEffect(): Effect.Effect<OpenCode.Interface, Error> {
    const self = this
    return Effect.gen(function* () {
      const scope = yield* Scope.make()
      self.hostScope = scope

      const layer = makeOpenAgentsOpenCodeLayer({
        ...self.options,
        apiOrigin: self.apiOrigin,
        databasePath: self.databasePath,
        configDir: self.configDir,
        requireAuth: self.requireAuth,
        resolveConversationId: (sessionId) => self.sessionToConv.get(sessionId) ?? null,
        getAuthHeader: () => self.authHeader,
        getCwd: (sessionID) => (sessionID ? (self.sessionCwd.get(sessionID) ?? self.cwd) : self.cwd),
        getPinnedContext: () => self.pinnedContext,
        harnessDiagnostics: self.harnessDiagnostics
      })

      const services = yield* Layer.buildWithScope(layer, scope).pipe(
        Effect.mapError((err) => (err instanceof Error ? err : new Error(String(err))))
      )
      const oc = Context.get(services, OpenCode.Service)

      yield* self.waitForProviderReady(oc)

      // Subscribe to OpenCode's Effect Stream of live server events in the host Scope,
      // and wait for the initial `server.connected` handshake before accepting prompts.
      const streamConnected = yield* Deferred.make<void>()
      yield* oc.events.subscribe().pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            const ev = event as { readonly type: string; readonly data: unknown }
            if (ev.type === "server.connected") {
              yield* Deferred.succeed(streamConnected, undefined)
              return
            }
            self.handleOpenCodeEvent(ev)
          })
        ),
        Effect.ignore,
        Effect.forkIn(scope)
      )
      yield* Deferred.await(streamConnected).pipe(
        Effect.timeoutOption(Duration.seconds(5))
      )

      return oc
    }).pipe(
      Effect.onError(() =>
        Effect.suspend(() => {
          const scope = self.hostScope
          self.hostScope = null
          return scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void
        })
      )
    )
  }

  private waitForProviderReady(oc: OpenCode.Interface): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && !self.closed) {
        const ready = yield* oc.model.list().pipe(
          Effect.map((res) => {
            const models = Array.isArray(res.data) ? res.data : []
            const hasNeon = models.some((m) => m.providerID === OPENAGENTS_PROVIDER_ID)
            const hasPsionic =
              !self.options.psionic || models.some((m) => m.providerID === PSIONIC_PROVIDER_ID)
            return hasNeon && hasPsionic
          }),
          Effect.catch(() => Effect.succeed(false))
        )
        if (ready) return
        yield* Effect.sleep(Duration.millis(40))
      }
    })
  }

  private resolveConversationForSession(sessionID: string): string {
    if (sessionID.length > 0) {
      const mapped = this.sessionToConv.get(sessionID)
      if (mapped !== undefined) return mapped
      if (sessionID === this.activeSessionId) return this.activeConversationId
      return ""
    }
    return this.activeConversationId
  }

  private getTrackedTools(sessionID: string): Map<string, TrackedToolCall> {
    const key = sessionID.length > 0 ? sessionID : "__default__"
    let map = this.trackedToolsBySession.get(key)
    if (!map) {
      map = new Map<string, TrackedToolCall>()
      this.trackedToolsBySession.set(key, map)
    }
    return map
  }

  private beginActiveTurn(sessionId: string): void {
    this.managedSessions.add(sessionId)
    this.activeSessions.add(sessionId)
    const prev = this.activeTurnDoneBySession.get(sessionId)
    if (prev) {
      prev.resolve()
    }
    let resolveFn: () => void = () => {}
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve
    })
    this.activeTurnDoneBySession.set(sessionId, { promise, resolve: resolveFn })
  }

  private markTurnInactive(sessionId: string): void {
    if (sessionId.length > 0) {
      this.activeSessions.delete(sessionId)
      this.trackedToolsBySession.delete(sessionId)
    }
  }

  private resolveTurnDone(sessionId: string): void {
    if (sessionId.length > 0) {
      const entry = this.activeTurnDoneBySession.get(sessionId)
      if (entry) {
        this.activeTurnDoneBySession.delete(sessionId)
        entry.resolve()
      }
    }
  }

  private finishActiveTurn(sessionId?: string): void {
    if (sessionId !== undefined && sessionId.length > 0) {
      this.markTurnInactive(sessionId)
      this.resolveTurnDone(sessionId)
      return
    }
    this.activeSessions.clear()
    this.trackedToolsBySession.clear()
    const entries = Array.from(this.activeTurnDoneBySession.values())
    this.activeTurnDoneBySession.clear()
    for (const entry of entries) {
      entry.resolve()
    }
  }

  private handleOpenCodeEvent(event: { readonly type: string; readonly data: unknown }): void {
    const data =
      typeof event.data === "object" && event.data !== null
        ? (event.data as Record<string, unknown>)
        : null
    if (!data) return

    const sessionID = typeof data["sessionID"] === "string" ? data["sessionID"] : ""
    if (sessionID.length > 0 && !this.managedSessions.has(sessionID) && sessionID !== this.activeSessionId) {
      return
    }

    const convId = this.resolveConversationForSession(sessionID)
    const convField = convId.length > 0 ? { conversationId: convId } : {}
    const trackedTools = this.getTrackedTools(sessionID)

    switch (event.type) {
      case "session.reasoning.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length > 0) this.emit({ kind: "thought", text: delta, ...convField })
        break
      }

      case "session.text.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length > 0) this.emit({ kind: "reply", text: delta, ...convField })
        break
      }

      case "session.tool.input.started": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const name = typeof data["name"] === "string" ? data["name"] : "tool"
        if (id.length > 0) {
          trackedTools.set(id, {
            id,
            name,
            ticket: this.nextTicket++,
            command: name,
            filePath: ""
          })
        }
        break
      }

      case "session.tool.called": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const input =
          typeof data["input"] === "object" && data["input"] !== null
            ? (data["input"] as Record<string, unknown>)
            : {}
        const tracked = trackedTools.get(id) ?? {
          id,
          name: "tool",
          ticket: this.nextTicket++,
          command: "tool",
          filePath: ""
        }
        const formatted = formatToolCommandLabel(tracked.name, input)
        tracked.command = formatted.command
        tracked.filePath = formatted.filePath
        if (id.length > 0) trackedTools.set(id, tracked)
        if (tracked.name !== "read") {
          this.emit({ kind: "ask", command: tracked.command, ticket: tracked.ticket, ...convField })
        }
        break
      }

      case "session.tool.success": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = trackedTools.get(id)
        trackedTools.delete(id)
        const name = tracked?.name ?? "tool"
        const output = extractToolContentText(data["content"])
        this.recentTools.unshift({
          name,
          command: tracked?.command || tracked?.filePath || name,
          ok: true,
          atMs: Date.now()
        })
        if (this.recentTools.length > 24) this.recentTools.length = 24
        if (name === "read") {
          this.emit({ kind: "view", path: tracked?.filePath || "file", found: true, ...convField })
        } else {
          const meta =
            typeof data["metadata"] === "object" && data["metadata"] !== null
              ? (data["metadata"] as Record<string, unknown>)
              : null
          const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
          const timedOut = meta?.["timeout"] === true
          this.emit({
            kind: "command",
            command: tracked?.command || name,
            exit: exitCode,
            timed_out: timedOut,
            output,
            ...convField
          })
        }
        break
      }

      case "session.tool.failed": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = trackedTools.get(id)
        trackedTools.delete(id)
        const name = tracked?.name ?? "tool"
        const errObj =
          typeof data["error"] === "object" && data["error"] !== null
            ? (data["error"] as Record<string, unknown>)
            : null
        const errMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : "Tool failed."
        const contentOut = extractToolContentText(data["content"])
        this.recentTools.unshift({
          name,
          command: tracked?.command || tracked?.filePath || name,
          ok: false,
          atMs: Date.now()
        })
        if (this.recentTools.length > 24) this.recentTools.length = 24
        if (name === "read") {
          this.emit({ kind: "view", path: tracked?.filePath || "file", found: false, ...convField })
        } else {
          this.emit({
            kind: "command",
            command: tracked?.command || name,
            exit: 1,
            timed_out: false,
            output: contentOut || errMsg,
            ...convField
          })
        }
        break
      }

      case "permission.asked": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const action = typeof data["action"] === "string" ? data["action"] : "tool"
        const resources = Array.isArray(data["resources"])
          ? data["resources"].filter((r): r is string => typeof r === "string")
          : []
        const message = typeof data["message"] === "string" ? data["message"] : ""
        if (id.length > 0) {
          this.emit({
            kind: "permission_asked",
            id,
            sessionId: sessionID || (this.activeSessionId ?? ""),
            action,
            resources,
            message,
            ...convField
          })
        }
        break
      }

      case "permission.replied": {
        const requestID = typeof data["requestID"] === "string" ? data["requestID"] : ""
        const rawReply = data["reply"]
        const reply = rawReply === "always" || rawReply === "reject" ? rawReply : "once"
        if (requestID.length > 0) {
          this.emit({
            kind: "permission_replied",
            id: requestID,
            sessionId: sessionID || (this.activeSessionId ?? ""),
            reply,
            ...convField
          })
        }
        break
      }

      case "session.usage.updated":
      case "session.usage.recorded": {
        const tokens =
          typeof data["tokens"] === "object" && data["tokens"] !== null
            ? (data["tokens"] as Record<string, unknown>)
            : null
        const cache =
          tokens && typeof tokens["cache"] === "object" && tokens["cache"] !== null
            ? (tokens["cache"] as Record<string, unknown>)
            : null
        const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)
        const input = num(tokens?.["input"])
        const output = num(tokens?.["output"])
        const reasoning = num(tokens?.["reasoning"])
        const cacheRead = num(cache?.["read"])
        const cacheWrite = num(cache?.["write"])
        const cost = num(data["cost"])
        const usageModel = (sessionID ? this.sessionModel.get(sessionID) : undefined) ?? this.selectedModel
        if (event.type === "session.usage.recorded") {
          this.usage = {
            sessionId: sessionID || (this.activeSessionId ?? ""),
            model: usageModel,
            inputTokens: this.usage.inputTokens + input,
            outputTokens: this.usage.outputTokens + output,
            reasoningTokens: this.usage.reasoningTokens + reasoning,
            cacheReadTokens: this.usage.cacheReadTokens + cacheRead,
            cacheWriteTokens: this.usage.cacheWriteTokens + cacheWrite,
            costUsd: this.usage.costUsd + cost
          }
        } else {
          this.usage = {
            sessionId: sessionID || (this.activeSessionId ?? ""),
            model: usageModel,
            inputTokens: Math.max(this.usage.inputTokens, input),
            outputTokens: Math.max(this.usage.outputTokens, output),
            reasoningTokens: Math.max(this.usage.reasoningTokens, reasoning),
            cacheReadTokens: Math.max(this.usage.cacheReadTokens, cacheRead),
            cacheWriteTokens: Math.max(this.usage.cacheWriteTokens, cacheWrite),
            costUsd: Math.max(this.usage.costUsd, cost)
          }
        }
        this.emit({ kind: "usage", ...this.usage, ...convField })
        break
      }

      case "session.execution.succeeded": {
        this.markTurnInactive(sessionID)
        this.emit({ kind: "ended", ending: "finished", text: "", ...convField })
        this.resolveTurnDone(sessionID)
        break
      }

      case "session.execution.interrupted": {
        this.markTurnInactive(sessionID)
        this.emit({ kind: "ended", ending: "interrupted", text: "", ...convField })
        this.resolveTurnDone(sessionID)
        break
      }

      case "session.execution.failed": {
        const errObj =
          typeof data["error"] === "object" && data["error"] !== null
            ? (data["error"] as Record<string, unknown>)
            : null
        const activeRef = parseModelRef(
          (sessionID ? this.sessionModel.get(sessionID) : undefined) ??
            (this.lastRequestedModel || this.selectedModel)
        )
        const providerLabel =
          activeRef.providerID === PSIONIC_PROVIDER_ID
            ? "Psionic Local"
            : `${activeRef.providerID}/${activeRef.id}`
        const message =
          typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
            ? errObj["message"].trim()
            : `${providerLabel} request failed.`
        this.markTurnInactive(sessionID)
        this.emit({ kind: "ended", ending: "error", text: message, ...convField })
        this.resolveTurnDone(sessionID)
        break
      }

      default:
        break
    }
  }

  private ensureSessionEffect(
    oc: OpenCode.Interface,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
    }
  ): Effect.Effect<Session.ID, unknown> {
    const self = this
    return Effect.gen(function* () {
      const explicitConvId = opts?.conversationId?.trim() ?? ""
      const convId = explicitConvId.length > 0 ? explicitConvId : self.activeConversationId

      let sessionId: Session.ID | null =
        convId.length > 0
          ? (self.convToSession.get(convId) ?? null)
          : self.activeSessionId && !self.sessionToConv.has(self.activeSessionId)
            ? self.activeSessionId
            : null

      if (!sessionId && convId.length > 0) {
        const listed = yield* oc.sessions
          .list({ directory: AbsolutePath.make(self.cwd), limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        const sessions = listed && Array.isArray(listed.data) ? listed.data : []
        const matched = sessions.find((item) => {
          const meta = item.metadata as Record<string, unknown> | undefined
          return meta?.["openagentsConversationId"] === convId
        })
        if (matched && typeof matched.id === "string") {
          sessionId = Session.ID.make(matched.id)
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      const requestedModel = opts?.model ?? self.selectedModel
      const modelRef = parseModelRef(requestedModel)

      if (!sessionId) {
        const created = yield* oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(self.cwd) }),
          title: convId ? `OpenAgents ${convId.slice(0, 12)}` : "OpenAgents",
          ...(convId ? { metadata: { openagentsConversationId: convId } } : {}),
          model: modelRef
        })
        sessionId = created.id
        if (convId.length > 0) {
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      self.managedSessions.add(sessionId)
      self.sessionCwd.set(sessionId, self.cwd)
      self.sessionModel.set(sessionId, requestedModel)
      if (self.activeConversationId === "" || self.activeConversationId === convId) {
        if (convId.length > 0) {
          self.activeConversationId = convId
        }
        self.activeSessionId = sessionId
      }

      yield* oc.sessions.switchModel({
        sessionID: sessionId,
        model: modelRef
      })

      const recall = opts?.recall ?? []
      if (recall.length > 0 && (!convId || !self.seededRecallConversations.has(convId))) {
        const existingCtx = yield* oc.sessions
          .context({ sessionID: sessionId })
          .pipe(Effect.catch(() => Effect.succeed([])))
        const hasUserTurns = Array.isArray(existingCtx)
          ? existingCtx.some((m) => (m as { type?: string }).type === "user")
          : false
        if (!hasUserTurns) {
          const transcriptLines: Array<string> = [
            "Prior conversation history synced from OpenAgents Cloud:"
          ]
          for (const pair of recall) {
            if (pair.task.trim().length > 0) {
              transcriptLines.push(`User: ${pair.task.trim()}`)
            }
            if (pair.reply.trim().length > 0) {
              transcriptLines.push(`Assistant: ${pair.reply.trim()}`)
            }
          }
          yield* oc.sessions.synthetic({
            sessionID: sessionId,
            text: transcriptLines.join("\n\n"),
            resume: false
          })
        }
        if (convId) self.seededRecallConversations.add(convId)
      }

      return sessionId
    })
  }

  sendPromptEffect(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Effect.Effect<void> {
    const self = this
    const targetConvId = opts?.conversationId?.trim() || self.activeConversationId
    const convField = targetConvId.length > 0 ? { conversationId: targetConvId } : {}
    let boundSessionId: Session.ID | null = null
    return Effect.gen(function* () {
      const requestedModel = opts?.model ?? self.selectedModel
      const targetRef = parseModelRef(requestedModel)
      if (
        self.requireAuth &&
        !self.authHeader &&
        targetRef.providerID !== PSIONIC_PROVIDER_ID
      ) {
        self.emit({
          kind: "ended",
          ending: "auth_required",
          text: "Sign in to OpenAgents to send messages.",
          ...convField
        })
        return
      }
      self.lastRequestedModel = requestedModel

      const oc = yield* self.startEffect
      const sessionID = yield* self.ensureSessionEffect(oc, {
        conversationId: targetConvId || undefined,
        model: opts?.model,
        recall: opts?.recall
      })
      boundSessionId = sessionID

      const files = (opts?.attachments ?? [])
        .filter((att) => att.data.trim().length > 0 && att.mimeType.trim().length > 0)
        .slice(0, 4)
        .map((att, idx) => {
          const mime = att.mimeType.trim().toLowerCase()
          const b64 = normalizeBase64ForAttachment(att.data)
          return {
            uri: `data:${mime};base64,${b64}`,
            source: { type: "inline" as const },
            name: att.name?.trim() || `image-${idx + 1}.png`
          }
        })

      self.beginActiveTurn(sessionID)
      yield* oc.sessions.prompt({
        sessionID,
        text: prompt,
        delivery: opts?.delivery ?? "steer",
        ...(files.length > 0 ? { files } : {})
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          if (boundSessionId) {
            self.markTurnInactive(boundSessionId)
          }
          self.emit({
            kind: "ended",
            ending: "error",
            text: err instanceof Error ? err.message : String(err),
            ...convField
          })
          if (boundSessionId) {
            self.resolveTurnDone(boundSessionId)
          }
        })
      )
    )
  }

  async sendPrompt(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Promise<void> {
    await Effect.runPromise(this.sendPromptEffect(prompt, opts))
  }

  steerEffect(text: string): Effect.Effect<void, unknown> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode || !self.activeSessionId) return
      yield* self.opencode.sessions.prompt({
        sessionID: self.activeSessionId,
        text,
        delivery: "steer"
      })
    })
  }

  async steer(text: string): Promise<void> {
    await Effect.runPromise(this.steerEffect(text))
  }

  interruptEffect(conversationId?: string): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const clean = conversationId?.trim() ?? ""
      const target =
        clean.length > 0 ? (self.convToSession.get(clean) ?? null) : self.activeSessionId
      if (!target) return
      yield* self.opencode.sessions
        .interrupt({ sessionID: target, resume: false })
        .pipe(Effect.ignore)
    })
  }

  async interrupt(conversationId?: string): Promise<void> {
    await Effect.runPromise(this.interruptEffect(conversationId))
  }

  interruptAllEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const targets = new Set<string>(self.activeSessions)
      if (self.activeSessionId) {
        targets.add(self.activeSessionId)
      }
      for (const sid of targets) {
        yield* self.opencode.sessions
          .interrupt({ sessionID: Session.ID.make(sid), resume: false })
          .pipe(Effect.ignore)
      }
    })
  }

  async interruptAll(): Promise<void> {
    await Effect.runPromise(this.interruptAllEffect())
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    if (!this.opencode) return false
    const targetSession = sessionId?.trim()
      ? Session.ID.make(sessionId.trim())
      : this.activeSessionId
    if (!targetSession || !requestId.trim()) return false
    try {
      await Effect.runPromise(
        this.opencode.permission.reply({
          sessionID: targetSession,
          requestID: Permission.ID.make(requestId.trim()),
          decision,
          ...(message ? { message } : {})
        })
      )
      return true
    } catch {
      return false
    }
  }

  getConfigFilePath(): string {
    const file = path.join(this.configDir, "opencode.json")
    try {
      fs.mkdirSync(this.configDir, { recursive: true })
      if (!fs.existsSync(file)) {
        fs.writeFileSync(
          file,
          `${JSON.stringify(
            {
              model: `${OPENAGENTS_PROVIDER_ID}/${this.selectedModel}`,
              mcp: {}
            },
            null,
            2
          )}\n`,
          "utf8"
        )
      }
    } catch {
      // ignore create failure
    }
    return file
  }

  async compactSession(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to compact." }
    }
    try {
      await Effect.runPromise(oc.sessions.compact({ sessionID: this.activeSessionId }))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async forkSession(): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to fork." }
    }
    try {
      const forked = await Effect.runPromise(oc.sessions.fork({ sessionID: this.activeSessionId }))
      this.activeSessionId = forked.id
      this.managedSessions.add(forked.id)
      this.sessionCwd.set(forked.id, this.cwd)
      if (this.activeConversationId) {
        this.convToSession.set(this.activeConversationId, forked.id)
        this.sessionToConv.set(forked.id, this.activeConversationId)
      }
      return { ok: true, sessionId: forked.id }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async revertLastTurn(includeFiles = true): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to revert." }
    }
    if (this.activeSessions.has(this.activeSessionId)) {
      return { ok: false, error: "Cannot revert while a turn is running." }
    }
    try {
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
      const items = Array.isArray(ctx) ? ctx : []
      let lastUserId = ""
      for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i] as Record<string, unknown> | undefined
        if (entry?.["type"] === "user" && typeof entry["id"] === "string") {
          lastUserId = entry["id"]
          break
        }
      }
      if (!lastUserId) {
        return { ok: false, error: "No user turn found to revert." }
      }
      await Effect.runPromise(
        oc.sessions.revert.stage({
          sessionID: this.activeSessionId,
          messageID: SessionMessage.ID.make(lastUserId),
          files: includeFiles
        })
      )
      await Effect.runPromise(oc.sessions.revert.commit({ sessionID: this.activeSessionId }))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async exportSessionMarkdown(): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, markdown: "", error: "No active session to export." }
    }
    try {
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
      const items = Array.isArray(ctx) ? ctx : []
      const lines: Array<string> = [
        `# OpenAgents Session Transcript`,
        ``,
        `- **Session ID:** \`${this.activeSessionId}\``,
        `- **Model:** \`${this.selectedModel}\``,
        `- **Workspace:** \`${this.cwd}\``,
        `- **Exported:** ${new Date().toISOString()}`,
        ``
      ]
      for (const raw of items) {
        if (typeof raw !== "object" || raw === null) continue
        const msg = raw as Record<string, unknown>
        const role = msg["type"] === "user" ? "User" : msg["type"] === "assistant" ? "Assistant" : ""
        if (!role) continue
        const parts = Array.isArray(msg["parts"]) ? msg["parts"] : []
        const texts: Array<string> = []
        for (const p of parts) {
          if (typeof p !== "object" || p === null) continue
          const rec = p as Record<string, unknown>
          if (typeof rec["text"] === "string" && rec["text"].trim()) {
            texts.push(rec["text"].trim())
          }
        }
        if (texts.length === 0 && typeof msg["text"] === "string" && msg["text"].trim()) {
          texts.push(msg["text"].trim())
        }
        if (texts.length > 0) {
          lines.push(`## ${role}`, ``, texts.join("\n\n"), ``)
        }
      }
      return { ok: true, markdown: lines.join("\n") }
    } catch (err) {
      return { ok: false, markdown: "", error: err instanceof Error ? err.message : String(err) }
    }
  }

  async listSavedPermissions(): Promise<
    ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
  > {
    const oc = await this.start().catch(() => null)
    if (!oc) return []
    try {
      const list = await Effect.runPromise(oc.permission.saved.list())
      return (Array.isArray(list) ? list : []).map((item) => {
        const rec = item as unknown as Record<string, unknown>
        return {
          id: String(rec["id"] ?? ""),
          action: String(rec["action"] ?? ""),
          resource: String(rec["resource"] ?? "")
        }
      })
    } catch {
      return []
    }
  }

  async removeSavedPermission(id: string): Promise<boolean> {
    const oc = await this.start().catch(() => null)
    if (!oc || !id.trim()) return false
    try {
      await Effect.runPromise(
        oc.permission.saved.remove({ id: PermissionSaved.ID.make(id.trim()) })
      )
      return true
    } catch {
      return false
    }
  }

  async listMcpServers(): Promise<
    ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>
  > {
    const oc = await this.start().catch(() => null)
    if (!oc) return []
    try {
      const res = await Effect.runPromise(
        oc.mcp.list({ location: { directory: this.cwd } })
      )
      const data = Array.isArray(res?.data) ? res.data : []
      return data.map((entry) => {
        const rec = entry as unknown as Record<string, unknown>
        const st = rec["status"]
        const statusStr =
          typeof st === "string"
            ? st
            : typeof st === "object" && st !== null && "type" in st
              ? String((st as Record<string, unknown>)["type"] ?? "unknown")
              : "unknown"
        const errStr =
          typeof st === "object" && st !== null && "error" in st
            ? String((st as Record<string, unknown>)["error"] ?? "")
            : ""
        return {
          name: String(rec["name"] ?? ""),
          status: statusStr,
          error: errStr
        }
      })
    } catch {
      return []
    }
  }

  async toggleMcpServer(name: string, connect: boolean): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !name.trim()) return { ok: false, error: "MCP server name required." }
    try {
      const input = { server: name.trim(), location: { directory: this.cwd } }
      await Effect.runPromise(connect ? oc.mcp.connect(input) : oc.mcp.disconnect(input))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Ephemeral `/btw` side-question in an isolated session (never pollutes the active coding thread).
   */
  async askSideQuestion(
    question: string
  ): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> {
    const clean = question.trim()
    if (!clean) return { ok: false, answer: "", error: "Question is empty." }
    const targetRef = parseModelRef(this.selectedModel)
    if (
      this.requireAuth &&
      !this.authHeader &&
      targetRef.providerID !== PSIONIC_PROVIDER_ID
    ) {
      return { ok: false, answer: "", error: "Sign in to OpenAgents to ask side questions." }
    }
    const oc = await this.start().catch((err) => {
      throw err
    })
    try {
      const created = await Effect.runPromise(
        oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(this.cwd) }),
          title: `BTW: ${clean.slice(0, 40)}`,
          model: targetRef
        })
      )
      await Effect.runPromise(
        oc.sessions.prompt({
          sessionID: created.id,
          text: `Answer concisely as a quick side-note without modifying files unless explicitly asked:\n\n${clean}`,
          delivery: "steer"
        })
      )
      await Effect.runPromise(oc.sessions.wait({ sessionID: created.id }))
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: created.id }))
      const items = Array.isArray(ctx) ? ctx : []
      let answer = ""
      for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i] as Record<string, unknown> | undefined
        if (entry?.["type"] === "assistant") {
          const parts = Array.isArray(entry["content"])
            ? entry["content"]
            : Array.isArray(entry["parts"])
              ? entry["parts"]
              : []
          const chunks: Array<string> = []
          for (const p of parts) {
            if (
              typeof p === "object" &&
              p !== null &&
              typeof (p as Record<string, unknown>)["text"] === "string" &&
              ((p as Record<string, unknown>)["type"] === undefined ||
                (p as Record<string, unknown>)["type"] === "text")
            ) {
              chunks.push(String((p as Record<string, unknown>)["text"]))
            }
          }
          answer = chunks.join("").trim()
          if (answer) break
        }
      }
      return { ok: true, answer: answer || "(No response returned.)" }
    } catch (err) {
      return {
        ok: false,
        answer: "",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  waitForIdleEffect(conversationId?: string): Effect.Effect<void, unknown> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const clean = conversationId?.trim() ?? ""
      const targets: Array<Session.ID> = []
      if (clean.length > 0) {
        const sid = self.convToSession.get(clean)
        if (sid) targets.push(sid)
      } else if (self.activeSessionId) {
        targets.push(self.activeSessionId)
      } else {
        for (const sid of self.activeSessions) {
          targets.push(Session.ID.make(sid))
        }
      }
      for (const sid of targets) {
        yield* self.opencode.sessions.wait({ sessionID: sid })
        const pending = self.activeTurnDoneBySession.get(sid)?.promise
        if (pending) {
          yield* Effect.promise(() => pending).pipe(
            Effect.timeoutOption(Duration.seconds(10))
          )
        }
      }
    })
  }

  async waitForIdle(conversationId?: string): Promise<void> {
    await Effect.runPromise(this.waitForIdleEffect(conversationId))
  }

  async getSessionContext(sessionId?: Session.ID): Promise<ReadonlyArray<unknown>> {
    const oc = await this.start()
    const target = sessionId ?? this.activeSessionId
    if (!target) return []
    const res = await Effect.runPromise(oc.sessions.context({ sessionID: target }))
    return Array.isArray(res) ? res : []
  }

  getClient(): OpenCode.Interface | null {
    return this.opencode
  }

  closeEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      self.closed = true
      self.finishActiveTurn()
      self.opencode = null
      self.bootPromise = null
      const scope = self.hostScope
      self.hostScope = null
      if (scope) {
        yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
      }
    })
  }

  async close(): Promise<void> {
    await Effect.runPromise(this.closeEffect())
  }
}
