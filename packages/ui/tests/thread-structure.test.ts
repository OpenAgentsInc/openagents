import { describe, expect, it } from "vitest"
import { ThreadStructure, threadStructureItems } from "../src/ai/ThreadStructure.ts"
import { threadStructureFixture } from "../src/ai/threadStructureFixture.ts"
import { visibleText } from "../src/library/story.ts"
import { renderView } from "./darklit-helpers.ts"

describe("ThreadStructure (#14433, DESIGN-SYSTEM §5.9)", () => {
  it("derives typed rows from real messages and tool calls", () => {
    const items = threadStructureItems(threadStructureFixture())
    const rows = items.flatMap((item) => (item.kind === "row" ? [item] : []))
    expect(rows.map((row) => row.type)).toEqual([
      "Prompt",
      "Read",
      "Edit",
      "Run",
      "Edit",
      "Run",
      "Reply",
      "Prompt",
      "Run",
      "Reply"
    ])
    expect(rows[0]).toMatchObject({ messageId: "u1", messageIndex: 0, content: "Move the tokens to one file" })
    // Two reads in a row are one row.
    expect(rows[1]?.content).toBe("tokens.css, theme.css")
    expect(rows[3]?.state).toBe("failed")
    expect(rows[5]?.state).toBe("done")
  })

  it("marks a gap of more than 10 minutes and no shorter one", () => {
    const items = threadStructureItems(threadStructureFixture())
    const gaps = items.flatMap((item) => (item.kind === "gap" ? [item] : []))
    expect(gaps).toHaveLength(1)
    expect(gaps[0]?.minutes).toBe(14)
    expect(items[items.indexOf(gaps[0]!) + 1]).toMatchObject({ type: "Prompt", messageId: "u2" })
  })

  it("shows a running step and no reply while the turn streams", () => {
    const rows = threadStructureItems(threadStructureFixture({ running: true }))
    expect(rows[rows.length - 1]).toMatchObject({ type: "Run", state: "running" })
  })

  it("falls back to tool entries when a message has no activity", () => {
    const rows = threadStructureItems([
      {
        id: "a",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "",
        tools: [
          { id: "v", kind: "view", command: "", path: "src/App.ts", found: true, exit: null, timedOut: false, output: "" }
        ],
        ending: null,
        streaming: false
      }
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: "Read", content: "App.ts" })
  })

  it("renders a typed rail whose rows are buttons that end in a chevron", async () => {
    const html = await renderView((h) =>
      ThreadStructure(h, { messages: threadStructureFixture(), onOpen: () => ({ _tag: "Noop" }) })
    )
    expect(html).toContain('data-form="typed"')
    expect(html).toContain('aria-label="Structure"')
    expect(html.match(/<button[^>]*class="oa-rail-head"/g)).toHaveLength(10)
    expect(html.match(/class="oa-rail-gap"/g)).toHaveLength(1)
    expect(html).toContain("14 minutes later")
    expect(visibleText(html)).toContain("Prompt Move the tokens to one file")
  })
})
