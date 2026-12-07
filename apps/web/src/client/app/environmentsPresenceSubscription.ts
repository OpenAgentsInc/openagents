import { Subscription } from "effect/ui"
import { Effect, Queue, Stream } from "effect"
import { parseOpenAgentsDeepLink } from "@openagentsinc/shared/mobile-notifications.ts"
import { isMobileHost, subscribeMobileEvents } from "../services/MobileBridge.ts"
import { AppMsg } from "./msg.ts"

/**
 * Refreshes Pro connected machine presence and Local Direct paired host reachability
 * on foreground resume (`visibilitychange` / `focus` / `online`), polls every 20s
 * while the Environments view is active (#14353), and routes mobile deep links
 * (`openagents://environments`, `openagents://machines/:hostId`, `openagents://pair`) (#14355).
 */
export const makeAppEnvironmentsPresenceSubscription = (
  key: string,
  pollWhileActive: boolean
) =>
  Subscription.make(
    "openagents/AppEnvironmentsPresence",
    [key, pollWhileActive] as const,
    ([, shouldPoll]) =>
      Stream.callback<AppMsg>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const emitIfVisible = () => {
              if (typeof document !== "undefined" && document.visibilityState !== "visible") {
                return
              }
              Queue.offerUnsafe(queue, AppMsg.EnvPresenceRefreshRequested())
            }
            const onVisibility = () => {
              if (typeof document !== "undefined" && document.visibilityState === "visible") {
                Queue.offerUnsafe(queue, AppMsg.EnvPresenceRefreshRequested())
              }
            }
            const onFocus = () => emitIfVisible()
            const onOnline = () => emitIfVisible()
            if (typeof document !== "undefined") {
              document.addEventListener("visibilitychange", onVisibility)
            }
            if (typeof window !== "undefined") {
              window.addEventListener("focus", onFocus)
              window.addEventListener("online", onOnline)
            }
            const unsubscribeMobile = isMobileHost()
              ? subscribeMobileEvents((ev) => {
                  const payload =
                    typeof ev.payload === "object" && ev.payload !== null
                      ? (ev.payload as Record<string, unknown>)
                      : null
                  if (ev.topic === "mobile.openEnvironments") {
                    Queue.offerUnsafe(queue, AppMsg.EnvOpenedEnvironments())
                    return
                  }
                  if (ev.topic === "mobile.openDeepLink") {
                    const url = typeof payload?.["url"] === "string" ? payload["url"].trim() : ""
                    if (!url) return
                    const parsed = parseOpenAgentsDeepLink(url)
                    if (parsed.kind === "environments") {
                      Queue.offerUnsafe(queue, AppMsg.EnvOpenedEnvironments())
                    } else if (parsed.kind === "machine") {
                      Queue.offerUnsafe(queue, AppMsg.EnvOpenedEnvironments())
                      Queue.offerUnsafe(queue, AppMsg.EnvOpenedManageHost({ hostId: parsed.hostId }))
                    } else if (parsed.kind === "pair") {
                      Queue.offerUnsafe(queue, AppMsg.EnvOpenedEnvironments())
                      Queue.offerUnsafe(
                        queue,
                        AppMsg.EnvOpenedPairSheet({
                          mode: parsed.localOrigin && !parsed.code ? "local" : "code",
                          ...(parsed.code ? { code: parsed.code } : {}),
                          ...(parsed.localOrigin ? { localOrigin: parsed.localOrigin } : {})
                        })
                      )
                    }
                  }
                })
              : undefined
            const timer = shouldPoll ? setInterval(emitIfVisible, 20_000) : null
            return () => {
              if (timer !== null) clearInterval(timer)
              unsubscribeMobile?.()
              if (typeof document !== "undefined") {
                document.removeEventListener("visibilitychange", onVisibility)
              }
              if (typeof window !== "undefined") {
                window.removeEventListener("focus", onFocus)
                window.removeEventListener("online", onOnline)
              }
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )
