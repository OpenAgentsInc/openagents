import type { Html } from "effect/ui/html"

export interface EmptyChatOptions {
  /** Defaults to `transcript-empty`. */
  readonly testId?: string | undefined
}

/**
 * The empty chat: pure obsidian void above the centered composer, with no
 * orb and no words (owner decision, 2026-12-07).
 */
export const EmptyChat = <Msg>(h: Html.H<Msg>, options?: EmptyChatOptions | undefined) =>
  h.div
    .class("oa-empty-chat")
    .attrs({ "data-testid": options?.testId ?? "transcript-empty" })
