import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import {
  ApplyBareUpdate,
  BareApp,
  type BareMessage,
  BareMsg,
  CheckBareUpdate,
  enableBareLiveConvexSync,
  ensureNativeDispatchers,
  HydrateBareConvex,
  installThreadScrollTracking,
  InterruptBareTurn,
  invokeNativeRpc,
  LoadBareConversation,
  PickBareCwd,
  postNativeMessage,
  ProcessBareImages,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  scrollThreadToBottom,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./BareApp.ts"
import {
  BareConvexSyncClient,
  type BareConvexSyncToken,
  DEFAULT_CONVEX_URL
} from "./services/BareConvexSync.ts"
import { dispatchDesktopIdeShortcut } from "./components/DesktopIdeWorkbench.ts"
import { getInitialMobileMeta, subscribeMobileEvents } from "./services/MobileBridge.ts"
import { installMobileIdeBridge } from "./services/MobileIdeBridge.ts"

const applyMobileDocumentAttrs = (): void => {
  if (typeof document === "undefined" || !document.documentElement) return
  const os = getInitialMobileMeta()?.os === "android" ? "android" : "ios"
  document.documentElement.setAttribute("data-desktop-os", os)
  document.documentElement.setAttribute("data-mobile-os", os)
  document.documentElement.setAttribute("data-theme", "dark")
}

const installEnterSubmitGuard = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
      const target = event.target
      if (target instanceof HTMLTextAreaElement && target.dataset.testid === "bare-input") {
        event.preventDefault()
      }
    },
    { capture: true }
  )
}

const installMobileViewportSync = (): void => {
  if (typeof window === "undefined" || typeof document === "undefined") return
  let lastHeight = window.visualViewport?.height ?? window.innerHeight

  const sync = () => {
    const vv = window.visualViewport
    const root = document.documentElement
    const innerH = window.innerHeight
    const visibleH = vv ? vv.height : innerH

    // Keep the outer document anchored at y=0 so WKWebView never shifts the header behind the status bar.
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0)
    }

    // If UIKit did not already shrink the WKWebView frame for the software keyboard, track visualViewport height.
    if (vv && visibleH > 0 && visibleH < innerH - 1) {
      root.style.setProperty("--oa-mobile-vh", `${Math.round(visibleH)}px`)
    } else {
      root.style.removeProperty("--oa-mobile-vh")
    }

    if (visibleH < lastHeight - 24) {
      scrollThreadToBottom(false)
    }
    lastHeight = visibleH
  }

  sync()
  window.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("scroll", sync, { passive: true })
}

const installMobileKeyboardDismiss = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener("click", (event) => {
    const active = document.activeElement
    const isBareComposer =
      active instanceof HTMLTextAreaElement && active.dataset.testid === "bare-input"
    const isLoginInput =
      active instanceof HTMLInputElement &&
      (active.dataset.testid === "login-email-input" ||
        active.dataset.testid === "login-code-input")
    if (!isBareComposer && !isLoginInput) {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest(".oa-bare-composer-wrap")) return
    if (target.closest("button, a, input, textarea, summary")) return
    const sel = typeof window !== "undefined" ? window.getSelection() : null
    if (sel && sel.toString().length > 0) return
    if (
      target.closest(".oa-bare-thread") ||
      target.classList.contains("oa-bare-shell") ||
      target.closest(".lw-page")
    ) {
      active.blur()
    }
  })
}

let lastHydratedAccountId = ""
const mobileIdeBridge = installMobileIdeBridge({
  postBareNative: (msg) => postNativeMessage(msg)
})

subscribeMobileEvents((ev) => {
  if (ev.topic === "mobile.openSettings") {
    dispatchDesktopIdeShortcut("open-settings")
  } else if (ev.topic === "mobile.openUsage" || ev.topic === "mobile.openEnvironments") {
    dispatchDesktopIdeShortcut("panel-context")
  }
})

const mobileConvexSync = new BareConvexSyncClient({
  getSyncToken: async (forceRefresh): Promise<BareConvexSyncToken | null> => {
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
  }
})

/**
 * Hydrate the user's latest saved conversation from Convex on sign-in and notify the native iOS
 * Cloud Session bridge so follow-up turns continue the exact same conversation without creating
 * a duplicate thread.
 */
const MobileHydrateBareConvexLayer = HydrateBareConvex.toLayer(({ accountId }) =>
  Effect.promise<BareMsg>(async () => {
    if (accountId !== lastHydratedAccountId) {
      mobileConvexSync.clearToken()
      lastHydratedAccountId = accountId
    }
    const loaded = await mobileConvexSync.loadLatestConversation()
    if (!loaded) {
      return BareMsg.ConvexHydrated({
        result: { accountId, conversationId: "", conversations: [], messages: [] }
      })
    }
    if (loaded.conversationId.length > 0) {
      postNativeMessage({ method: "setConversation", conversationId: loaded.conversationId })
      mobileIdeBridge.setActiveConversation(loaded.conversationId)
    }
    const messages: ReadonlyArray<BareMessage> = loaded.messages.map((m) => ({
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
    return BareMsg.ConvexHydrated({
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

const MobileLoadBareConversationLayer = LoadBareConversation.toLayer(
  ({ accountId, conversationId, gen }) =>
    Effect.promise<BareMsg>(async () => {
      if (accountId !== lastHydratedAccountId) {
        mobileConvexSync.clearToken()
        lastHydratedAccountId = accountId
      }
      const loaded = await mobileConvexSync.loadConversationSnapshot(conversationId)
      if (loaded === null) {
        return BareMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: false, lastEventSeq: 0, messages: [] }
        })
      }
      const messages: ReadonlyArray<BareMessage> = loaded.messages.map((m) => ({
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
      return BareMsg.ConversationLoaded({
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

const MobileSetBareConversationLayer = SetBareConversation.toLayer(({ conversationId }) =>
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
const MobileTrackUserMessageLayer = SaveBareUserMessage.toLayer((args) =>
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

const MobileTrackAssistantTurnLayer = SaveBareAssistantTurn.toLayer((args) =>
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

const BareMobileServices = Layer.mergeAll(
  StartBareMagicAuth.layer,
  VerifyBareMagicAuth.layer,
  StartBareOAuth.layer,
  MobileHydrateBareConvexLayer,
  MobileLoadBareConversationLayer,
  MobileSetBareConversationLayer,
  MobileTrackUserMessageLayer,
  MobileTrackAssistantTurnLayer,
  SubmitBarePrompt.layer,
  InterruptBareTurn.layer,
  PickBareCwd.layer,
  ProcessBareImages.layer,
  SetBareCwd.layer,
  CheckBareUpdate.layer,
  ApplyBareUpdate.layer,
  ScheduleBareStreamFlush.layer,
  ScheduleBareFadeSettle.layer
)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    ensureNativeDispatchers()
    enableBareLiveConvexSync({ syncClient: mobileConvexSync, streamDeltas: false })
    applyMobileDocumentAttrs()
    installEnterSubmitGuard()
    installThreadScrollTracking()
    installMobileViewportSync()
    installMobileKeyboardDismiss()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
  })
).pipe(Layer.provide(BareMobileServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
