// Unified Effect ChatTransport service interface & platform adapters (Web, Desktop, Mobile)
// powering the single 4-primitive ChatAppShell across all OpenAgents clients (#14577).
import { Context, Data, Effect, Layer, Schema } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { fetchIdeWorkspaceDiff } from "../services/IdeWorkspace.ts"
import { isDesktopHost } from "../services/DesktopBridge.ts"
import { isMobileHost } from "../services/MobileBridge.ts"
import {
  generateAndUploadRecoveryKit,
  getLastExportedRecoveryKey,
  hasAnyActiveE2eeSession,
  loadE2eeSecuritySnapshot,
  unlockThisDeviceWithRecoveryKit
} from "../services/E2eeSecurityClient.ts"
import { bareVoiceRuntime } from "../services/AppVoiceRuntime.ts"
import { voiceService } from "../services/VoiceService.ts"
import {
  defaultConvexSync,
  ensureNativeDispatchers,
  invokeNativeRpc,
  postNativeMessage
} from "../app/bridge.ts"
import type { AppConvexSyncClient } from "../services/AppConvexSync.ts"

export const ChatTransportPlatform = Schema.Literals(["web", "desktop", "mobile"])
export type ChatTransportPlatform = typeof ChatTransportPlatform.Type

export class ChatTransportError extends Data.TaggedError("ChatTransportError")<{
  readonly platform: ChatTransportPlatform
  readonly operation: string
  readonly message: string
  readonly cause?: unknown
}> {}

export const ChatConversationSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  updatedMs: Schema.Number,
  pinned: Schema.Boolean,
  running: Schema.Boolean
})
export type ChatConversationSummary = typeof ChatConversationSummary.Type

export const ChatProjectSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  archived: Schema.Boolean
})
export type ChatProjectSummary = typeof ChatProjectSummary.Type

export const ChatMessageRecord = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  streaming: Schema.Boolean,
  errorText: Schema.String,
  createdMs: Schema.Number
})
export type ChatMessageRecord = typeof ChatMessageRecord.Type

export const ChatSidebarSnapshot = Schema.Struct({
  conversations: Schema.Array(ChatConversationSummary),
  projects: Schema.Array(ChatProjectSummary),
  activeTeamId: Schema.NullOr(Schema.String)
})
export type ChatSidebarSnapshot = typeof ChatSidebarSnapshot.Type

export const ChatConversationSnapshot = Schema.Struct({
  conversationId: Schema.String,
  title: Schema.String,
  messages: Schema.Array(ChatMessageRecord),
  running: Schema.Boolean
})
export type ChatConversationSnapshot = typeof ChatConversationSnapshot.Type

export const ChatRightRailDiffFile = Schema.Struct({
  path: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.NullOr(Schema.String)
})
export type ChatRightRailDiffFile = typeof ChatRightRailDiffFile.Type

export const ChatRightRailConnector = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  provider: Schema.String,
  connected: Schema.Boolean
})
export type ChatRightRailConnector = typeof ChatRightRailConnector.Type

export const ChatRightRailInfo = Schema.Struct({
  executionTarget: Schema.Literals(["cloud", "desktop"]),
  environmentName: Schema.String,
  repoSlug: Schema.NullOr(Schema.String),
  branchName: Schema.NullOr(Schema.String),
  diffFiles: Schema.Array(ChatRightRailDiffFile),
  connectors: Schema.Array(ChatRightRailConnector)
})
export type ChatRightRailInfo = typeof ChatRightRailInfo.Type

export const ChatVoiceStatus = Schema.Literals([
  "idle",
  "connecting",
  "connected",
  "dictating",
  "error"
])
export type ChatVoiceStatus = typeof ChatVoiceStatus.Type

export const ChatRecoveryStatus = Schema.Struct({
  unlocked: Schema.Boolean,
  hasRecoveryKey: Schema.Boolean,
  accountId: Schema.NullOr(Schema.String),
  isDesktop: Schema.Boolean
})
export type ChatRecoveryStatus = typeof ChatRecoveryStatus.Type

export interface ChatSendMessageInput {
  readonly conversationId: string
  readonly prompt: string
  readonly model?: string | undefined
}

export interface ChatSendMessageResult {
  readonly accepted: boolean
  readonly conversationId: string
  readonly snapshot?: ChatConversationSnapshot | undefined
}

export interface ChatCreateConversationInput {
  readonly projectId?: string | null | undefined
}

export interface ChatRecoveryActionResult {
  readonly ok: boolean
  readonly recoveryKey?: string | null | undefined
  readonly error?: string | null | undefined
}

export interface ChatTransportService {
  readonly platform: ChatTransportPlatform
  readonly listSidebar: () => Effect.Effect<ChatSidebarSnapshot, ChatTransportError>
  readonly loadConversation: (
    conversationId: string
  ) => Effect.Effect<ChatConversationSnapshot, ChatTransportError>
  readonly createConversation: (
    input?: ChatCreateConversationInput
  ) => Effect.Effect<{ readonly conversationId: string }, ChatTransportError>
  readonly sendMessage: (
    input: ChatSendMessageInput
  ) => Effect.Effect<ChatSendMessageResult, ChatTransportError>
  readonly stopTurn: (conversationId: string) => Effect.Effect<void, ChatTransportError>
  readonly loadRightRailInfo: (
    conversationId: string
  ) => Effect.Effect<ChatRightRailInfo, ChatTransportError>
  readonly toggleVoice: (
    mode?: "live" | "dictation"
  ) => Effect.Effect<{ readonly status: ChatVoiceStatus }, ChatTransportError>
  readonly stopVoice: () => Effect.Effect<void, ChatTransportError>
  readonly getRecoveryStatus: (
    accountId?: string | null
  ) => Effect.Effect<ChatRecoveryStatus, ChatTransportError>
  readonly generateRecoveryKey: (
    accountId: string
  ) => Effect.Effect<ChatRecoveryActionResult, ChatTransportError>
  readonly unlockWithRecoveryKey: (input: {
    readonly accountId: string
    readonly recoveryKey: string
  }) => Effect.Effect<ChatRecoveryActionResult, ChatTransportError>
}

export class ChatTransport extends Context.Service<ChatTransport, ChatTransportService>()(
  "@openagentsinc/web/ChatTransport"
) {}

const failTransport = (
  platform: ChatTransportPlatform,
  operation: string,
  cause: unknown
): ChatTransportError =>
  new ChatTransportError({
    platform,
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const fetchJsonRecord = async (
  url: string,
  init?: RequestInit
): Promise<Record<string, unknown>> => {
  const res = await defaultApiHttpBoundary.fetch(url, init)
  if (!res.ok) {
    throw new Error(`${url} failed (${res.status})`)
  }
  const parsed: unknown = await res.json().catch(() => ({}))
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {}
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback

const nowEpochMs = (): number =>
  typeof performance !== "undefined" && Number.isFinite(performance.timeOrigin)
    ? Math.trunc(performance.timeOrigin + performance.now())
    : 0

const generateChatUuid = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `chat-${nowEpochMs().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const makeSharedRecoveryHandlers = (platform: ChatTransportPlatform) => ({
  getRecoveryStatus: (accountId?: string | null) =>
    Effect.tryPromise({
      try: async (): Promise<ChatRecoveryStatus> => {
        const cleanAccount = accountId?.trim() || null
        if (cleanAccount) {
          const snap = await loadE2eeSecuritySnapshot({
            accountId: cleanAccount,
            signedIn: true,
            isDesktop: platform === "desktop"
          }).catch(() => null)
          if (snap) {
            return {
              unlocked: snap.isUnlocked,
              hasRecoveryKey: snap.e2eeEnabled || getLastExportedRecoveryKey(cleanAccount) !== null,
              accountId: cleanAccount,
              isDesktop: platform === "desktop"
            }
          }
        }
        return {
          unlocked: hasAnyActiveE2eeSession(),
          hasRecoveryKey: getLastExportedRecoveryKey(cleanAccount) !== null,
          accountId: cleanAccount,
          isDesktop: platform === "desktop"
        }
      },
      catch: (cause) => failTransport(platform, "getRecoveryStatus", cause)
    }),

  generateRecoveryKey: (accountId: string) =>
    Effect.tryPromise({
      try: async (): Promise<ChatRecoveryActionResult> => {
        const res = await generateAndUploadRecoveryKit({
          accountId,
          signedIn: true,
          isDesktop: platform === "desktop"
        })
        return res.ok
          ? { ok: true, recoveryKey: res.recoveryKeyFormatted, error: null }
          : { ok: false, recoveryKey: null, error: res.message }
      },
      catch: (cause) => failTransport(platform, "generateRecoveryKey", cause)
    }),

  unlockWithRecoveryKey: (input: { readonly accountId: string; readonly recoveryKey: string }) =>
    Effect.tryPromise({
      try: async (): Promise<ChatRecoveryActionResult> => {
        const res = await unlockThisDeviceWithRecoveryKit({
          accountId: input.accountId,
          signedIn: true,
          isDesktop: platform === "desktop",
          recoveryKeyInput: input.recoveryKey
        })
        return res.ok ? { ok: true, error: null } : { ok: false, error: res.message }
      },
      catch: (cause) => failTransport(platform, "unlockWithRecoveryKey", cause)
    })
})

const parseSnapshotBody = (
  conversationId: string,
  body: Record<string, unknown>
): ChatConversationSnapshot | undefined => {
  if (!Array.isArray(body["messages"])) return undefined
  const rawMessages = body["messages"] as ReadonlyArray<unknown>
  const resolvedId = str(body["sessionId"] ?? body["conversationId"], conversationId).trim() || conversationId
  return {
    conversationId: resolvedId,
    title: str(body["title"], "New chat"),
    running: body["status"] === "running" || body["status"] === "waiting_approval",
    messages: rawMessages.map((entry, idx) => {
      const r = asRecord(entry)
      return {
        id: str(r["id"], `m-${idx}`),
        role: r["role"] === "user" ? "user" : "assistant",
        text: str(r["text"] ?? r["content"]),
        streaming: r["streaming"] === true,
        errorText: str(r["errorText"]),
        createdMs: num(r["createdMs"] ?? r["createdAtMs"], nowEpochMs())
      }
    })
  }
}

/**
 * WebChatTransport: HTTP/SSE + Convex transport for `entry.client.ts` / `App.ts`.
 */
export const makeWebChatTransport = (): ChatTransportService => ({
  platform: "web",

  listSidebar: () =>
    Effect.tryPromise({
      try: async (): Promise<ChatSidebarSnapshot> => {
        const [sessionsBody, projectsBody] = await Promise.all([
          fetchJsonRecord("/api/sessions").catch((): Record<string, unknown> => ({})),
          fetchJsonRecord("/api/projects").catch((): Record<string, unknown> => ({}))
        ])
        const rawSessions = Array.isArray(sessionsBody["sessions"])
          ? (sessionsBody["sessions"] as ReadonlyArray<unknown>)
          : []
        const rawProjects = Array.isArray(projectsBody["projects"])
          ? (projectsBody["projects"] as ReadonlyArray<unknown>)
          : []
        return {
          conversations: rawSessions
            .map((entry) => {
              const r = asRecord(entry)
              const id = str(r["id"] ?? r["sessionId"]).trim()
              if (!id) return null
              return {
                id,
                title: str(r["title"], "New chat"),
                projectId: typeof r["projectId"] === "string" && r["projectId"].trim() ? r["projectId"].trim() : null,
                updatedMs: num(r["updatedAtMs"] ?? r["updatedMs"], nowEpochMs()),
                pinned: r["pinned"] === true,
                running: r["status"] === "running" || r["running"] === true
              }
            })
            .filter((item): item is ChatConversationSummary => item !== null),
          projects: rawProjects
            .map((entry) => {
              const r = asRecord(entry)
              const id = str(r["id"]).trim()
              if (!id) return null
              return {
                id,
                name: str(r["name"], "Project"),
                teamId: typeof r["teamId"] === "string" && r["teamId"].trim() ? r["teamId"].trim() : null,
                archived: r["archived"] === true
              }
            })
            .filter((item): item is ChatProjectSummary => item !== null),
          activeTeamId: null
        }
      },
      catch: (cause) => failTransport("web", "listSidebar", cause)
    }),

  loadConversation: (conversationId) =>
    Effect.tryPromise({
      try: async (): Promise<ChatConversationSnapshot> => {
        const enc = encodeURIComponent(conversationId)
        const body = await fetchJsonRecord(`/api/sessions/${enc}/snapshot`).catch(() =>
          fetchJsonRecord(`/api/sessions/${enc}`)
        )
        return (
          parseSnapshotBody(conversationId, body) ?? {
            conversationId,
            title: str(body["title"], "New chat"),
            running: body["status"] === "running",
            messages: []
          }
        )
      },
      catch: (cause) => failTransport("web", "loadConversation", cause)
    }),

  createConversation: (input) =>
    Effect.tryPromise({
      try: async () => {
        const body = await fetchJsonRecord("/api/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(input?.projectId ? { projectId: input.projectId } : {})
          })
        })
        const id = str(body["id"] ?? body["sessionId"]).trim() || generateChatUuid()
        return { conversationId: id }
      },
      catch: (cause) => failTransport("web", "createConversation", cause)
    }),

  sendMessage: (input) =>
    Effect.tryPromise({
      try: async (): Promise<ChatSendMessageResult> => {
        const convId = input.conversationId.trim() || generateChatUuid()
        const body = await fetchJsonRecord(`/api/sessions/${encodeURIComponent(convId)}/turn`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            task: input.prompt,
            prompt: input.prompt,
            ...(input.model ? { model: input.model } : {})
          })
        })
        const resolvedId = str(body["sessionId"] ?? body["conversationId"], convId)
        const snapshot = parseSnapshotBody(resolvedId, body)
        return {
          accepted: body["ok"] !== false,
          conversationId: resolvedId,
          ...(snapshot !== undefined ? { snapshot } : {})
        }
      },
      catch: (cause) => failTransport("web", "sendMessage", cause)
    }),

  stopTurn: (conversationId) =>
    Effect.tryPromise({
      try: async () => {
        await defaultApiHttpBoundary.fetch(`/api/sessions/${encodeURIComponent(conversationId)}/stop`, {
          method: "POST"
        })
      },
      catch: (cause) => failTransport("web", "stopTurn", cause)
    }),

  loadRightRailInfo: (conversationId) =>
    Effect.tryPromise({
      try: async (): Promise<ChatRightRailInfo> => {
        const [diffBody, connectorsBody] = await Promise.all([
          conversationId.trim()
            ? fetchJsonRecord(`/api/sessions/${encodeURIComponent(conversationId)}/diff`).catch(
                (): Record<string, unknown> => ({})
              )
            : Promise.resolve<Record<string, unknown>>({}),
          fetchJsonRecord("/api/connectors").catch((): Record<string, unknown> => ({}))
        ])
        const rawFiles = Array.isArray(diffBody["files"])
          ? (diffBody["files"] as ReadonlyArray<unknown>)
          : []
        const rawConnectors = Array.isArray(connectorsBody["connectors"])
          ? (connectorsBody["connectors"] as ReadonlyArray<unknown>)
          : []
        return {
          executionTarget: "cloud",
          environmentName: str(diffBody["environmentName"], "Cloud Sandbox"),
          repoSlug: typeof diffBody["repoSlug"] === "string" ? diffBody["repoSlug"] : null,
          branchName: typeof diffBody["branch"] === "string" ? diffBody["branch"] : null,
          diffFiles: rawFiles.map((entry) => {
            const r = asRecord(entry)
            return {
              path: str(r["path"]),
              additions: num(r["additions"]),
              deletions: num(r["deletions"]),
              patch: typeof r["patch"] === "string" ? r["patch"] : null
            }
          }),
          connectors: rawConnectors.map((entry) => {
            const r = asRecord(entry)
            return {
              id: str(r["id"]),
              name: str(r["name"] ?? r["id"]),
              provider: str(r["provider"], "custom_mcp"),
              connected: r["connected"] !== false
            }
          })
        }
      },
      catch: (cause) => failTransport("web", "loadRightRailInfo", cause)
    }),

  toggleVoice: (mode = "live") =>
    Effect.tryPromise({
      try: async () => {
        const snapshot =
          mode === "dictation"
            ? await voiceService.toggleDictation()
            : await voiceService.toggleDuplex()
        if (snapshot.state === "error") {
          return { status: "error" as const }
        }
        if (snapshot.state === "dictating") {
          return { status: "dictating" as const }
        }
        if (
          snapshot.duplexActive ||
          snapshot.state === "listening" ||
          snapshot.state === "speaking" ||
          snapshot.state === "thinking"
        ) {
          return { status: "connected" as const }
        }
        return { status: "idle" as const }
      },
      catch: (cause) => failTransport("web", "toggleVoice", cause)
    }),

  stopVoice: () =>
    Effect.tryPromise({
      try: async () => {
        await voiceService.stopAll()
      },
      catch: (cause) => failTransport("web", "stopVoice", cause)
    }),

  ...makeSharedRecoveryHandlers("web")
})

const makeNativeBridgeChatTransport = (
  platform: "desktop" | "mobile",
  syncClient: AppConvexSyncClient = defaultConvexSync
): ChatTransportService => ({
  platform,

  listSidebar: () =>
    Effect.tryPromise({
      try: async (): Promise<ChatSidebarSnapshot> => {
        const loaded = await syncClient.loadLatestConversation().catch(() => null)
        return {
          conversations: (loaded?.conversations ?? []).map((conv) => ({
            id: conv.id,
            title: conv.title || "New chat",
            projectId: conv.projectId ?? null,
            updatedMs: conv.updatedMs,
            pinned: conv.pinned === true,
            running: false
          })),
          projects: [],
          activeTeamId: null
        }
      },
      catch: (cause) => failTransport(platform, "listSidebar", cause)
    }),

  loadConversation: (conversationId) =>
    Effect.tryPromise({
      try: async (): Promise<ChatConversationSnapshot> => {
        ensureNativeDispatchers()
        postNativeMessage({ method: "setConversation", conversationId })
        const loaded = await syncClient.loadConversationSnapshot(conversationId).catch(() => null)
        return {
          conversationId,
          title: loaded?.messages[0]?.text.slice(0, 48) || "New chat",
          running: loaded?.messages.some((m) => m.streaming === true) ?? false,
          messages: (loaded?.messages ?? []).map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            streaming: m.streaming === true,
            errorText: m.errorText,
            createdMs: m.createdMs
          }))
        }
      },
      catch: (cause) => failTransport(platform, "loadConversation", cause)
    }),

  createConversation: (input) =>
    Effect.try({
      try: () => {
        ensureNativeDispatchers()
        const conversationId = generateChatUuid()
        postNativeMessage({
          method: "setConversation",
          conversationId,
          ...(input?.projectId ? { projectId: input.projectId } : {})
        })
        return { conversationId }
      },
      catch: (cause) => failTransport(platform, "createConversation", cause)
    }),

  sendMessage: (input) =>
    Effect.tryPromise({
      try: async (): Promise<ChatSendMessageResult> => {
        const conversationId = input.conversationId.trim() || generateChatUuid()
        if (/^\/rsi(?:\s|$)/i.test(input.prompt.trim())) {
          const slashBody = await fetchJsonRecord(
            `/api/sessions/${encodeURIComponent(conversationId)}/turn`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                task: input.prompt,
                prompt: input.prompt,
                ...(input.model ? { model: input.model } : {})
              })
            }
          ).catch((): null => null)
          if (slashBody !== null) {
            const resolvedId = str(slashBody["sessionId"] ?? slashBody["conversationId"], conversationId)
            const snapshot = parseSnapshotBody(resolvedId, slashBody)
            return {
              accepted: slashBody["ok"] !== false,
              conversationId: resolvedId,
              ...(snapshot !== undefined ? { snapshot } : {})
            }
          }
        }
        ensureNativeDispatchers()
        const accepted = postNativeMessage({
          method: "submit",
          conversationId,
          text: input.prompt,
          ...(input.model ? { model: input.model } : {})
        })
        return { accepted, conversationId }
      },
      catch: (cause) => failTransport(platform, "sendMessage", cause)
    }),

  stopTurn: (conversationId) =>
    Effect.try({
      try: () => {
        ensureNativeDispatchers()
        postNativeMessage({ method: "interrupt", conversationId })
      },
      catch: (cause) => failTransport(platform, "stopTurn", cause)
    }),

  loadRightRailInfo: () =>
    Effect.tryPromise({
      try: async (): Promise<ChatRightRailInfo> => {
        const diff = await fetchIdeWorkspaceDiff().catch(() => ({
          isGitRepo: false,
          branch: "",
          files: []
        }))
        return {
          executionTarget: platform === "desktop" ? "desktop" : "cloud",
          environmentName: platform === "desktop" ? "This Mac" : "Cloud Sandbox",
          repoSlug: null,
          branchName: diff.isGitRepo && diff.branch.trim() ? diff.branch.trim() : null,
          diffFiles: diff.files.map((f) => ({
            path: f.path,
            additions: f.additions,
            deletions: f.deletions,
            patch: f.patch ?? null
          })),
          connectors: []
        }
      },
      catch: (cause) => failTransport(platform, "loadRightRailInfo", cause)
    }),

  toggleVoice: (mode = "live") =>
    Effect.tryPromise({
      try: async () => {
        if (mode === "dictation") {
          const snapshot = await voiceService.toggleDictation()
          if (snapshot.state === "error") return { status: "error" as const }
          if (snapshot.state === "dictating") return { status: "dictating" as const }
          return { status: "idle" as const }
        }
        const current = bareVoiceRuntime.getStatus()
        if (current === "connected" || current === "connecting") {
          await bareVoiceRuntime.disconnect()
          return { status: "idle" as const }
        }
        return { status: "connecting" as const }
      },
      catch: (cause) => failTransport(platform, "toggleVoice", cause)
    }),

  stopVoice: () =>
    Effect.tryPromise({
      try: async () => {
        await Promise.all([bareVoiceRuntime.disconnect(), voiceService.stopAll()])
      },
      catch: (cause) => failTransport(platform, "stopVoice", cause)
    }),

  ...makeSharedRecoveryHandlers(platform)
})

/**
 * DesktopChatTransport: Electron IPC + local Psionic/Agent Q + Convex sync adapter for `entry.app.ts`.
 */
export const makeDesktopChatTransport = (
  syncClient: AppConvexSyncClient = defaultConvexSync
): ChatTransportService => makeNativeBridgeChatTransport("desktop", syncClient)

/**
 * MobileChatTransport: iOS/Android WKWebView/WebView native bridge adapter for `entry.mobile.ts`.
 */
export const makeMobileChatTransport = (
  syncClient: AppConvexSyncClient = defaultConvexSync
): ChatTransportService => ({
  ...makeNativeBridgeChatTransport("mobile", syncClient),
  // Keep auth sync token bridge reference accessible via invokeNativeRpc for mobile sessions.
  listSidebar: () =>
    Effect.tryPromise({
      try: async (): Promise<ChatSidebarSnapshot> => {
        const loaded = await syncClient.loadLatestConversation().catch(() => null)
        if (!loaded && isMobileHost()) {
          await invokeNativeRpc("authSyncToken", { forceRefresh: false }, 5_000).catch(() => null)
        }
        return {
          conversations: (loaded?.conversations ?? []).map((conv) => ({
            id: conv.id,
            title: conv.title || "New chat",
            projectId: conv.projectId ?? null,
            updatedMs: conv.updatedMs,
            pinned: conv.pinned === true,
            running: false
          })),
          projects: [],
          activeTeamId: null
        }
      },
      catch: (cause) => failTransport("mobile", "listSidebar", cause)
    })
})

export const detectChatTransportPlatform = (): ChatTransportPlatform => {
  if (isMobileHost()) return "mobile"
  if (isDesktopHost()) return "desktop"
  return "web"
}

export const WebChatTransportLive: Layer.Layer<ChatTransport> = Layer.succeed(
  ChatTransport,
  makeWebChatTransport()
)

export const DesktopChatTransportLive: Layer.Layer<ChatTransport> = Layer.succeed(
  ChatTransport,
  makeDesktopChatTransport()
)

export const MobileChatTransportLive: Layer.Layer<ChatTransport> = Layer.succeed(
  ChatTransport,
  makeMobileChatTransport()
)

export const makeDesktopChatTransportLayer = (
  syncClient?: AppConvexSyncClient
): Layer.Layer<ChatTransport> => Layer.succeed(ChatTransport, makeDesktopChatTransport(syncClient))

export const makeMobileChatTransportLayer = (
  syncClient?: AppConvexSyncClient
): Layer.Layer<ChatTransport> => Layer.succeed(ChatTransport, makeMobileChatTransport(syncClient))

export const makePlatformChatTransportLayer = (
  platform: ChatTransportPlatform = detectChatTransportPlatform(),
  syncClient?: AppConvexSyncClient
): Layer.Layer<ChatTransport> => {
  switch (platform) {
    case "desktop":
      return makeDesktopChatTransportLayer(syncClient)
    case "mobile":
      return makeMobileChatTransportLayer(syncClient)
    case "web":
      return WebChatTransportLive
  }
}
