import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { describe, expect, it } from "vitest";
import {
  fileBadgeMeta,
  isMarkdownPath,
  languageExtensionForPath,
  splitMarkdownFrontmatter,
} from "./editorLanguages.ts";

function collectHighlightTokens(filePath: string, doc: string): Array<readonly [string, string]> {
  const state = EditorState.create({
    doc,
    extensions: languageExtensionForPath(filePath),
  });
  const tree = ensureSyntaxTree(state, doc.length, 5_000);
  expect(tree).not.toBeNull();
  const tokens: Array<readonly [string, string]> = [];
  highlightTree(tree!, classHighlighter, (from, to, classes) => {
    tokens.push([doc.slice(from, to), classes]);
  });
  return tokens;
}

describe("editorLanguages", () => {
  it("highlights Markdown YAML frontmatter as YAML and fenced code blocks synchronously", () => {
    const doc = [
      "---",
      "title: 'When in Rome'",
      "date: 2020-12-17",
      "description: 'Alpine peaks'",
      "---",
      "",
      "# Heading",
      "",
      "```ts",
      "const count: number = 42;",
      "```",
    ].join("\n");

    const tokens = collectHighlightTokens("src/content/posts/when-in-rome.md", doc);
    expect(tokens.some(([text, cls]) => text.trim() === "---" && cls.includes("tok-meta"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "title" && cls.includes("tok-propertyName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "'When in Rome'" && cls.includes("tok-string"))).toBe(true);
    // Must NOT misparse YAML frontmatter as a Markdown heading
    expect(tokens.some(([text, cls]) => text.includes("title:") && cls.includes("tok-heading"))).toBe(false);
    expect(tokens.some(([text, cls]) => text.includes("Heading") && cls.includes("tok-heading"))).toBe(true);
    // Fenced TypeScript block inside Markdown gets highlighted synchronously
    expect(tokens.some(([text, cls]) => text === "const" && cls.includes("tok-keyword"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "number" && cls.includes("tok-typeName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "42" && cls.includes("tok-number"))).toBe(true);
  });

  it("highlights Astro TypeScript frontmatter, HTML tags/attrs, {expr}, <script>, and <style>", () => {
    const doc = [
      "---",
      "interface Props {",
      "  id: string",
      "}",
      "",
      "const { id } = Astro.props",
      "const tweetUrl = `https://twitter.com/x/status/${id}`",
      "---",
      "",
      '<div class="my-6">',
      "  <a href={tweetUrl}>View post {id}</a>",
      "</div>",
      '<script is:inline>const x: number = 1;</script>',
      "<style>div { color: red; }</style>",
    ].join("\n");

    const tokens = collectHighlightTokens("src/components/TweetEmbed.astro", doc);
    expect(tokens.some(([text, cls]) => text.trim() === "---" && cls.includes("tok-meta"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "interface" && cls.includes("tok-keyword"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "Props" && cls.includes("tok-typeName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "const" && cls.includes("tok-keyword"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "div" && cls.includes("tok-typeName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "class" && cls.includes("tok-propertyName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === '"my-6"' && cls.includes("tok-string"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "number" && cls.includes("tok-typeName"))).toBe(true);
    expect(tokens.some(([text, cls]) => text === "color" && cls.includes("tok-propertyName"))).toBe(true);
  });

  it("splits YAML frontmatter cleanly for Markdown preview metadata rendering", () => {
    const doc = [
      "---",
      "title: 'When in Rome'",
      "date: 2020-12-17",
      "tags:",
      "  - travel",
      "  - europe",
      "---",
      "",
      "Despite the newly elevated lockdown level.",
    ].join("\n");

    const split = splitMarkdownFrontmatter(doc);
    expect(split.entries).toEqual([
      { key: "title", value: "When in Rome" },
      { key: "date", value: "2020-12-17" },
      { key: "tags", value: "travel, europe" },
    ]);
    expect(split.body.trim()).toBe("Despite the newly elevated lockdown level.");
    expect(splitMarkdownFrontmatter("# Plain markdown").entries).toEqual([]);
  });

  it("recognizes badges and language extensions across a wide range of languages and filenames", () => {
    const cases: Array<[string, string]> = [
      ["TweetEmbed.astro", "ASTRO"],
      ["App.svelte", "SVLT"],
      ["Card.vue", "VUE"],
      ["when-in-rome.md", "MD"],
      ["resolutions.mdx", "MDX"],
      ["Cargo.toml", "TOML"],
      ["Dockerfile", "DKR"],
      ["Dockerfile.prod", "DKR"],
      ["Makefile", "MK"],
      ["CMakeLists.txt", "CMK"],
      ["schema.sql", "SQL"],
      ["main.go", "GO"],
      ["AppDelegate.swift", "SWFT"],
      ["Main.kt", "KT"],
      ["server.cpp", "C++"],
      ["service.proto", "PB"],
      ["deploy.sh", "SH"],
      [".env.local", "ENV"],
      ["changes.diff", "DIFF"],
      ["styles.scss", "SCSS"],
      ["icon.svg", "SVG"],
      ["Gemfile", "RB"],
    ];

    for (const [filePath, expectedBadge] of cases) {
      expect(fileBadgeMeta(filePath).label).toBe(expectedBadge);
      expect(languageExtensionForPath(filePath).length).toBeGreaterThan(0);
    }

    expect(isMarkdownPath("posts/resolutions.mdx")).toBe(true);
    expect(isMarkdownPath("TweetEmbed.astro")).toBe(false);
  });
});
