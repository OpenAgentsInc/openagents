import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  computeTuiSpanStyle,
  formatTuiRgbaCss,
  TuiFrame,
  TuiFrameView,
  TuiTextAttr,
  type TuiCapturedFrame
} from "../src/TuiFrame.ts"

const sampleFrame: TuiCapturedFrame = {
  cols: 40,
  rows: 3,
  cursor: [2, 1],
  lines: [
    { spans: [{ text: "Psionic Code", attrs: TuiTextAttr.BOLD }] },
    {
      spans: [
        { text: "> /model", fg: [125, 211, 252, 255] },
        { text: "  local", attrs: TuiTextAttr.DIM }
      ]
    },
    {
      spans: [
        {
          text: "selected",
          fg: [255, 255, 255, 255],
          bg: [20, 30, 40, 255],
          attrs: TuiTextAttr.INVERSE | TuiTextAttr.UNDERLINE
        }
      ]
    }
  ]
}

const ShellBare = Html.component({
  name: "TuiFrameTestBare",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never,
  restore: false
}).make({
  init: () => ({}),
  update: () => ({}),
  view: (h) =>
    TuiFrameView(h, {
      frame: sampleFrame,
      showHeader: false,
      testId: "bare-tui"
    })
})

describe("TuiFrame", () => {
  it("formats RGBA tuples and TextAttributes bitmasks accurately", () => {
    expect(formatTuiRgbaCss([12, 34, 56, 255])).toBe("rgb(12, 34, 56)")
    expect(formatTuiRgbaCss([12, 34, 56, 0])).toBe("transparent")
    expect(formatTuiRgbaCss([12, 34, 56, 128])).toBe("rgba(12, 34, 56, 0.502)")

    const style = computeTuiSpanStyle({
      text: "ok",
      fg: [80, 220, 120, 255],
      attrs: TuiTextAttr.BOLD | TuiTextAttr.ITALIC | TuiTextAttr.STRIKETHROUGH
    })
    expect(style).toContain("color:rgb(80, 220, 120)")
    expect(style).toContain("font-weight:600")
    expect(style).toContain("font-style:italic")
    expect(style).toContain("text-decoration:line-through")

    const inverted = computeTuiSpanStyle({
      text: "inv",
      fg: [240, 240, 240, 255],
      bg: [10, 20, 30, 255],
      attrs: TuiTextAttr.INVERSE
    })
    expect(inverted).toContain("color:rgb(10, 20, 30)")
    expect(inverted).toContain("background-color:rgb(240, 240, 240)")
  })

  it("renders SSR HTML with Darklit chrome, skipped word-budget screen, and cursor cell", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(TuiFrame, {
        frame: sampleFrame,
        title: "WelcomeCard",
        modeLabel: "Live",
        themeLabel: "darklit",
        showCursor: true,
        interactive: true,
        testId: "test-tui"
      })
    )
    expect(html).toContain('class="oa-tui-frame"')
    expect(html).toContain("WelcomeCard")
    expect(html).toContain("40x3")
    expect(html).toContain('data-live="true"')
    expect(html).toContain('data-words="skip"')
    expect(html).toContain('class="oa-tui-frame-cursor"')
    expect(html).toContain("Psionic Code")
  })

  it("renders bare viewport when showHeader is false", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(ShellBare, {}))
    expect(html).not.toContain("oa-tui-frame-header")
    expect(html).toContain('data-testid="bare-tui-screen"')
  })
})
