import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { ExperimentalChatPage } from "../src/experimental/index.ts"

describe("ExperimentalChatPage (@ui-sdk/web)", () => {
  it("renders composer, messages, reasoning collapsible, and tool accordion custom elements", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(ExperimentalChatPage))
    expect(html).toContain("Experimental Chat")
    expect(html).toContain("<ui-segmented-control")
    expect(html).toContain("<ui-collapsible")
    expect(html).toContain("<ui-accordion")
    expect(html).toContain("<ui-tabs")
    expect(html).toContain("<ui-textarea")
    expect(html).toContain("<ui-select")
    expect(html).toContain("<ui-toolbar")
    expect(html).toContain("<ui-button")
    expect(html).toContain("<ui-overlay-host")
    expect(html).toContain("read_file")
    expect(html).toContain("edit_file")
    expect(html).toContain("run_command")
    expect(html).toContain('aria-label="Message"')
    expect(html).toContain('aria-label="Agent mode"')
    expect(html).toContain('aria-label="Composer controls"')
  })
})
