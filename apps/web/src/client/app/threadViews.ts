import { Subscription } from "effect/ui"
import { Effect, Queue, Stream } from "effect"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { probeIdeThreadCapabilities } from "../services/IdeWorkspace.ts"
import { AppMsg } from "./msg.ts"
import {
  type AppMessage,
  type AppModel,
  type AppThreadViewCaps,
  type AppThreadViewName,
  isAppInteractiveAuth
} from "./schemas.ts"

/**
 * The views of one thread in the desktop and phone shell
 * (docs/design/DESIGN-SYSTEM.md §5.9): the same dock, panes and state shape as
 * the web shell (`slices/ThreadViewsSlice.ts`), read from this shell's
 * messages and the host's IDE bridge.
 */

/** A view beside the stream needs this much room. */
export const APP_THREAD_VIEW_SPLIT_MIN_WIDTH = 1440

export const isAppThreadViewSplitWidth = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.innerWidth === "number" &&
  window.innerWidth >= APP_THREAD_VIEW_SPLIT_MIN_WIDTH

/** Structure is drawn from the messages, so every host has it. The rest need the bridge. */
export const isAppThreadViewBacked = (caps: AppThreadViewCaps, view: AppThreadViewName): boolean => {
  switch (view) {
    case "thread":
    case "structure":
      return true
    case "changes":
      return caps.changes
    case "files":
      return caps.files
    case "terminal":
      return caps.terminal
    case "preview":
      return false
    case "doc":
      return true
  }
}

const dockOrder: ReadonlyArray<AppThreadViewName> = ["thread", "structure", "changes", "files", "terminal"]

/** The tiles of the dock on this host, in order. */
export const appThreadViews = (caps: AppThreadViewCaps): ReadonlyArray<AppThreadViewName> =>
  dockOrder.filter((view) => isAppThreadViewBacked(caps, view))

/** False on an empty or loading thread, off the chat screen and in focus mode: the stream only. */
export const isAppThreadViewDockAvailable = (model: AppModel): boolean =>
  model.activeView === "chat" &&
  !model.focusMode &&
  model.messages.length > 0 &&
  model.conversationId.length > 0

/** The view on screen. The stream is the only view when the dock is hidden. */
export const activeAppThreadView = (model: AppModel): AppThreadViewName =>
  model.activeView === "chat" && !model.focusMode && model.threadView === "doc"
    ? "doc"
    : isAppThreadViewDockAvailable(model) && isAppThreadViewBacked(model.threadViewCaps, model.threadView)
      ? model.threadView
      : "thread"

/** This shell's messages in the shape the Structure view reads. */
export const toStructureMessages = (messages: ReadonlyArray<AppMessage>): ReadonlyArray<ChatMessage> =>
  messages.map((message, index) => ({
    id: message.id,
    role: message.role,
    turn: index,
    thinking: "",
    text: message.text,
    tools: [],
    activity: [...message.activity],
    // 0 is this shell's "not timed": no gap is drawn from it.
    ...(message.startedAtMs > 0 ? { startedAtMs: message.startedAtMs } : {}),
    ending: null,
    streaming: message.streaming
  }))

/**
 * Asks the host which views it backs. Asked again when the account or the
 * folder changes, because both change what the bridge can answer.
 */
export const makeAppThreadViewCapsSubscription = (key: string) =>
  Subscription.make(
    `openagents/AppThreadViewCaps:${key}`,
    Stream.callback<AppMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let live = true
          void probeIdeThreadCapabilities().then((caps) => {
            if (live) Queue.offerUnsafe(queue, AppMsg.ThreadViewCapsProbed({ caps }))
          })
          return () => {
            live = false
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

/** The probe key: null until someone is in the app. */
export const appThreadViewCapsKey = (model: AppModel): string | null =>
  isAppInteractiveAuth(model.authState)
    ? `${model.authState}:${model.authAccountId}:${model.cwd}:${model.conversationId.length > 0 ? "thread" : "draft"}`
    : null
