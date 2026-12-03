import { computePosition, flip, offset, shift, type VirtualElement } from "@floating-ui/dom"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import type { ComposerPopoverItem, ComposerTrigger } from "@openagentsinc/shared/composer.ts"
import { Icon } from "../../Icon.ts"
import { getComposerHandle } from "./editorPort.ts"
import { popoverItemIcon } from "./types.ts"
import { primitiveButton } from "../../primitives/ControlPrimitives.ts"

/**
 * `@floating-ui/dom` caret-anchored popover positioning Mount.
 * Anchors the mention / slash / PR / emoji listbox to the active editor caret rect
 * when available, flipping & shifting automatically within the viewport while
 * degrading cleanly to CSS bottom-up positioning in headless/SSR environments.
 */
export const AttachMentionPopoverPosition = Mount.makeStream(
  "oa-composer/MentionPopoverPosition",
  {
    args: {
      handleKey: Schema.String,
      queryKey: Schema.String
    }
  },
  (node: HTMLElement, initialArgs, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function*() {
        let disposed = false
        let currentKey = initialArgs.handleKey

        const updatePosition = () => {
          if (disposed || typeof window === "undefined") return
          const handle = getComposerHandle(currentKey)
          const rect = handle?.getTriggerAnchorRect()
          if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
            return
          }
          const virtualAnchor: VirtualElement = {
            getBoundingClientRect: () => ({
              x: rect.left,
              y: rect.top,
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              width: Math.max(1, rect.width),
              height: Math.max(16, rect.height),
              toJSON: () => rect
            })
          }
          void computePosition(virtualAnchor, node, {
            placement: "top-start",
            strategy: "fixed",
            middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 })]
          })
            .then(({ x, y }) => {
              if (disposed) return
              node.style.position = "fixed"
              node.style.left = `${Math.round(x)}px`
              node.style.top = `${Math.round(y)}px`
              node.style.bottom = "auto"
              node.style.right = "auto"
              node.setAttribute("data-floating-anchored", "true")
            })
            .catch(() => undefined)
        }

        updatePosition()
        const onWindowChange = () => updatePosition()
        if (typeof window !== "undefined") {
          window.addEventListener("resize", onWindowChange)
          window.addEventListener("scroll", onWindowChange, true)
        }

        yield* Effect.forkScoped(
          Stream.runForEach(changes, (nextArgs) =>
            Effect.sync(() => {
              currentKey = nextArgs.handleKey
              updatePosition()
            })
          )
        )

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true
            if (typeof window !== "undefined") {
              window.removeEventListener("resize", onWindowChange)
              window.removeEventListener("scroll", onWindowChange, true)
            }
          })
        )
      })
    )
)

export interface RenderMentionPopoverOpts<Msg> {
  readonly handleKey: string
  readonly activeTrigger: ComposerTrigger
  readonly items: ReadonlyArray<ComposerPopoverItem>
  readonly highlightedIndex: number
  readonly onPick: (index: number) => Msg
}

export const renderMentionPopover = <Msg>(
  h: Html.H<Msg>,
  opts: RenderMentionPopoverOpts<Msg>
) =>
  h.div
    .key("composer-mention-popover")
    .class("oa-mention-popover")
    .attrs({
      role: "listbox",
      "aria-label":
        opts.activeTrigger.kind === "slash-command"
          ? "Slash commands"
          : opts.activeTrigger.kind === "pull-request"
            ? "Pull requests"
            : "Mentions",
      "data-testid": "composer-mention-popover",
      "data-trigger-kind": opts.activeTrigger.kind
    })
    .onMount(
      AttachMentionPopoverPosition({
        handleKey: opts.handleKey,
        queryKey: `${opts.activeTrigger.kind}:${opts.activeTrigger.rangeStart}:${opts.activeTrigger.query}`
      })
    )
    .children(
      h.div.class("oa-mention-popover-header").children(
        h.span(
          opts.activeTrigger.kind === "slash-command"
            ? "Commands"
            : opts.activeTrigger.kind === "pull-request"
              ? "Pull requests (#PR)"
              : "Files, threads & models (@)"
        ),
        h.span("↑↓ navigate · Enter/Tab select · Esc close")
      ),
      ...opts.items.map((item, idx) =>
        primitiveButton(h)
          .class("oa-mention-row")
          .key(item.id)
          .attrs({
            type: "button",
            role: "option",
            "aria-selected": idx === opts.highlightedIndex ? "true" : "false",
            "data-highlighted": idx === opts.highlightedIndex ? "true" : "false",
            "data-mention-kind": item.kind,
            "data-testid": "composer-mention-option"
          })
          .on("click", () => opts.onPick(idx))
          .children(
            h.span.class("oa-mention-row-main").children(
              Icon(h, {
                name: popoverItemIcon(item),
                size: 13,
                className: "shrink-0 opacity-75"
              }),
              h.span.class("oa-mention-row-label").children(item.label)
            ),
            h.span.class("oa-mention-row-detail").children(item.detail)
          )
      )
    )
