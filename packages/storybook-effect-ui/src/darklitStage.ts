/**
 * Runtime stage helpers for rendering `defineStories` entries, combinatoric
 * `Matrix` grids, Darklit token lists, and visible word-budget measurements
 * without importing `@openagentsinc/ui/library`'s eager `import.meta.glob`
 * registry into Storybook's Node preset or code-split preview chunks.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import type {
  ArgValue,
  Ground,
  Story,
  StoryArgs,
  StoryContext as OaStoryContext,
  StoryFile,
  StoryH,
  StoryNode,
  StoryRenderOptions,
  Viewport
} from "@openagentsinc/ui/library"

export const viewports: ReadonlyArray<Viewport> = [390, 768, 1440]
export const grounds: ReadonlyArray<Ground> = ["void", "surface-0", "surface-1"]
export const libraryFrameAttribute = "data-library-frame"

export const libraryTokenNames: ReadonlyArray<string> = [
  "--oa-void",
  "--oa-surface-0",
  "--oa-surface-1",
  "--oa-surface-2",
  "--oa-surface-3",
  "--oa-hairline-subtle",
  "--oa-hairline",
  "--oa-hairline-strong",
  "--oa-ink-primary",
  "--oa-ink-body",
  "--oa-ink-muted",
  "--oa-ink-faint",
  "--oa-sem-ok",
  "--oa-sem-alert",
  "--oa-sem-info",
  "--oa-sem-warn",
  "--text-display",
  "--text-title",
  "--text-heading",
  "--text-body",
  "--text-ui",
  "--text-micro",
  "--text-code",
  "--oa-radius-control",
  "--oa-radius-card",
  "--oa-radius-composer",
  "--oa-radius-full",
  "--oa-dur-fast",
  "--oa-dur-base",
  "--oa-dur-ring",
  "--oa-ease"
]

const StoryArgValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])

const OaStoryMessage = UiSchema.TaggedEnum({
  StoryArgChanged: { name: Schema.String, value: StoryArgValue },
  StoryActionLogged: { name: Schema.String, detail: Schema.String }
})

const makeOaStoryContext = (
  story: Story,
  key: string,
  options: StoryRenderOptions
): OaStoryContext<any> => ({
  key,
  story: story.name,
  viewport: options.viewport ?? 1440,
  ground: options.ground ?? "void",
  reducedMotion: options.reducedMotion ?? false,
  tokens: options.tokens ?? {},
  set: (name: string, value: ArgValue) => OaStoryMessage.StoryArgChanged({ name, value }),
  action: (name: string, detail?: string) =>
    OaStoryMessage.StoryActionLogged({ name, detail: detail ?? "" })
})

export const renderOaStory = (
  h: StoryH,
  file: StoryFile,
  story: Story,
  args: StoryArgs,
  options: StoryRenderOptions = {}
): StoryNode => {
  const key = options.key ?? `${file.id}/${story.slug}`
  if (story.matrix === undefined) {
    return story.render(h, args, makeOaStoryContext(story, key, options))
  }
  const matrix = story.matrix
  const hasColumns = matrix.columns.some((column) => column !== "")
  return h.table.class("oa-lib-matrix").attrs({ "data-testid": "library-matrix" }).children(
    hasColumns
      ? h.thead.children(
          h.tr.children(
            h.th.attrs({ "aria-hidden": "true" }),
            matrix.columns.map((column, index) =>
              h.th.key(`c${index}`).attrs({ scope: "col" }).children(column)
            )
          )
        )
      : null,
    h.tbody.children(
      matrix.rows.map((row, rowIndex) =>
        h.tr.key(`r${rowIndex}`).children(
          h.th.attrs({ scope: "row" }).children(row.label),
          row.cells.map((cell) =>
            h.td.key(cell.key).attrs({ "data-words": "cell" }).children(
              story.render(
                h,
                { ...args, ...cell.args },
                makeOaStoryContext(story, `${key}/${cell.key}`, options)
              )
            )
          )
        )
      )
    )
  )
}

const voidTags = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr"
])
const skippedTags = new Set(["script", "style", "template", "svg", "select", "datalist"])

const isSkipped = (tag: string, attributes: string): boolean =>
  skippedTags.has(tag) ||
  /\bdata-words\s*=\s*"skip"/.test(attributes) ||
  /\bclass\s*=\s*"[^"]*\bsr-only\b[^"]*"/.test(attributes)

const decodeEntities = (text: string): string =>
  text
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))

export const visibleText = (html: string): string => {
  let out = ""
  let skipDepth = 0
  const open: Array<{ readonly tag: string; readonly skipped: boolean }> = []
  const tagPattern =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = tagPattern.exec(html)) !== null) {
    if (skipDepth === 0) out += html.slice(cursor, match.index)
    cursor = tagPattern.lastIndex
    const closing = match[1]?.toLowerCase()
    const opening = match[2]?.toLowerCase()
    if (closing !== undefined) {
      for (let index = open.length - 1; index >= 0; index--) {
        const entry = open[index]
        if (entry === undefined || entry.tag !== closing) continue
        for (const closed of open.splice(index)) if (closed.skipped) skipDepth--
        break
      }
      out += " "
    } else if (opening !== undefined) {
      const attributes = match[3] ?? ""
      const selfClosing = attributes.trimEnd().endsWith("/") || voidTags.has(opening)
      const skipped = isSkipped(opening, attributes)
      if (!selfClosing) {
        open.push({ tag: opening, skipped })
        if (skipped) skipDepth++
      }
      out += " "
    }
  }
  if (skipDepth === 0) out += html.slice(cursor)
  return decodeEntities(out).replace(/\s+/g, " ").trim()
}

export const countWordsInText = (text: string): number =>
  text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length

export const countWords = (html: string): number => countWordsInText(visibleText(html))

export const countStoryWords = (html: string): number => {
  const cells = html.split(/<td[^>]*\bdata-words="cell"[^>]*>/)
  if (cells.length === 1) return countWords(html)
  let most = 0
  for (const cell of cells.slice(1)) {
    const end = cell.indexOf("</td>")
    most = Math.max(most, countWords(end === -1 ? cell : cell.slice(0, end)))
  }
  return most
}
