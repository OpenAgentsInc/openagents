import { describe, expect, it } from "vitest";
import { parseRichMarkdownBlocks } from "./richMarkdown.ts";
import { healStreamingMarkdown } from "./streamingMarkdown.ts";

describe("healStreamingMarkdown", () => {
  it("never renders raw pipe/dash paragraphs while a GFM table streams token-by-token", () => {
    const fullTable = [
      "Summary:",
      "",
      "| File | Purpose | Status |",
      "|------|---------|--------|",
      "| README.md | Setup docs | **Done** |",
      "| AGENTS.md | Rules | Ready |",
    ].join("\n");

    // Probe every single character prefix from the start of the table through the end!
    const tableOffset = fullTable.indexOf("| File");
    for (let end = tableOffset + 1; end <= fullTable.length; end++) {
      const slice = fullTable.slice(0, end);
      const healed = healStreamingMarkdown(slice);
      const blocks = parseRichMarkdownBlocks(healed);

      // No paragraph block should ever contain raw GFM table pipes or separator dashes.
      for (const block of blocks) {
        if (block.kind === "paragraph") {
          expect(block.text).not.toContain("|");
          expect(block.text).not.toMatch(/^-{2,}/);
        }
      }
    }

    // As soon as the first header word arrives, it already parses as a real `table` block.
    const earlyHeader = healStreamingMarkdown("Intro\n\n| File | Purpose");
    const earlyBlocks = parseRichMarkdownBlocks(earlyHeader);
    expect(earlyBlocks.some((b) => b.kind === "table")).toBe(true);
    const earlyTable = earlyBlocks.find((b) => b.kind === "table");
    if (earlyTable && earlyTable.kind === "table") {
      expect(earlyTable.headers).toEqual(["File", "Purpose"]);
      expect(earlyTable.rows).toEqual([]);
    }
  });

  it("heals incomplete inline Markdown inside streaming table cells and prose via remend", () => {
    const partialCell = healStreamingMarkdown(
      "| File | Notes |\n|---|---|\n| README.md | See **important",
    );
    const blocks = parseRichMarkdownBlocks(partialCell);
    const table = blocks.find((b) => b.kind === "table");
    expect(table?.kind).toBe("table");
    if (table && table.kind === "table") {
      expect(table.rows[0]?.[1]).toBe("See **important**");
    }

    expect(healStreamingMarkdown("**Developing Example")).toBe("**Developing Example**");
    expect(healStreamingMarkdown("Use `update_steps")).toBe("Use `update_steps`");
    expect(healStreamingMarkdown("~~old text")).toBe("~~old text~~");
    expect(healStreamingMarkdown("See [notes.md](file:///Users/test")).toBe("See notes.md");
  });

  it("holds bare block openers (###, ```, ---, >, - , |) until content arrives", () => {
    expect(healStreamingMarkdown("Hello\n\n###")).toBe("Hello\n");
    expect(healStreamingMarkdown("Hello\n\n```ts")).toBe("Hello\n");
    expect(healStreamingMarkdown("Hello\n\n--")).toBe("Hello\n");
    expect(healStreamingMarkdown("Hello\n\n|")).toBe("Hello\n");
    expect(healStreamingMarkdown("```ts\nconst x = 1;\n``")).toBe("```ts\nconst x = 1;");
  });
});
