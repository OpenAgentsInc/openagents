import { TuiFrame, TuiFrameView, TuiTextAttr, type TuiCapturedFrame } from "./TuiFrame.ts"
import { control, defineStories } from "./library/story.ts"

const buildSampleFrame = (cols: number, mode: "status" | "diff"): TuiCapturedFrame => {
  const inner = Math.max(20, cols - 4)
  const pad = (text: string): string =>
    text.length >= inner ? text.slice(0, inner) : text + " ".repeat(inner - text.length)
  const rule = `+${"-".repeat(inner + 2)}+`

  if (mode === "diff") {
    return {
      cols,
      rows: 6,
      cursor: [2, 3],
      lines: [
        { spans: [{ text: rule, fg: [110, 118, 129, 255] }] },
        {
          spans: [
            { text: "| ", fg: [110, 118, 129, 255] },
            { text: pad("Edit packages/ui/src/TuiFrame.ts (+4 -1)"), attrs: TuiTextAttr.BOLD },
            { text: " |", fg: [110, 118, 129, 255] }
          ]
        },
        {
          spans: [
            { text: "| ", fg: [110, 118, 129, 255] },
            { text: pad("- const mode = \"legacy\""), fg: [248, 113, 113, 255], bg: [45, 12, 16, 255] },
            { text: " |", fg: [110, 118, 129, 255] }
          ]
        },
        {
          spans: [
            { text: "| ", fg: [110, 118, 129, 255] },
            { text: pad("+ const mode = \"darklit\""), fg: [74, 222, 128, 255], bg: [10, 42, 22, 255] },
            { text: " |", fg: [110, 118, 129, 255] }
          ]
        },
        {
          spans: [
            { text: "| ", fg: [110, 118, 129, 255] },
            { text: pad("  export { TuiFrame }"), attrs: TuiTextAttr.DIM },
            { text: " |", fg: [110, 118, 129, 255] }
          ]
        },
        { spans: [{ text: rule, fg: [110, 118, 129, 255] }] }
      ]
    }
  }

  return {
    cols,
    rows: 5,
    cursor: [4, 2],
    lines: [
      { spans: [{ text: rule, fg: [110, 118, 129, 255] }] },
      {
        spans: [
          { text: "| ", fg: [110, 118, 129, 255] },
          { text: pad("Psionic Code v0.4.1  [darklit]"), attrs: TuiTextAttr.BOLD },
          { text: " |", fg: [110, 118, 129, 255] }
        ]
      },
      {
        spans: [
          { text: "| ", fg: [110, 118, 129, 255] },
          { text: pad("> /model  Glimmer 1.5 Local  112 tok/s"), fg: [125, 211, 252, 255] },
          { text: " |", fg: [110, 118, 129, 255] }
        ]
      },
      {
        spans: [
          { text: "| ", fg: [110, 118, 129, 255] },
          { text: pad("mode: default   ctx: 14.2k / 128k"), attrs: TuiTextAttr.DIM },
          { text: " |", fg: [110, 118, 129, 255] }
        ]
      },
      { spans: [{ text: rule, fg: [110, 118, 129, 255] }] }
    ]
  }
}

export default defineStories({
  group: "Primitives",
  title: "TuiFrame",
  covers: ["TuiFrame", "TuiFrameView"],
  spec: "COMPONENT-LIBRARY.md#429-code-surfaces-codeblock-diffview-fileeditor",
  status: "stable",
  budget: { words: 6 },
  tokens: ["--oa-void", "--oa-surface-0", "--oa-hairline", "--oa-radius-card", "--text-code"],
  args: {
    scene: control.select(["status", "diff"], "status"),
    cols: control.select([56, 72], 56),
    showHeader: control.boolean(true),
    showCursor: control.boolean(false),
    interactive: control.boolean(true)
  },
  render: (h, args, ctx) =>
    TuiFrame(h, {
      key: `${ctx.key}-tui`,
      props: {
        frame: buildSampleFrame(args.cols, args.scene),
        title: "Psionic TUI",
        modeLabel: "Live",
        themeLabel: "darklit",
        showHeader: args.showHeader,
        showCursor: args.showCursor,
        interactive: args.interactive,
        testId: "story-tui-frame"
      }
    }),
  stories: {
    Default: {},
    DiffCellBuffer: { args: { scene: "diff", showCursor: true } },
    BareViewport: {
      args: { showHeader: false },
      render: (h, args) =>
        TuiFrameView(h, {
          frame: buildSampleFrame(args.cols, args.scene),
          showHeader: false,
          testId: "story-tui-frame-bare"
        })
    }
  }
})
