import { Effect } from "effect"
import { ExternalLink } from "./ExternalLink.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "ExternalLink",
  covers: ["ExternalLink"],
  status: "stable",
  tokens: ["--oa-ink-muted", "--oa-ink-primary"],
  args: {
    label: control.text("GitHub"),
    href: control.text("https://github.com/OpenAgentsInc/openagents")
  },
  render: (h, args, ctx) =>
    ExternalLink(h, {
      href: args.href,
      className: "oa-landing-nav-link",
      attrs: { "data-testid": "story-external-link" },
      onClick: ctx.action("OpenedExternalLink"),
      children: args.label
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          const link = Locator.testId("story-external-link")
          yield* play.expect(link).toExist()
          yield* play.expect(link).toHaveAttribute("target", "_blank")
          yield* play.expect(link).toHaveAttribute("rel", "noopener noreferrer")
        })
    },
    Documentation: {
      args: {
        label: "OpenAgents on GitHub",
        href: "https://github.com/OpenAgentsInc/openagents"
      }
    }
  },
  budget: { words: 6 }
})
