import { describe, expect, it } from "vitest";
import {
  buildAttributedInlineModel,
  flattenRichInlinePlainText,
  hasRichBlockSyntax,
  parseRichInlineMarkdown,
  parseRichMarkdownBlocks,
  splitGfmTableRow,
} from "./richMarkdown.ts";

describe("richMarkdown inline attributed model (zero orphan punctuation)", () => {
  it("keeps closing punctuation flush after inline code (`binary pin drift on `git`).`)", () => {
    const input = "Investigated binary pin drift on `git`).";
    const model = buildAttributedInlineModel(input);

    expect(model.plainText).toBe("Investigated binary pin drift on git).");
    expect(model.plainText).not.toContain("git )");
    expect(model.plainText).not.toContain("git .");

    const codeRun = model.runs.find((r) => r.kind === "code");
    expect(codeRun).toBeDefined();
    expect(codeRun?.text).toBe("git");
    // Punctuation immediately follows the code run at offset +0 with zero synthetic gap.
    expect(model.plainText.slice(codeRun!.end, codeRun!.end + 2)).toBe(").");
  });

  it("keeps periods flush after bold spans (`**2026-12-30**.`)", () => {
    const input = "Release cut on **2026-12-30**.";
    const model = buildAttributedInlineModel(input);

    expect(model.plainText).toBe("Release cut on 2026-12-30.");
    expect(model.plainText).not.toContain("2026-12-30 .");

    const boldRun = model.runs.find((r) => r.kind === "bold");
    expect(boldRun).toBeDefined();
    expect(boldRun?.text).toBe("2026-12-30");
    expect(model.plainText.slice(boldRun!.end, boldRun!.end + 1)).toBe(".");
  });

  it("parses strikethrough, bold, italic, inline code, clickable URLs, and citation chips together", () => {
    const input =
      "Replace ~~flex chunks~~ with **native** *attributed* `UITextView` per [issue](https://github.com/OpenAgentsInc/app/issues/2) and [#123], or see https://openagents.com/docs.";
    const spans = parseRichInlineMarkdown(input);

    expect(spans).toEqual([
      { kind: "text", text: "Replace " },
      { kind: "strikethrough", text: "flex chunks" },
      { kind: "text", text: " with " },
      { kind: "bold", text: "native" },
      { kind: "text", text: " " },
      { kind: "italic", text: "attributed" },
      { kind: "text", text: " " },
      { kind: "code", text: "UITextView" },
      { kind: "text", text: " per " },
      { kind: "link", label: "issue", url: "https://github.com/OpenAgentsInc/app/issues/2" },
      { kind: "text", text: " and " },
      { kind: "citation", id: "123", label: "#123" },
      { kind: "text", text: ", or see " },
      { kind: "link", label: "https://openagents.com/docs", url: "https://openagents.com/docs" },
      { kind: "text", text: "." },
    ]);

    expect(flattenRichInlinePlainText(spans)).toBe(
      "Replace flex chunks with native attributed UITextView per issue and #123, or see https://openagents.com/docs.",
    );
  });

  it("preserves balanced parentheses inside bare URLs while detaching trailing sentence punctuation", () => {
    const spans = parseRichInlineMarkdown(
      "See (https://en.wikipedia.org/wiki/Core_Text_(Apple)).",
    );
    expect(spans).toEqual([
      { kind: "text", text: "See (" },
      {
        kind: "link",
        label: "https://en.wikipedia.org/wiki/Core_Text_(Apple)",
        url: "https://en.wikipedia.org/wiki/Core_Text_(Apple)",
      },
      { kind: "text", text: ")." },
    ]);
  });

  it("distinguishes inline citation pills [#42] from markdown links [#42](https://...)", () => {
    const spans = parseRichInlineMarkdown(
      "Fixed in [#42] and linked [#99](https://openagents.com/issues/99).",
    );
    expect(spans.find((s) => s.kind === "citation")).toEqual({
      kind: "citation",
      id: "42",
      label: "#42",
    });
    expect(spans.find((s) => s.kind === "link")).toEqual({
      kind: "link",
      label: "#99",
      url: "https://openagents.com/issues/99",
    });
  });

  it("parses workspace [label](file:///...) links with optional line anchors", () => {
    const spans = parseRichInlineMarkdown(
      "Inspect [AGENTS.md](file:///Users/dev/work/app/AGENTS.md#L10-L25) now.",
    );
    expect(spans.find((s) => s.kind === "file_link")).toEqual({
      kind: "file_link",
      label: "AGENTS.md",
      url: "file:///Users/dev/work/app/AGENTS.md#L10-L25",
      path: "/Users/dev/work/app/AGENTS.md",
      line: 10,
      endLine: 25,
    });
  });
});

describe("richMarkdown block parser (GFM tables, blockquotes, nested lists)", () => {
  it("parses GFM tables with column alignments, escaped pipes, and inline code pipes", () => {
    const md = [
      "| Model | Latency | Status |",
      "| :--- | :---: | ---: |",
      "| `psionic/zeratul` | **42ms** | ~~beta~~ GA |",
      "| `a\\|b` | `x | y` | [#7] |",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks.length).toBe(1);
    expect(blocks[0]).toEqual({
      kind: "table",
      headers: ["Model", "Latency", "Status"],
      alignments: ["left", "center", "right"],
      rows: [
        ["`psionic/zeratul`", "**42ms**", "~~beta~~ GA"],
        ["`a|b`", "`x | y`", "[#7]"],
      ],
    });
    expect(hasRichBlockSyntax(md)).toBe(true);
  });

  it("splits escaped pipes cleanly in splitGfmTableRow", () => {
    expect(splitGfmTableRow("| left | a\\|b | `c | d` |")).toEqual([
      "left",
      "a|b",
      "`c | d`",
    ]);
  });

  it("parses multi-line blockquotes with inline formatting", () => {
    const md = [
      "> Always route Gemini calls through **OpenAgents API**.",
      "> See `https://openagents.com/api/v1` [#12].",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks).toEqual([
      {
        kind: "blockquote",
        lines: [
          "Always route Gemini calls through **OpenAgents API**.",
          "See `https://openagents.com/api/v1` [#12].",
        ],
        text: "Always route Gemini calls through **OpenAgents API**.\nSee `https://openagents.com/api/v1` [#12].",
      },
    ]);
    expect(hasRichBlockSyntax(md)).toBe(true);
  });

  it("parses nested bullet and numbered lists with accurate indentation depths", () => {
    const md = [
      "- Top bullet with **bold**.",
      "  - Nested bullet on `git`).",
      "    - Deep bullet ~~old~~",
      "1. First ordered step",
      "  2. Indented ordered step [#5]",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks.length).toBe(1);
    expect(blocks[0]).toEqual({
      kind: "list",
      items: [
        { depth: 0, ordered: false, marker: "•", text: "Top bullet with **bold**." },
        { depth: 1, ordered: false, marker: "•", text: "Nested bullet on `git`)." },
        { depth: 2, ordered: false, marker: "•", text: "Deep bullet ~~old~~" },
        { depth: 0, ordered: true, marker: "1.", text: "First ordered step" },
        { depth: 1, ordered: true, marker: "2.", text: "Indented ordered step [#5]" },
      ],
    });
  });

  it("parses a full mixed document with headings, tables, blockquotes, nested lists, hr, and code", () => {
    const md = [
      "## Summary",
      "",
      "> Native `OAMarkdownView` eliminates orphan punctuation.",
      "",
      "| Metric | Before | After |",
      "| --- | ---: | ---: |",
      "| Orphan punct | 12 | **0** |",
      "",
      "- Native `UITextView` on iOS",
      "  - Long-press selection enabled",
      "",
      "---",
      "",
      "```ts",
      "export const ready = true;",
      "```",
    ].join("\n");

    const blocks = parseRichMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "blockquote",
      "table",
      "list",
      "thematic_break",
      "code",
    ]);
  });

  it("does not misclassify plain single-line prose as rich block syntax", () => {
    expect(hasRichBlockSyntax("Investigated binary pin drift on `git`).")).toBe(false);
    expect(hasRichBlockSyntax("Release cut on **2026-12-30**.")).toBe(false);
  });
});
