import type { Html } from "effect/ui/html"
import { stashEntrySnippet, type PromptStashEntry } from "@openagentsinc/shared/composer.ts"
import { Icon } from "../Icon.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

const formatStashAge = (createdAtMs: number): string => {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000))
  if (diffSec < 60) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
}

export interface ComposerStashMenuOptions<Msg> {
  readonly entries: ReadonlyArray<PromptStashEntry>
  readonly onRestore: (id: string) => Msg
  readonly onDelete: (id: string) => Msg
  readonly onClose: () => Msg
}

/**
 * Monochrome Prompt Stash drawer showing saved drafts (up to 100 entries)
 * with preserved context chips, image attachments, and document attachments.
 */
export const renderComposerStashMenu = <Msg>(
  h: Html.H<Msg>,
  opts: ComposerStashMenuOptions<Msg>
) =>
  h.div
    .class("oa-composer-popover oa-stash-drawer")
    .attrs({
      role: "dialog",
      "aria-label": "Stashed prompts",
      "data-testid": "composer-stash-menu"
    })
    .children(
      h.div.class("oa-stash-header").children(
        h.div.class("flex items-center gap-1.5").children(
          Icon(h, { name: "bookmark", size: 13, className: "opacity-75" }),
          h.span.class("text-xs font-medium text-primary").children("Stashed prompts"),
          h.span
            .class("text-[11px] text-tertiary")
            .children(`(${opts.entries.length})`)
        ),
        h.div.class("flex items-center gap-2").children(
          h.span.class("text-[11px] text-tertiary").children("⌘S to stash / restore"),
          primitiveButton(h)
            .class("oa-stash-icon-btn")
            .attrs({
              type: "button",
              "aria-label": "Close stashed prompts",
              "data-testid": "composer-stash-close-btn"
            })
            .on("click", () => opts.onClose())
            .children(Icon(h, { name: "x", size: 12 }))
        )
      ),
      opts.entries.length === 0
        ? h.div
            .class("oa-stash-empty")
            .attrs({ "data-testid": "composer-stash-empty" })
            .children("Press ⌘S (or Ctrl+S) to stash the current draft and restore it later.")
        : h.div.class("oa-stash-list").children(
            ...opts.entries.map((entry) => {
              const snippet = stashEntrySnippet(entry, 110)
              const chipCount = entry.chips.length
              const fileCount = entry.fileAttachments.length
              const imgCount = entry.attachments.length
              const metaParts: Array<string> = [formatStashAge(entry.createdAtMs)]
              if (chipCount > 0) metaParts.push(`${chipCount} chip${chipCount === 1 ? "" : "s"}`)
              if (fileCount > 0) metaParts.push(`${fileCount} file${fileCount === 1 ? "" : "s"}`)
              if (imgCount > 0) metaParts.push(`${imgCount} image${imgCount === 1 ? "" : "s"}`)

              return h.div
                .class("oa-stash-row")
                .key(entry.id)
                .attrs({ "data-testid": "composer-stash-item", "data-stash-id": entry.id })
                .children(
                  primitiveButton(h)
                    .class("oa-stash-row-restore")
                    .attrs({
                      type: "button",
                      "aria-label": `Restore stashed prompt: ${snippet}`,
                      "data-testid": "composer-stash-restore-btn"
                    })
                    .on("click", () => opts.onRestore(entry.id))
                    .children(
                      h.span.class("oa-stash-row-text").children(snippet),
                      h.span.class("oa-stash-row-meta").children(metaParts.join(" · "))
                    ),
                  primitiveButton(h)
                    .class("oa-stash-icon-btn")
                    .attrs({
                      type: "button",
                      "aria-label": "Delete stashed prompt",
                      title: "Delete stashed entry",
                      "data-testid": "composer-stash-delete-btn"
                    })
                    .on("click", () => opts.onDelete(entry.id))
                    .children(Icon(h, { name: "trash", size: 12 }))
                )
            })
          )
    )
