import {
  NOIR_THEME_SEEDS,
  generateTheme,
  type NoirThemePresetId,
} from "@openagentsinc/design-tokens";
import { describe, expect, it } from "vitest";
import {
  applyFindMatchesToSegments,
  buildSplitDiffRows,
  computeInlineHighlightPaddingBlockPx,
  evaluateFindMatchGuard,
  formatInlineHighlightPaddingBlock,
  parseDiffDocument,
  tokenizeInlineWordDiff,
} from "./diffViewerLogic.ts";

const SAMPLE_UNIFIED_DIFF = [
  "diff --git a/src/theme.ts b/src/theme.ts",
  "index 1111111..2222222 100644",
  "--- a/src/theme.ts",
  "+++ b/src/theme.ts",
  "@@ -10,5 +10,6 @@ export function resolveSurface() {",
  "   const surface = getCanvasSurface();",
  "-  const gutter = '#2c2c2c';",
  "+  const gutter = solveApcaGutter(surface);",
  "+  const hatch = buildHatchOverlay(gutter);",
  "   return { surface, gutter };",
  " }",
].join("\n");

describe("diffViewerLogic", () => {
  it("parses unified diffs with line numbers, hunk headers, counts, and inline word diffs", () => {
    const doc = parseDiffDocument(SAMPLE_UNIFIED_DIFF);
    expect(doc.hunks).toBe(1);
    expect(doc.additions).toBe(2);
    expect(doc.deletions).toBe(1);
    expect(doc.lines.length).toBe(7);

    expect(doc.lines[0]).toMatchObject({ kind: "hunk" });
    expect(doc.lines[1]).toMatchObject({ kind: "context", oldLine: 10, newLine: 10 });
    expect(doc.lines[2]).toMatchObject({ kind: "del", oldLine: 11 });
    expect(doc.lines[3]).toMatchObject({ kind: "add", newLine: 11 });
    expect(doc.lines[4]).toMatchObject({ kind: "add", newLine: 12 });

    // Paired del + first add line get inline word-diff segments
    expect(doc.lines[2]!.inlineSegments?.some((s) => s.changed)).toBe(true);
    expect(doc.lines[3]!.inlineSegments?.some((s) => s.changed)).toBe(true);
    expect(doc.lines[2]!.inlineSegments?.some((s) => !s.changed && s.text.includes("const gutter"))).toBe(true);
    // Unpaired second add line has no inline word diff
    expect(doc.lines[4]!.inlineSegments).toBeUndefined();
  });

  it("handles empty diffs and CRLF line endings cleanly", () => {
    expect(parseDiffDocument("")).toEqual({
      lines: [],
      additions: 0,
      deletions: 0,
      hunks: 0,
      movedCount: 0,
    });
    const crlfDoc = parseDiffDocument("@@ -1,1 +1,1 @@\r\n-old\r\n+new\r\n");
    expect(crlfDoc.additions).toBe(1);
    expect(crlfDoc.deletions).toBe(1);
    expect(crlfDoc.lines[1]!.text).toBe("old");
    expect(crlfDoc.lines[2]!.text).toBe("new");
  });

  it("builds split diff rows with blank filler cells for uneven del/add runs", () => {
    const doc = parseDiffDocument(SAMPLE_UNIFIED_DIFF);
    const rows = buildSplitDiffRows(doc.lines);
    expect(rows[0]).toMatchObject({ kind: "hunk" });
    expect(rows[1]).toMatchObject({
      kind: "pair",
      left: { kind: "context", lineNumber: 10 },
      right: { kind: "context", lineNumber: 10 },
    });
    expect(rows[2]).toMatchObject({
      kind: "pair",
      left: { kind: "del", lineNumber: 11 },
      right: { kind: "add", lineNumber: 11 },
    });
    expect(rows[3]).toMatchObject({
      kind: "pair",
      left: { kind: "blank", text: "" },
      right: { kind: "add", lineNumber: 12 },
    });
  });

  it("tokenizes word-level inline diffs accurately", () => {
    const { oldSegments, newSegments } = tokenizeInlineWordDiff(
      "const contrast = 3.2;",
      "const contrast = 4.5;",
    );
    expect(oldSegments.map((s) => s.text).join("")).toBe("const contrast = 3.2;");
    expect(newSegments.map((s) => s.text).join("")).toBe("const contrast = 4.5;");
    expect(oldSegments.filter((s) => s.changed).map((s) => s.text)).toEqual(["3", "2"]);
    expect(newSegments.filter((s) => s.changed).map((s) => s.text)).toEqual(["4", "5"]);

    const identical = tokenizeInlineWordDiff("same line", "same line");
    expect(identical.oldSegments).toEqual([{ text: "same line", changed: false }]);
    expect(identical.newSegments).toEqual([{ text: "same line", changed: false }]);
  });

  it("computes inline highlight block padding via max(0, round((lineHeight - fontSize)/2 - 2))px", () => {
    expect(computeInlineHighlightPaddingBlockPx(20, 12)).toBe(2);
    expect(formatInlineHighlightPaddingBlock(20, 12)).toBe("2px");
    expect(computeInlineHighlightPaddingBlockPx(18, 12)).toBe(1);
    expect(computeInlineHighlightPaddingBlockPx(16, 12)).toBe(0);
    expect(computeInlineHighlightPaddingBlockPx(14, 14)).toBe(0);
    expect(computeInlineHighlightPaddingBlockPx(24, 12)).toBe(4);
  });

  it("splits inline segments by find query and tracks active vs passive match indices", () => {
    const counter = { count: 0 };
    const rendered = applyFindMatchesToSegments(
      [
        { text: "const gutter = ", changed: false },
        { text: "solveApcaGutter(gutter);", changed: true },
      ],
      "gutter",
      1,
      counter,
    );
    expect(counter.count).toBe(3);
    expect(rendered.filter((r) => r.matchKind === "passive").length).toBe(2);
    expect(rendered.filter((r) => r.matchKind === "active").length).toBe(1);
    expect(rendered.find((r) => r.matchKind === "active")?.matchIndex).toBe(1);
    expect(rendered.map((r) => r.text).join("")).toBe(
      "const gutter = solveApcaGutter(gutter);",
    );
  });

  it("enforces find-match dual guard (WCAG >= 4.5 + deltaE2000 >= 10) and flags needsInsetBorder when separation < 10", () => {
    const presets: readonly NoirThemePresetId[] = [
      "dark",
      "dark-hc",
      "light",
      "light-hc",
    ];
    for (const preset of presets) {
      const theme = generateTheme(NOIR_THEME_SEEDS[preset], "RGB");
      const report = evaluateFindMatchGuard({
        editorBg: theme.colors.bg,
        matchBg: theme.diff.findMatchBg,
        matchInk: theme.diff.findMatchInk,
        activeMatchBg: theme.diff.findMatchActiveBg,
        activeMatchInk: theme.diff.findMatchActiveInk,
      });
      expect(report.passesWcag, `${preset}: WCAG >= 4.5`).toBe(true);
      expect(report.passesDeltaE, `${preset}: deltaE >= 10`).toBe(true);
      expect(report.activeVsPassiveDeltaE, `${preset}: active vs passive deltaE`).toBeGreaterThanOrEqual(10);
      expect(report.needsInsetBorder, `${preset}: no fallback inset needed`).toBe(false);
    }

    // When active and passive match colors are too close (deltaE < 10), needsInsetBorder triggers
    const lowSeparation = evaluateFindMatchGuard({
      editorBg: "#0a0a0a",
      matchBg: "#d4a63a",
      matchInk: "#0a0a0a",
      activeMatchBg: "#d8aa3e",
      activeMatchInk: "#0a0a0a",
    });
    expect(lowSeparation.passesWcag).toBe(true);
    expect(lowSeparation.activeVsPassiveDeltaE).toBeLessThan(10);
    expect(lowSeparation.needsInsetBorder).toBe(true);

    // When match background is too close to editor canvas (deltaE < 10), needsInsetBorder triggers
    const lowBgDeltaE = evaluateFindMatchGuard({
      editorBg: "#0a0a0a",
      matchBg: "#121212",
      matchInk: "#ededed",
      activeMatchBg: "#f5b02f",
      activeMatchInk: "#0a0a0a",
    });
    expect(lowBgDeltaE.passesDeltaE).toBe(false);
    expect(lowBgDeltaE.needsInsetBorder).toBe(true);
  });
});
