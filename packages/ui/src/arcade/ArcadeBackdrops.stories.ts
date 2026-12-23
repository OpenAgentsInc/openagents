import { InlinePair } from "../InlinePair.ts"
import { control, defineStories } from "../library/story.ts"
import {
  ArcadeCityBackground,
  ArcadeSplashDissolve,
  ArcadeSpotlight
} from "./ArcadeBackdrops.ts"

export default defineStories({
  group: "Patterns",
  title: "ArcadeSpotlight",
  covers: ["ArcadeSpotlight", "ArcadeCityBackground", "ArcadeSplashDissolve"],
  spec: "COMPONENT-LIBRARY.md",
  status: "stable",
  tokens: ["--oa-void", "--oa-arcade-veil", "--oa-arcade-corner", "--oa-font-accent"],
  args: {
    mode: control.select(["spotlight", "city", "splash"], "spotlight")
  },
  render: (h, args, ctx) => {
    if (args.mode === "city") {
      return ArcadeCityBackground(h, {
        testId: "story-arcade-city",
        children: InlinePair(h, { primary: "Sector 04", muted: "Online" })
      })
    }
    if (args.mode === "splash") {
      return ArcadeSplashDissolve(h, {
        wordmark: "Arcade",
        onComplete: ctx.action("dissolved"),
        testId: "story-arcade-splash"
      })
    }
    return ArcadeSpotlight(h, {
      testId: "story-arcade-spotlight",
      children: InlinePair(h, { primary: "Stage ready", muted: "Active" })
    })
  },
  stories: {
    Spotlight: {
      args: { mode: "spotlight" },
      play: ({ play, Locator }) => play.expect(Locator.testId("story-arcade-spotlight")).toExist()
    },
    CityBackdrop: {
      args: { mode: "city" }
    },
    SplashDissolve: {
      args: { mode: "splash" }
    }
  },
  budget: { words: 4 }
})
