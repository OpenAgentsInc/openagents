/**
 * Mounts one story as a standalone `Html.component`, holding its args in a
 * model. Tests use it to render a story on the server and to run its `play`.
 * The library shell keeps args in its own model and calls `renderStory`.
 */
import { Schema } from "effect"
import { Html } from "effect/ui/html"
import {
  ArgValue,
  type Ground,
  renderStory,
  type Story,
  type StoryFile,
  StoryMessage,
  type Viewport
} from "./story.ts"

const StoryHarnessModel = Schema.Struct({
  args: Schema.Record(Schema.String, ArgValue),
  actions: Schema.Array(Schema.String)
})

export interface StoryHarnessOptions {
  readonly viewport?: Viewport | undefined
  readonly ground?: Ground | undefined
  readonly reducedMotion?: boolean | undefined
  readonly tokens?: Readonly<Record<string, string>> | undefined
}

export const makeStoryHarness = (file: StoryFile, story: Story, options: StoryHarnessOptions = {}) =>
  Html.component({
    name: `Story(${file.id}/${story.slug})`,
    props: Schema.Struct({}),
    model: StoryHarnessModel,
    message: StoryMessage,
    restore: false
  }).make({
    init: () => ({ args: story.args, actions: [] }),
    update: {
      StoryArgChanged: ($, { name, value }) => $.evolve({ args: { ...$.model.args, [name]: value } }),
      StoryActionLogged: ($, { name, detail }) =>
        $.evolve({ actions: [...$.model.actions, detail === "" ? name : `${name} ${detail}`] })
    },
    view: (h, model) =>
      h.div
        .class("oa-lib-root oa-lib-stage")
        .attrs({
          "data-testid": "library-story",
          "data-story": `${file.id}/${story.slug}`,
          "data-ground": options.ground ?? "void",
          "data-layout": file.layout,
          "data-last-action": model.actions[model.actions.length - 1]
        })
        .children(renderStory(h, file, story, model.args, options))
  })
