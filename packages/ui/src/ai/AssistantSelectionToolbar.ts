import { Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { MAX_CITATION_TEXT_LENGTH } from "@openagentsinc/shared/composer.ts"
import { Icon } from "../Icon.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export interface ComposerCitationPayload {
  readonly messageId: string
  readonly text: string
}

const activeCitationListeners = new Set<(citation: ComposerCitationPayload) => void>()

export const dispatchComposerCitation = (citation: ComposerCitationPayload): boolean => {
  const cleanText = citation.text.trim()
  if (cleanText.length === 0 || activeCitationListeners.size === 0) return false
  for (const fn of activeCitationListeners) {
    try {
      fn({ messageId: citation.messageId, text: cleanText })
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const subscribeComposerCitations = <Msg>(
  id: string,
  map: (citation: ComposerCitationPayload) => Msg
) =>
  Subscription.make(
    id,
    Stream.callback<Msg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (citation: ComposerCitationPayload) => {
            Queue.offerUnsafe(queue, map(citation))
          }
          activeCitationListeners.add(listener)
          return () => {
            activeCitationListeners.delete(listener)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const SelectionSnapshot = Schema.Struct({
  messageId: Schema.String,
  text: Schema.String,
  top: Schema.Number,
  left: Schema.Number,
  tooLong: Schema.Boolean
})

const AssistantSelectionToolbarProps = Schema.Struct({
  testId: Schema.optional(Schema.String)
})

const AssistantSelectionToolbarModel = Schema.Struct({
  selection: Schema.NullOr(SelectionSnapshot)
})

const AssistantSelectionToolbarMessage = UiSchema.TaggedEnum({
  SelectionChanged: { selection: Schema.NullOr(SelectionSnapshot) },
  ClickedCite: {}
})

export const AssistantSelectionToolbarEvents = UiSchema.TaggedEnum({
  Cited: { messageId: Schema.String, text: Schema.String }
})
export type AssistantSelectionToolbarEvents = typeof AssistantSelectionToolbarEvents.Type

const findAssistantSourceElement = (node: Node | null): HTMLElement | null => {
  let cur: Node | null = node
  while (cur) {
    if (cur instanceof HTMLElement) {
      if (cur.hasAttribute("data-assistant-citation-source")) {
        return cur
      }
    }
    cur = cur.parentNode
  }
  return null
}

const readAssistantSelection = (
  rootNode: HTMLElement
): typeof SelectionSnapshot.Type | null => {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return null
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const rawText = sel.toString().trim()
  if (rawText.length === 0) return null

  const range = sel.getRangeAt(0)
  const startSource = findAssistantSourceElement(range.startContainer)
  const endSource = findAssistantSourceElement(range.endContainer)
  if (!startSource || !endSource || startSource !== endSource) return null
  const container = rootNode.parentElement ?? rootNode
  if (!container.contains(startSource)) return null

  const messageId = startSource.getAttribute("data-assistant-citation-source") ?? ""
  if (messageId.length === 0) return null

  const rect = range.getBoundingClientRect()
  const parentRect = container.getBoundingClientRect()
  const hasRect = rect.width > 0 || rect.height > 0
  const rawLeft = hasRect ? rect.left - parentRect.left + rect.width / 2 : 120
  const rawTop = hasRect ? rect.top - parentRect.top - 40 : 12
  const maxLeft = Math.max(80, (parentRect.width || 480) - 90)
  const clampedLeft = Math.max(80, Math.min(maxLeft, Math.round(rawLeft)))
  const clampedTop = Math.max(8, Math.round(rawTop))

  return {
    messageId,
    text: rawText,
    top: clampedTop,
    left: clampedLeft,
    tooLong: rawText.length > MAX_CITATION_TEXT_LENGTH
  }
}

const WatchAssistantSelection = Mount.makeStream(
  "openagents/WatchAssistantSelection",
  {},
  (node: HTMLElement) =>
    Stream.callback<typeof SelectionSnapshot.Type | null>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let rafId: number | null = null
          const update = () => {
            rafId = null
            Queue.offerUnsafe(queue, readAssistantSelection(node))
          }
          const scheduleUpdate = () => {
            if (typeof requestAnimationFrame === "function") {
              if (rafId !== null) cancelAnimationFrame(rafId)
              rafId = requestAnimationFrame(update)
            } else {
              update()
            }
          }
          const onSelectionChange = () => scheduleUpdate()
          const onMouseUp = () => update()
          const onKeyUp = () => scheduleUpdate()
          const onPointerDown = (ev: Event) => {
            const target = ev.target
            if (target instanceof Node && node.contains(target)) return
            scheduleUpdate()
          }

          document.addEventListener("selectionchange", onSelectionChange)
          document.addEventListener("mouseup", onMouseUp)
          document.addEventListener("keyup", onKeyUp)
          document.addEventListener("pointerdown", onPointerDown)

          return () => {
            if (rafId !== null && typeof cancelAnimationFrame === "function") {
              cancelAnimationFrame(rafId)
            }
            document.removeEventListener("selectionchange", onSelectionChange)
            document.removeEventListener("mouseup", onMouseUp)
            document.removeEventListener("keyup", onKeyUp)
            document.removeEventListener("pointerdown", onPointerDown)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

/**
 * Floating monochrome toolbar shown when the user selects text inside an
 * assistant message, allowing one-click citation insertion into the composer.
 */
export const AssistantSelectionToolbar = Html.component({
  name: "AssistantSelectionToolbar",
  props: AssistantSelectionToolbarProps,
  model: AssistantSelectionToolbarModel,
  message: AssistantSelectionToolbarMessage,
  events: AssistantSelectionToolbarEvents,
  restore: false
}).make({
  init: () => ({ selection: null }),
  update: {
    SelectionChanged: ($, { selection }) => $.evolve({ selection }),
    ClickedCite: ($) => {
      const sel = $.model.selection
      if (!sel || sel.tooLong) return $.model
      dispatchComposerCitation({ messageId: sel.messageId, text: sel.text })
      try {
        window.getSelection()?.removeAllRanges()
      } catch {
        // ignore selection clear errors
      }
      return $.evolve({ selection: null }).emit(
        AssistantSelectionToolbarEvents.Cited({
          messageId: sel.messageId,
          text: sel.text
        })
      )
    }
  },
  view: (h, model) => {
    const sel = model.selection
    return h.div
      .class("oa-selection-cite-anchor")
      .attrs({ "data-testid": h.props.testId ?? "assistant-selection-toolbar-anchor" })
      .onMount(
        WatchAssistantSelection().pipe(
          Mount.map((selection) => AssistantSelectionToolbarMessage.SelectionChanged({ selection }))
        )
      )
      .children(
        sel !== null
          ? h.div
              .class("oa-selection-cite-toolbar")
              .attrs({
                role: "toolbar",
                "aria-label": "Assistant text selection actions",
                "data-testid": "assistant-selection-toolbar"
              })
              .style({
                top: `${sel.top}px`,
                left: `${sel.left}px`
              })
              .children(
                primitiveButton(h)
                  .class("oa-selection-cite-btn")
                  .attrs({
                    type: "button",
                    "aria-label": sel.tooLong ? "Shorten selection to cite" : "Cite in composer",
                    "data-testid": "assistant-cite-btn"
                  })
                  .prop("disabled", sel.tooLong)
                  .on("mousedown", () => undefined, { preventDefault: true })
                  .on("click", () => AssistantSelectionToolbarMessage.ClickedCite())
                  .children(
                    Icon(h, { name: "quote", size: 14 }),
                    h.span(sel.tooLong ? "Shorten selection" : "Cite in composer")
                  )
              )
          : null
      )
  }
})
