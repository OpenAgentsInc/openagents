import { cpp } from "@codemirror/lang-cpp";
import { css, cssLanguage } from "@codemirror/lang-css";
import { go } from "@codemirror/lang-go";
import { html, htmlLanguage } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import {
  javascript,
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { less } from "@codemirror/lang-less";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { php } from "@codemirror/lang-php";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sass } from "@codemirror/lang-sass";
import { sql } from "@codemirror/lang-sql";
import { vue } from "@codemirror/lang-vue";
import { xml } from "@codemirror/lang-xml";
import { yaml, yamlFrontmatter, yamlLanguage } from "@codemirror/lang-yaml";
import {
  HighlightStyle,
  type Language,
  LanguageSupport,
  LRLanguage,
  StreamLanguage,
  type StreamParser,
} from "@codemirror/language";
import { csharp, dart, kotlin, objectiveC, objectiveCpp, scala, shader } from "@codemirror/legacy-modes/mode/clike";
import { clojure } from "@codemirror/legacy-modes/mode/clojure";
import { cmake } from "@codemirror/legacy-modes/mode/cmake";
import { coffeeScript } from "@codemirror/legacy-modes/mode/coffeescript";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { elm } from "@codemirror/legacy-modes/mode/elm";
import { erlang } from "@codemirror/legacy-modes/mode/erlang";
import { gherkin } from "@codemirror/legacy-modes/mode/gherkin";
import { groovy } from "@codemirror/legacy-modes/mode/groovy";
import { haskell } from "@codemirror/legacy-modes/mode/haskell";
import { http } from "@codemirror/legacy-modes/mode/http";
import { jinja2 } from "@codemirror/legacy-modes/mode/jinja2";
import { julia } from "@codemirror/legacy-modes/mode/julia";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { fSharp, oCaml } from "@codemirror/legacy-modes/mode/mllike";
import { nginx } from "@codemirror/legacy-modes/mode/nginx";
import { perl } from "@codemirror/legacy-modes/mode/perl";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { protobuf } from "@codemirror/legacy-modes/mode/protobuf";
import { pug } from "@codemirror/legacy-modes/mode/pug";
import { r } from "@codemirror/legacy-modes/mode/r";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import { wast } from "@codemirror/legacy-modes/mode/wast";
import type { Extension } from "@codemirror/state";
import { parseMixed } from "@lezer/common";
import { styleTags, tags as t } from "@lezer/highlight";
import { LRParser } from "@lezer/lr";

/**
 * Coder Noir syntax highlighting tokens (`5f806e672d:components/skin/noir.coax`),
 * extended for Markdown + YAML frontmatter, Astro, HTML/JSX, diffs, shell, and configs.
 */
export const coderNoirHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#7fb2e8" },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: "#9fd08a" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#e6c15c" },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], color: "#e6c15c" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#d093d0" },
  {
    tag: [t.propertyName, t.definition(t.propertyName), t.attributeName, t.labelName],
    color: "#74cfd1",
  },
  { tag: [t.special(t.variableName)], color: "#e6c15c" },
  { tag: [t.variableName, t.definition(t.variableName)], color: "#ededed" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#656565", fontStyle: "italic" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket, t.angleBracket], color: "#818181" },
  { tag: [t.meta], color: "#8e9aaf" },
  { tag: [t.tagName], color: "#7fb2e8" },
  {
    tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6],
    color: "#f5f5f5",
    fontWeight: "600",
  },
  { tag: [t.processingInstruction], color: "#7fb2e8" },
  { tag: [t.contentSeparator], color: "#525252" },
  { tag: [t.monospace], color: "#d093d0" },
  { tag: [t.quote], color: "#a8a8a8", fontStyle: "italic" },
  { tag: [t.strong], color: "#ededed", fontWeight: "600" },
  { tag: [t.emphasis], color: "#d4d4d4", fontStyle: "italic" },
  { tag: [t.strikethrough], color: "#818181", textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "#74cfd1", textDecoration: "underline" },
  { tag: [t.inserted], color: "#9fd08a" },
  { tag: [t.deleted], color: "#ff6b6b" },
  { tag: [t.changed], color: "#e6c15c" },
  { tag: [t.invalid], color: "#ff4d42" },
]);

function legacy<T>(parser: StreamParser<T>): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(parser));
}

/**
 * Outer `---` ... `---` frontmatter grammar (same LR automaton as `@codemirror/lang-yaml`'s
 * `frontmatterLanguage`, reused here to parse TypeScript frontmatter in `.astro` files).
 */
const dashFrontmatterParser = LRParser.deserialize({
  version: 14,
  states:
    "!vOQOPOOO]OPO'#C_OhOPO'#C^OOOO'#Cc'#CcOpOPO'#CaQOOOOOO{OPOOOOOO'#Cb'#CbO!WOPO'#C`O!`OPO,58xOOOO-E6a-E6aOOOO-E6`-E6`OOOO'#C_'#C_OOOO1G.d1G.d",
  stateData: "!h~OXPOYROWTP~OWVXXRXYRX~OYVOXSP~OXROYROWTX~OXROYROWTP~OYVOXSX~OX[O~OXY~",
  goto: "vWPPX[beioRUOQQOR]XRXQTTOUQWQRZWSSOURYS",
  nodeNames: "⚠ Document Frontmatter DashLine FrontmatterContent Body",
  maxTerm: 10,
  skippedNodes: [0],
  repeatNodeCount: 2,
  tokenData:
    "$z~RXOYnYZ!^Z]n]^!^^}n}!O!i!O;'Sn;'S;=`!c<%lOn~qXOYnYZ!^Z]n]^!^^;'Sn;'S;=`!c<%l~n~On~~!^~!cOY~~!fP;=`<%ln~!lZOYnYZ!^Z]n]^!^^}n}!O#_!O;'Sn;'S;=`!c<%l~n~On~~!^~#bZOYnYZ!^Z]n]^!^^}n}!O$T!O;'Sn;'S;=`!c<%l~n~On~~!^~$WXOYnYZ$sZ]n]^$s^;'Sn;'S;=`!c<%l~n~On~~$s~$zOX~Y~",
  tokenizers: [0],
  topRules: { Document: [0, 1] },
  tokenPrec: 67,
});

const dashFrontmatterLanguage = LRLanguage.define({
  name: "astro-frontmatter",
  parser: dashFrontmatterParser.configure({
    props: [styleTags({ DashLine: t.meta })],
  }),
});

/** Find top-level `{ ... }` template expression ranges inside an HTML text node. */
function findBraceExpressionRanges(
  text: string,
  baseOffset: number,
): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  let depth = 0;
  let start = -1;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (depth > 0 && (ch === "'" || ch === '"' || ch === "`")) {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        if (i - start > 1) {
          ranges.push({ from: baseOffset + start + 1, to: baseOffset + i });
        }
        start = -1;
      }
    }
  }
  return ranges;
}

/**
 * HTML template parser enhanced with TypeScript `<script>`, CSS `<style>`, and `{expr}` JSX
 * attribute/body interpolation overlays (used for `.astro` and `.svelte`).
 */
function makeTemplateHtmlLanguage(name: string): LRLanguage {
  const baseHtml = html({
    selfClosingTags: true,
    autoCloseTags: true,
    matchClosingTags: true,
  }).language as LRLanguage;

  return LRLanguage.define({
    name,
    parser: baseHtml.parser.configure({
      wrap: parseMixed((node, input) => {
        if (node.name === "ScriptText") {
          return { parser: typescriptLanguage.parser };
        }
        if (node.name === "StyleText") {
          return { parser: cssLanguage.parser };
        }
        if (node.name === "UnquotedAttributeValue") {
          const raw = input.read(node.from, node.to);
          if (raw.startsWith("{") && raw.endsWith("}") && raw.length > 2) {
            return {
              parser: tsxLanguage.parser,
              overlay: [{ from: node.from + 1, to: node.to - 1 }],
            };
          }
        }
        if (node.name === "Text") {
          const raw = input.read(node.from, node.to);
          if (raw.includes("{") && raw.includes("}")) {
            const overlay = findBraceExpressionRanges(raw, node.from);
            if (overlay.length > 0) {
              return { parser: tsxLanguage.parser, overlay };
            }
          }
        }
        return null;
      }),
    }),
    languageData: htmlLanguage.data,
  });
}

const astroTemplateHtmlLanguage = makeTemplateHtmlLanguage("astro-html");
const svelteTemplateHtmlLanguage = makeTemplateHtmlLanguage("svelte");

/**
 * First-class Astro (`.astro`) support:
 * - Leading `---` ... `---` fence parsed as full TypeScript
 * - Template body parsed as HTML + TypeScript `<script>` + CSS `<style>` + `{expr}` expressions
 */
export function astro(): LanguageSupport {
  return new LanguageSupport(
    dashFrontmatterLanguage.configure({
      wrap: parseMixed((node) => {
        if (node.name === "FrontmatterContent") {
          return { parser: typescriptLanguage.parser };
        }
        if (node.name === "Body") {
          return { parser: astroTemplateHtmlLanguage.parser };
        }
        return null;
      }),
    }),
    [javascript({ typescript: true, jsx: true }).support],
  );
}

/** First-class Svelte (`.svelte`) support: HTML + TS `<script>` + CSS `<style>` + `{expr}`. */
export function svelte(): LanguageSupport {
  return new LanguageSupport(svelteTemplateHtmlLanguage, [
    javascript({ typescript: true }).support,
  ]);
}

const MARKDOWN_CODE_LANGUAGES: Readonly<Record<string, () => Language>> = {
  ts: () => typescriptLanguage,
  mts: () => typescriptLanguage,
  cts: () => typescriptLanguage,
  typescript: () => typescriptLanguage,
  tsx: () => tsxLanguage,
  js: () => javascriptLanguage,
  mjs: () => javascriptLanguage,
  cjs: () => javascriptLanguage,
  javascript: () => javascriptLanguage,
  jsx: () => jsxLanguage,
  astro: () => astro().language,
  svelte: () => svelte().language,
  vue: () => vue().language,
  html: () => html().language,
  htm: () => html().language,
  xml: () => xml().language,
  svg: () => xml().language,
  plist: () => xml().language,
  css: () => css().language,
  postcss: () => css().language,
  pcss: () => css().language,
  scss: () => sass().language,
  sass: () => sass({ indented: true }).language,
  less: () => less().language,
  json: () => json().language,
  jsonc: () => json().language,
  json5: () => json().language,
  yaml: () => yamlLanguage,
  yml: () => yamlLanguage,
  toml: () => legacy(toml).language,
  sh: () => legacy(shell).language,
  bash: () => legacy(shell).language,
  zsh: () => legacy(shell).language,
  shell: () => legacy(shell).language,
  fish: () => legacy(shell).language,
  console: () => legacy(shell).language,
  py: () => python().language,
  python: () => python().language,
  rs: () => rust().language,
  rust: () => rust().language,
  go: () => go().language,
  golang: () => go().language,
  c: () => cpp().language,
  h: () => cpp().language,
  cpp: () => cpp().language,
  cc: () => cpp().language,
  cxx: () => cpp().language,
  hpp: () => cpp().language,
  "c++": () => cpp().language,
  java: () => java().language,
  php: () => php().language,
  sql: () => sql().language,
  postgres: () => sql().language,
  postgresql: () => sql().language,
  sqlite: () => sql().language,
  mysql: () => sql().language,
  swift: () => legacy(swift).language,
  kt: () => legacy(kotlin).language,
  kts: () => legacy(kotlin).language,
  kotlin: () => legacy(kotlin).language,
  cs: () => legacy(csharp).language,
  csharp: () => legacy(csharp).language,
  "c#": () => legacy(csharp).language,
  rb: () => legacy(ruby).language,
  ruby: () => legacy(ruby).language,
  dockerfile: () => legacy(dockerFile).language,
  docker: () => legacy(dockerFile).language,
  diff: () => legacy(diff).language,
  patch: () => legacy(diff).language,
  proto: () => legacy(protobuf).language,
  protobuf: () => legacy(protobuf).language,
  ini: () => legacy(properties).language,
  env: () => legacy(properties).language,
  dotenv: () => legacy(properties).language,
  properties: () => legacy(properties).language,
  conf: () => legacy(properties).language,
  cfg: () => legacy(properties).language,
  lua: () => legacy(lua).language,
  http: () => legacy(http).language,
};

function resolveMarkdownCodeLanguage(info: string): Language | null {
  const token = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!token) return null;
  const factory = MARKDOWN_CODE_LANGUAGES[token];
  return factory ? factory() : null;
}

/** Markdown / MDX with YAML `---` frontmatter + instant synchronous fenced code highlighting. */
export function markdownWithFrontmatter(): LanguageSupport {
  return yamlFrontmatter({
    content: markdown({
      base: markdownLanguage,
      codeLanguages: resolveMarkdownCodeLanguage,
    }),
  });
}

function fileNameLower(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase();
}

export function isMarkdownPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".md") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".mdc")
  );
}

export interface MarkdownFrontmatterEntry {
  readonly key: string;
  readonly value: string;
}

export interface SplitMarkdownFrontmatter {
  readonly entries: readonly MarkdownFrontmatterEntry[];
  readonly body: string;
}

/**
 * Splits leading YAML frontmatter (`---\n...\n---`) from a Markdown/MDX document
 * for clean Preview rendering while preserving the exact body below.
 */
export function splitMarkdownFrontmatter(content: string): SplitMarkdownFrontmatter {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!match) {
    return { entries: [], body: content };
  }
  const rawYaml = match[1] ?? "";
  const body = content.slice(match[0].length);
  const entries: MarkdownFrontmatterEntry[] = [];
  const lines = rawYaml.split(/\r?\n/);

  let currentKey: string | null = null;
  let currentValLines: string[] = [];
  let isListValue = false;
  const flush = () => {
    if (currentKey !== null) {
      const joined = (isListValue ? currentValLines.join(", ") : currentValLines.join(" ")).trim();
      const unquoted =
        (joined.startsWith("'") && joined.endsWith("'") && joined.length >= 2) ||
        (joined.startsWith('"') && joined.endsWith('"') && joined.length >= 2)
          ? joined.slice(1, -1)
          : joined;
      entries.push({ key: currentKey, value: unquoted });
      currentKey = null;
      currentValLines = [];
      isListValue = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      flush();
      currentKey = kv[1]!;
      const rest = kv[2]!.trim();
      if (rest && rest !== "|" && rest !== ">" && rest !== "|-" && rest !== ">-") {
        currentValLines.push(rest);
      }
    } else if (currentKey !== null) {
      if (trimmed.startsWith("- ")) {
        isListValue = true;
        currentValLines.push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ""));
      } else {
        currentValLines.push(trimmed);
      }
    }
  }
  flush();

  return { entries, body };
}

export function languageExtensionForPath(filePath: string): Extension[] {
  const lower = filePath.toLowerCase();
  const base = fileNameLower(filePath);

  // Special filenames without traditional extensions
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "containerfile" || lower.endsWith(".dockerfile")) {
    return [legacy(dockerFile)];
  }
  if (base === "makefile" || base === "gnumakefile" || lower.endsWith(".mk")) {
    return [legacy(shell)];
  }
  if (base === "cmakelists.txt" || lower.endsWith(".cmake")) {
    return [legacy(cmake)];
  }
  if (base === "gemfile" || base === "podfile" || base === "rakefile" || base === "fastfile" || base === "vagrantfile") {
    return [legacy(ruby)];
  }
  if (base === "jenkinsfile") {
    return [legacy(groovy)];
  }
  if (base === "nginx.conf" || lower.endsWith(".nginx")) {
    return [legacy(nginx)];
  }
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".gitignore" ||
    base === ".dockerignore" ||
    base === ".npmignore" ||
    base === ".editorconfig" ||
    base === ".npmrc" ||
    base === ".nvmrc"
  ) {
    return [legacy(properties)];
  }
  if (
    base === ".bashrc" ||
    base === ".bash_profile" ||
    base === ".zshrc" ||
    base === ".zprofile" ||
    base === ".profile"
  ) {
    return [legacy(shell)];
  }
  if (base === ".eslintrc" || base === ".prettierrc" || base === ".babelrc") {
    return [json()];
  }

  // Web & JS/TS frameworks
  if (lower.endsWith(".astro")) return [astro()];
  if (lower.endsWith(".svelte")) return [svelte()];
  if (lower.endsWith(".vue")) return [vue()];
  if (lower.endsWith(".tsx")) return [javascript({ typescript: true, jsx: true })];
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts") || lower.endsWith(".d.ts")) {
    return [javascript({ typescript: true })];
  }
  if (lower.endsWith(".jsx")) return [javascript({ jsx: true })];
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return [javascript()];
  }
  if (lower.endsWith(".coffee")) return [legacy(coffeeScript)];

  // Markdown / MDX with YAML frontmatter + fenced code highlighting
  if (isMarkdownPath(lower)) {
    return [markdownWithFrontmatter()];
  }

  // Markup & Stylesheets
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".ejs") || lower.endsWith(".hbs") || lower.endsWith(".handlebars")) {
    return [html()];
  }
  if (lower.endsWith(".xml") || lower.endsWith(".svg") || lower.endsWith(".plist") || lower.endsWith(".xhtml") || lower.endsWith(".xsl") || lower.endsWith(".csproj")) {
    return [xml()];
  }
  if (lower.endsWith(".scss")) return [sass()];
  if (lower.endsWith(".sass")) return [sass({ indented: true })];
  if (lower.endsWith(".less")) return [less()];
  if (lower.endsWith(".css") || lower.endsWith(".pcss") || lower.endsWith(".postcss")) {
    return [css()];
  }
  if (lower.endsWith(".pug") || lower.endsWith(".jade")) return [legacy(pug)];
  if (lower.endsWith(".j2") || lower.endsWith(".jinja") || lower.endsWith(".jinja2") || lower.endsWith(".njk")) {
    return [legacy(jinja2)];
  }

  // Data, Config, Schema & Query
  if (lower.endsWith(".json") || lower.endsWith(".jsonc") || lower.endsWith(".json5") || lower.endsWith(".jsonl") || lower.endsWith(".geojson") || lower.endsWith(".webmanifest")) {
    return [json()];
  }
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return [yaml()];
  if (lower.endsWith(".toml")) return [legacy(toml)];
  if (lower.endsWith(".ini") || lower.endsWith(".cfg") || lower.endsWith(".conf") || lower.endsWith(".properties") || lower.endsWith(".xcconfig")) {
    return [legacy(properties)];
  }
  if (lower.endsWith(".sql") || lower.endsWith(".ddl") || lower.endsWith(".dml") || lower.endsWith(".psql")) {
    return [sql()];
  }
  if (lower.endsWith(".proto")) return [legacy(protobuf)];
  if (lower.endsWith(".diff") || lower.endsWith(".patch")) return [legacy(diff)];
  if (lower.endsWith(".http") || lower.endsWith(".rest")) return [legacy(http)];

  // Systems, Mobile, Backend & Scripting
  if (lower.endsWith(".rs")) return [rust()];
  if (lower.endsWith(".go")) return [go()];
  if (lower.endsWith(".py") || lower.endsWith(".pyi") || lower.endsWith(".pyw")) return [python()];
  if (lower.endsWith(".c") || lower.endsWith(".h") || lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".cxx") || lower.endsWith(".hpp") || lower.endsWith(".hh") || lower.endsWith(".hxx")) {
    return [cpp()];
  }
  if (lower.endsWith(".mm")) return [legacy(objectiveCpp)];
  if (lower.endsWith(".m")) return [legacy(objectiveC)];
  if (lower.endsWith(".swift")) return [legacy(swift)];
  if (lower.endsWith(".kt") || lower.endsWith(".kts")) return [legacy(kotlin)];
  if (lower.endsWith(".java")) return [java()];
  if (lower.endsWith(".cs")) return [legacy(csharp)];
  if (lower.endsWith(".scala") || lower.endsWith(".sc")) return [legacy(scala)];
  if (lower.endsWith(".dart")) return [legacy(dart)];
  if (lower.endsWith(".php") || lower.endsWith(".phtml")) return [php()];
  if (lower.endsWith(".rb") || lower.endsWith(".rake") || lower.endsWith(".gemspec")) return [legacy(ruby)];
  if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh") || lower.endsWith(".fish") || lower.endsWith(".ksh")) {
    return [legacy(shell)];
  }
  if (lower.endsWith(".ps1") || lower.endsWith(".psm1") || lower.endsWith(".psd1")) return [legacy(powerShell)];
  if (lower.endsWith(".lua")) return [legacy(lua)];
  if (lower.endsWith(".pl") || lower.endsWith(".pm")) return [legacy(perl)];
  if (lower.endsWith(".r")) return [legacy(r)];
  if (lower.endsWith(".jl")) return [legacy(julia)];
  if (lower.endsWith(".hs")) return [legacy(haskell)];
  if (lower.endsWith(".erl") || lower.endsWith(".hrl")) return [legacy(erlang)];
  if (lower.endsWith(".clj") || lower.endsWith(".cljs") || lower.endsWith(".cljc") || lower.endsWith(".edn")) {
    return [legacy(clojure)];
  }
  if (lower.endsWith(".ml") || lower.endsWith(".mli")) return [legacy(oCaml)];
  if (lower.endsWith(".fs") || lower.endsWith(".fsi") || lower.endsWith(".fsx")) return [legacy(fSharp)];
  if (lower.endsWith(".elm")) return [legacy(elm)];
  if (lower.endsWith(".groovy") || lower.endsWith(".gradle")) return [legacy(groovy)];
  if (lower.endsWith(".tex") || lower.endsWith(".sty") || lower.endsWith(".cls")) return [legacy(stex)];
  if (lower.endsWith(".wat") || lower.endsWith(".wast")) return [legacy(wast)];
  if (lower.endsWith(".feature")) return [legacy(gherkin)];
  if (lower.endsWith(".v") || lower.endsWith(".sv")) return [legacy(verilog)];
  if (lower.endsWith(".glsl") || lower.endsWith(".vert") || lower.endsWith(".frag") || lower.endsWith(".wgsl") || lower.endsWith(".hlsl") || lower.endsWith(".metal")) {
    return [legacy(shader)];
  }

  return [];
}

export function fileBadgeMeta(filePath: string): { readonly label: string; readonly color: string } {
  const lower = filePath.toLowerCase();
  const base = fileNameLower(filePath);

  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "containerfile" || lower.endsWith(".dockerfile")) {
    return { label: "DKR", color: "#7fb2e8" };
  }
  if (base === "makefile" || base === "gnumakefile" || lower.endsWith(".mk")) {
    return { label: "MK", color: "#e6c15c" };
  }
  if (base === "cmakelists.txt" || lower.endsWith(".cmake")) {
    return { label: "CMK", color: "#7fb2e8" };
  }
  if (base === "gemfile" || base === "podfile" || base === "rakefile" || base === "fastfile" || lower.endsWith(".rb")) {
    return { label: "RB", color: "#ff6b6b" };
  }
  if (base === ".env" || base.startsWith(".env.")) {
    return { label: "ENV", color: "#e6c15c" };
  }
  if (base === ".gitignore" || base === ".dockerignore" || base === ".npmignore") {
    return { label: "GIT", color: "#f97316" };
  }

  if (lower.endsWith(".astro")) return { label: "ASTRO", color: "#ff7a45" };
  if (lower.endsWith(".svelte")) return { label: "SVLT", color: "#ff7a45" };
  if (lower.endsWith(".vue")) return { label: "VUE", color: "#9fd08a" };
  if (lower.endsWith(".tsx")) return { label: "TSX", color: "#7fb2e8" };
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return { label: "TS", color: "#7fb2e8" };
  }
  if (lower.endsWith(".jsx")) return { label: "JSX", color: "#e6c15c" };
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return { label: "JS", color: "#e6c15c" };
  }
  if (lower.endsWith(".mdx")) return { label: "MDX", color: "#74cfd1" };
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdc")) {
    return { label: "MD", color: "#74cfd1" };
  }
  if (lower.endsWith(".json") || lower.endsWith(".jsonc") || lower.endsWith(".json5") || lower.endsWith(".jsonl")) {
    return { label: "{}", color: "#e6c15c" };
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return { label: "HTML", color: "#ff7a45" };
  if (lower.endsWith(".svg")) return { label: "SVG", color: "#e6c15c" };
  if (lower.endsWith(".xml") || lower.endsWith(".plist")) return { label: "XML", color: "#e6c15c" };
  if (lower.endsWith(".scss") || lower.endsWith(".sass")) return { label: "SCSS", color: "#d093d0" };
  if (lower.endsWith(".less")) return { label: "LESS", color: "#d093d0" };
  if (lower.endsWith(".css") || lower.endsWith(".pcss")) return { label: "#", color: "#d093d0" };
  if (lower.endsWith(".rs")) return { label: "RS", color: "#ff7a45" };
  if (lower.endsWith(".go")) return { label: "GO", color: "#74cfd1" };
  if (lower.endsWith(".py") || lower.endsWith(".pyi")) return { label: "PY", color: "#9fd08a" };
  if (lower.endsWith(".swift")) return { label: "SWFT", color: "#ff7a45" };
  if (lower.endsWith(".kt") || lower.endsWith(".kts")) return { label: "KT", color: "#d093d0" };
  if (lower.endsWith(".java")) return { label: "JAVA", color: "#ff7a45" };
  if (lower.endsWith(".cs")) return { label: "C#", color: "#9fd08a" };
  if (lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".cxx") || lower.endsWith(".hpp") || lower.endsWith(".mm")) {
    return { label: "C++", color: "#7fb2e8" };
  }
  if (lower.endsWith(".c") || lower.endsWith(".h") || lower.endsWith(".m")) {
    return { label: "C", color: "#7fb2e8" };
  }
  if (lower.endsWith(".php")) return { label: "PHP", color: "#d093d0" };
  if (lower.endsWith(".sql")) return { label: "SQL", color: "#74cfd1" };
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return { label: "YML", color: "#9fd08a" };
  if (lower.endsWith(".toml")) return { label: "TOML", color: "#e6c15c" };
  if (lower.endsWith(".ini") || lower.endsWith(".cfg") || lower.endsWith(".conf") || lower.endsWith(".properties") || lower.endsWith(".xcconfig")) {
    return { label: "INI", color: "#a8a8a8" };
  }
  if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh") || lower.endsWith(".fish") || base === ".zshrc" || base === ".bashrc") {
    return { label: "SH", color: "#9fd08a" };
  }
  if (lower.endsWith(".ps1")) return { label: "PS1", color: "#7fb2e8" };
  if (lower.endsWith(".proto")) return { label: "PB", color: "#74cfd1" };
  if (lower.endsWith(".diff") || lower.endsWith(".patch")) return { label: "DIFF", color: "#9fd08a" };
  if (lower.endsWith(".lua")) return { label: "LUA", color: "#7fb2e8" };
  if (lower.endsWith(".scala")) return { label: "SCLA", color: "#ff6b6b" };
  if (lower.endsWith(".dart")) return { label: "DART", color: "#74cfd1" };
  if (lower.endsWith(".hs")) return { label: "HS", color: "#d093d0" };
  if (lower.endsWith(".clj") || lower.endsWith(".cljs") || lower.endsWith(".edn")) {
    return { label: "CLJ", color: "#9fd08a" };
  }
  if (lower.endsWith(".glsl") || lower.endsWith(".vert") || lower.endsWith(".frag") || lower.endsWith(".wgsl") || lower.endsWith(".metal")) {
    return { label: "SHDR", color: "#d093d0" };
  }
  if (lower.endsWith(".http") || lower.endsWith(".rest")) return { label: "HTTP", color: "#74cfd1" };
  if (lower.endsWith(".tex")) return { label: "TEX", color: "#9fd08a" };
  if (lower.endsWith(".wat") || lower.endsWith(".wast")) return { label: "WASM", color: "#d093d0" };
  if (lower.endsWith(".feature")) return { label: "BDD", color: "#9fd08a" };
  return { label: "TXT", color: "#818181" };
}
