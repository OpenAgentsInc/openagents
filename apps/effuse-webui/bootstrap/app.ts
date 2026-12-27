/**
 * Standalone Effuse Workspace Bootstrap (`EffuseApp.define` + `EffusePage` SSR +
 * Native RFC 6455 WebSocket + `afterCommit` `LiveQuery` + SQLite `Db` + `@openagentsinc/effuse/ai`).
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import {
  createChannelRegistry,
  EffuseApp,
  EffusePage,
  EffuseResponse,
  LiveQuery,
  makeDbService,
  precognitive,
  validateInput,
  type DefinedEffuseApp,
  type RequestContext,
  type ViteManifestChunk
} from "@openagentsinc/effuse/server"
import {
  createInitialWebuiModel,
  renderEffuseWebuiView,
  type WebuiMsg
} from "../src/App.ts"
import { dispatchDetachedChatRun } from "../src/server/aiRuntime.ts"
import {
  buildClosedArtifactCsp,
  mintArtifactViewToken,
  renderSandboxedArtifactDocument,
  verifyArtifactViewToken
} from "../src/server/artifacts.ts"
import { runSandboxedAutomation } from "../src/server/automations.ts"
import { runKbExec } from "../src/server/kbExec.ts"
import { recallHierarchicalMemories } from "../src/server/memory.ts"
import {
  ACCESS_COOKIE_NAME,
  ACCESS_TOKEN_TTL_SEC,
  isRequestSecure,
  mintSessionChallenge,
  mintSignedToken,
  parseCookieHeader,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_SEC,
  SESSION_BINDING_HEADER,
  verifyEcdsaP256Signature,
  verifySessionChallenge,
  verifySignedToken
} from "../src/server/sessionBinding.ts"
import { makeWorkspaceStore, type WorkspaceStoreApi } from "../src/server/store.ts"
import { StreamReplayRegistry } from "../src/server/streamReplay.ts"
import {
  ChatSummarySchema,
  CreateArtifactInput,
  CreateAutomationInput,
  CreateChatRunInput,
  CreateKnowledgeDocInput,
  CreateMemoryInput,
  EffuseWebuiPagePropsSchema,
  WORKSPACE_MODELS,
  type ChatMessage,
  type EffuseWebuiPageProps,
  type WorkspaceView
} from "../src/shared/schemas.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const APP_ROOT = path.resolve(__dirname, "..")

export const EffuseWebuiPage = EffusePage.define<typeof EffuseWebuiPagePropsSchema, WebuiMsg>({
  component: "EffuseWebuiApp",
  theme: "darklit",
  title: (props: EffuseWebuiPageProps) => {
    if (props.view === "knowledge") return "Knowledge — Effuse Workspace"
    if (props.view === "artifacts") return "Artifacts — Effuse Workspace"
    if (props.view === "automations") return "Automations — Effuse Workspace"
    if (props.view === "session") return "Session — Effuse Workspace"
    return "Effuse Workspace"
  },
  propsSchema: EffuseWebuiPagePropsSchema,
  render: (h, props) => renderEffuseWebuiView(h, createInitialWebuiModel(props))
})

function loadViteManifestIfBuilt(
  distDir: string
): Readonly<Record<string, ViteManifestChunk>> | undefined {
  for (const candidate of [
    path.join(distDir, ".vite", "manifest.json"),
    path.join(distDir, "manifest.json")
  ]) {
    if (fs.existsSync(candidate)) {
      try {
        return JSON.parse(fs.readFileSync(candidate, "utf8")) as Record<string, ViteManifestChunk>
      } catch {
        // Ignore transient rebuilds
      }
    }
  }
  return undefined
}

function resolveAppKey(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env["APP_KEY"]?.trim()
  if (raw && raw.length > 0) return raw
  const derived = crypto
    .createHash("sha256")
    .update("effuse-webui-default-dev-key-v1", "utf8")
    .digest("base64")
  return `base64:${derived}`
}

function resolveSqliteUrl(env: Readonly<Record<string, string | undefined>>): string {
  const explicit = env["EFFUSE_WEBUI_DB_PATH"]?.trim()
  if (explicit) {
    if (explicit === ":memory:") return "sqlite://:memory:"
    return explicit.startsWith("sqlite://") ? explicit : `sqlite://${explicit}`
  }
  const dir = path.join(os.homedir(), ".openagents", "effuse-webui")
  fs.mkdirSync(dir, { recursive: true })
  return `sqlite://${path.join(dir, "workspace.sqlite")}`
}

export interface CreateEffuseWebuiAppOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly dbPath?: string | undefined
  readonly distDir?: string | undefined
}

export interface CreatedEffuseWebui {
  readonly app: DefinedEffuseApp
  readonly store: WorkspaceStoreApi
  readonly replay: StreamReplayRegistry
}

export const createEffuseWebuiApp = (
  options: CreateEffuseWebuiAppOptions = {}
): Effect.Effect<CreatedEffuseWebui> =>
  Effect.gen(function* () {
    const env = options.env ?? process.env
    const appKey = resolveAppKey(env)
    const signingSecret = crypto.createHash("sha256").update(appKey, "utf8").digest("hex")
    const distDir =
      options.distDir ??
      env["EFFUSE_WEBUI_DIST_DIR"]?.trim() ??
      (fs.existsSync(path.join(APP_ROOT, "dist"))
        ? path.join(APP_ROOT, "dist")
        : path.resolve(process.cwd(), "dist"))
    const publicDir = fs.existsSync(distDir) ? distDir : path.join(APP_ROOT, "public")
    const viteManifest = loadViteManifestIfBuilt(distDir)
    const dbUrl = options.dbPath
      ? options.dbPath === ":memory:"
        ? "sqlite://:memory:"
        : `sqlite://${options.dbPath}`
      : resolveSqliteUrl(env)

    const { api: db } = yield* makeDbService({ dialect: "sqlite", writeUrl: dbUrl })
    const replay = new StreamReplayRegistry()
    const channelRegistry = createChannelRegistry()
    const store = makeWorkspaceStore(db)
    yield* store.initSchemaAndSeed()

    const cloudConfigured = Boolean(env["OPENAGENTS_API_KEY"]?.trim())
    const defaultModelId = cloudConfigured ? "google/gemini-4-neon" : "local/workspace-sim"
    const creditBalanceFormatted = env["EFFUSE_CREDIT_BALANCE"] ?? "$10.00"

    const listMessagesWithReplay = (chatId: string): Effect.Effect<ReadonlyArray<ChatMessage>> =>
      Effect.gen(function* () {
        const persisted = yield* store.listMessages(chatId)
        const activeSnaps = replay.snapshotsForChat(chatId)
        if (activeSnaps.length === 0) return persisted
        const byMsgId = new Map(activeSnaps.map((s) => [s.messageId, s]))
        return persisted.map((m) => {
          const snap = byMsgId.get(m.id)
          if (!snap) return m
          return {
            ...m,
            content: snap.content,
            steps: [...snap.steps],
            status: snap.status
          }
        })
      })

    const listChatsWithActiveFlags = () =>
      store.listChats().pipe(
        Effect.map((chats) =>
          chats.map((c) => ({
            ...c,
            hasActiveRun: replay.hasActiveRunForChat(c.id)
          }))
        )
      )

    const resolveSessionFromRequest = (ctx: RequestContext) =>
      Effect.gen(function* () {
        const cookies = parseCookieHeader(ctx.request.headers.get("cookie") ?? undefined)
        const access = verifySignedToken<{ readonly sid?: string; readonly exp?: number }>(
          signingSecret,
          cookies[ACCESS_COOKIE_NAME]
        )
        const refresh = verifySignedToken<{ readonly sid?: string; readonly tok?: string }>(
          signingSecret,
          cookies[REFRESH_COOKIE_NAME]
        )
        const sid = access?.sid ?? refresh?.sid ?? null
        const row = sid ? yield* store.getAuthSession(sid) : null
        const secure = isRequestSecure(ctx.request.headers, ctx.request.url)
        return {
          row,
          refreshCookieToken: refresh?.tok ?? null,
          secure,
          info: store.toSessionInfo(row, secure)
        }
      })

    const buildPageProps = (
      ctx: RequestContext,
      view: WorkspaceView,
      requestedChatId: string | null
    ): Effect.Effect<EffuseWebuiPageProps> =>
      Effect.gen(function* () {
        const chats = yield* listChatsWithActiveFlags()
        const activeChatId = requestedChatId ?? chats[0]?.id ?? null
        const messages = activeChatId ? yield* listMessagesWithReplay(activeChatId) : []
        const knowledgeDocs = yield* store.listKnowledgeDocs()
        const memories = yield* store.listMemories()
        const artifacts = yield* store.listArtifacts()
        const automations = yield* store.listAutomations()
        const { info: session } = yield* resolveSessionFromRequest(ctx)

        return {
          view,
          activeChatId,
          chats: [...chats],
          messages: [...messages],
          knowledgeDocs: [...knowledgeDocs],
          memories: [...memories],
          artifacts: [...artifacts],
          automations: [...automations],
          session,
          models: [...WORKSPACE_MODELS],
          defaultModelId,
          permissionMode: "allow-all",
          cloudConfigured,
          creditBalanceFormatted,
          wsPath: "/_effuse/ws"
        } satisfies EffuseWebuiPageProps
      })

    const renderViewPage = (view: WorkspaceView) => (ctx: RequestContext) =>
      Effect.gen(function* () {
        const chatId = ctx.params["chat"] ?? null
        const props = yield* buildPageProps(ctx, view, chatId)
        return yield* ctx.page(EffuseWebuiPage, props)
      })

    const WorkspaceSummaryLiveQuery = LiveQuery.define({
      name: "workspace.summary",
      argsSchema: Schema.Struct({}),
      resultSchema: Schema.Struct({
        chats: Schema.Array(ChatSummarySchema),
        knowledgeCount: Schema.Number,
        artifactCount: Schema.Number,
        automationCount: Schema.Number
      }),
      topics: () => ["workspace"],
      run: () =>
        Effect.gen(function* () {
          const chats = yield* listChatsWithActiveFlags()
          const docs = yield* store.listKnowledgeDocs()
          const arts = yield* store.listArtifacts()
          const autos = yield* store.listAutomations()
          return {
            chats: [...chats],
            knowledgeCount: docs.length,
            artifactCount: arts.length,
            automationCount: autos.length
          }
        })
    })

    const app = EffuseApp.define({
      name: env["APP_NAME"] ?? "effuse-webui",
      env,
      config: {
        appUrl: env["APP_URL"] ?? "http://127.0.0.1:4188",
        appKey,
        assetVersion: env["EFFUSE_ASSET_VERSION"] ?? "effuse-webui-v1",
        publicDir,
        viteManifest,
        fontFamily: "Psionic Sans",
        fonts: ["Psionic Sans", "Psionic Mono"]
      },
      middleware: {
        global: ["telemetry", "trustProxies", "trustHosts", "securityHeaders", "trimStrings"],
        api: ["forceJsonErrors"],
        trustedProxies: ["*"],
        trustedHosts: [
          "localhost",
          "127.0.0.1",
          "[::1]",
          "*.openagents.com",
          "*.run.app",
          "*.a.run.app"
        ],
        unencryptedCookies: [ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME]
      },
      channels: (channels) => {
        channels.public("chat.{chatId}")
        channels.public("workspace")
      },
      realtime: {
        enabled: true,
        path: "/_effuse/ws",
        channelRegistry,
        liveQueries: [WorkspaceSummaryLiveQuery]
      },
      themes: {
        defaultTheme: "darklit",
        allowed: ["darklit", "psionic"]
      },
      routes: (router) => {
        router.health("/up")

        router.get("/", renderViewPage("thread"), { name: "webui.home" })
        router.get("/chats/{chat}", renderViewPage("thread"), { name: "webui.chat" })
        router.get("/knowledge", renderViewPage("knowledge"), { name: "webui.knowledge" })
        router.get("/artifacts", renderViewPage("artifacts"), { name: "webui.artifacts" })
        router.get("/automations", renderViewPage("automations"), { name: "webui.automations" })
        router.get("/session", renderViewPage("session"), { name: "webui.session" })

        router.get(
          "/api/chats",
          (ctx) =>
            Effect.gen(function* () {
              const chats = yield* listChatsWithActiveFlags()
              return yield* ctx.json({ chats })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/chats",
          (ctx) =>
            Effect.gen(function* () {
              const body = (ctx.body ?? {}) as { readonly title?: string; readonly modelId?: string }
              const chat = yield* store.createChat({
                title: body.title,
                modelId: body.modelId || defaultModelId
              })
              const chats = yield* listChatsWithActiveFlags()
              return yield* ctx.json({ chat, chats }, { status: 201 })
            }),
          { middleware: ["api"] }
        )

        router.get(
          "/api/chats/{chat}",
          (ctx) =>
            Effect.gen(function* () {
              const chatId = ctx.params["chat"]!
              const chat = yield* store.getChat(chatId)
              if (!chat) {
                return yield* ctx.json({ error: "Chat not found" }, { status: 404 })
              }
              const chats = yield* listChatsWithActiveFlags()
              const messages = yield* listMessagesWithReplay(chatId)
              return yield* ctx.json({ chat, chats, messages })
            }),
          { middleware: ["api"] }
        )

        router.delete(
          "/api/chats/{chat}",
          (ctx) =>
            Effect.gen(function* () {
              const deleted = yield* store.deleteChat(ctx.params["chat"]!)
              const chats = yield* listChatsWithActiveFlags()
              return yield* ctx.json({ deleted, chats })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/chats/{chat}/runs",
          (ctx) =>
            Effect.gen(function* () {
              const chatId = ctx.params["chat"]!
              const input = yield* validateInput(CreateChatRunInput, ctx.body)
              const existing = yield* store.getChat(chatId)
              if (!existing) {
                return yield* ctx.json({ error: "Chat not found" }, { status: 404 })
              }
              const dispatched = yield* dispatchDetachedChatRun({
                store,
                replay,
                hub: app.broadcastHub,
                chatId,
                prompt: input.prompt,
                modelId: input.modelId || existing.modelId || defaultModelId,
                parentId: input.parentId,
                env
              })
              const chats = yield* listChatsWithActiveFlags()
              const messages = yield* listMessagesWithReplay(chatId)
              return yield* ctx.json(
                {
                  runId: dispatched.runId,
                  chatId,
                  assistantMessageId: dispatched.assistantMessageId,
                  chats,
                  messages
                },
                { status: 202 }
              )
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/runs/{run}/cancellation",
          (ctx) =>
            Effect.gen(function* () {
              const cancelled = replay.cancelRun(ctx.params["run"]!)
              return yield* ctx.json({ cancelled })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/knowledge/exec",
          (ctx) =>
            Effect.gen(function* () {
              const body = (ctx.body ?? {}) as { readonly command?: string }
              const docs = yield* store.listKnowledgeDocs()
              const result = runKbExec(String(body.command ?? ""), docs)
              return yield* ctx.json(result)
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/knowledge",
          (ctx) =>
            Effect.gen(function* () {
              const input = yield* validateInput(CreateKnowledgeDocInput, ctx.body)
              const doc = yield* store.upsertKnowledgeDoc(input)
              const docs = yield* store.listKnowledgeDocs()
              const memories = yield* store.listMemories()
              return yield* ctx.json({ doc, docs, memories }, { status: 201 })
            }),
          { middleware: ["api", precognitive(CreateKnowledgeDocInput)] }
        )

        router.post(
          "/api/memories",
          (ctx) =>
            Effect.gen(function* () {
              const input = yield* validateInput(CreateMemoryInput, ctx.body)
              const memory = yield* store.createMemory(input)
              const docs = yield* store.listKnowledgeDocs()
              const memories = yield* store.listMemories()
              return yield* ctx.json({ memory, docs, memories }, { status: 201 })
            }),
          { middleware: ["api", precognitive(CreateMemoryInput)] }
        )

        router.post(
          "/api/memories/recall",
          (ctx) =>
            Effect.gen(function* () {
              const body = (ctx.body ?? {}) as { readonly query?: string; readonly focusPath?: string }
              const all = yield* store.listMemories()
              const recalled = recallHierarchicalMemories(all, {
                query: String(body.query ?? ""),
                focusPath: body.focusPath
              })
              return yield* ctx.json(recalled)
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/artifacts",
          (ctx) =>
            Effect.gen(function* () {
              const input = yield* validateInput(CreateArtifactInput, ctx.body)
              const artifact = yield* store.upsertArtifact(input)
              const artifacts = yield* store.listArtifacts()
              return yield* ctx.json({ artifact, artifacts }, { status: 201 })
            }),
          { middleware: ["api", precognitive(CreateArtifactInput)] }
        )

        router.post(
          "/api/artifacts/{artifact}/view-token",
          (ctx) =>
            Effect.gen(function* () {
              const art = yield* store.getArtifact(ctx.params["artifact"]!)
              if (!art) {
                return yield* ctx.json({ error: "Artifact not found" }, { status: 404 })
              }
              const minted = mintArtifactViewToken(signingSecret, {
                artifactId: art.id,
                version: art.version
              })
              return yield* ctx.json({
                token: minted.token,
                nonce: minted.nonce,
                expMs: minted.expMs,
                viewUrl: `/api/artifacts/view/${encodeURIComponent(minted.token)}`
              })
            }),
          { middleware: ["api"] }
        )

        router.get("/api/artifacts/view/{token}", (ctx) =>
          Effect.gen(function* () {
            const payload = verifyArtifactViewToken(signingSecret, ctx.params["token"]!)
            if (!payload) {
              return EffuseResponse.text("Artifact view token invalid or expired.", { status: 401 })
            }
            const art = yield* store.getArtifact(payload.artifactId)
            if (!art) {
              return EffuseResponse.text("Artifact not found.", { status: 404 })
            }
            const doc = renderSandboxedArtifactDocument({
              html: art.html,
              initialStateJson: art.stateJson,
              nonce: payload.nonce
            })
            return EffuseResponse.html(doc, {
              status: 200,
              headers: {
                "Content-Security-Policy": buildClosedArtifactCsp(),
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "no-store"
              }
            })
          })
        )

        router.post(
          "/api/artifacts/{artifact}/state",
          (ctx) =>
            Effect.gen(function* () {
              const patch = (ctx.body ?? {}) as Record<string, unknown>
              const updated = yield* store.updateArtifactState(ctx.params["artifact"]!, patch)
              if (!updated) {
                return yield* ctx.json({ error: "Artifact not found" }, { status: 404 })
              }
              const artifacts = yield* store.listArtifacts()
              return yield* ctx.json({ artifact: updated, artifacts })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/automations",
          (ctx) =>
            Effect.gen(function* () {
              const input = yield* validateInput(CreateAutomationInput, ctx.body)
              const created = yield* store.createAutomation(input)
              const automations = yield* store.listAutomations()
              return yield* ctx.json({ automation: created, automations }, { status: 201 })
            }),
          { middleware: ["api", precognitive(CreateAutomationInput)] }
        )

        router.post(
          "/api/automations/{automation}/runs",
          (ctx) =>
            Effect.gen(function* () {
              const auto = yield* store.getAutomation(ctx.params["automation"]!)
              if (!auto) {
                return yield* ctx.json({ error: "Automation not found" }, { status: 404 })
              }
              const docs = yield* store.listKnowledgeDocs()
              const memories = yield* store.listMemories()
              let currentState: Record<string, unknown> = {}
              try {
                currentState = JSON.parse(auto.stateJson) as Record<string, unknown>
              } catch {
                currentState = {}
              }

              const result = runSandboxedAutomation({
                script: auto.script,
                state: currentState,
                toolInvoker: (name, args) => {
                  if (name === "kb_exec") {
                    return runKbExec(String(args["command"] ?? "ls /"), docs)
                  }
                  if (name === "recall_memory") {
                    return recallHierarchicalMemories(memories, {
                      query: String(args["query"] ?? ""),
                      focusPath: typeof args["focusPath"] === "string" ? args["focusPath"] : undefined
                    })
                  }
                  throw new Error(`Unsupported automation tool "${name}"`)
                }
              })

              const tokensUsed =
                result.status === "escalated" && result.prompt
                  ? Math.max(32, Math.ceil(result.prompt.length / 3) + 48)
                  : 0

              const updated = yield* store.recordAutomationRun({
                id: auto.id,
                status: result.status,
                stateJson: JSON.stringify(result.nextState),
                tokens: tokensUsed,
                prompt: result.prompt,
                output: result.output
              })
              const automations = yield* store.listAutomations()
              return yield* ctx.json({ automation: updated, result, automations })
            }),
          { middleware: ["api"] }
        )

        router.get(
          "/api/auth/session",
          (ctx) =>
            Effect.gen(function* () {
              const { info } = yield* resolveSessionFromRequest(ctx)
              return yield* ctx.json({ session: info })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/login",
          (ctx) =>
            Effect.gen(function* () {
              const body = (ctx.body ?? {}) as { readonly userLabel?: string }
              const { session, refreshToken } = yield* store.createAuthSession(
                body.userLabel?.trim() || "workspace-owner"
              )
              const secure = isRequestSecure(ctx.request.headers, ctx.request.url)
              const accessJwt = mintSignedToken(signingSecret, {
                sid: session.id,
                exp: Date.now() + ACCESS_TOKEN_TTL_SEC * 1_000
              })
              const refreshJwt = mintSignedToken(signingSecret, {
                sid: session.id,
                tok: refreshToken
              })
              return EffuseResponse.json(
                { session: store.toSessionInfo(session, secure) },
                {
                  status: 200,
                  headers: {
                    [SESSION_BINDING_HEADER]: "required"
                  }
                }
              )
                .withCookie(ACCESS_COOKIE_NAME, accessJwt, {
                  path: "/",
                  maxAgeSec: ACCESS_TOKEN_TTL_SEC,
                  httpOnly: true,
                  sameSite: "lax",
                  secure,
                  encrypted: false
                })
                .withCookie(REFRESH_COOKIE_NAME, refreshJwt, {
                  path: "/api/auth",
                  maxAgeSec: REFRESH_TOKEN_TTL_SEC,
                  httpOnly: true,
                  sameSite: "lax",
                  secure,
                  encrypted: false
                })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/challenge",
          (ctx) =>
            Effect.gen(function* () {
              const { row, info } = yield* resolveSessionFromRequest(ctx)
              if (!row || row.status === "revoked") {
                return yield* ctx.json(
                  { message: "Active session required.", session: info },
                  { status: 401 }
                )
              }
              const { challenge, payload } = mintSessionChallenge(signingSecret, {
                sessionId: row.id,
                refreshTokenHash: row.refreshTokenHash
              })
              return yield* ctx.json({ challenge, expMs: payload.expMs, session: info })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/bind",
          (ctx) =>
            Effect.gen(function* () {
              const { row, secure, info } = yield* resolveSessionFromRequest(ctx)
              if (!row || row.status === "revoked") {
                return yield* ctx.json(
                  { message: "Active session required.", session: info },
                  { status: 401 }
                )
              }
              const body = (ctx.body ?? {}) as {
                readonly publicKeySpki?: string
                readonly challenge?: string
                readonly signature?: string
              }
              if (!body.publicKeySpki || !body.challenge || !body.signature) {
                return yield* ctx.json(
                  { message: "Missing publicKeySpki, challenge, or signature.", session: info },
                  { status: 400 }
                )
              }
              const validChal = verifySessionChallenge(signingSecret, body.challenge, {
                sessionId: row.id,
                refreshTokenHash: row.refreshTokenHash
              })
              if (!validChal) {
                return yield* ctx.json(
                  { message: "Challenge invalid or expired.", session: info },
                  { status: 400 }
                )
              }
              const validSig = verifyEcdsaP256Signature({
                spkiBase64Url: body.publicKeySpki,
                message: body.challenge,
                signatureBase64Url: body.signature
              })
              if (!validSig) {
                return yield* ctx.json(
                  { message: "ECDSA P-256 signature verification failed.", session: info },
                  { status: 403 }
                )
              }
              const bound = yield* store.bindAuthSessionKey(row.id, body.publicKeySpki)
              return yield* ctx.json({ session: store.toSessionInfo(bound, secure) })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/refresh",
          (ctx) =>
            Effect.gen(function* () {
              const { row, refreshCookieToken, secure, info } = yield* resolveSessionFromRequest(ctx)
              const body = (ctx.body ?? {}) as {
                readonly challenge?: string
                readonly signature?: string
                readonly presentedRefreshToken?: string
              }
              const presentedToken = body.presentedRefreshToken ?? refreshCookieToken
              if (!row || !presentedToken) {
                return yield* ctx.json(
                  { message: "No active refresh session.", session: info },
                  { status: 401 }
                )
              }
              if (row.status === "revoked") {
                return yield* ctx.json({ message: "Session revoked.", session: info }, { status: 401 })
              }

              if (row.devicePubKeySpki !== null) {
                if (!body.challenge || !body.signature) {
                  const { challenge, payload } = mintSessionChallenge(signingSecret, {
                    sessionId: row.id,
                    refreshTokenHash: row.refreshTokenHash
                  })
                  return yield* ctx.json(
                    {
                      code: "session_binding_challenge",
                      challenge,
                      expMs: payload.expMs,
                      session: info
                    },
                    {
                      status: 428,
                      headers: { [SESSION_BINDING_HEADER]: "challenge" }
                    }
                  )
                }
                const validChal = verifySessionChallenge(signingSecret, body.challenge, {
                  sessionId: row.id,
                  refreshTokenHash: row.refreshTokenHash
                })
                if (!validChal) {
                  return yield* ctx.json(
                    { message: "Challenge expired or mismatched.", session: info },
                    { status: 403 }
                  )
                }
                const validSig = verifyEcdsaP256Signature({
                  spkiBase64Url: row.devicePubKeySpki,
                  message: body.challenge,
                  signatureBase64Url: body.signature
                })
                if (!validSig) {
                  return yield* ctx.json(
                    { message: "Invalid device key signature.", session: info },
                    { status: 403 }
                  )
                }
              }

              const rotated = yield* store.rotateRefreshTokenAtomic(row.id, presentedToken)
              if (rotated.outcome === "replay_revoked") {
                return yield* ctx.json(
                  {
                    code: "refresh_replay_revoked",
                    message: "Replay detected — session revoked.",
                    session: store.toSessionInfo(rotated.session, secure)
                  },
                  { status: 401 }
                )
              }
              if (rotated.outcome !== "rotated" && rotated.outcome !== "retry_window") {
                return yield* ctx.json(
                  {
                    message: "Refresh failed.",
                    session: store.toSessionInfo(rotated.session, secure)
                  },
                  { status: 401 }
                )
              }

              const accessJwt = mintSignedToken(signingSecret, {
                sid: row.id,
                exp: Date.now() + ACCESS_TOKEN_TTL_SEC * 1_000
              })
              let resp = EffuseResponse.json({
                outcome: rotated.outcome,
                session: store.toSessionInfo(rotated.session, secure)
              }).withCookie(ACCESS_COOKIE_NAME, accessJwt, {
                path: "/",
                maxAgeSec: ACCESS_TOKEN_TTL_SEC,
                httpOnly: true,
                sameSite: "lax",
                secure,
                encrypted: false
              })
              if (rotated.newRefreshToken) {
                resp = resp.withCookie(
                  REFRESH_COOKIE_NAME,
                  mintSignedToken(signingSecret, {
                    sid: row.id,
                    tok: rotated.newRefreshToken
                  }),
                  {
                    path: "/api/auth",
                    maxAgeSec: REFRESH_TOKEN_TTL_SEC,
                    httpOnly: true,
                    sameSite: "lax",
                    secure,
                    encrypted: false
                  }
                )
              }
              return resp
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/simulate-replay",
          (ctx) =>
            Effect.gen(function* () {
              const { row, secure, info } = yield* resolveSessionFromRequest(ctx)
              if (!row) {
                return yield* ctx.json(
                  { message: "Log in first to test replay.", session: info },
                  { status: 401 }
                )
              }
              const res = yield* store.rotateRefreshTokenAtomic(
                row.id,
                "stale_stolen_refresh_token",
                Date.now() + 60_000
              )
              return yield* ctx.json({
                outcome: res.outcome,
                message: "Stale token replayed — session revoked",
                session: store.toSessionInfo(res.session, secure)
              })
            }),
          { middleware: ["api"] }
        )

        router.post(
          "/api/auth/logout",
          (ctx) =>
            Effect.gen(function* () {
              const { row, secure } = yield* resolveSessionFromRequest(ctx)
              if (row) {
                yield* store.revokeAuthSession(row.id)
              }
              return EffuseResponse.json({
                session: store.toSessionInfo(null, secure)
              })
                .withCookie(ACCESS_COOKIE_NAME, "", {
                  path: "/",
                  maxAgeSec: 0,
                  httpOnly: true,
                  sameSite: "lax",
                  secure,
                  encrypted: false
                })
                .withCookie(REFRESH_COOKIE_NAME, "", {
                  path: "/api/auth",
                  maxAgeSec: 0,
                  httpOnly: true,
                  sameSite: "lax",
                  secure,
                  encrypted: false
                })
            }),
          { middleware: ["api"] }
        )
      }
    })

    // Bind store's invalidator to EffuseApp's live hub so WebSocket LiveQuery clients receive real commits
    Object.assign(store, makeWorkspaceStore(db, app.liveQueryInvalidator))

    return { app, store, replay }
  })
