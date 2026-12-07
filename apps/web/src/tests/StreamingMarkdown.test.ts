import { assert, describe, it } from "@effect/vitest"
import { advanceAssistantTextScan, EMPTY_ASSISTANT_TEXT_SCAN, readyAssistantBoundary, splitBufferedAssistantText, splitMarkdownBlocks } from "@openagentsinc/ui/dom"

describe("streamingMarkdown (paragraph-buffered delivery & block splitting)", () => {
  it("keeps code fences, nested list fences, and inline triple-backticks intact", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n```ts\nx()\n\n"), {
      ready: "Intro\n\n",
      rest: "```ts\nx()\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```ts\nx()\n```\nrest"), {
      ready: "```ts\nx()\n```\n",
      rest: "rest"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("```a``` is inline.\n\n```\ncode\n\nmore\n"), {
      ready: "```a``` is inline.\n\n",
      rest: "```\ncode\n\nmore\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  y()"), {
      ready: "Intro\n\n",
      rest: "- ```ts\n  x()\n\n  y()"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  ```\nrest"), {
      ready: "Intro\n\n- ```ts\n  x()\n\n  ```\n",
      rest: "rest"
    })
  })

  it("holds section headings until body content reaches a boundary and splits tight lists", () => {
    assert.deepStrictEqual(splitBufferedAssistantText("Intro\n\n## Results\n\n"), {
      ready: "Intro\n\n",
      rest: "## Results\n\n"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("**Results**\n\nBody\n\nNext"), {
      ready: "**Results**\n\nBody\n\n",
      rest: "Next"
    })
    assert.deepStrictEqual(splitBufferedAssistantText("Steps:\n\n- one\n- tw"), {
      ready: "Steps:\n\n- one\n",
      rest: "- tw"
    })
  })

  it("scans incrementally across appended chunks", () => {
    const s1 = advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, "First\n\n```ts\nconst a = 1;\n")
    assert.strictEqual(readyAssistantBoundary(s1), "First\n\n".length)
    const s2 = advanceAssistantTextScan(s1, "First\n\n```ts\nconst a = 1;\n```\nNext")
    assert.strictEqual(readyAssistantBoundary(s2), "First\n\n```ts\nconst a = 1;\n```\n".length)
  })

  it("splits closed markdown blocks while falling back to whole document for spanning syntax", () => {
    assert.deepStrictEqual(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf"), [
      "a\n\n",
      "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
      "f"
    ])
    assert.deepStrictEqual(splitMarkdownBlocks("## Step 1: Install\n\nNext paragraph."), [
      "## Step 1: Install\n\n",
      "Next paragraph."
    ])
    assert.strictEqual(splitMarkdownBlocks("[ref]\n\n[ref]: /later"), null)
    assert.strictEqual(splitMarkdownBlocks("a[^x]\n\n[^x]: note"), null)
    assert.strictEqual(splitMarkdownBlocks("$$\na\n\nb\n$$"), null)
    assert.strictEqual(splitMarkdownBlocks("# Setup\n\n# Setup\n"), null)
  })
})
