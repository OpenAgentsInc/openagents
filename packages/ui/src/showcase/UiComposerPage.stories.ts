import { defineStories } from "../library/story.ts"
import { UiComposerPage } from "./UiComposerPage.ts"

/**
 * The legacy composer showcase page, mounted whole so that it is reachable from
 * the library while its parts are ported to per-component stories. Delete
 * this file when the last part has its own stories.
 */
export default defineStories({
  group: "Screens",
  title: "Composer",
  status: "deprecated",
  layout: "fill",
  render: (h, _args, ctx) =>
    UiComposerPage(h, {
      key: ctx.key,
      props: { theme: "dark" },
      onEmit: { RequestedToggleTheme: () => ctx.action("Theme") }
    }),
  stories: { Default: {} }
})
