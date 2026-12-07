import { InspectorCard } from "./InspectorCard.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "InspectorCard",
  spec: "COMPONENT-LIBRARY.md#417-inspectorcard",
  status: "stable",
  tokens: [
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-radius-card",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-dur-base"
  ],
  args: {
    name: control.text("GitHub"),
    ring: control.select(["idle", "working", "ok", "alert", "info", "warn"], "ok"),
    bullets: control.select([0, 2, 4], 4),
    done: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const all = ["Reads your repositories", "Opens pull requests", "Comments on issues", "Runs on every push"] as const
    return InspectorCard(h, {
      name: args.name,
      ring: args.ring === "idle" || args.ring === "working"
        ? { state: args.ring }
        : { state: "semantic", tone: args.ring },
      bullets: args.bullets === 0 ? [] : args.bullets === 2 ? [all[0], all[1]] : all,
      summary: "Connected as @atlantispleb since March.",
      action: {
        label: args.done ? "Added" : "Connect",
        done: args.done,
        disabled: args.disabled,
        onPress: ctx.set("done", !args.done)
      },
      testId: "inspector"
    })
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("inspector")).toHaveAttribute("aria-label", "GitHub")
    },
    Connects: {
      play: ({ play, Locator }) => play.click(Locator.className("oa-inspector-card-action"))
    },
    Added: { args: { done: true } },
    Working: { args: { ring: "working", name: "Build agent" } },
    Failed: { args: { ring: "alert" } },
    Short: { args: { bullets: 0 } },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { ring: "*", done: "*" } }
  },
  budget: { words: 35 }
})
