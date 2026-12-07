import { computePosition, flip, offset, shift, type VirtualElement } from "@floating-ui/dom"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import {
  replaceTriggerRange,
  type ComposerPopoverItem,
  type ComposerTrigger
} from "@openagentsinc/shared/composer.ts"
import type { ContextChipRecord } from "@openagentsinc/shared/wire.ts"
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
      queryKey: Schema.String,
      highlightedIndex: Schema.optional(Schema.Number)
    }
  },
  (node: HTMLElement, initialArgs, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function*() {
        let disposed = false
        let currentKey = initialArgs.handleKey

        const scrollHighlightedIntoView = () => {
          if (disposed) return
          const active = node.querySelector<HTMLElement>('[data-highlighted="true"]')
          if (active && typeof active.scrollIntoView === "function") {
            active.scrollIntoView({ block: "nearest" })
          }
        }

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
        scrollHighlightedIntoView()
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
              queueMicrotask(scrollHighlightedIntoView)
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
) => {
  const tbenchTaskCount =
    opts.activeTrigger.kind === "tbench-arg"
      ? opts.items.filter((i) => i.kind === "tbench-task").length
      : 0
  const headerLabel =
    opts.activeTrigger.kind === "tbench-arg"
      ? tbenchTaskCount > 0
        ? `Terminal-Bench runs (${tbenchTaskCount})`
        : "Terminal-Bench commands"
      : opts.activeTrigger.kind === "slash-command"
        ? "Commands"
        : opts.activeTrigger.kind === "pull-request"
          ? "Pull requests (#PR)"
          : "Files, threads & models (@)"
  const ariaLabel =
    opts.activeTrigger.kind === "tbench-arg"
      ? "Terminal-Bench runs"
      : opts.activeTrigger.kind === "slash-command"
        ? "Slash commands"
        : opts.activeTrigger.kind === "pull-request"
          ? "Pull requests"
          : "Mentions"

  return h.div
    .key("composer-mention-popover")
    .class("oa-mention-popover")
    .attrs({
      role: "listbox",
      "aria-label": ariaLabel,
      "data-testid": "composer-mention-popover",
      "data-trigger-kind": opts.activeTrigger.kind
    })
    .onMount(
      AttachMentionPopoverPosition({
        handleKey: opts.handleKey,
        queryKey: `${opts.activeTrigger.kind}:${opts.activeTrigger.rangeStart}:${opts.activeTrigger.query}`,
        highlightedIndex: opts.highlightedIndex
      })
    )
    .children(
      h.div.class("oa-mention-popover-header").children(
        h.span(headerLabel),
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
                size: 14,
                className: "shrink-0 opacity-75"
              }),
              h.span.class("oa-mention-row-label").children(item.label)
            ),
            h.span.class("oa-mention-row-detail").children(item.detail)
          )
      )
    )
}

export interface PrefixInsertionCompletion {
  readonly nextPrompt: string
  readonly mentionDismissedForPrompt: string | null
}

export const resolvePrefixInsertionForPick = (
  prompt: string,
  trigger: ComposerTrigger,
  picked: ComposerPopoverItem
): PrefixInsertionCompletion | null => {
  if (picked.kind === "tbench-task") {
    const replaced = replaceTriggerRange(prompt, trigger.rangeStart, trigger.rangeEnd, picked.slug)
    return {
      nextPrompt: replaced.nextText,
      mentionDismissedForPrompt: replaced.nextText
    }
  }
  if (picked.kind === "tbench-subcommand") {
    const insertText = picked.trailingSpace ? `${picked.subcommand} ` : picked.subcommand
    const replaced = replaceTriggerRange(prompt, trigger.rangeStart, trigger.rangeEnd, insertText)
    return {
      nextPrompt: replaced.nextText,
      mentionDismissedForPrompt: picked.trailingSpace ? null : replaced.nextText
    }
  }
  if (picked.kind === "delegate") {
    const replaced = replaceTriggerRange(
      prompt,
      trigger.rangeStart,
      trigger.rangeEnd,
      `${picked.mention} `
    )
    return {
      nextPrompt: replaced.nextText,
      mentionDismissedForPrompt: null
    }
  }
  if (
    picked.kind === "slash" &&
    (picked.command === "claude" || picked.command === "delegate" || picked.command === "tbench")
  ) {
    const insertPrefix =
      picked.command === "delegate"
        ? "/delegate claude "
        : picked.command === "tbench"
          ? "/tbench "
          : "/claude "
    const replaced = replaceTriggerRange(prompt, trigger.rangeStart, trigger.rangeEnd, insertPrefix)
    return {
      nextPrompt: replaced.nextText,
      mentionDismissedForPrompt: null
    }
  }
  return null
}

export const popoverItemToContextChip = (picked: ComposerPopoverItem): ContextChipRecord | null => {
  if (picked.kind === "file") {
    return {
      id: picked.id,
      kind: "file",
      label: picked.label,
      detail: picked.path,
      refId: picked.path
    }
  }
  if (picked.kind === "pr") {
    return {
      id: picked.id,
      kind: "pr",
      label: picked.label,
      detail: picked.detail,
      refId: String(picked.pr.prNumber),
      meta: {
        repoSlug: picked.pr.repoSlug,
        status: picked.pr.status,
        ...(picked.pr.url ? { url: picked.pr.url } : {})
      }
    }
  }
  if (picked.kind === "thread" || picked.kind === "session") {
    return {
      id: picked.id,
      kind: picked.kind,
      label: picked.label,
      detail: picked.detail,
      refId: picked.refId
    }
  }
  if (picked.kind === "model") {
    return {
      id: picked.id,
      kind: "model",
      label: picked.label,
      detail: picked.detail,
      refId: picked.modelId
    }
  }
  return null
}
