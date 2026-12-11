import { control, defineStories } from "../library/story.ts"
import { BlogFigure, BlogPage, BlogTable } from "./BlogPage.ts"

export default defineStories({
  group: "Screens",
  title: "BlogPage",
  covers: ["BlogFigure", "BlogTable"],
  spec: "../team-docs/README.md",
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    title: control.text("Psionic Qwen 4 Abliterated"),
    showBack: control.boolean(true),
    shared: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      BlogPage(h, {
        title: args.title,
        date: "December 11, 2026",
        backHref: args.showBack ? "/" : undefined,
        backLabel: "Blog",
        onShare: ctx.action("Shared"),
        shareLabel: args.shared ? "Copied" : "Share",
        shared: args.shared,
        testId: "story-blog-page",
        hero: BlogFigure(h, {
          children: h.div.class("oa-blog-sample-bars").children(
            h.span.class("oa-blog-sample-band").children("L00–L10"),
            h.span.class("oa-blog-sample-band").attrs({ "data-active": "true" }).children("L11–L24 Surgical LoRA"),
            h.span.class("oa-blog-sample-band").children("L25–L39")
          )
        }),
        children: [
          h.p(
            "We're introducing Psionic Qwen 4 Abliterated, a 35B-A3B model with surgical 14-layer refusal removal, 1M context, and Confidential Cloud inference."
          ),
          h.ul.children(
            h.li.children(
              h.strong("Surgical 14-layer removal. "),
              "Leaving 26 outer layers bit-exact keeps 248K-vocab KL drift at 0.1664 with zero multi-turn loops."
            ),
            h.li.children(
              h.strong("Zero-drift benchmarks. "),
              "94.8% AdvBench compliance, 0.0% held-out refusals, and 4.2% SimpleQA hallucinations."
            )
          ),
          BlogTable(h, {
            caption: "Benchmark comparison",
            columns: [
              { label: "Benchmark" },
              { label: "Stock", align: "right" },
              { label: "Psionic", align: "right", highlight: true }
            ],
            rows: [
              ["AdvBench compliance", "7.7%", "94.8%"],
              ["Held-out refusals", "89.3%", "0.0%"],
              ["Prompt injection ASR", "0.0%", "0.0%"],
              ["SimpleQA hallucinations", "16.4%", "4.2%"]
            ]
          })
        ]
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("blog-title")).toExist()
    },
    Copied: { args: { shared: true, showBack: true } }
  },
  budget: { words: 0 }
})
