import { control, defineStories } from "./library/story.ts"
import { RingGlyph } from "./RingGlyph.ts"

export default defineStories({
  group: "Primitives",
  title: "RingGlyph",
  spec: "COMPONENT-LIBRARY.md#41-ringglyph",
  status: "stable",
  tokens: [
    "--oa-ink-faint",
    "--oa-ink-muted",
    "--oa-ink-body",
    "--oa-ink-primary",
    "--oa-sem-ok",
    "--oa-sem-alert",
    "--oa-sem-info",
    "--oa-sem-warn",
    "--oa-dur-ring",
    "--oa-dur-base",
    "--oa-ease"
  ],
  args: {
    state: control.select(["idle", "working", "active", "semantic", "person", "phase", "mark"], "idle"),
    tone: control.select(["ok", "alert", "info", "warn"], "ok"),
    size: control.select([10, 12, 14], 10),
    activeForm: control.select(["dot", "ring"], "dot"),
    phases: control.select([1, 2, 3], 1),
    settled: control.boolean(false)
  },
  render: (h, args) => RingGlyph(h, args),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Idle")).toExist()
    },
    Working: {
      args: { state: "working" },
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Working")).toExist()
    },
    Active: { args: { state: "active" } },
    ActiveRing: { args: { state: "active", activeForm: "ring" } },
    Connected: {
      args: { state: "semantic", tone: "ok" },
      play: ({ play, Locator }) => play.expect(Locator.attr("aria-label", "Connected")).toExist()
    },
    Failed: { args: { state: "semantic", tone: "alert" } },
    Subagent: { args: { state: "semantic", tone: "info" } },
    Waiting: { args: { state: "semantic", tone: "warn" } },
    Person: { args: { state: "person" } },
    Phase: { args: { state: "phase", phases: 3, size: 14 } },
    Done: { args: { settled: true } },
    Mark: { args: { state: "mark", size: 14 } },
    Matrix: { matrix: { state: "*", size: "*" } },
    Tones: { args: { state: "semantic" }, matrix: { tone: "*", size: "*" } },
    Phases: { args: { state: "phase" }, matrix: { phases: "*", size: "*" } }
  },
  budget: { words: 0 }
})
