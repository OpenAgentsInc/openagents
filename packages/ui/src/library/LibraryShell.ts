/**
 * The component library shell (docs/design/COMPONENT-LIBRARY.md §2.3).
 *
 * Left: a tree of groups, components and stories. The mark at the top left
 * toggles it. Center: one story, or its matrix, on the void. Right: an
 * inspector with the controls generated from the story's args, the tokens the
 * component reads and its word count. Top right: theme switcher (Darklit /
 * Arcade), viewport, ground and reduced motion.
 */
import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { OpenAgentsMark } from "../icons/brand-marks.ts"
import { RingGlyph } from "../RingGlyph.ts"
import {
  ApplyColorThemeCommand,
  ColorThemeSubscription,
  DEFAULT_COLOR_THEME_ID,
  getActiveColorTheme,
  isUiColorThemeId
} from "../Theme.ts"
import { ThemeSwitcher } from "../ThemeSwitcher.ts"
import { UiColorThemeId } from "../types.ts"
import { LibraryCanvas, libraryFrameAttribute } from "./Canvas.ts"
import { ControlsPanel } from "./Controls.ts"
import { libraryPath, resolveStory, storyTree } from "./registry.ts"
import {
  ArgValue,
  countStoryWords,
  type Ground,
  grounds,
  type Story,
  type StoryArgs,
  type StoryFile,
  type Viewport,
  viewports
} from "./story.ts"
import { libraryTokenNames } from "./tokens.ts"

export const LibraryShellProps = Schema.Struct({
  /** The parts of `/library/:group/:component/:story`. `null` falls back to the first match. */
  group: Schema.NullOr(Schema.String),
  component: Schema.NullOr(Schema.String),
  story: Schema.NullOr(Schema.String)
})
export type LibraryShellProps = typeof LibraryShellProps.Type

const ViewportValue = Schema.Literals(viewports)
const GroundValue = Schema.Literals(grounds)

const LibraryShellModel = Schema.Struct({
  /** `auto` until the browser reports its width: open on a wide screen, closed on a narrow one. */
  nav: Schema.Literals(["auto", "open", "closed"]),
  /** Per-group expanded overrides toggled by the person for the current active group context. */
  groupToggles: Schema.NullOr(
    Schema.Struct({
      activeGroup: Schema.String,
      open: Schema.Record(Schema.String, Schema.Boolean)
    })
  ),
  colorTheme: UiColorThemeId,
  viewport: ViewportValue,
  ground: GroundValue,
  reducedMotion: Schema.Boolean,
  /** Arg edits by story id. A story's args are its defaults plus these. */
  edits: Schema.Record(Schema.String, Schema.Record(Schema.String, ArgValue)),
  /** The measured word count, and the story and args it was measured for. */
  words: Schema.NullOr(Schema.Struct({ key: Schema.String, count: Schema.Number })),
  tokens: Schema.Record(Schema.String, Schema.String)
})

/**
 * `StoryArgChanged` and `StoryActionLogged` are the two `StoryMessage`
 * variants. Stories send them, and the shell handles them here.
 */
export const LibraryShellMessage = UiSchema.TaggedEnum({
  StoryArgChanged: { name: Schema.String, value: ArgValue },
  StoryActionLogged: { name: Schema.String, detail: Schema.String },
  ToggledNav: {},
  /** Sent once in the browser: what the URL, active theme and window ask for. */
  Mounted: {
    viewport: Schema.NullOr(ViewportValue),
    narrow: Schema.Boolean,
    colorTheme: UiColorThemeId
  },
  ToggledGroup: { slug: Schema.String, activeGroup: Schema.String },
  PickedColorTheme: { colorTheme: UiColorThemeId },
  SyncedColorTheme: { colorTheme: UiColorThemeId },
  PickedViewport: { viewport: ViewportValue },
  PickedGround: { ground: GroundValue },
  ToggledReducedMotion: {},
  ResetArgs: {},
  Measured: {
    key: Schema.String,
    count: Schema.Number,
    tokens: Schema.Record(Schema.String, Schema.String)
  }
})
export type LibraryShellMessage = typeof LibraryShellMessage.Type

const specUrl = (spec: string): string =>
  /^https?:\/\//.test(spec)
    ? spec
    : `https://github.com/OpenAgentsInc/openagents/blob/main/docs/design/${spec}`

/** Below this width the tree starts closed and the inspector is hidden (see library.css). */
const narrowWidth = 900

/** At or below this width the mark sits in the bar and the frame is the 390 one (see library.css). */
const phoneWidth = 480

/**
 * Reads `?viewport=390`, `?theme=arcade` (or active document theme) and window
 * width once the shell is in a browser.
 */
const readLocation = Subscription.make(
  "library/location",
  Stream.fromEffect(
    Effect.sync(() => {
      const search = typeof window === "undefined"
        ? null
        : new URLSearchParams(window.location.search)
      const rawViewport = search === null ? Number.NaN : Number(search.get("viewport"))
      const queryTheme = search?.get("theme")
      const colorTheme: UiColorThemeId = isUiColorThemeId(queryTheme)
        ? queryTheme
        : getActiveColorTheme()
      const phone = typeof window !== "undefined" && window.innerWidth <= phoneWidth
      return LibraryShellMessage.Mounted({
        viewport: viewports.find((viewport) => viewport === rawViewport) ?? (phone ? 390 : null),
        narrow: typeof window !== "undefined" && window.innerWidth < narrowWidth,
        colorTheme
      })
    })
  )
)

const watchColorTheme = ColorThemeSubscription((spec) =>
  LibraryShellMessage.SyncedColorTheme({ colorTheme: spec.id })
)

const storyKey = (file: StoryFile, story: Story): string => `${file.id}/${story.slug}`

const measureKey = (
  id: string,
  args: StoryArgs,
  viewport: Viewport,
  colorTheme: UiColorThemeId
): string => `${id}?${JSON.stringify(args)}&${viewport}&${colorTheme}`

/**
 * Reads the rendered canvas after the frame paints: the story's word count,
 * and the computed values of the design tokens. Keyed on the story, its args,
 * viewport and active color theme, so it runs again whenever any changes.
 */
const measureCanvas = (key: string) =>
  Subscription.make("library/measure", key, (measured) =>
    Stream.fromEffect(
      Effect.sleep("60 millis").pipe(
        Effect.map(() => {
          const frame = typeof document === "undefined"
            ? null
            : document.querySelector(`[${libraryFrameAttribute}]`)
          const tokens: Record<string, string> = {}
          if (frame !== null && typeof getComputedStyle === "function") {
            const style = getComputedStyle(frame)
            for (const name of libraryTokenNames) {
              const value = style.getPropertyValue(name).trim()
              if (value !== "") tokens[name] = value
            }
          }
          return LibraryShellMessage.Measured({
            key: measured,
            count: frame === null ? 0 : countStoryWords(frame.innerHTML),
            tokens
          })
        })
      )
    ))

const sameTokens = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean => {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name])
}

const matrixAxes = (story: Story): ReadonlyArray<string> =>
  Object.keys(story.matrix?.rows[0]?.cells[0]?.args ?? {})

export const LibraryShell = Html.component({
  name: "LibraryShell",
  props: LibraryShellProps,
  model: LibraryShellModel,
  message: LibraryShellMessage,
  restore: false
}).make({
  init: () => ({
    nav: "auto" as "auto" | "open" | "closed",
    groupToggles: null,
    colorTheme: DEFAULT_COLOR_THEME_ID,
    viewport: 1440 as Viewport,
    ground: "void" as Ground,
    reducedMotion: false,
    edits: {},
    words: null,
    tokens: {}
  }),

  subscriptions: ({ props, model }) => {
    const resolved = resolveStory(props.group ?? undefined, props.component ?? undefined, props.story ?? undefined)
    if (resolved === undefined) return [readLocation, watchColorTheme]
    const id = storyKey(resolved.file, resolved.story)
    return [
      readLocation,
      watchColorTheme,
      measureCanvas(
        measureKey(id, { ...resolved.story.args, ...model.edits[id] }, model.viewport, model.colorTheme)
      )
    ]
  },

  update: {
    StoryArgChanged: ($, { name, value }) => {
      const resolved = resolveStory(
        $.props.group ?? undefined,
        $.props.component ?? undefined,
        $.props.story ?? undefined
      )
      if (resolved === undefined) return $.model
      const id = storyKey(resolved.file, resolved.story)
      return $.evolve({ edits: { ...$.model.edits, [id]: { ...$.model.edits[id], [name]: value } } })
    },
    StoryActionLogged: ($) => $.model,
    ToggledNav: ($) => $.evolve({ nav: $.model.nav === "closed" ? "open" : "closed" }),
    Mounted: ($, { viewport, narrow, colorTheme }) =>
      $.evolve({
        nav: $.model.nav === "auto" ? (narrow ? "closed" : "open") : $.model.nav,
        viewport: viewport ?? $.model.viewport,
        colorTheme
      }).run(ApplyColorThemeCommand.make({ themeId: colorTheme, persist: false })),
    ToggledGroup: ($, { slug, activeGroup }) => {
      const base =
        $.model.groupToggles !== null && $.model.groupToggles.activeGroup === activeGroup
          ? $.model.groupToggles.open
          : {}
      const wasOpen = base[slug] ?? (slug === activeGroup)
      return $.evolve({
        groupToggles: {
          activeGroup,
          open: { ...base, [slug]: !wasOpen }
        }
      })
    },
    PickedColorTheme: ($, { colorTheme }) =>
      $.evolve({ colorTheme }).run(
        ApplyColorThemeCommand.make({ themeId: colorTheme, persist: true })
      ),
    SyncedColorTheme: ($, { colorTheme }) =>
      $.model.colorTheme === colorTheme ? $.model : $.evolve({ colorTheme }),
    PickedViewport: ($, { viewport }) => $.evolve({ viewport }),
    PickedGround: ($, { ground }) => $.evolve({ ground }),
    ToggledReducedMotion: ($) => $.evolve({ reducedMotion: !$.model.reducedMotion }),
    ResetArgs: ($) => {
      const resolved = resolveStory(
        $.props.group ?? undefined,
        $.props.component ?? undefined,
        $.props.story ?? undefined
      )
      if (resolved === undefined) return $.model
      const { [storyKey(resolved.file, resolved.story)]: _dropped, ...rest } = $.model.edits
      return $.evolve({ edits: rest })
    },
    Measured: ($, { key, count, tokens }) =>
      $.evolve({
        words: { key, count },
        tokens: sameTokens($.model.tokens, tokens) ? $.model.tokens : tokens
      })
  },

  view: (h, model) => {
    const props = h.props
    const resolved = resolveStory(props.group ?? undefined, props.component ?? undefined, props.story ?? undefined)
    if (resolved === undefined) {
      return h.div.class("oa-lib-root oa-lib-shell").attrs({ "data-testid": "library-shell" })
    }
    const { file, story } = resolved
    const id = storyKey(file, story)
    const edits = model.edits[id]
    const args: StoryArgs = { ...story.args, ...edits }
    const groupOpenMap =
      model.groupToggles !== null && model.groupToggles.activeGroup === file.groupSlug
        ? model.groupToggles.open
        : {}
    const currentMeasureKey = measureKey(id, args, model.viewport, model.colorTheme)
    const measured = model.words !== null && model.words.key === currentMeasureKey
      ? model.words.count
      : undefined
    const over = measured !== undefined && story.budget !== undefined && measured > story.budget

    const tree = h.ul.class("oa-lib-tree").attrs({ role: "tree", "aria-label": "Components" }).children(
      storyTree.map((entry) => {
        const expanded = groupOpenMap[entry.slug] ?? (entry.slug === file.groupSlug)
        return h.li
          .key(entry.slug)
          .attrs({ role: "treeitem", "aria-expanded": expanded ? "true" : "false" })
          .children(
            h.button
              .class("oa-lib-group-toggle")
              .attrs({
                type: "button",
                "aria-expanded": expanded ? "true" : "false",
                "data-testid": `library-group-${entry.slug}`
              })
              .on(
                "click",
                LibraryShellMessage.ToggledGroup({
                  slug: entry.slug,
                  activeGroup: file.groupSlug
                })
              )
              .children(
                Icon(h, {
                  name: "chevron-right",
                  size: 14,
                  className: "oa-lib-group-chevron"
                }),
                h.span(entry.group)
              ),
            expanded
              ? h.ul.attrs({ role: "group" }).children(
                entry.files.map((item) => {
                  const current = item.id === file.id
                  const showStories = current && item.stories.length > 1
                  return h.li
                    .key(item.slug)
                    .attrs({
                      role: "treeitem",
                      "aria-expanded": showStories ? "true" : undefined
                    })
                    .children(
                      h.a
                        .attrs({
                          href: libraryPath(item),
                          "aria-current": current && story === item.stories[0] ? "page" : undefined,
                          "data-testid": `library-nav-${item.slug}`
                        })
                        .children(item.title),
                      showStories
                        ? h.ul.attrs({ role: "group" }).children(
                          item.stories.map((entryStory) =>
                            h.li.key(entryStory.slug).attrs({ role: "treeitem" }).children(
                              h.a
                                .attrs({
                                  href: libraryPath(item, entryStory),
                                  "aria-current": entryStory === story ? "page" : undefined,
                                  "data-testid": `library-nav-${item.slug}-${entryStory.slug}`
                                })
                                .children(entryStory.name)
                            )
                          )
                        )
                        : null
                    )
                })
              )
              : null
          )
      })
    )

    const chips = h.div.class("oa-lib-chips").children(
      ThemeSwitcher(h, {
        key: "library-color-theme",
        value: model.colorTheme,
        size: "sm",
        testId: "library-color-theme",
        onChange: (colorTheme) => LibraryShellMessage.PickedColorTheme({ colorTheme })
      }),
      h.div.class("oa-lib-chip-group").attrs({ role: "group", "aria-label": "Viewport" }).children(
        viewports.map((viewport) =>
          h.button
            .key(String(viewport))
            .class("oa-lib-chip")
            .attrs({
              type: "button",
              "aria-pressed": viewport === model.viewport ? "true" : "false",
              "data-testid": `library-viewport-${viewport}`
            })
            .on("click", LibraryShellMessage.PickedViewport({ viewport }))
            .children(String(viewport))
        )
      ),
      h.div
        .class("oa-lib-chip-group")
        .attrs({ role: "group", "aria-label": "Ground", "data-optional": "" })
        .children(
          grounds.map((ground) =>
            h.button
              .key(ground)
              .class("oa-lib-chip")
              .attrs({
                type: "button",
                "aria-pressed": ground === model.ground ? "true" : "false",
                "data-testid": `library-ground-${ground}`
              })
              .on("click", LibraryShellMessage.PickedGround({ ground }))
              .children(ground)
          )
        ),
      h.button
        .class("oa-lib-chip")
        .attrs({
          type: "button",
          title: "Reduced motion",
          "aria-label": "Reduced motion",
          "aria-pressed": model.reducedMotion ? "true" : "false",
          "data-glyph": "",
          "data-testid": "library-reduced-motion"
        })
        .on("click", LibraryShellMessage.ToggledReducedMotion())
        .children(
          RingGlyph(h, {
            state: model.reducedMotion ? "idle" : "working",
            size: 12,
            decorative: true
          })
        )
    )

    const inspector = h.aside
      .class("oa-lib-inspector")
      .attrs({ "aria-label": "Inspector", "data-testid": "library-inspector" })
      .children(
        h.div.class("oa-lib-card").children(
          h.p.class("oa-lib-pair").children(
            h.span(story.name),
            h.span.attrs({ "data-testid": "library-status" }).children(file.status)
          ),
          Object.keys(file.controls).length > 0 ? h.hr.class("oa-lib-card-rule") : null,
          ControlsPanel(h, {
            file,
            args,
            locked: matrixAxes(story),
            onChange: (name, value) => LibraryShellMessage.StoryArgChanged({ name, value })
          }),
          h.hr.class("oa-lib-card-rule"),
          h.p
            .class("oa-lib-pair")
            .attrs({ "data-over": over ? "true" : undefined, "data-testid": "library-words" })
            .children(
              h.span("Words"),
              h.span(
                story.budget === undefined
                  ? (measured === undefined ? "" : String(measured))
                  : `${measured === undefined ? "–" : String(measured)} / ${story.budget}`
              )
            ),
          file.tokens.length > 0
            ? h.ul.class("oa-lib-token-list").attrs({ "aria-label": "Tokens" }).children(
              file.tokens.map((token) => h.li.key(token).children(h.code(token)))
            )
            : null,
          file.spec !== undefined
            ? h.a
              .class("oa-lib-link")
              .attrs({
                href: specUrl(file.spec),
                target: "_blank",
                rel: "noopener noreferrer",
                "data-testid": "library-spec"
              })
              .children("Spec")
            : null,
          edits !== undefined && Object.keys(edits).length > 0
            ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "sm",
              onClick: LibraryShellMessage.ResetArgs(),
              attrs: { "data-testid": "library-reset" },
              children: "Reset"
            })
            : null
        )
      )

    const isNonDefaultStory = story !== file.stories[0]
    const breadcrumb = h.nav
      .class("oa-lib-breadcrumb")
      .attrs({ "aria-label": "Breadcrumb", "data-testid": "library-breadcrumb" })
      .children(
        h.ol.class("oa-lib-breadcrumb-list").children(
          h.li.class("oa-lib-breadcrumb-item").attrs({ "data-crumb": "root" }).children(
            h.a
              .class("oa-lib-breadcrumb-link")
              .attrs({ href: "/library", "data-testid": "library-crumb-root" })
              .children("Library")
          ),
          h.li
            .class("oa-lib-breadcrumb-sep")
            .attrs({ "aria-hidden": "true", "data-crumb": "root" })
            .children(Icon(h, { name: "chevron-right", size: 14 })),
          h.li.class("oa-lib-breadcrumb-item").attrs({ "data-crumb": "group" }).children(
            h.a
              .class("oa-lib-breadcrumb-link")
              .attrs({
                href: `/library/${file.groupSlug}`,
                "data-testid": "library-crumb-group"
              })
              .children(file.group)
          ),
          h.li
            .class("oa-lib-breadcrumb-sep")
            .attrs({ "aria-hidden": "true", "data-crumb": "group" })
            .children(Icon(h, { name: "chevron-right", size: 14 })),
          h.li.class("oa-lib-breadcrumb-item oa-lib-breadcrumb-current").children(
            isNonDefaultStory
              ? h.a
                .class("oa-lib-breadcrumb-link oa-lib-breadcrumb-component")
                .attrs({ href: libraryPath(file), "data-testid": "library-crumb-component" })
                .children(
                  h.h1.class("oa-lib-title").attrs({ "data-testid": "library-title" }).children(file.title)
                )
              : h.h1
                .class("oa-lib-title")
                .attrs({ "aria-current": "page", "data-testid": "library-title" })
                .children(file.title)
          ),
          isNonDefaultStory
            ? h.li
              .class("oa-lib-breadcrumb-sep")
              .attrs({ "aria-hidden": "true" })
              .children(Icon(h, { name: "chevron-right", size: 14 }))
            : null,
          isNonDefaultStory
            ? h.li.class("oa-lib-breadcrumb-item oa-lib-breadcrumb-story").children(
              h.span
                .class("oa-lib-breadcrumb-story-name")
                .attrs({ "aria-current": "page", "data-testid": "library-crumb-story" })
                .children(story.name)
            )
            : null
        )
      )

    return h.div
      .class("oa-lib-root oa-lib-shell")
      .attrs({
        "data-testid": "library-shell",
        "data-story": id,
        "data-theme": "dark",
        "data-color-theme": model.colorTheme
      })
      .children(
        h.nav
          .class("oa-lib-nav")
          .attrs({ "aria-label": "Library", "data-open": model.nav })
          .children(
            h.button
              .class("oa-lib-ring-toggle")
              .attrs({
                type: "button",
                title: "Navigation",
                "aria-label": "Navigation",
                "aria-expanded": model.nav === "closed" ? "false" : "true",
                "data-testid": "library-nav-toggle"
              })
              .on("click", LibraryShellMessage.ToggledNav())
              .children(OpenAgentsMark(h, { variant: "glyph", size: 20, className: "oa-lib-mark" })),
            tree
          ),
        h.main.class("oa-lib-main").children(
          h.header.class("oa-lib-bar").children(
            breadcrumb,
            chips
          ),
          h.div.class("oa-lib-scroll").children(
            LibraryCanvas(h, {
              file,
              story,
              args,
              viewport: model.viewport,
              ground: model.ground,
              reducedMotion: model.reducedMotion,
              tokens: model.tokens
            })
          )
        ),
        inspector
      )
  }
})
