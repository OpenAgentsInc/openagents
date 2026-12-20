import { STORY_RENDERED } from "storybook/internal/core-events"
import { addons } from "storybook/internal/manager-api"
import { registerDarklitLintAddon } from "./addons/addon-darklit-lint/register.ts"
import { registerEffectMvuAddon } from "./addons/addon-effect-mvu/register.ts"
import { darklitStorybookTheme } from "./theme.ts"

registerEffectMvuAddon()
registerDarklitLintAddon()

addons.setConfig({
  theme: darklitStorybookTheme,
  sidebar: {
    showRoots: true
  },
  toolbar: {
    title: { hidden: true },
    zoom: { hidden: true },
    eject: { hidden: true },
    copy: { hidden: true },
    fullscreen: { hidden: false }
  }
})

addons.register("openagents/manager-chrome", (api) => {
  const syncDocumentChrome = () => {
    const state = api.getUrlState()
    if (typeof document !== "undefined") {
      document.documentElement.dataset["oaViewMode"] = state.viewMode ?? "story"
      const current = api.getCurrentStoryData()
      document.title = current?.title
        ? `${current.title.split("/").pop() ?? current.title} — OpenAgents UI`
        : "OpenAgents UI"
    }
  }

  const channel = addons.getChannel()
  channel.on(STORY_RENDERED, syncDocumentChrome)
  syncDocumentChrome()
})
