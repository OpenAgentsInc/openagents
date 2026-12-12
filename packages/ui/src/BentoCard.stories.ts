import { Effect } from "effect"
import {
  BentoCard,
  BentoCodeWindow,
  BentoDeviceFrame,
  BentoFeedPreview,
  BentoMetricSpark,
  BentoNodeCluster
} from "./BentoCard.ts"
import { InlinePair } from "./InlinePair.ts"
import { control, defineStories } from "./library/story.ts"

const sampleCodeLines = [
  "import { Effect } from \"effect\"",
  "import { Agent } from \"@openagentsinc/agent\"",
  "",
  "export const deploy = Effect.gen(function*() {",
  "  const run = yield* Agent.start({ repo: \"web\" })",
  "  return yield* run.verify()",
  "})"
] as const

export default defineStories({
  group: "Primitives",
  title: "BentoCard",
  covers: [
    "BentoCodeWindow",
    "BentoDeviceFrame",
    "BentoMetricSpark",
    "BentoNodeCluster",
    "BentoFeedPreview"
  ],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-radius-card",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok"
  ],
  args: {
    eyebrow: control.text("Performance"),
    title: control.text("Sub-second builds"),
    summary: control.text("Incremental checks run locally before every push."),
    tone: control.select(["surface-1", "surface-0", "void"], "surface-1"),
    mediaPosition: control.select(["bottom", "top", "inset"], "bottom"),
    corners: control.select(["default", "tl", "tr", "bl", "br", "left", "right", "top", "bottom", "all"], "default"),
    padding: control.select(["compact", "default", "spacious"], "default"),
    align: control.select(["start", "center"], "start"),
    interactive: control.boolean(false),
    selected: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: "380px" }).children(
      BentoCard(h, {
        eyebrow: args.eyebrow === "" ? undefined : args.eyebrow,
        title: args.title,
        summary: args.summary === "" ? undefined : args.summary,
        tone: args.tone,
        mediaPosition: args.mediaPosition,
        corners: args.corners,
        padding: args.padding,
        align: args.align,
        interactive: args.interactive,
        selected: args.selected,
        ring: { state: "semantic", tone: "ok" },
        onPress: args.interactive ? ctx.set("selected", !args.selected) : undefined,
        media: BentoMetricSpark(h, {
          points: [22, 34, 28, 48, 62, 74, 88],
          tone: "ok",
          labels: ["00:00", "06:00", "12:00", "Now"]
        }),
        testId: "bento-card"
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-card")).toExist()
    },
    MetricSpark: {
      render: (h, args) =>
        h.div.style({ width: "100%", maxWidth: "360px" }).children(
          BentoCard(h, {
            eyebrow: "Latency",
            title: "Cold start",
            metric: { value: "14 ms", delta: "-32%", tone: "ok" },
            summary: "Median edge dispatch across active regions.",
            tone: args.tone,
            corners: "tr",
            media: BentoMetricSpark(h, {
              points: [42, 38, 54, 46, 68, 76, 94],
              kind: "bars",
              tone: "ok",
              labels: ["Mon", "Wed", "Fri", "Sun"]
            }),
            testId: "bento-metric-card"
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.text("14 ms")).toExist()
    },
    CodeWindow: {
      render: (h, args) =>
        h.div.style({ width: "100%", maxWidth: "420px" }).children(
          BentoCard(h, {
            eyebrow: "SDK",
            title: "Typed workflows",
            summary: "Compose agent steps with Effect schemas and layers.",
            icon: "code",
            tone: args.tone,
            corners: "right",
            mediaPosition: "inset",
            media: BentoCodeWindow(h, {
              tabs: [
                { name: "deploy.ts", active: true },
                { name: "agent.ts" }
              ],
              lines: sampleCodeLines
            }),
            testId: "bento-code-card"
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-code-card")).toExist()
    },
    DeviceFrame: {
      render: (h, args) =>
        h.div.style({ width: "100%", maxWidth: "360px" }).children(
          BentoCard(h, {
            eyebrow: "Mobile",
            title: "Pocket threads",
            summary: "Approve runs and review diffs from anywhere.",
            icon: "smartphone",
            tone: args.tone,
            corners: "left",
            align: "center",
            media: BentoDeviceFrame(h, {
              header: "Release run",
              ring: { state: "working" },
              rows: [
                { label: "Typecheck", value: "1.4s", ring: { state: "semantic", tone: "ok" } },
                { label: "Unit suite", value: "3.1s", ring: { state: "semantic", tone: "ok" } },
                { label: "Deploy edge", value: "live", ring: { state: "working" } }
              ],
              footerLabel: "Ask anything"
            }),
            testId: "bento-device-card"
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-device-card")).toExist()
    },
    NodeCluster: {
      render: (h, args) =>
        h.div.style({ width: "100%", maxWidth: "380px" }).children(
          BentoCard(h, {
            eyebrow: "Security",
            title: "Isolated sandboxes",
            summary: "Keys stay local while workers run scoped tasks.",
            icon: "shield",
            tone: args.tone,
            media: BentoNodeCluster(h, {
              centerIcon: "shield",
              nodes: [
                { label: "GitHub", icon: "git-branch" },
                { label: "Vault", icon: "lock" },
                { label: "Runner", ring: { state: "semantic", tone: "ok" } },
                { label: "Audit", ring: { state: "semantic", tone: "info" } }
              ]
            }),
            testId: "bento-cluster-card"
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-cluster-card")).toExist()
    },
    ActivityFeed: {
      render: (h, args) =>
        h.div.style({ width: "100%", maxWidth: "420px" }).children(
          BentoCard(h, {
            eyebrow: "Releases",
            title: "Push to ship",
            summary: "Every verified commit updates desktop and web.",
            tone: args.tone,
            mediaPosition: "top",
            corners: "tl",
            media: BentoFeedPreview(h, {
              items: [
                { label: "main", detail: "bento primitives", meta: "2m", ring: { state: "semantic", tone: "ok" } },
                { label: "staging", detail: "darklit shell", meta: "14m", ring: { state: "working" } },
                { label: "canary", detail: "edge worker", meta: "1h", ring: { state: "idle" } }
              ]
            }),
            testId: "bento-feed-card"
          })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("bento-feed-card")).toExist()
    },
    Interactive: {
      args: { interactive: true, selected: false, title: "Select tile", eyebrow: "Action", summary: "Press to toggle selection." },
      play: ({ play, Locator }) =>
        play.click(Locator.testId("bento-card")).pipe(
          Effect.andThen(play.expect(Locator.testId("bento-card")).toHaveAttribute("data-selected", "true"))
        )
    },
    CompactStat: {
      render: (h) =>
        h.div.style({ width: "100%", maxWidth: "280px" }).children(
          BentoCard(h, {
            eyebrow: "Credits",
            title: "Balance",
            metric: { value: "$48.72", delta: "active", tone: "info" },
            padding: "compact",
            corners: "all",
            footer: InlinePair(h, { primary: "Plan", muted: "Pro" }),
            action: { label: "Inspect", href: "/library" },
            testId: "bento-stat-card"
          })
        ),
      budget: { words: 12 },
      play: ({ play, Locator }) => play.expect(Locator.text("$48.72")).toExist()
    },
    Matrix: {
      matrix: { tone: "*", mediaPosition: ["bottom", "top"] }
    }
  },
  budget: { words: 24 }
})
