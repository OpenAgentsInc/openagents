import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { formatReasoningTickerText, Reasoning } from "./Reasoning.ts"

const renderReasoningHtml = async (props: {
  readonly text: string
  readonly streaming: boolean
  readonly durationSeconds?: number | undefined
  readonly defaultOpen?: boolean | undefined
}): Promise<string> => (await Effect.runPromise(HtmlServer.renderToHtml(Reasoning, props))).html

describe("Reasoning single-line streaming ticker", () => {
  it("normalizes multi-line thinking text into a single horizontal line", () => {
    expect(formatReasoningTickerText("Line one\n\n  Line two\t\tLine three  ")).toBe(
      "Line one Line two Line three"
    )
  })

  it("renders collapsed by default while streaming with the live tail-scrolling ticker beside Thinking", async () => {
    const html = await renderReasoningHtml({
      text: "Checking open issues\nacross openagents and psionic repositories.",
      streaming: true
    })
    expect(html).toContain("Thinking")
    expect(html).toContain('data-slot="reasoning-ticker"')
    expect(html).toContain('data-slot="reasoning-ticker-track"')
    expect(html).toContain("Checking open issues across openagents and psionic repositories.")
    expect(html).toContain('aria-expanded="false"')
  })

  it("hides the inline ticker when expanded so the full reasoning prose is not duplicated", async () => {
    const html = await renderReasoningHtml({
      text: "Checking open issues across openagents and psionic.",
      streaming: true,
      defaultOpen: true
    })
    expect(html).not.toContain('data-slot="reasoning-ticker"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain("oa-reasoning-prose")
  })

  it("keeps showing the single-line preview beside Thought once streaming completes while collapsed", async () => {
    const html = await renderReasoningHtml({
      text: "Completed reasoning pass.",
      streaming: false,
      durationSeconds: 3
    })
    expect(html).toContain("Thought")
    expect(html).toContain("3s")
    expect(html).toContain('data-slot="reasoning-ticker"')
    expect(html).toContain("Completed reasoning pass.")
    expect(html).toContain('aria-expanded="false"')
  })
})
