import { BrowserHost } from "effect/ui/html"
import { Effect, Layer } from "effect"
import {
  installViewportScrollRestoration,
  installWindowRefocusGuard
} from "@openagentsinc/ui/dom"
import { applyColorTheme, DEFAULT_COLOR_THEME_ID, isUiColorThemeId, readStoredColorTheme } from "@openagentsinc/ui/tokens"
import { webLocalCrypto } from "./services/WebLocalCrypto.ts"

installWindowRefocusGuard()
// `#app` is the one scroll container in the mobile shell too; this does nothing while it never scrolls.
installViewportScrollRestoration()
void webLocalCrypto.consumeNativeBridgeKey().catch(() => false)
import {
  ApplyAppUpdate,
  OpenAgentsApp,
  type AppMessage,
  AppMsg,
  CheckAppUpdate,
  dispatchAppOpenEnvironments,
  dispatchAppOpenSettings,
  enableAppLiveConvexSync,
  ensureNativeDispatchers,
  HydrateAppConvex,
  installThreadScrollTracking,
  InterruptAppTurn,
  invokeNativeRpc,
  LoadAppConversation,
  PickAppCwd,
  postNativeMessage,
  ProcessAppImages,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  scrollThreadToBottom,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "./OpenAgentsApp.ts"
import { readStoredAppEnvironmentPrefs } from "./app/environmentsState.ts"
import {
  AppConvexSyncClient,
  type AppConvexSyncToken,
  DEFAULT_CONVEX_URL
} from "./services/AppConvexSync.ts"
import {
  getInitialMobileMeta,
  invokeMobileRpc,
  isMobileHost,
  subscribeMobileEvents,
  type MobileBridgeInitMeta
} from "./services/MobileBridge.ts"
import { installMobileIdeBridge } from "./services/MobileIdeBridge.ts"
import { installMobileViewportKeyboardSync } from "./services/MobileVirtualKeyboard.ts"
import { makeMobileChatTransportLayer } from "./shell/ChatTransport.ts"

interface MobileBootstrapWindow extends Window {
  __OA_MOBILE_INIT__?: MobileBridgeInitMeta
  __OA_MOBILE_BOOT_NORMALIZED__?: boolean
  __oaDesktopPostMessage?: (payload: unknown) => void
  __oaAndroidBridge?: {
    readonly postMessage?: (jsonStr: string) => void
    readonly postAppMessage?: (jsonStr: string) => void
  }
}

export const normalizeMobileBootstrapInit = (
  raw: Partial<MobileBridgeInitMeta> | null | undefined,
  hasAndroidBridge = false
): MobileBridgeInitMeta => {
  const os = raw?.os === "android" || (!raw?.os && hasAndroidBridge) ? "android" : "ios"
  const appVersion =
    typeof raw?.appVersion === "string" && raw.appVersion.trim().length > 0
      ? raw.appVersion.trim()
      : "1.0.0"
  const buildNumber =
    typeof raw?.buildNumber === "string" && raw.buildNumber.trim().length > 0
      ? raw.buildNumber.trim()
      : "1"
  const apiOrigin =
    typeof raw?.apiOrigin === "string" && raw.apiOrigin.trim().length > 0
      ? raw.apiOrigin.trim().replace(/\/+$/, "")
      : "https://openagents.com"
  const initialConversationId =
    typeof raw?.initialConversationId === "string" && raw.initialConversationId.trim().length > 0
      ? raw.initialConversationId.trim()
      : undefined
  return {
    os,
    appVersion,
    buildNumber,
    apiOrigin,
    ...(initialConversationId !== undefined ? { initialConversationId } : {})
  }
}

const applyMobileDocumentAttrs = (): void => {
  if (typeof document === "undefined" || !document.documentElement) return
  const os = getInitialMobileMeta()?.os === "android" ? "android" : "ios"
  document.documentElement.setAttribute("data-desktop-os", os)
  document.documentElement.setAttribute("data-mobile-os", os)
  const nativeInitial =
    typeof window !== "undefined"
      ? (window as unknown as { readonly __oaAppInitialColorTheme?: unknown }).__oaAppInitialColorTheme
      : undefined
  const resolvedTheme = isUiColorThemeId(nativeInitial)
    ? nativeInitial
    : (readStoredColorTheme() ?? DEFAULT_COLOR_THEME_ID)
  applyColorTheme(resolvedTheme, { persist: false })
}

const installSharedMobileBootstrap = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as MobileBootstrapWindow
  const normalized = normalizeMobileBootstrapInit(
    win.__OA_MOBILE_INIT__,
    Boolean(win.__oaAndroidBridge)
  )
  if (win.__OA_MOBILE_INIT__ || win.__oaAndroidBridge) {
    win.__OA_MOBILE_INIT__ = normalized
  }
  if (!win.__oaDesktopPostMessage && win.__oaAndroidBridge?.postAppMessage) {
    const androidBare = win.__oaAndroidBridge
    win.__oaDesktopPostMessage = (payload: unknown) => {
      try {
        androidBare.postAppMessage?.(JSON.stringify(payload))
      } catch {
        // ignore serialization errors
      }
    }
  }
  applyMobileDocumentAttrs()
  if (win.__OA_MOBILE_BOOT_NORMALIZED__ === true) return
  win.__OA_MOBILE_BOOT_NORMALIZED__ = true

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", applyMobileDocumentAttrs, { once: true })
  }

  const reportError = (rawMessage: unknown, fallback: string): void => {
    if (!isMobileHost()) return
    const message = String(rawMessage || fallback)
    void invokeMobileRpc("app.logError", { message }, 5_000).catch(() => {})
  }

  window.addEventListener("error", (ev) => {
    const stackOrMsg =
      ev.message || (ev.error instanceof Error ? ev.error.stack || ev.error.message : "")
    reportError(stackOrMsg, "Window error")
  })
  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason
    const detail =
      reason instanceof Error
        ? reason.stack || reason.message
        : `Unhandled rejection: ${String(reason ?? "Unknown rejection")}`
    reportError(detail, "Unhandled rejection")
  })
}

installSharedMobileBootstrap()

const installEnterSubmitGuard = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
      const target = event.target
      if (target instanceof HTMLTextAreaElement && target.dataset.testid === "app-input") {
        event.preventDefault()
      }
    },
    { capture: true }
  )
}

const installMobileViewportSync = (): void => {
  const isAndroid = getInitialMobileMeta()?.os === "android"
  installMobileViewportKeyboardSync({
    isAndroid,
    onKeyboardOpen: () => scrollThreadToBottom(false)
  })
}

const installMobileKeyboardDismiss = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener("click", (event) => {
    const active = document.activeElement
    const isAppComposer =
      active instanceof HTMLTextAreaElement && active.dataset.testid === "app-input"
    const isLoginInput =
      active instanceof HTMLInputElement &&
      (active.dataset.testid === "login-email-input" ||
        active.dataset.testid === "login-code-input")
    if (!isAppComposer && !isLoginInput) {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest(".oa-app-composer-wrap")) return
    if (target.closest("button, a, input, textarea, summary")) return
    const sel = typeof window !== "undefined" ? window.getSelection() : null
    if (sel && sel.toString().length > 0) return
    if (
      target.closest(".oa-app-thread") ||
      target.classList.contains("oa-app-shell") ||
      target.closest(".lw-page")
    ) {
      active.blur()
    }
  })
}

let lastHydratedAccountId = ""
const mobileIdeBridge = installMobileIdeBridge({
  postAppNative: (msg) => postNativeMessage(msg)
})

subscribeMobileEvents((ev) => {
  if (ev.topic === "mobile.openSettings" || ev.topic === "mobile.openUsage") {
    dispatchAppOpenSettings()
  } else if (ev.topic === "mobile.openEnvironments") {
    dispatchAppOpenEnvironments()
  }
})

const mobileConvexSync = new AppConvexSyncClient({
  getSyncToken: async (forceRefresh): Promise<AppConvexSyncToken | null> => {
    const res = await invokeNativeRpc<Record<string, unknown>>(
      "authSyncToken",
      { forceRefresh },
      20_000
    )
    if (!res || res["ok"] !== true) return null
    const token = typeof res["token"] === "string" ? res["token"] : ""
    const accountId = typeof res["accountId"] === "string" ? res["accountId"] : ""
    const expiresAtMs =
      typeof res["expiresAtMs"] === "number" && Number.isFinite(res["expiresAtMs"])
        ? res["expiresAtMs"]
        : 0
    const convexUrl =
      typeof res["convexUrl"] === "string" && res["convexUrl"].length > 0
        ? res["convexUrl"]
        : DEFAULT_CONVEX_URL
    if (token.length === 0 || accountId.length === 0 || expiresAtMs <= 0) return null
    return { token, expiresAtMs, accountId, convexUrl }
  },
  cloudApiGetJson: async (path): Promise<Record<string, unknown> | null> => {
    const rpcRes = await invokeNativeRpc<Record<string, unknown>>(
      "cloudApi",
      { httpMethod: "GET", path },
      25_000
    )
    if (!rpcRes || rpcRes["ok"] !== true) return null
    const data = rpcRes["data"]
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null
  }
})

/**
 * Hydrate the user's latest saved conversation from Convex on sign-in and notify the native iOS
 * Cloud Session bridge so follow-up turns continue the exact same conversation without creating
 * a duplicate thread.
 */
const MobileHydrateAppConvexLayer = HydrateAppConvex.toLayer(({ accountId }) =>
  Effect.promise<AppMsg>(async () => {
    if (accountId !== lastHydratedAccountId) {
      mobileConvexSync.clearToken()
      lastHydratedAccountId = accountId
    }
    const loaded = await mobileConvexSync.loadLatestConversation()
    if (!loaded) {
      return AppMsg.ConvexHydrated({
        result: { accountId, conversationId: "", conversations: [], messages: [] }
      })
    }
    if (loaded.conversationId.length > 0) {
      postNativeMessage({ method: "setConversation", conversationId: loaded.conversationId })
      mobileIdeBridge.setActiveConversation(loaded.conversationId)
    }
    const messages: ReadonlyArray<AppMessage> = loaded.messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      rawText: m.text,
      ...(m.attachments && m.attachments.length > 0 ? { attachments: [...m.attachments] } : {}),
      activity: [...m.activity],
      errorText: m.errorText,
      startedAtMs: m.createdMs,
      durationMs: null,
      streaming: m.streaming === true,
      fadeActive: false
    }))
    mobileIdeBridge.setTranscriptMessages(messages)
    return AppMsg.ConvexHydrated({
      result: {
        accountId,
        conversationId: loaded.conversationId,
        lastEventSeq: loaded.lastEventSeq,
        conversations: [...loaded.conversations],
        messages
      }
    })
  })
)

const MobileLoadAppConversationLayer = LoadAppConversation.toLayer(
  ({ accountId, conversationId, gen }) =>
    Effect.promise<AppMsg>(async () => {
      if (accountId !== lastHydratedAccountId) {
        mobileConvexSync.clearToken()
        lastHydratedAccountId = accountId
      }
      const loaded = await mobileConvexSync.loadConversationSnapshot(conversationId)
      if (loaded === null) {
        return AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: false, lastEventSeq: 0, messages: [] }
        })
      }
      const messages: ReadonlyArray<AppMessage> = loaded.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        rawText: m.text,
        ...(m.attachments && m.attachments.length > 0 ? { attachments: [...m.attachments] } : {}),
        activity: [...m.activity],
        errorText: m.errorText,
        startedAtMs: m.createdMs,
        durationMs: null,
        streaming: m.streaming === true,
        fadeActive: false
      }))
      mobileIdeBridge.setActiveConversation(conversationId)
      mobileIdeBridge.setTranscriptMessages(messages)
      return AppMsg.ConversationLoaded({
        result: {
          accountId,
          conversationId,
          gen,
          ok: true,
          lastEventSeq: loaded.lastEventSeq,
          messages
        }
      })
    })
)

const MobileSetAppConversationLayer = SetAppConversation.toLayer(({ conversationId }) =>
  Effect.sync(() => {
    ensureNativeDispatchers()
    postNativeMessage({ method: "setConversation", conversationId })
    mobileIdeBridge.setActiveConversation(conversationId)
    if (conversationId.trim().length === 0) {
      mobileIdeBridge.setTranscriptMessages([])
    }
  })
)

/**
 * On iOS, turns execute through `openagents.com` Cloud Session API (`/api/sessions/:id/turn`),
 * which persists every user message, reasoning burst, tool call, and assistant reply to Convex
 * server-side. Suppress duplicate client-side `sync:applySync` writes from the mobile WebView
 * while keeping the Mobile IDE workbench transcript & recent tools up to date.
 */
const MobileTrackUserMessageLayer = SaveAppUserMessage.toLayer((args) =>
  Effect.sync(() => {
    if (args.conversationId) {
      mobileIdeBridge.setActiveConversation(args.conversationId)
    }
    mobileIdeBridge.appendTranscriptMessage({
      id: `u-${args.turnId}`,
      role: "user",
      text: args.text,
      rawText: args.text,
      ...(args.attachments && args.attachments.length > 0 ? { attachments: [...args.attachments] } : {}),
      activity: [],
      errorText: "",
      startedAtMs: Date.now(),
      durationMs: null,
      streaming: false,
      fadeActive: false
    })
  })
)

const MobileTrackAssistantTurnLayer = SaveAppAssistantTurn.toLayer((args) =>
  Effect.sync(() => {
    if (args.conversationId) {
      mobileIdeBridge.setActiveConversation(args.conversationId)
    }
    mobileIdeBridge.appendTranscriptMessage({
      id: `a-${args.turnId}`,
      role: "assistant",
      text: args.text,
      rawText: args.text,
      activity: [...args.activity],
      errorText: args.errorText,
      startedAtMs: Date.now(),
      durationMs: null,
      streaming: false,
      fadeActive: false
    })
  })
)

const AppMobileServices = Layer.mergeAll(
  makeMobileChatTransportLayer(mobileConvexSync),
  StartAppMagicAuth.layer,
  VerifyAppMagicAuth.layer,
  StartAppOAuth.layer,
  MobileHydrateAppConvexLayer,
  MobileLoadAppConversationLayer,
  MobileSetAppConversationLayer,
  MobileTrackUserMessageLayer,
  MobileTrackAssistantTurnLayer,
  SubmitAppPrompt.layer,
  InterruptAppTurn.layer,
  PickAppCwd.layer,
  ProcessAppImages.layer,
  SetAppCwd.layer,
  CheckAppUpdate.layer,
  ApplyAppUpdate.layer,
  ScheduleAppStreamFlush.layer,
  ScheduleAppFadeSettle.layer
)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    ensureNativeDispatchers()
    enableAppLiveConvexSync({ syncClient: mobileConvexSync, streamDeltas: false })
    applyMobileDocumentAttrs()
    const envPrefs = readStoredAppEnvironmentPrefs()
    postNativeMessage({
      method: "setEnvironment",
      environmentId: envPrefs.activeEnvId,
      executionTarget: envPrefs.activeTargetKind,
      desktopHostId: envPrefs.activeDesktopHostId ?? ""
    })
    installEnterSubmitGuard()
    installThreadScrollTracking()
    installMobileViewportSync()
    installMobileKeyboardDismiss()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(OpenAgentsApp, {}, rootEl)
  })
).pipe(Layer.provide(AppMobileServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
