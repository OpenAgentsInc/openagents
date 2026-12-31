import { describe, expect, it } from "vitest";
import {
  buildInlineDiffPreview,
  DARKLIT_TOKEN_COLORS,
  decodeNativeHighlightBuffer,
  DEFAULT_INLINE_DIFF_MAX_LINES,
  formatLanguageLabel,
  normalizeLanguage,
  parseUnifiedDiffLines,
  resolveHighlightsLanguageId,
  tokenizeCode,
  type NativeOAHighlightsLexer,
  type SyntaxLine,
  type SyntaxTokenKind,
} from "./syntaxHighlight.ts";

function flattenTokens(lines: ReadonlyArray<SyntaxLine>) {
  return lines.flatMap((line) => line.tokens);
}

function reconstructText(lines: ReadonlyArray<SyntaxLine>): string {
  return lines.map((line) => line.tokens.map((t) => t.text).join("")).join("\n");
}

function findToken(
  lines: ReadonlyArray<SyntaxLine>,
  exactText: string,
) {
  return flattenTokens(lines).find((t) => t.text === exactText);
}

describe("syntaxHighlight", () => {
  it("maps every SyntaxTokenKind to a valid Darklit v2 pure-OLED hex color", () => {
    const kinds: ReadonlyArray<SyntaxTokenKind> = [
      "keyword",
      "string",
      "number",
      "comment",
      "type",
      "function",
      "operator",
      "property",
      "plain",
    ];
    for (const kind of kinds) {
      expect(DARKLIT_TOKEN_COLORS[kind]).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
    // Every token kind has a distinct color in Darklit v2.
    expect(new Set(kinds.map((k) => DARKLIT_TOKEN_COLORS[k])).size).toBe(kinds.length);
  });

  it("tokenizes TypeScript/JS with accurate Darklit v2 colors and preserves text verbatim", () => {
    const code = [
      "// Compute token count",
      "export async function countTokens(input: string): Promise<number> {",
      '  const prefix = "oa";',
      "  return input.length + 42;",
      "}",
    ].join("\n");

    const res = tokenizeCode(code, "typescript");
    expect(res.engine).toBe("fallback");
    expect(res.displayLanguage).toBe("TypeScript");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "// Compute token count")?.kind).toBe("comment");
    expect(findToken(res.lines, "export")?.kind).toBe("keyword");
    expect(findToken(res.lines, "async")?.kind).toBe("keyword");
    expect(findToken(res.lines, "countTokens")?.kind).toBe("function");
    expect(findToken(res.lines, "Promise")?.kind).toBe("type");
    expect(findToken(res.lines, '"oa"')?.kind).toBe("string");
    expect(findToken(res.lines, "length")?.kind).toBe("property");
    expect(findToken(res.lines, "42")?.kind).toBe("number");
    expect(findToken(res.lines, "42")?.color).toBe(DARKLIT_TOKEN_COLORS.number);
  });

  it("tokenizes Swift with keywords, types, strings, comments, functions, and numbers", () => {
    const code = [
      "// Swift host bridge",
      "@MainActor",
      "final class HybridOABridge {",
      '  let version: String = "1.0"',
      "  func count() -> Int { return 7 }",
      "}",
    ].join("\n");

    const res = tokenizeCode(code, "swift");
    expect(res.displayLanguage).toBe("Swift");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "// Swift host bridge")?.kind).toBe("comment");
    expect(findToken(res.lines, "@MainActor")?.kind).toBe("type");
    expect(findToken(res.lines, "final")?.kind).toBe("keyword");
    expect(findToken(res.lines, "HybridOABridge")?.kind).toBe("type");
    expect(findToken(res.lines, '"1.0"')?.kind).toBe("string");
    expect(findToken(res.lines, "count")?.kind).toBe("function");
    expect(findToken(res.lines, "Int")?.kind).toBe("type");
    expect(findToken(res.lines, "7")?.kind).toBe("number");
  });

  it("tokenizes Kotlin with suspend/data keywords, annotations, types, and functions", () => {
    const code = [
      "/* Android bridge */",
      "data class Token(val id: Int, val text: String)",
      "suspend fun highlight(src: String): Int = src.length + 1",
    ].join("\n");

    const res = tokenizeCode(code, "kotlin");
    expect(res.displayLanguage).toBe("Kotlin");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "/* Android bridge */")?.kind).toBe("comment");
    expect(findToken(res.lines, "data")?.kind).toBe("keyword");
    expect(findToken(res.lines, "suspend")?.kind).toBe("keyword");
    expect(findToken(res.lines, "highlight")?.kind).toBe("function");
    expect(findToken(res.lines, "String")?.kind).toBe("type");
    expect(findToken(res.lines, "length")?.kind).toBe("property");
    expect(findToken(res.lines, "1")?.kind).toBe("number");
  });

  it("tokenizes Rust with lifetimes, macros, primitives, keywords, and numbers", () => {
    const code = [
      "// Rust lexer test",
      "pub fn lex<'a>(src: &'a str) -> usize {",
      '  println!("len={}", src.len());',
      "  let max_n: u64 = 1_024u64;",
      "  max_n as usize",
      "}",
    ].join("\n");

    const res = tokenizeCode(code, "rust");
    expect(res.displayLanguage).toBe("Rust");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "// Rust lexer test")?.kind).toBe("comment");
    expect(findToken(res.lines, "pub")?.kind).toBe("keyword");
    expect(findToken(res.lines, "'a")?.kind).toBe("type");
    expect(findToken(res.lines, "usize")?.kind).toBe("type");
    expect(findToken(res.lines, "println!")?.kind).toBe("function");
    expect(findToken(res.lines, '"len={}"')?.kind).toBe("string");
    expect(findToken(res.lines, "1_024u64")?.kind).toBe("number");
  });

  it("tokenizes Python with # comments, decorators, f-strings, keywords, and types", () => {
    const code = [
      "# Python highlighter",
      "@staticmethod",
      "def greet(name: str, count: int = 3) -> str:",
      '  return f"hi {name}"',
    ].join("\n");

    const res = tokenizeCode(code, "python");
    expect(res.displayLanguage).toBe("Python");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "# Python highlighter")?.kind).toBe("comment");
    expect(findToken(res.lines, "@staticmethod")?.kind).toBe("type");
    expect(findToken(res.lines, "def")?.kind).toBe("keyword");
    expect(findToken(res.lines, "greet")?.kind).toBe("function");
    expect(findToken(res.lines, "str")?.kind).toBe("type");
    expect(findToken(res.lines, "3")?.kind).toBe("number");
    expect(findToken(res.lines, 'f"hi {name}"')?.kind).toBe("string");
  });

  it("tokenizes JSON distinguishing property keys from string values, numbers, and booleans", () => {
    const code = [
      "{",
      '  "name": "app-oahighlights",',
      '  "languages": 153,',
      '  "native": true',
      "}",
    ].join("\n");

    const res = tokenizeCode(code, "json");
    expect(res.displayLanguage).toBe("JSON");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, '"name"')?.kind).toBe("property");
    expect(findToken(res.lines, '"name"')?.color).toBe(DARKLIT_TOKEN_COLORS.property);
    expect(findToken(res.lines, '"app-oahighlights"')?.kind).toBe("string");
    expect(findToken(res.lines, '"app-oahighlights"')?.color).toBe(DARKLIT_TOKEN_COLORS.string);
    expect(findToken(res.lines, "153")?.kind).toBe("number");
    expect(findToken(res.lines, "true")?.kind).toBe("keyword");
  });

  it("tokenizes Bash with comments, variables, flags, strings, and commands", () => {
    const code = [
      "# Run verification",
      'export APP_ENV="prod"',
      "pnpm run test --reporter=verbose $APP_ENV",
    ].join("\n");

    const res = tokenizeCode(code, "bash");
    expect(res.displayLanguage).toBe("Bash");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "# Run verification")?.kind).toBe("comment");
    expect(findToken(res.lines, "export")?.kind).toBe("keyword");
    expect(findToken(res.lines, '"prod"')?.kind).toBe("string");
    expect(findToken(res.lines, "pnpm")?.kind).toBe("keyword");
    expect(findToken(res.lines, "--reporter")?.kind).toBe("type");
    expect(findToken(res.lines, "$APP_ENV")?.kind).toBe("property");
  });

  it("tokenizes SQL with case-insensitive keywords, types, comments, strings, and numbers", () => {
    const code = [
      "-- Query active sessions",
      "SELECT id, COUNT(turn_id) AS total",
      "FROM sessions",
      "WHERE status = 'active' AND limit_val > 10;",
    ].join("\n");

    const res = tokenizeCode(code, "sql");
    expect(res.displayLanguage).toBe("SQL");
    expect(reconstructText(res.lines)).toBe(code);

    expect(findToken(res.lines, "-- Query active sessions")?.kind).toBe("comment");
    expect(findToken(res.lines, "SELECT")?.kind).toBe("keyword");
    expect(findToken(res.lines, "COUNT")?.kind).toBe("function");
    expect(findToken(res.lines, "WHERE")?.kind).toBe("keyword");
    expect(findToken(res.lines, "'active'")?.kind).toBe("string");
    expect(findToken(res.lines, "10")?.kind).toBe("number");
  });

  it("resolves language aliases and @pierre/highlights IDs across all 8 core languages", () => {
    expect(normalizeLanguage("ts")).toBe("typescript");
    expect(normalizeLanguage("py")).toBe("python");
    expect(normalizeLanguage("rs")).toBe("rust");
    expect(normalizeLanguage("kt")).toBe("kotlin");
    expect(normalizeLanguage("zsh")).toBe("bash");
    expect(normalizeLanguage("postgres")).toBe("sql");
    expect(formatLanguageLabel("tsx")).toBe("TSX");

    expect(resolveHighlightsLanguageId("typescript")).toBe(136);
    expect(resolveHighlightsLanguageId("swift")).toBe(132);
    expect(resolveHighlightsLanguageId("kotlin")).toBe(76);
    expect(resolveHighlightsLanguageId("rust")).toBe(120);
    expect(resolveHighlightsLanguageId("python")).toBe(112);
    expect(resolveHighlightsLanguageId("json")).toBe(68);
    expect(resolveHighlightsLanguageId("bash")).toBe(11);
    expect(resolveHighlightsLanguageId("sql")).toBe(128);
  });

  it("decodes native OAHighlights wasm2c (endUtf16, tokenId) pairs with line-end sentinels", () => {
    const source = "const x = 1;\n// done";
    // Line 1: "const" (0..5, kw=14), " x = " (5..10, plain=0), "1" (10..11, num=22), ";" (11..12, op=31), EOL -> pos 13
    // Line 2: "// done" (13..20, comment=4), EOL -> pos 20
    const records = new Uint32Array([
      5, 14,
      10, 0,
      11, 22,
      12, 31,
      13, 0xffffffff,
      20, 4,
      20, 0xffffffff,
    ]);

    const mockLexer: NativeOAHighlightsLexer = {
      tokenize: (_src, langId) => {
        expect(langId).toBe(136);
        return records.buffer;
      },
    };

    const res = tokenizeCode(source, "ts", { nativeLexer: mockLexer });
    expect(res.engine).toBe("native");
    expect(res.lines.length).toBe(2);
    expect(reconstructText(res.lines)).toBe(source);
    expect(res.lines[0]?.tokens[0]).toEqual({
      text: "const",
      kind: "keyword",
      color: DARKLIT_TOKEN_COLORS.keyword,
    });
    expect(res.lines[0]?.tokens[2]?.kind).toBe("number");
    expect(res.lines[1]?.tokens[0]?.kind).toBe("comment");

    // Direct decoder check
    const decoded = decodeNativeHighlightBuffer(source, records.buffer);
    expect(decoded.length).toBe(2);
  });
});

describe("InlineEditDiff capping & parsing", () => {
  it("caps inline unified diffs at 12 visible lines by default and counts additions/deletions accurately", () => {
    const rawLines = [
      "diff --git a/src/example.ts b/src/example.ts",
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ -1,18 +1,20 @@",
      ...Array.from({ length: 10 }, (_, idx) => `-const oldVal${idx} = ${idx};`),
      ...Array.from({ length: 12 }, (_, idx) => `+const newVal${idx} = ${idx + 1};`),
    ];
    const diffText = rawLines.join("\n");

    const parsed = parseUnifiedDiffLines(diffText);
    // 1 hunk + 10 deletions + 12 additions = 23 lines (metadata headers stripped)
    expect(parsed.length).toBe(23);

    const preview = buildInlineDiffPreview({
      path: "src/example.ts",
      diffText,
    });

    expect(DEFAULT_INLINE_DIFF_MAX_LINES).toBe(12);
    expect(preview.visibleLines.length).toBe(12);
    expect(preview.totalLines).toBe(23);
    expect(preview.hiddenLineCount).toBe(11);
    expect(preview.truncated).toBe(true);
    expect(preview.additions).toBe(12);
    expect(preview.deletions).toBe(10);
    expect(preview.visibleLines[0]?.kind).toBe("hunk");
    expect(preview.visibleLines[1]?.kind).toBe("del");
  });

  it("does not truncate small edits within the 12-line cap and respects custom maxVisibleLines", () => {
    const smallDiff = [
      "@@ -4,3 +4,3 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
    ].join("\n");

    const fullPreview = buildInlineDiffPreview({ diffText: smallDiff });
    expect(fullPreview.visibleLines.length).toBe(4);
    expect(fullPreview.hiddenLineCount).toBe(0);
    expect(fullPreview.truncated).toBe(false);
    expect(fullPreview.additions).toBe(1);
    expect(fullPreview.deletions).toBe(1);

    const customCap = buildInlineDiffPreview({ diffText: smallDiff, maxVisibleLines: 2 });
    expect(customCap.visibleLines.length).toBe(2);
    expect(customCap.hiddenLineCount).toBe(2);
    expect(customCap.truncated).toBe(true);
  });
});
