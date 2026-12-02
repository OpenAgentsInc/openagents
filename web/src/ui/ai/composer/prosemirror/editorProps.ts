import { Fragment, Slice, type Mark, type ResolvedPos } from "prosemirror-model"
import type { EditorProps, EditorView } from "prosemirror-view"
import { composerSchema, serializeSliceToCleanMarkdown } from "./schema.ts"

/**
 * Core ProseMirror `EditorProps` matching Claude Desktop's exact mechanics:
 * - `clipboardTextParser` (`AF`): splits plain text on `/\r\n?|\n/`, wraps lines
 *   in paragraphs preserving cursor `storedMarks`, and preserves whitespace.
 * - `clipboardTextSerializer` (`jF`): clean Markdown list/code/chip serialization.
 * - `click`/`auxclick` link guard (`kF`): blocks navigating `<a>` inside editable
 *   prose while allowing clicks inside `[contenteditable="false"]` atoms.
 * - Cached `handleScrollToSelection`: skips layout-thrashing scroll walks when the
 *   entire composer fits inside the viewport (except inside `codeBlock` or within
 *   64 chars of a `/` or `@` trigger).
 */

export const createClipboardTextParser =
  (getStoredMarks: () => readonly Mark[] | null) =>
  (text: string, _$context: ResolvedPos, plain: boolean): Slice => {
    const paragraphType = composerSchema.nodes["paragraph"]!
    const lines = text.replace(/\r\n?/g, "\n").split("\n")
    const activeMarks = plain ? null : getStoredMarks()
    const blocks = lines.map((line) => {
      if (line.length === 0) return paragraphType.create()
      const textNode = activeMarks && activeMarks.length > 0
        ? composerSchema.text(line, activeMarks)
        : composerSchema.text(line)
      return paragraphType.create(null, [textNode])
    })
    return new Slice(Fragment.fromArray(blocks), 1, 1)
  }

export const preventLinkNavigationInsideEditable = (
  _view: EditorView,
  event: Event
): boolean => {
  const target = event.target
  if (!(target instanceof Element)) return false
  const anchor = target.closest("a[href]")
  if (!anchor) return false
  // Allow interactive links inside read-only atomic widgets/chips
  if (anchor.closest('[contenteditable="false"]')) return false
  event.preventDefault()
  return true
}

export interface ScrollVisibilityCache {
  readonly attach: (dom: HTMLElement) => void
  readonly dispose: () => void
  readonly handleScrollToSelection: (view: EditorView) => boolean
}

export const createScrollVisibilityCache = (): ScrollVisibilityCache => {
  let overflowCacheSeeded = false
  let visibilityCacheSeeded = false
  let editorOverflows = false
  let editorFullyVisible = true
  let resizeObserver: ResizeObserver | null = null
  let intersectionObserver: IntersectionObserver | null = null

  const updateOverflow = (dom: HTMLElement) => {
    overflowCacheSeeded = true
    editorOverflows = dom.scrollHeight > dom.clientHeight + 2
  }

  return {
    attach: (dom) => {
      updateOverflow(dom)
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => updateOverflow(dom))
        resizeObserver.observe(dom)
      }
      if (typeof IntersectionObserver !== "undefined") {
        intersectionObserver = new IntersectionObserver(
          (entries) => {
            visibilityCacheSeeded = true
            const entry = entries[entries.length - 1]
            if (entry) {
              editorFullyVisible = entry.intersectionRatio >= 0.99
            }
          },
          { threshold: [0, 0.99, 1] }
        )
        intersectionObserver.observe(dom)
      }
    },
    dispose: () => {
      resizeObserver?.disconnect()
      resizeObserver = null
      intersectionObserver?.disconnect()
      intersectionObserver = null
    },
    handleScrollToSelection: (view) => {
      const { $head } = view.state.selection
      // Always allow native scroll inside code blocks
      if ($head.parent.type.name === "codeBlock") return false
      // Always allow native scroll when last 64 chars contain a `/` or `@` trigger
      const before = $head.parent.textBetween(
        Math.max(0, $head.parentOffset - 64),
        $head.parentOffset,
        "\0",
        "\0"
      )
      if (/(?:^|\s)[@/#]/.test(before)) return false
      // When the editor fits without overflowing and is fully visible, skip layout thrash
      if (overflowCacheSeeded && visibilityCacheSeeded && !editorOverflows && editorFullyVisible) {
        return true
      }
      return false
    }
  }
}

export interface BuildComposerEditorPropsOpts {
  readonly ariaLabel: string
  readonly readOnly: boolean
  readonly testId?: string | null | undefined
  readonly getStoredMarks: () => readonly Mark[] | null
  readonly scrollCache: ScrollVisibilityCache
}

export const buildBaseEditorProps = (opts: BuildComposerEditorPropsOpts): EditorProps => ({
  attributes: {
    class: "oa-pm-editor",
    enterkeyhint: "enter",
    "data-oa-editor-surface": "prosemirror",
    ...(opts.testId ? { "data-testid": opts.testId } : {}),
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": opts.ariaLabel,
    ...(opts.readOnly ? { "aria-readonly": "true", "data-read-only": "true" } : {}),
    style: "white-space: pre-wrap; white-space: break-spaces; word-wrap: break-word;"
  },
  clipboardTextParser: createClipboardTextParser(opts.getStoredMarks),
  clipboardTextSerializer: serializeSliceToCleanMarkdown,
  handleDOMEvents: {
    click: preventLinkNavigationInsideEditable,
    auxclick: preventLinkNavigationInsideEditable
  },
  handleScrollToSelection: opts.scrollCache.handleScrollToSelection
})
