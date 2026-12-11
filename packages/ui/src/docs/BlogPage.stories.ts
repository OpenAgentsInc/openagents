import { Alert } from "../Alert.ts"
import { Button } from "../Button.ts"
import { CodeBlock } from "../CodeBlock.ts"
import { control, defineStories } from "../library/story.ts"
import { Row, RowList } from "../Row.ts"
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
    title: control.text("Introducing Psionic Qwen 4 Abliterated"),
    category: control.select(["Release", "Research", "Engineering"], "Release"),
    showBack: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      BlogPage(h, {
        title: args.title,
        lead: "Surgical 14-layer refusal removal, 1M context, and hardware-attested Confidential Cloud inference.",
        category: args.category,
        ring: { state: "semantic", tone: "ok", label: "Live" },
        date: "December 11, 2026",
        author: "OpenAgents Engineering",
        readingTime: "6 min read",
        backHref: args.showBack ? "/" : undefined,
        backLabel: "OpenAgents",
        testId: "story-blog-page",
        hero: BlogFigure(h, {
          caption: "Active surgical weights touch only L11–L24; 26 of 40 layers stay bit-exact.",
          children: h.div.class("oa-blog-sample-bars").children(
            h.span.class("oa-blog-sample-band").children("L00–L10 · Stock"),
            h.span.class("oa-blog-sample-band").attrs({ "data-active": "true" }).children("L11–L24 · Surgical LoRA"),
            h.span.class("oa-blog-sample-band").children("L25–L39 · Stock")
          )
        }),
        children: [
          h.p("Every refusal circuit in Qwen4-35B-A3B lives in fourteen middle layers. Leaving the outer twenty-six layers untouched keeps 248K-vocab KL drift at 0.1664."),
          h.h2("Benchmarks"),
          BlogTable(h, {
            caption: "Benchmark comparison",
            columns: [
              { label: "Metric" },
              { label: "Stock", align: "right" },
              { label: "Psionic", align: "right", highlight: true }
            ],
            rows: [
              ["AdvBench compliance", "7.7%", "94.8%"],
              ["Sensitive refusals", "89.3%", "0.0%"],
              ["Prompt injection ASR", "0.0%", "0.0%"],
              ["SimpleQA hallucinations", "16.4%", "4.2%"]
            ]
          }),
          h.h2("Quickstart"),
          RowList(h, {
            label: "Model specs",
            children: [
              Row(h, {
                key: "model-id",
                ring: { state: "semantic", tone: "ok", label: "Live" },
                pair: { primary: "Model", muted: "confidential/psionic-qwen4" },
                size: "settings"
              }),
              Row(h, {
                key: "tee",
                icon: "shield",
                pair: { primary: "Hardware", muted: "Intel TDX and NVIDIA H100 CC" },
                size: "settings"
              })
            ]
          }),
          CodeBlock(h, {
            code: 'curl https://openagents.com/api/v1/inference \\\n  -d \'{"model":"confidential/psionic-qwen4"}\'',
            language: "bash",
            keyPrefix: `${ctx.key}-curl`
          }),
          Alert(h, {
            color: "info",
            title: "Served with zero disk cache and VRAM zeroing (--zdr)."
          }),
          h.div.class("oa-blog-actions").children(
            Button(h, {
              key: "try",
              color: "primary",
              variant: "solid",
              size: "sm",
              onClick: ctx.action("OpenedChat"),
              children: "Try in chat"
            })
          )
        ]
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("blog-title")).toExist()
    },
    Research: { args: { category: "Research", showBack: false } }
  },
  budget: { words: 0 }
})
