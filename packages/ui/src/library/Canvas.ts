/**
 * The canvas: one story (or its matrix) on the chosen ground, inside a frame
 * as wide as the chosen viewport.
 */
import type { Html } from "effect/ui/html"
import type { UiSlot } from "../types.ts"
import {
  type Ground,
  renderStory,
  type Story,
  type StoryArgs,
  type StoryFile,
  type StoryH,
  type Viewport
} from "./story.ts"

export interface LibraryCanvasOptions {
  readonly file: StoryFile
  readonly story: Story
  readonly args: StoryArgs
  readonly viewport: Viewport
  readonly ground: Ground
  readonly reducedMotion: boolean
  readonly tokens: Readonly<Record<string, string>>
}

/** The attribute the shell reads to count words and resolve tokens. */
export const libraryFrameAttribute = "data-library-frame"

/**
 * `Msg` must include the two `StoryMessage` variants, with the same fields.
 * The story is written against `StoryMessage` alone, so the node is widened
 * here, in one place. A story needs no services, so the result is typed with
 * no requirements and the shell stays mountable anywhere.
 */
export const LibraryCanvas = <Msg>(h: Html.H<Msg>, options: LibraryCanvasOptions) => {
  const { file, story } = options
  const id = `${file.id}/${story.slug}`
  const node = renderStory(h as unknown as StoryH, file, story, options.args, {
    key: id,
    viewport: options.viewport,
    ground: options.ground,
    reducedMotion: options.reducedMotion,
    tokens: options.tokens
  }) as unknown as UiSlot<Msg>
  return h.div
    .class("oa-lib-frame")
    .attrs({
      [libraryFrameAttribute]: id,
      "data-viewport": String(options.viewport),
      "data-testid": "library-canvas"
    })
    .children(
      h.div
        .key(id)
        .class("oa-lib-stage")
        .attrs({
          "data-ground": options.ground,
          "data-layout": story.matrix === undefined ? file.layout : "centered",
          "data-reduced-motion": options.reducedMotion ? "true" : undefined
        })
        .children(node)
    )
}
