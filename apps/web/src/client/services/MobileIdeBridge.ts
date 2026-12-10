/**
 * OpenAgents iOS & Android Mobile Cloud IDE Workbench Bridge (`window.__oaIdeBridge`).
 *
 * Thin native `MobileBridge` (`http.request`, haptics, Share Sheet, logout)
 * transport adapter over `CloudIdeBridge.ts`.
 */
import type { AppMessage } from "../OpenAgentsApp.ts"
import {
  CLOUD_IDE_NEON_MODELS,
  createCloudIdeBridge,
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
  readonly setTranscriptMessages: (messages: ReadonlyArray<AppMessage>) => void
  readonly appendTranscriptMessage: (message: AppMessage) => void
  readonly dispose: () => void
}

export interface MobileIdeBridgeDeps {
  readonly invokeRpc?: typeof invokeMobileRpc
  readonly subscribeEvents?: typeof subscribeMobileEvents
  readonly postAppNative?: (msg: Record<string, unknown>) => void
  readonly getMeta?: typeof getInitialMobileMeta
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null
  readonly copyClipboard?: (text: string) => Promise<boolean>
}

export const MOBILE_NEON_MODELS = CLOUD_IDE_NEON_MODELS

export const createMobileIdeBridge = (deps: MobileIdeBridgeDeps = {}): MobileIdeBridgeHandle => {
  const rpc = deps.invokeRpc ?? invokeMobileRpc
  const subscribe = deps.subscribeEvents ?? subscribeMobileEvents
  const postAppNative = deps.postAppNative ?? (() => {})
  const getMeta = deps.getMeta ?? getInitialMobileMeta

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
    postAppNative,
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
      postAppNative({ method: "checkForUpdate" })
    },
    onLogout: async () => {
      postAppNative({ method: "authLogout", id: `logout_${Date.now()}` })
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

    if (ev.topic === "ide.event") {
      core.pushExternalIdeEvent(payload)
    }
  })

  const invokeIde = async <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> => {
    if (core.platform === "ios") {
      if (method === "voiceGetConfig") {
        const res = await rpc<Record<string, unknown>>("voice.getState", {
          mode: "psionic_sarah",
          probe: true
        })
        return res as T
      }
      if (method === "voiceMintSessionToken") {
        const res = await rpc<Record<string, unknown>>(
          "voice.startDuplex",
          {
            mode: "psionic_sarah",
            preserveConversation: params?.["preserveConversation"] === true,
            ...(typeof params?.["voicePreset"] === "string"
              ? { voicePreset: params["voicePreset"] }
              : {})
          },
          20_000
        )
        return res as T
      }
      if (method === "voiceSendTextTurn") {
        const res = await rpc<Record<string, unknown>>(
          "voice.speakText",
          {
            mode: "psionic_sarah",
            text: typeof params?.["text"] === "string" ? params["text"] : "",
            ...(typeof params?.["voicePreset"] === "string"
              ? { voicePreset: params["voicePreset"] }
              : {})
          },
          65_000
        )
        return res as T
      }
      if (method === "voiceInterruptTurn") {
        const res = await rpc<Record<string, unknown>>("voice.stopSpeaking", {
          mode: "psionic_sarah"
        })
        return res as T
      }
      if (method === "voiceStopSession") {
        const res = await rpc<Record<string, unknown>>("voice.stopDuplex", {
          mode: "psionic_sarah"
        })
        return res as T
      }
      if (method === "voiceSetMuted") {
        const res = await rpc<Record<string, unknown>>("voice.saveSettings", {
          mode: "psionic_sarah",
          muted: Boolean(params?.["muted"])
        })
        return res as T
      }
      if (method === "voiceResetSession") {
        const res = await rpc<Record<string, unknown>>("voice.saveSettings", {
          mode: "psionic_sarah",
          reset: true
        })
        return res as T
      }
      if (method === "voiceSetPreset") {
        const res = await rpc<Record<string, unknown>>("voice.saveSettings", {
          mode: "psionic_sarah",
          ...(typeof params?.["voicePreset"] === "string"
            ? { voicePreset: params["voicePreset"] }
            : {}),
          ...(typeof params?.["hostUrl"] === "string" ? { hostUrl: params["hostUrl"] } : {})
        })
        return res as T
      }
    }
    return core.invokeIde<T>(method, params)
  }

  return {
    get platform(): "ios" | "android" {
      return core.platform
    },
    invokeIde,
    onIdeEvent: core.onIdeEvent,
    setActiveConversation: core.setActiveConversation,
    setTranscriptMessages: core.setTranscriptMessages,
    appendTranscriptMessage: core.appendTranscriptMessage,
    dispose: () => {
      unsubMobileEvents()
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
