/**
 * The story format of the OpenAgents component library.
 *
 * One `*.stories.ts` file sits beside each component and default-exports
 * `defineStories({...})`. The registry collects the files, the library shell
 * renders them at `/library`, and the tests render every story on the server
 * and check its word budget.
 *
 * Spec: docs/design/COMPONENT-LIBRARY.md §2.2. Guide: ./README.md.
 */
import { Schema } from "effect"
import type { Effect } from "effect"
import { UiSchema } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import type { Locator } from "effect/ui/testing"
import type { UiChild } from "../types.ts"

// ---------------------------------------------------------------------------
// Args and controls
// ---------------------------------------------------------------------------

/** A value a control can hold. Anything richer is a constant inside `render`. */
export const ArgValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
export type ArgValue = typeof ArgValue.Type

export type ControlKind = "select" | "boolean" | "text" | "number"

export interface Control<T extends ArgValue = ArgValue> {
  readonly kind: ControlKind
  readonly default: T
  /** `select` only: every value the arg can take. */
  readonly options?: ReadonlyArray<T> | undefined
  /** `number` only. */
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
}

export type Controls = Readonly<Record<string, Control<any>>>

/** The args object a story's `render` receives, derived from its controls. */
export type ArgsOf<C extends Controls> = {
  readonly [K in keyof C]: C[K] extends Control<infer T> ? T : never
}

type PrimitiveKeys<T> = {
  [K in keyof T]-?: [NonNullable<T[K]>] extends [ArgValue] ? K : never
}[keyof T]

/** Controls derived from a props `Schema.Struct`: one per string, number, boolean or literal field. */
export type ControlsOfProps<T> = {
  readonly [K in PrimitiveKeys<T>]: Control<Extract<NonNullable<T[K]>, ArgValue>>
}

interface AstNode {
  readonly _tag: string
  readonly literal?: unknown
  readonly types?: ReadonlyArray<AstNode>
}

const literalsOf = (ast: AstNode): ReadonlyArray<ArgValue> | undefined => {
  if (ast._tag === "Literal") {
    const literal = ast.literal
    return typeof literal === "string" || typeof literal === "number" || typeof literal === "boolean"
      ? [literal]
      : undefined
  }
  if (ast._tag === "Union" && ast.types !== undefined) {
    const members = ast.types.filter((member) => member._tag !== "Undefined" && member._tag !== "Null")
    const out: Array<ArgValue> = []
    for (const member of members) {
      const inner = literalsOf(member)
      if (inner === undefined) return undefined
      out.push(...inner)
    }
    return out.length > 0 ? out : undefined
  }
  return undefined
}

const scalarTagOf = (ast: AstNode): "String" | "Number" | "Boolean" | undefined => {
  if (ast._tag === "String" || ast._tag === "Number" || ast._tag === "Boolean") return ast._tag
  if (ast._tag === "Union" && ast.types !== undefined) {
    const members = ast.types.filter((member) => member._tag !== "Undefined" && member._tag !== "Null")
    const only = members.length === 1 ? members[0] : undefined
    return only !== undefined ? scalarTagOf(only) : undefined
  }
  return undefined
}

const controlFromAst = (ast: AstNode, preset: ArgValue | undefined): Control<any> | undefined => {
  const literals = literalsOf(ast)
  if (literals !== undefined) {
    const first = literals[0]
    if (first === undefined) return undefined
    return { kind: "select", options: literals, default: preset ?? first }
  }
  const scalar = scalarTagOf(ast)
  if (scalar === "String") return { kind: "text", default: typeof preset === "string" ? preset : "" }
  if (scalar === "Number") return { kind: "number", default: typeof preset === "number" ? preset : 0 }
  if (scalar === "Boolean") return { kind: "boolean", default: typeof preset === "boolean" ? preset : false }
  return undefined
}

export const control = {
  /** One of a fixed list. Renders as chips up to four options, then as a menu. */
  select: <const T extends string | number>(options: ReadonlyArray<T>, initial: NoInfer<T>): Control<T> => ({
    kind: "select",
    options,
    default: initial
  }),
  boolean: (initial = false): Control<boolean> => ({ kind: "boolean", default: initial }),
  text: (initial = ""): Control<string> => ({ kind: "text", default: initial }),
  number: (
    initial = 0,
    range?: { readonly min?: number; readonly max?: number; readonly step?: number }
  ): Control<number> => ({
    kind: "number",
    default: initial,
    min: range?.min,
    max: range?.max,
    step: range?.step
  }),
  /**
   * Derives controls from an `Html.component` props schema. Literal unions
   * become selects, and strings, numbers and booleans become their own
   * control. Fields of any other type (arrays, structs) are skipped: supply
   * those as constants in `render`. `defaults` sets the starting values.
   */
  fromSchema: <Fields extends Schema.Struct.Fields>(
    schema: Schema.Struct<Fields>,
    defaults?: Partial<Schema.Struct<Fields>["Type"]>
  ): ControlsOfProps<Schema.Struct<Fields>["Type"]> => {
    const out: Record<string, Control<any>> = {}
    const presets = (defaults ?? {}) as Record<string, unknown>
    for (const [name, field] of Object.entries(schema.fields)) {
      const preset = presets[name]
      const derived = controlFromAst(
        (field as { readonly ast: AstNode }).ast,
        typeof preset === "string" || typeof preset === "number" || typeof preset === "boolean"
          ? preset
          : undefined
      )
      if (derived !== undefined) out[name] = derived
    }
    return out as ControlsOfProps<Schema.Struct<Fields>["Type"]>
  }
}

// ---------------------------------------------------------------------------
// Messages and render context
// ---------------------------------------------------------------------------

/**
 * The only messages a story can send. `StoryArgChanged` writes an arg (the
 * controls panel follows), and `StoryActionLogged` records an event that has
 * no arg to change. Build them with `ctx.set` and `ctx.action`.
 */
export const StoryMessage = UiSchema.TaggedEnum({
  StoryArgChanged: { name: Schema.String, value: ArgValue },
  StoryActionLogged: { name: Schema.String, detail: Schema.String }
})
export type StoryMessage = typeof StoryMessage.Type

export type StoryH = Html.H<StoryMessage>
export type StoryNode = UiChild<StoryMessage>

export const viewports = [390, 768, 1440] as const
export type Viewport = typeof viewports[number]

export const grounds = ["void", "surface-0", "surface-1"] as const
export type Ground = typeof grounds[number]

export interface StoryContext<Args> {
  /** A prefix unique to this render. Use it for the `key` of any `Html.component` child. */
  readonly key: string
  readonly story: string
  readonly viewport: Viewport
  readonly ground: Ground
  readonly reducedMotion: boolean
  /**
   * Computed values of the design tokens, by custom property name
   * (`--oa-void`). The shell reads them from the live stylesheet. It is empty
   * on the server, so a story must render without it.
   */
  readonly tokens: Readonly<Record<string, string>>
  /** Message that writes one arg. Wire it to the component's change handler. */
  readonly set: <K extends keyof Args & string>(name: K, value: Args[K] & ArgValue) => StoryMessage
  /** Message that records an event which changes no arg. */
  readonly action: (name: string, detail?: string) => StoryMessage
}

// ---------------------------------------------------------------------------
// Definition
// ---------------------------------------------------------------------------

export const storyGroups = ["Foundations", "Primitives", "Patterns", "Screens"] as const
export type StoryGroup = typeof storyGroups[number]

export type StoryStatus = "draft" | "stable" | "deprecated"

export type MatrixSpec<Args> = {
  readonly [K in keyof Args]?: "*" | ReadonlyArray<Args[K]>
}

export interface StoryPlayTools {
  readonly play: HtmlPlay.HtmlPlay<any, any, any, any>
  readonly Locator: typeof Locator
  readonly HtmlLocator: typeof HtmlLocator
}

export type StoryPlayFailure = Error | { readonly _tag: string }

export type StoryPlay = (tools: StoryPlayTools) => Effect.Effect<unknown, StoryPlayFailure, never>

export type StoryRender<Args> = (h: StoryH, args: Args, ctx: StoryContext<Args>) => StoryNode

export interface StoryEntry<Args> {
  /** Overrides of the file-level arg defaults. */
  readonly args?: Partial<Args> | undefined
  /**
   * Renders every combination of the listed args in a grid. `"*"` means every
   * option of a select control, or both values of a boolean. The first key is
   * the rows, the rest are the columns.
   */
  readonly matrix?: MatrixSpec<Args> | undefined
  /** Replaces the file-level `render` for this story. */
  readonly render?: StoryRender<Args> | undefined
  readonly budget?: { readonly words: number } | undefined
  readonly play?: StoryPlay | undefined
}

export interface StoriesDefinition<C extends Controls> {
  readonly group: StoryGroup
  /** The component name, exactly as exported. It is the only word the shell shows at rest. */
  readonly title: string
  /** Other exports this file covers, for the registry coverage test (for example `ButtonLink`). */
  readonly covers?: ReadonlyArray<string> | undefined
  /** A file and anchor under docs/design, for example `COMPONENT-LIBRARY.md#49-badge`. */
  readonly spec?: string | undefined
  readonly status?: StoryStatus | undefined
  readonly args?: C | undefined
  readonly render: StoryRender<ArgsOf<C>>
  readonly stories: Readonly<Record<string, StoryEntry<ArgsOf<C>>>>
  /** Most words a story may render. A story can set its own. Omit it and no budget applies. */
  readonly budget?: { readonly words: number } | undefined
  /** Runs against every story that doesn't set its own. */
  readonly play?: StoryPlay | undefined
  /** Design tokens the component reads, shown in the inspector. */
  readonly tokens?: ReadonlyArray<string> | undefined
  /** `centered` (default) puts the story in the middle of the canvas. `fill` gives it the whole frame. */
  readonly layout?: "centered" | "fill" | undefined
}

export type StoryArgs = Readonly<Record<string, ArgValue>>

export interface MatrixCell {
  readonly key: string
  readonly label: string
  /** Only the args this cell sets. The rest come from the story and the controls. */
  readonly args: StoryArgs
}

export interface MatrixRow {
  readonly label: string
  readonly cells: ReadonlyArray<MatrixCell>
}

export interface StoryMatrix {
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<MatrixRow>
}

/** One story after `defineStories` has resolved its args, matrix and budget. */
export interface Story {
  readonly name: string
  readonly slug: string
  readonly args: StoryArgs
  readonly matrix: StoryMatrix | undefined
  readonly budget: number | undefined
  readonly play: StoryPlay | undefined
  readonly render: StoryRender<any>
}

/** The type-erased result of `defineStories`: what the registry, shell and tests read. */
export interface StoryFile {
  readonly _tag: "StoryFile"
  readonly group: StoryGroup
  readonly groupSlug: string
  readonly title: string
  readonly slug: string
  /** `group/component`, the stable id used in deep links. */
  readonly id: string
  readonly covers: ReadonlyArray<string>
  readonly spec: string | undefined
  readonly status: StoryStatus
  readonly controls: Controls
  readonly tokens: ReadonlyArray<string>
  readonly layout: "centered" | "fill"
  readonly stories: ReadonlyArray<Story>
}

/** `RingGlyph` → `ring-glyph`, `Space and radius` → `space-and-radius`. */
export const slugify = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()

const matrixValues = (
  title: string,
  story: string,
  name: string,
  spec: "*" | ReadonlyArray<ArgValue>,
  controls: Controls
): ReadonlyArray<ArgValue> => {
  if (spec !== "*") return spec
  const found = controls[name]
  if (found?.kind === "select" && found.options !== undefined) return found.options
  if (found?.kind === "boolean") return [false, true]
  throw new Error(
    `${title} / ${story}: matrix "${name}: \\"*\\"" needs a select or boolean control. List the values instead.`
  )
}

const buildMatrix = (
  title: string,
  story: string,
  spec: Readonly<Record<string, "*" | ReadonlyArray<ArgValue> | undefined>>,
  controls: Controls
): StoryMatrix => {
  const axes = Object.entries(spec).flatMap(([name, values]) =>
    values === undefined ? [] : [{ name, values: matrixValues(title, story, name, values, controls) }]
  )
  const [rowAxis, ...columnAxes] = axes
  if (rowAxis === undefined) {
    throw new Error(`${title} / ${story}: matrix needs at least one arg.`)
  }
  let columns: ReadonlyArray<{ readonly label: string; readonly args: StoryArgs }> = [{ label: "", args: {} }]
  for (const axis of columnAxes) {
    columns = columns.flatMap((column) =>
      axis.values.map((value) => ({
        label: column.label === "" ? String(value) : `${column.label} ${String(value)}`,
        args: { ...column.args, [axis.name]: value }
      }))
    )
  }
  return {
    columns: columns.map((column) => column.label),
    rows: rowAxis.values.map((rowValue, rowIndex) => ({
      label: String(rowValue),
      cells: columns.map((column, columnIndex) => ({
        key: `m${rowIndex}-${columnIndex}`,
        label: column.label === "" ? String(rowValue) : `${String(rowValue)} ${column.label}`,
        args: { ...column.args, [rowAxis.name]: rowValue }
      }))
    }))
  }
}

/**
 * Declares the stories of one component.
 *
 * @example
 * export default defineStories({
 *   group: "Primitives",
 *   title: "Badge",
 *   args: { size: control.select(["sm", "md", "lg"], "sm"), label: control.text("Beta") },
 *   render: (h, args) => Badge(h, { size: args.size, children: args.label }),
 *   stories: { Default: {}, Sizes: { matrix: { size: "*" } } },
 *   budget: { words: 2 }
 * })
 */
export const defineStories = <const C extends Controls = {}>(definition: StoriesDefinition<C>): StoryFile => {
  const controls: Controls = definition.args ?? {}
  const defaults: Record<string, ArgValue> = {}
  for (const [name, entry] of Object.entries(controls)) defaults[name] = entry.default

  const names = Object.keys(definition.stories)
  if (names.length === 0) throw new Error(`${definition.title}: define at least one story.`)

  const stories = names.map((name): Story => {
    const entry = definition.stories[name] as StoryEntry<Record<string, ArgValue>>
    const overrides: Record<string, ArgValue> = {}
    for (const [argName, value] of Object.entries(entry.args ?? {})) {
      if (value !== undefined) overrides[argName] = value
    }
    const args = { ...defaults, ...overrides }
    return {
      name,
      slug: slugify(name),
      args,
      matrix: entry.matrix !== undefined
        ? buildMatrix(definition.title, name, entry.matrix, controls)
        : undefined,
      budget: entry.budget?.words ?? definition.budget?.words,
      play: entry.play ?? definition.play,
      render: (entry.render ?? definition.render) as StoryRender<any>
    }
  })

  const groupSlug = slugify(definition.group)
  const slug = slugify(definition.title)
  return {
    _tag: "StoryFile",
    group: definition.group,
    groupSlug,
    title: definition.title,
    slug,
    id: `${groupSlug}/${slug}`,
    covers: [definition.title, ...(definition.covers ?? [])],
    spec: definition.spec,
    status: definition.status ?? "draft",
    controls,
    tokens: definition.tokens ?? [],
    layout: definition.layout ?? "centered",
    stories
  }
}

export const isStoryFile = (value: unknown): value is StoryFile =>
  typeof value === "object" && value !== null && (value as { readonly _tag?: unknown })._tag === "StoryFile"

export const findStory = (file: StoryFile, slugOrName: string | undefined): Story | undefined =>
  slugOrName === undefined
    ? file.stories[0]
    : file.stories.find((story) => story.slug === slugOrName || story.name === slugOrName)

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export interface StoryRenderOptions {
  readonly key?: string | undefined
  readonly viewport?: Viewport | undefined
  readonly ground?: Ground | undefined
  readonly reducedMotion?: boolean | undefined
  readonly tokens?: Readonly<Record<string, string>> | undefined
}

const contextFor = (story: Story, key: string, options: StoryRenderOptions): StoryContext<any> => ({
  key,
  story: story.name,
  viewport: options.viewport ?? 1440,
  ground: options.ground ?? "void",
  reducedMotion: options.reducedMotion ?? false,
  tokens: options.tokens ?? {},
  set: (name: string, value: ArgValue) => StoryMessage.StoryArgChanged({ name, value }),
  action: (name: string, detail?: string) => StoryMessage.StoryActionLogged({ name, detail: detail ?? "" })
})

/** Renders one story with the given args. Matrix stories render their grid. */
export const renderStory = (
  h: StoryH,
  file: StoryFile,
  story: Story,
  args: StoryArgs,
  options: StoryRenderOptions = {}
): StoryNode => {
  const key = options.key ?? `${file.id}/${story.slug}`
  if (story.matrix === undefined) {
    return story.render(h, args, contextFor(story, key, options))
  }
  const matrix = story.matrix
  const hasColumns = matrix.columns.some((column) => column !== "")
  return h.table.class("oa-lib-matrix").attrs({ "data-testid": "library-matrix" }).children(
    hasColumns
      ? h.thead.children(
        h.tr.children(
          h.th.attrs({ "aria-hidden": "true" }),
          matrix.columns.map((column, index) => h.th.key(`c${index}`).attrs({ scope: "col" }).children(column))
        )
      )
      : null,
    h.tbody.children(
      matrix.rows.map((row, rowIndex) =>
        h.tr.key(`r${rowIndex}`).children(
          h.th.attrs({ scope: "row" }).children(row.label),
          row.cells.map((cell) =>
            h.td.key(cell.key).attrs({ "data-words": "cell" }).children(
              // Controls still apply to the args the matrix doesn't vary.
              story.render(h, { ...args, ...cell.args }, contextFor(story, `${key}/${cell.key}`, options))
            )
          )
        )
      )
    )
  )
}

// ---------------------------------------------------------------------------
// Word budget
// ---------------------------------------------------------------------------

const voidTags = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"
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

/**
 * The text a person reads in a piece of rendered HTML. Skips markup, scripts,
 * styles, inline SVG, `.sr-only` text (screen-reader names are protected from
 * word cuts) and any subtree marked `data-words="skip"`.
 */
export const visibleText = (html: string): string => {
  let out = ""
  let skipDepth = 0
  const open: Array<{ readonly tag: string; readonly skipped: boolean }> = []
  const tagPattern = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g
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

/** Counts words: runs of characters that contain a letter or a digit. `+`, `×` and `○` are glyphs, not words. */
export const countWordsInText = (text: string): number =>
  text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length

export const countWords = (html: string): number => countWordsInText(visibleText(html))

/**
 * The count the budget is checked against. A single story is its whole text.
 * A matrix is the fullest cell, because each cell is one instance of the
 * component, and the row and column headings are the library's words.
 */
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
