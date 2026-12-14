import { Subscription } from "effect/ui"
import { Effect, Queue, Stream } from "effect"
import { isDesktopHost, subscribeDesktopEvents } from "../services/DesktopBridge.ts"
import { isMobileHost, subscribeMobileEvents } from "../services/MobileBridge.ts"
import { AppMessage } from "./AppTypes.ts"

const emitAppMsg = (queue: Queue.Enqueue<AppMessage>, msg: AppMessage): void => {
  Queue.offerUnsafe(queue, msg)
}

export const hydrateBrowserQueriesSubscription = Subscription.make(
  "openagents/AppHydrateBrowserQueries",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const isMobileNow = () => window.innerWidth < 768
        const isUltrawideNow = () => window.innerWidth >= 1600
        const isWideNow = () => window.innerWidth >= 1440
        emitAppMsg(
          queue,
          AppMessage.HydratedBrowser({
            isMobile: isMobileNow(),
            isUltrawide: isUltrawideNow(),
            isWide: isWideNow()
          })
        )
        const onResize = () => {
          emitAppMsg(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: isUltrawideNow(),
              isWide: isWideNow()
            })
          )
        }
        window.addEventListener("resize", onResize)
        if (typeof window.matchMedia !== "function") {
          return () => {
            window.removeEventListener("resize", onResize)
          }
        }
        const mql = window.matchMedia("(max-width: 767px)")
        const onChange = (e: MediaQueryListEvent) => {
          emitAppMsg(
            queue,
            AppMessage.ChangedViewport({
              isMobile: e.matches,
              isUltrawide: isUltrawideNow()
            })
          )
        }
        mql.addEventListener("change", onChange)
        const ultrawideMql = window.matchMedia("(min-width: 1600px)")
        const onUltrawideChange = (e: MediaQueryListEvent) => {
          emitAppMsg(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: e.matches
            })
          )
        }
        ultrawideMql.addEventListener("change", onUltrawideChange)
        return () => {
          window.removeEventListener("resize", onResize)
          mql.removeEventListener("change", onChange)
          ultrawideMql.removeEventListener("change", onUltrawideChange)
        }
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

export const desktopBridgeEventsSubscription = Subscription.make(
  "openagents/DesktopBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isDesktopHost()) return undefined
        return subscribeDesktopEvents((ev) => {
          if (ev.topic === "window.fullscreenChanged" && typeof document !== "undefined") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            if (payload?.["fullscreen"] === true) {
              document.documentElement.setAttribute("data-desktop-fullscreen", "true")
            } else {
              document.documentElement.removeAttribute("data-desktop-fullscreen")
            }
            emitAppMsg(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (
            ev.topic === "psionic.updated" ||
            ev.topic === "runs.listChanged" ||
            ev.topic === "workspace.folderChanged" ||
            ev.topic === "sessions.updated" ||
            ev.topic === "introspect.updated"
          ) {
            emitAppMsg(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "account.changed") {
            emitAppMsg(queue, AppMessage.ChangedDesktopAccount())
            return
          }
          if (ev.topic === "usage.updated") {
            emitAppMsg(queue, AppMessage.RefreshedAuth())
            emitAppMsg(queue, AppMessage.RefreshedBalance())
            emitAppMsg(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "menu.action") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            const action = typeof payload?.["action"] === "string" ? payload["action"] : ""
            if (action.length > 0) {
              emitAppMsg(queue, AppMessage.ReceivedDesktopMenuAction({ action }))
            }
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

export const mobileBridgeEventsSubscription = Subscription.make(
  "openagents/MobileBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isMobileHost()) return undefined
        return subscribeMobileEvents((ev) => {
          const payload =
            typeof ev.payload === "object" && ev.payload !== null
              ? (ev.payload as Record<string, unknown>)
              : null
          if (ev.topic === "mobile.openConversation") {
            const id = typeof payload?.["id"] === "string" ? payload["id"].trim() : ""
            if (id.length > 0) {
              emitAppMsg(queue, AppMessage.SelectedConversation({ id }))
            }
            return
          }
          if (ev.topic === "mobile.newChat") {
            emitAppMsg(queue, AppMessage.StartedNewConversation({}))
            return
          }
          if (ev.topic === "mobile.prefillPrompt") {
            const text = typeof payload?.["text"] === "string" ? payload["text"] : ""
            if (text.length > 0) {
              emitAppMsg(queue, AppMessage.EditedPrompt({ text }))
            }
            return
          }
          if (ev.topic === "mobile.accountChanged") {
            emitAppMsg(queue, AppMessage.RefreshedAuth())
            emitAppMsg(queue, AppMessage.RefreshedBalance())
            return
          }
          if (ev.topic === "mobile.openEnvironments") {
            emitAppMsg(queue, AppMessage.OpenedEnvironments())
            return
          }
          if (ev.topic === "mobile.openUsage") {
            emitAppMsg(queue, AppMessage.OpenedSettings({ section: "usage" }))
            return
          }
          if (ev.topic === "mobile.openNotifications") {
            emitAppMsg(queue, AppMessage.OpenedSettings({ section: "notifications" }))
            return
          }
          if (ev.topic === "mobile.openDeepLink") {
            const url = typeof payload?.["url"] === "string" ? payload["url"].trim() : ""
            if (url.length > 0) {
              emitAppMsg(queue, AppMessage.OpenedDeepLink({ url }))
            }
            return
          }
          if (ev.topic === "mobile.openSettings") {
            emitAppMsg(queue, AppMessage.OpenedSettings({ section: "general" }))
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)
