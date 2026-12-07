import type { Html } from "effect/ui/html"
import { PresenceOrb } from "../PresenceOrb.ts"

export interface EmptyChatOptions {
  /** Defaults to `transcript-empty`. */
  readonly testId?: string | undefined
}

/**
 * The empty chat (docs/design/2026-12-07-TRANSITION-ROADMAP.md, 4.7): the
 * `PresenceOrb` resting above the centered composer, and no words. The orb
 * hides when the view is too short to hold it and the composer.
 */
export const EmptyChat = <Msg>(h: Html.H<Msg>, options?: EmptyChatOptions | undefined) =>
  h.div
    .class("oa-empty-chat")
    .attrs({ "data-testid": options?.testId ?? "transcript-empty" })
    .children(
      PresenceOrb(h, {
        state: "idle",
        size: 160,
        labels: { idle: "New chat" },
        testId: "empty-chat-orb"
      })
    )
