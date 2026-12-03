/**
 * OpenAgents iOS & Android Mobile Cloud IDE Workbench Bridge (`window.__oaIdeBridge`).
 *
 * Thin native `MobileBridge` (`http.request` + `http.sseOpen`, haptics, Share Sheet, logout)
 * transport adapter over `CloudIdeBridge.ts`.
 */
import type { BareMessage } from "../BareApp.ts"
import {
  CLOUD_IDE_NEON_MODELS,
  createCloudIdeBridge,
  createCloudIdeSseFrameParser,
  safeParseCloudJson,
  type CloudIdeTransport
} from "./CloudIdeBridge.ts"
import {
  getInitialMobileMeta,
  invokeMobileRpc,
  subscribeMobileEvents,
  type MobileBridgeEvent,
  type MobileHttpResponsePayload
} from "./MobileBridge.ts"

export interface MobileIdeBridgeHandle {
  readonly platform: "ios" | "android"
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent: (listener: (event: unknown) => void) => () => void
  readonly setActiveConversation: (conversationId: string) => void
  readonly setTranscriptMessages: (messages: ReadonlyArray<BareMessage>) => void
  readonly appendTranscriptMessage: (message: BareMessage) => void
  readonly dispose: () => void
}

export interface MobileIdeBridgeDeps {
  readonly invokeRpc?: typeof invokeMobileRpc
  readonly subscribeEvents?: typeof subscribeMobileEvents
  readonly postBareNative?: (msg: Record<string, unknown>) => void
  readonly getMeta?: typeof getInitialMobileMeta
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null
  readonly copyClipboard?: (text: string) => Promise<boolean>
}

export const MOBILE_NEON_MODELS = CLOUD_IDE_NEON_MODELS

export const createMobileIdeBridge = (deps: MobileIdeBridgeDeps = {}): MobileIdeBridgeHandle => {
  const rpc = deps.invokeRpc ?? invokeMobileRpc
  const subscribe = deps.subscribeEvents ?? subscribeMobileEvents
  const postBareNative = deps.postBareNative ?? (() => {})
  const getMeta = deps.getMeta ?? getInitialMobileMeta

  const activeStreams = new Map<string, { feed: (chunk: string) => void; onClose: () => void }>()
  let sseSeq = 0

  const transport: CloudIdeTransport = {
    requestJson: async (method, path, body) => {
      try {
        const headers: Record<string, string> = { accept: "application/json" }
        let encodedBody: string | undefined
        if (body !== undefined) {
          headers["content-type"] = "application/json"
          encodedBody = JSON.stringify(body)
        }
        const res = await rpc<MobileHttpResponsePayload>("http.request", {
          method,
          path,
          headers,
          ...(encodedBody !== undefined ? { body: encodedBody } : {})
        })
        if (!res) return null
        return { status: res.status, json: safeParseCloudJson(res.body) }
      } catch {
        return null
      }
    },
    openSse: async (path, handlers) => {
      sseSeq += 1
      const streamId = `mobile_term_${sseSeq}_${handlers.tabId}`
      activeStreams.set(streamId, {
        feed: createCloudIdeSseFrameParser(handlers.onEvent),
        onClose: handlers.onClose
      })
      try {
        const res = await rpc<Record<string, unknown>>("http.sseOpen", {
          streamId,
          path,
          headers: { accept: "text/event-stream" }
        })
        const status = Number(res?.["status"] ?? 200)
        if (status < 200 || status >= 300) {
          activeStreams.delete(streamId)
          return null
        }
        return {
          close: async () => {
            if (!activeStreams.delete(streamId)) return
            await rpc("http.sseClose", { streamId }).catch(() => undefined)
          }
        }
      } catch {
        activeStreams.delete(streamId)
        return null
      }
    }
  }

  const core = createCloudIdeBridge<"ios" | "android">({
    transport,
    prefsStorageKey: "oa.mobile.ide.prefs.v1",
    permsStorageKey: "oa.mobile.ide.savedPerms.v1",
    initialConversationId: getMeta()?.initialConversationId ?? "",
    syncPrefsOnBoot: true,
    storage: deps.storage,
    copyClipboard: deps.copyClipboard,
    postBareNative,
    unsupportedMethodLabel: "mobile",
    btwSystemPrompt:
      "You are OpenAgents Mobile Quick Side Question (/btw). Answer concisely and accurately without assuming edits were applied to the main session.",
    compactExcerptTurns: 12,
    compactExcerptChars: 800,
    onHaptic: (style) => {
      void rpc("mobile.haptic", { style }).catch(() => undefined)
    },
    shareText: async (title, text) => {
      await rpc("mobile.shareText", { title, text })
    },
    onCheckUpdate: () => {
      postBareNative({ method: "checkForUpdate" })
    },
    onLogout: async () => {
      postBareNative({ method: "authLogout", id: `logout_${Date.now()}` })
      await rpc("account.logout", {}).catch(() => undefined)
    },
    getHostInfo: () => {
      const meta = getMeta()
      const platform: "ios" | "android" = meta?.os === "android" ? "android" : "ios"
      const platformName = platform === "android" ? "Android" : "iOS"
      const apiOrigin = meta?.apiOrigin ?? "https://openagents.com"
      return {
        platform,
        appLabel: `OpenAgents ${platformName}`,
        sharePlatformLabel: platformName,
        version: meta?.appVersion ?? "1.0.0",
        buildNumber: meta?.buildNumber ?? "1",
        channel: platform === "android" ? "android" : "testflight",
        mcpConfigPath: `${apiOrigin}/mcp`,
        apiOrigin
      }
    }
  })

  const unsubMobileEvents = subscribe((ev: MobileBridgeEvent) => {
    const payload =
      typeof ev.payload === "object" && ev.payload !== null
        ? (ev.payload as Record<string, unknown>)
        : null
    if (!payload) return

    if (ev.topic === "http.sseChunk") {
      activeStreams.get(String(payload["streamId"] ?? ""))?.feed(String(payload["chunk"] ?? ""))
      return
    }
    if (ev.topic === "http.sseEnd" || ev.topic === "http.sseError") {
      const sid = String(payload["streamId"] ?? "")
      const entry = activeStreams.get(sid)
      if (entry) {
        activeStreams.delete(sid)
        entry.onClose()
      }
      return
    }
    if (ev.topic === "ide.event") {
      core.pushExternalIdeEvent(payload)
    }
  })

  return {
    get platform(): "ios" | "android" {
      return core.platform
    },
    invokeIde: core.invokeIde,
    onIdeEvent: core.onIdeEvent,
    setActiveConversation: core.setActiveConversation,
    setTranscriptMessages: core.setTranscriptMessages,
    appendTranscriptMessage: core.appendTranscriptMessage,
    dispose: () => {
      unsubMobileEvents()
      activeStreams.clear()
      core.dispose()
    }
  }
}

interface MobileIdeWindow extends Window {
  __oaIdeBridge?: MobileIdeBridgeHandle
}

export const installMobileIdeBridge = (deps: MobileIdeBridgeDeps = {}): MobileIdeBridgeHandle => {
  const handle = createMobileIdeBridge(deps)
  if (typeof window !== "undefined") {
    ;(window as unknown as MobileIdeWindow).__oaIdeBridge = handle
  }
  return handle
}
