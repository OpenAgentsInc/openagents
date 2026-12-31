import type { DiffFileModel, DiffLine } from "@openagentsinc/app-contracts";

export type SyntaxTokenKind =
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "type"
  | "function"
  | "operator"
  | "property"
  | "plain";

export interface SyntaxToken {
  readonly text: string;
  readonly kind: SyntaxTokenKind;
  readonly color: string;
}

export interface SyntaxLine {
  readonly lineNumber: number;
  readonly tokens: ReadonlyArray<SyntaxToken>;
}

export interface SyntaxHighlightResult {
  readonly language: string;
  readonly displayLanguage: string;
  readonly engine: "native" | "fallback";
  readonly lines: ReadonlyArray<SyntaxLine>;
}

/**
 * Coder Noir syntax palette designed for Psionic Mono on `#0A0A0A` / `#0E0E0E` grounds
 * (ported from `openagents` commit `5f806e672d:components/skin/noir.coax`).
 */
export const DARKLIT_TOKEN_COLORS: Readonly<Record<SyntaxTokenKind, string>> = {
  keyword: "#D093D0",
  string: "#9FD08A",
  number: "#E6C15C",
  comment: "#818181",
  type: "#74CFD1",
  function: "#7FB2E8",
  operator: "#C9C9C9",
  property: "#F2D47C",
  plain: "#EDEDED",
};

/**
 * `@pierre/highlights` 153-language numeric IDs used by native `OAHighlights`.
 */
const PIERRE_LANGUAGE_IDS: Readonly<Record<string, number>> = {
  bash: 11,
  sh: 11,
  shell: 11,
  zsh: 11,
  c: 16,
  h: 16,
  cmake: 19,
  "c++": 25,
  cc: 25,
  cpp: 25,
  cxx: 25,
  hpp: 25,
  "c#": 26,
  cs: 26,
  csharp: 26,
  css: 27,
  postcss: 27,
  dart: 32,
  diff: 34,
  patch: 34,
  docker: 35,
  dockerfile: 35,
  dotenv: 36,
  env: 36,
  elixir: 37,
  ex: 37,
  go: 52,
  golang: 52,
  graphql: 53,
  gradle: 55,
  groovy: 55,
  html: 62,
  ini: 64,
  java: 65,
  javascript: 67,
  js: 67,
  mjs: 67,
  cjs: 67,
  json: 68,
  jsonc: 68,
  json5: 68,
  jsx: 72,
  kotlin: 76,
  kt: 76,
  kts: 76,
  lua: 84,
  make: 86,
  makefile: 86,
  markdown: 87,
  md: 87,
  nix: 94,
  perl: 100,
  php: 101,
  prisma: 106,
  proto: 109,
  protobuf: 109,
  py: 112,
  python: 112,
  r: 114,
  rb: 119,
  ruby: 119,
  rs: 120,
  rust: 120,
  scala: 123,
  scss: 124,
  sql: 128,
  postgres: 128,
  postgresql: 128,
  sqlite: 128,
  mysql: 128,
  svelte: 131,
  swift: 132,
  hcl: 134,
  terraform: 134,
  tf: 134,
  toml: 135,
  ts: 136,
  mts: 136,
  cts: 136,
  typescript: 136,
  tsx: 139,
  vue: 146,
  xml: 150,
  yaml: 151,
  yml: 151,
  zig: 152,
};

const DISPLAY_LABELS: Readonly<Record<string, string>> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  jsx: "JSX",
  swift: "Swift",
  kotlin: "Kotlin",
  rust: "Rust",
  python: "Python",
  json: "JSON",
  bash: "Bash",
  sql: "SQL",
  c: "C",
  cpp: "C++",
  go: "Go",
  html: "HTML",
  css: "CSS",
  yaml: "YAML",
  toml: "TOML",
  markdown: "Markdown",
  diff: "Diff",
  zig: "Zig",
  plain: "Text",
};

export function normalizeLanguage(hint?: string): string {
  const key = (hint ?? "").trim().toLowerCase();
  if (!key) return "plain";
  switch (key) {
    case "ts":
    case "mts":
    case "cts":
    case "typescript":
      return "typescript";
    case "tsx":
      return "tsx";
    case "js":
    case "mjs":
    case "cjs":
    case "javascript":
      return "javascript";
    case "jsx":
      return "jsx";
    case "swift":
      return "swift";
    case "kt":
    case "kts":
    case "kotlin":
      return "kotlin";
    case "rs":
    case "rust":
      return "rust";
    case "py":
    case "python":
      return "python";
    case "json":
    case "jsonc":
    case "json5":
      return "json";
    case "sh":
    case "bash":
    case "shell":
    case "zsh":
      return "bash";
    case "sql":
    case "postgres":
    case "postgresql":
    case "sqlite":
    case "mysql":
      return "sql";
    default:
      return key;
  }
}

export function formatLanguageLabel(hint?: string): string {
  const normalized = normalizeLanguage(hint);
  if (DISPLAY_LABELS[normalized]) return DISPLAY_LABELS[normalized]!;
  if (!hint || !hint.trim()) return "Text";
  const raw = hint.trim();
  return raw.length <= 4 ? raw.toUpperCase() : raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function resolveHighlightsLanguageId(hint?: string): number {
  const key = (hint ?? "").trim().toLowerCase();
  if (!key) return 0;
  return PIERRE_LANGUAGE_IDS[key] ?? PIERRE_LANGUAGE_IDS[normalizeLanguage(key)] ?? 0;
}

/**
 * Maps `@pierre/highlights` numeric token IDs (0..72) onto Darklit v2 semantic kinds.
 */
export function mapPierreTokenIdToKind(tokenId: number): SyntaxTokenKind {
  switch (tokenId) {
    case 0:
    case 11:
    case 12:
    case 13:
    case 52:
    case 71:
    case 72:
      return "plain";
    case 4:
    case 5:
    case 26:
    case 62:
      return "comment";
    case 1:
    case 2:
    case 10:
    case 42:
    case 44:
    case 53:
      return "string";
    case 22:
    case 23:
    case 29:
    case 30:
    case 58:
    case 60:
    case 69:
      return "number";
    case 6:
    case 7:
    case 41:
    case 48:
    case 49:
    case 50:
    case 51:
    case 54:
    case 70:
      return "property";
    case 3:
    case 24:
    case 45:
    case 46:
    case 47:
      return "type";
    case 21:
    case 25:
    case 28:
    case 64:
    case 66:
      return "function";
    case 31:
    case 32:
    case 33:
    case 34:
    case 35:
    case 36:
    case 37:
    case 38:
    case 39:
    case 59:
      return "operator";
    case 8:
    case 9:
    case 14:
    case 15:
    case 16:
    case 17:
    case 18:
    case 19:
    case 20:
    case 27:
    case 40:
    case 43:
    case 55:
    case 56:
    case 57:
    case 61:
    case 63:
    case 65:
    case 67:
    case 68:
      return "keyword";
    default:
      return "plain";
  }
}

export interface NativeOAHighlightsLexer {
  tokenize(source: string, language: number): ArrayBuffer | undefined;
}

interface NitroModulesProxyLike {
  hasHybridClass?: ((name: string) => boolean) | undefined;
  getHybridClass?: ((name: string) => new () => NativeOAHighlightsLexer) | undefined;
}

let cachedNativeLexer: NativeOAHighlightsLexer | null | undefined;

function getNativeLexer(): NativeOAHighlightsLexer | null {
  if (cachedNativeLexer !== undefined) return cachedNativeLexer;
  try {
    const proxy = (
      globalThis as unknown as { readonly NitroModulesProxy?: NitroModulesProxyLike }
    ).NitroModulesProxy;
    if (!proxy || typeof proxy.getHybridClass !== "function") {
      cachedNativeLexer = null;
      return null;
    }
    if (
      typeof proxy.hasHybridClass === "function" &&
      !proxy.hasHybridClass("oahighlights.OAHighlights")
    ) {
      cachedNativeLexer = null;
      return null;
    }
    const OAHighlightsCtor = proxy.getHybridClass("oahighlights.OAHighlights");
    if (typeof OAHighlightsCtor !== "function") {
      cachedNativeLexer = null;
      return null;
    }
    cachedNativeLexer = new OAHighlightsCtor();
    return cachedNativeLexer;
  } catch {
    cachedNativeLexer = null;
    return null;
  }
}

/** Resets cached native lexer lookup (useful in tests). */
export function resetNativeLexerCache(): void {
  cachedNativeLexer = undefined;
}

function makeToken(text: string, kind: SyntaxTokenKind): SyntaxToken {
  return { text, kind, color: DARKLIT_TOKEN_COLORS[kind] };
}

function pushMergedToken(tokens: SyntaxToken[], text: string, kind: SyntaxTokenKind): void {
  if (text.length === 0) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === kind) {
    tokens[tokens.length - 1] = makeToken(prev.text + text, kind);
  } else {
    tokens.push(makeToken(text, kind));
  }
}

/**
 * Decodes `@pierre/highlights` `(endUtf16, tokenId)` uint32 pairs where
 * `tokenId === 0xffffffff` marks end-of-line and `endUtf16` advances to the next line start.
 */
export function decodeNativeHighlightBuffer(
  source: string,
  buffer: ArrayBuffer,
): ReadonlyArray<SyntaxLine> {
  const pairs = new Uint32Array(buffer);
  const lines: SyntaxLine[] = [];
  let currentTokens: SyntaxToken[] = [];
  let pos = 0;

  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const endUtf16 = pairs[i]!;
    const tokenId = pairs[i + 1]!;
    if (tokenId === 0xffffffff) {
      const nextPos = Math.min(source.length, Math.max(pos, endUtf16));
      if (nextPos > pos) {
        const trailing = source.slice(pos, nextPos).replace(/\r?\n$/, "");
        if (trailing.length > 0) pushMergedToken(currentTokens, trailing, "plain");
      }
      lines.push({ lineNumber: lines.length + 1, tokens: currentTokens });
      currentTokens = [];
      pos = nextPos;
      continue;
    }
    const clampedEnd = Math.min(source.length, endUtf16);
    if (clampedEnd <= pos) continue;
    const chunk = source.slice(pos, clampedEnd);
    const kind = mapPierreTokenIdToKind(tokenId);
    // Split any multi-line token (e.g. block comment or template literal) across lines cleanly.
    if (chunk.includes("\n")) {
      const parts = chunk.split("\n");
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p]!.replace(/\r$/, "");
        if (part.length > 0) pushMergedToken(currentTokens, part, kind);
        if (p < parts.length - 1) {
          lines.push({ lineNumber: lines.length + 1, tokens: currentTokens });
          currentTokens = [];
        }
      }
    } else {
      pushMergedToken(currentTokens, chunk, kind);
    }
    pos = clampedEnd;
  }

  if (pos < source.length) {
    const rest = source.slice(pos).replace(/\r\n/g, "\n").split("\n");
    for (let r = 0; r < rest.length; r++) {
      if (rest[r]!.length > 0) pushMergedToken(currentTokens, rest[r]!, "plain");
      if (r < rest.length - 1) {
        lines.push({ lineNumber: lines.length + 1, tokens: currentTokens });
        currentTokens = [];
      }
    }
  }

  if (currentTokens.length > 0 || lines.length === 0) {
    lines.push({ lineNumber: lines.length + 1, tokens: currentTokens });
  }

  return lines;
}

// ---------------------------------------------------------------------------
// Zero-dependency TypeScript fallback lexer (8 core languages + generic mode)
// ---------------------------------------------------------------------------

interface LanguageGrammar {
  readonly keywords: ReadonlySet<string>;
  readonly types: ReadonlySet<string>;
  readonly lineComment: "//" | "#" | "--" | null;
  readonly blockComment: boolean;
  readonly caseInsensitiveKeywords?: boolean | undefined;
  readonly supportsBacktickString?: boolean | undefined;
  readonly supportsSingleQuoteString?: boolean | undefined;
  readonly supportsHashVars?: boolean | undefined;
  readonly isJson?: boolean | undefined;
  readonly isBash?: boolean | undefined;
  readonly isSql?: boolean | undefined;
  readonly isRust?: boolean | undefined;
}

const TS_KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "declare", "default", "delete", "do", "else", "enum", "export",
  "extends", "false", "finally", "for", "from", "function", "get", "if",
  "implements", "import", "in", "infer", "instanceof", "interface", "is", "keyof",
  "let", "module", "namespace", "new", "null", "of", "override", "package",
  "private", "protected", "public", "readonly", "return", "satisfies", "set",
  "static", "super", "switch", "this", "throw", "true", "try", "type", "typeof",
  "undefined", "var", "void", "while", "with", "yield",
]);

const TS_TYPES = new Set([
  "any", "bigint", "boolean", "never", "number", "object", "string", "symbol",
  "unknown", "Array", "ArrayBuffer", "Date", "Error", "Map", "Promise", "Record",
  "Readonly", "ReadonlyArray", "Partial", "Required", "Omit", "Pick", "Set",
  "Uint8Array", "Uint32Array",
]);

const SWIFT_KEYWORDS = new Set([
  "actor", "any", "as", "associatedtype", "async", "await", "break", "case",
  "catch", "class", "continue", "default", "defer", "deinit", "do", "else",
  "enum", "extension", "fallthrough", "false", "fileprivate", "final", "for",
  "func", "get", "guard", "if", "import", "in", "indirect", "infix", "init",
  "inout", "internal", "is", "lazy", "let", "mutating", "nil", "nonisolated",
  "nonmutating", "open", "operator", "optional", "override", "postfix", "prefix",
  "private", "protocol", "public", "repeat", "required", "rethrows", "return",
  "self", "Self", "set", "some", "static", "struct", "subscript", "super",
  "switch", "throw", "throws", "true", "try", "typealias", "unowned", "var",
  "weak", "where", "while",
]);

const SWIFT_TYPES = new Set([
  "Any", "AnyObject", "Array", "Bool", "CGFloat", "CGRect", "CGSize", "Character",
  "Data", "Date", "Dictionary", "Double", "Error", "Float", "Int", "Int32",
  "Int64", "NSObject", "Optional", "Result", "Set", "String", "Task", "UInt",
  "UInt8", "UInt32", "URL", "UUID", "Void", "UIView", "UIColor",
]);

const KOTLIN_KEYWORDS = new Set([
  "abstract", "actual", "annotation", "as", "break", "by", "catch", "class",
  "companion", "const", "constructor", "continue", "crossinline", "data", "do",
  "else", "enum", "expect", "external", "false", "final", "finally", "for", "fun",
  "get", "if", "import", "in", "infix", "init", "inline", "inner", "interface",
  "internal", "is", "lateinit", "noinline", "null", "object", "open", "operator",
  "out", "override", "package", "private", "protected", "public", "reified",
  "return", "sealed", "set", "super", "suspend", "tailrec", "this", "throw",
  "true", "try", "typealias", "val", "var", "vararg", "when", "where", "while",
]);

const KOTLIN_TYPES = new Set([
  "Any", "Array", "Boolean", "Byte", "ByteArray", "Char", "Double", "Float",
  "Int", "IntArray", "List", "Long", "Map", "MutableList", "MutableMap",
  "Nothing", "Pair", "Result", "Set", "Short", "String", "Throwable", "Unit",
]);

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else",
  "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
  "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static",
  "struct", "super", "trait", "true", "type", "union", "unsafe", "use", "where",
  "while",
]);

const RUST_TYPES = new Set([
  "bool", "char", "f32", "f64", "i8", "i16", "i32", "i64", "i128", "isize",
  "str", "u8", "u16", "u32", "u64", "u128", "usize", "Arc", "Box", "Cow",
  "HashMap", "HashSet", "Mutex", "Option", "Pin", "Rc", "Result", "String",
  "Vec",
]);

const PYTHON_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "case", "class", "continue",
  "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
  "global", "if", "import", "in", "is", "lambda", "match", "None", "nonlocal",
  "not", "or", "pass", "raise", "return", "self", "True", "try", "while", "with",
  "yield",
]);

const PYTHON_TYPES = new Set([
  "Any", "bool", "bytes", "Callable", "dict", "Dict", "float", "int", "Iterable",
  "list", "List", "Mapping", "object", "Optional", "Sequence", "set", "Set",
  "str", "tuple", "Tuple", "TypeVar", "Union",
]);

const BASH_KEYWORDS = new Set([
  "case", "cd", "curl", "do", "done", "echo", "elif", "else", "esac", "exec",
  "exit", "export", "fi", "for", "function", "git", "if", "in", "local", "npm",
  "npx", "pnpm", "printf", "read", "readonly", "return", "select", "set", "shift",
  "source", "sudo", "then", "time", "trap", "true", "false", "unset", "until",
  "while",
]);

const SQL_KEYWORDS = new Set([
  "add", "all", "alter", "and", "as", "asc", "begin", "between", "by", "case",
  "check", "column", "commit", "conflict", "constraint", "create", "cross",
  "default", "delete", "desc", "distinct", "do", "drop", "else", "end", "exists",
  "false", "foreign", "from", "full", "group", "having", "if", "ilike", "in",
  "index", "inner", "insert", "into", "is", "join", "key", "left", "like",
  "limit", "not", "null", "offset", "on", "or", "order", "outer", "over",
  "partition", "primary", "references", "returning", "right", "rollback",
  "select", "set", "table", "then", "true", "union", "unique", "update", "using",
  "values", "view", "when", "where", "with",
]);

const SQL_TYPES = new Set([
  "bigint", "bigserial", "bool", "boolean", "bytea", "char", "date", "decimal",
  "double", "float", "int", "int4", "int8", "integer", "json", "jsonb", "numeric",
  "real", "serial", "smallint", "text", "time", "timestamp", "timestamptz",
  "uuid", "varchar",
]);

const JSON_KEYWORDS = new Set(["true", "false", "null"]);

function grammarForLanguage(lang: string): LanguageGrammar {
  switch (lang) {
    case "typescript":
    case "tsx":
    case "javascript":
    case "jsx":
      return {
        keywords: TS_KEYWORDS,
        types: TS_TYPES,
        lineComment: "//",
        blockComment: true,
        supportsBacktickString: true,
        supportsSingleQuoteString: true,
      };
    case "swift":
      return {
        keywords: SWIFT_KEYWORDS,
        types: SWIFT_TYPES,
        lineComment: "//",
        blockComment: true,
        supportsSingleQuoteString: false,
      };
    case "kotlin":
      return {
        keywords: KOTLIN_KEYWORDS,
        types: KOTLIN_TYPES,
        lineComment: "//",
        blockComment: true,
        supportsSingleQuoteString: true,
      };
    case "rust":
      return {
        keywords: RUST_KEYWORDS,
        types: RUST_TYPES,
        lineComment: "//",
        blockComment: true,
        supportsSingleQuoteString: false,
        isRust: true,
      };
    case "python":
      return {
        keywords: PYTHON_KEYWORDS,
        types: PYTHON_TYPES,
        lineComment: "#",
        blockComment: false,
        supportsSingleQuoteString: true,
      };
    case "json":
      return {
        keywords: JSON_KEYWORDS,
        types: new Set(),
        lineComment: "//",
        blockComment: true,
        isJson: true,
      };
    case "bash":
      return {
        keywords: BASH_KEYWORDS,
        types: new Set(),
        lineComment: "#",
        blockComment: false,
        supportsSingleQuoteString: true,
        supportsBacktickString: true,
        isBash: true,
      };
    case "sql":
      return {
        keywords: SQL_KEYWORDS,
        types: SQL_TYPES,
        lineComment: "--",
        blockComment: true,
        caseInsensitiveKeywords: true,
        supportsSingleQuoteString: true,
        isSql: true,
      };
    default:
      return {
        keywords: TS_KEYWORDS,
        types: new Set(),
        lineComment: "//",
        blockComment: true,
        supportsSingleQuoteString: true,
      };
  }
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isOperatorChar(ch: string): boolean {
  return "=+-*/%&|^!~<>?:;.,()[]{}".includes(ch);
}

function tokenizeFallback(source: string, lang: string): ReadonlyArray<SyntaxLine> {
  const grammar = grammarForLanguage(lang);
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const result: SyntaxLine[] = [];
  let inBlockComment = false;
  let tripleQuoteDelim: '"""' | "'''" | null = null;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const line = rawLines[lineIdx]!;
    const tokens: SyntaxToken[] = [];
    let i = 0;
    const len = line.length;
    let prevNonWsChar = "";

    while (i < len) {
      // Continue multi-line block comment
      if (inBlockComment) {
        const end = line.indexOf("*/", i);
        if (end === -1) {
          pushMergedToken(tokens, line.slice(i), "comment");
          i = len;
        } else {
          pushMergedToken(tokens, line.slice(i, end + 2), "comment");
          i = end + 2;
          inBlockComment = false;
        }
        continue;
      }

      // Continue multi-line triple-quoted string (Python / Swift / Kotlin)
      if (tripleQuoteDelim !== null) {
        const end = line.indexOf(tripleQuoteDelim, i);
        if (end === -1) {
          pushMergedToken(tokens, line.slice(i), "string");
          i = len;
        } else {
          pushMergedToken(tokens, line.slice(i, end + 3), "string");
          i = end + 3;
          tripleQuoteDelim = null;
        }
        continue;
      }

      const ch = line[i]!;
      const next = i + 1 < len ? line[i + 1]! : "";

      // Whitespace
      if (ch === " " || ch === "\t") {
        let j = i + 1;
        while (j < len && (line[j] === " " || line[j] === "\t")) j++;
        pushMergedToken(tokens, line.slice(i, j), "plain");
        i = j;
        continue;
      }

      // Block comment start
      if (grammar.blockComment && ch === "/" && next === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end === -1) {
          pushMergedToken(tokens, line.slice(i), "comment");
          inBlockComment = true;
          i = len;
        } else {
          pushMergedToken(tokens, line.slice(i, end + 2), "comment");
          i = end + 2;
        }
        continue;
      }

      // Line comment
      if (
        (grammar.lineComment === "//" && ch === "/" && next === "/") ||
        (grammar.lineComment === "--" && ch === "-" && next === "-") ||
        (grammar.lineComment === "#" && ch === "#")
      ) {
        pushMergedToken(tokens, line.slice(i), "comment");
        i = len;
        continue;
      }

      // Triple-quoted strings
      if (
        (ch === '"' && line.startsWith('"""', i)) ||
        (grammar.supportsSingleQuoteString && ch === "'" && line.startsWith("'''", i))
      ) {
        const delim = ch === '"' ? '"""' : "'''";
        const end = line.indexOf(delim, i + 3);
        if (end === -1) {
          pushMergedToken(tokens, line.slice(i), "string");
          tripleQuoteDelim = delim;
          i = len;
        } else {
          pushMergedToken(tokens, line.slice(i, end + 3), "string");
          i = end + 3;
        }
        prevNonWsChar = delim[0]!;
        continue;
      }

      // Python prefixed strings: f"...", r"...", b"..."
      if (
        lang === "python" &&
        (ch === "f" || ch === "r" || ch === "b" || ch === "u" || ch === "F" || ch === "R" || ch === "B") &&
        (next === '"' || next === "'")
      ) {
        const quote = next;
        let j = i + 2;
        while (j < len) {
          if (line[j] === "\\" && j + 1 < len) {
            j += 2;
            continue;
          }
          if (line[j] === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        pushMergedToken(tokens, line.slice(i, j), "string");
        i = j;
        prevNonWsChar = quote;
        continue;
      }

      // Rust raw strings r#"..."# and char literals / lifetimes
      if (grammar.isRust && ch === "r" && (next === '"' || next === "#")) {
        let hashes = 0;
        let p = i + 1;
        while (p < len && line[p] === "#") {
          hashes++;
          p++;
        }
        if (p < len && line[p] === '"') {
          const closing = '"' + "#".repeat(hashes);
          const end = line.indexOf(closing, p + 1);
          const stop = end === -1 ? len : end + closing.length;
          pushMergedToken(tokens, line.slice(i, stop), "string");
          i = stop;
          prevNonWsChar = '"';
          continue;
        }
      }

      if (grammar.isRust && ch === "'") {
        // Char literal 'a' or '\n'
        if (i + 2 < len && line[i + 1] === "\\" && i + 3 < len && line[i + 3] === "'") {
          pushMergedToken(tokens, line.slice(i, i + 4), "string");
          i += 4;
          prevNonWsChar = "'";
          continue;
        }
        if (i + 2 < len && line[i + 2] === "'") {
          pushMergedToken(tokens, line.slice(i, i + 3), "string");
          i += 3;
          prevNonWsChar = "'";
          continue;
        }
        // Lifetime 'a / 'static
        if (i + 1 < len && isIdentStart(line[i + 1]!)) {
          let j = i + 2;
          while (j < len && isIdentPart(line[j]!)) j++;
          pushMergedToken(tokens, line.slice(i, j), "type");
          i = j;
          prevNonWsChar = "a";
          continue;
        }
      }

      // Standard strings ("...", '...', `...`)
      if (
        ch === '"' ||
        (ch === "'" && grammar.supportsSingleQuoteString) ||
        (ch === "`" && grammar.supportsBacktickString)
      ) {
        const quote = ch;
        let j = i + 1;
        while (j < len) {
          if (line[j] === "\\" && j + 1 < len) {
            j += 2;
            continue;
          }
          if (line[j] === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        const rawStr = line.slice(i, j);
        // In JSON, `"key":` is a property key rather than a string value.
        let kind: SyntaxTokenKind = "string";
        if (grammar.isJson && quote === '"') {
          let k = j;
          while (k < len && (line[k] === " " || line[k] === "\t")) k++;
          if (k < len && line[k] === ":") {
            kind = "property";
          }
        }
        pushMergedToken(tokens, rawStr, kind);
        i = j;
        prevNonWsChar = quote;
        continue;
      }

      // Decorators / attributes (@MainActor, @JvmStatic, @dataclass)
      if (
        (lang === "swift" || lang === "kotlin" || lang === "python" || lang === "typescript" || lang === "tsx") &&
        ch === "@" &&
        i + 1 < len &&
        isIdentStart(line[i + 1]!)
      ) {
        let j = i + 2;
        while (j < len && isIdentPart(line[j]!)) j++;
        pushMergedToken(tokens, line.slice(i, j), "type");
        i = j;
        prevNonWsChar = "a";
        continue;
      }

      // Bash $VAR / ${VAR} variables
      if (grammar.isBash && ch === "$") {
        if (next === "{") {
          const close = line.indexOf("}", i + 2);
          const stop = close === -1 ? len : close + 1;
          pushMergedToken(tokens, line.slice(i, stop), "property");
          i = stop;
          prevNonWsChar = "}";
          continue;
        }
        if (i + 1 < len && (isIdentPart(next) || "?$#@*!".includes(next))) {
          let j = i + 2;
          while (j < len && isIdentPart(line[j]!)) j++;
          pushMergedToken(tokens, line.slice(i, j), "property");
          i = j;
          prevNonWsChar = "a";
          continue;
        }
      }

      // Bash CLI flags (--verbose, -rf)
      if (
        grammar.isBash &&
        ch === "-" &&
        (i === 0 || line[i - 1] === " " || line[i - 1] === "\t" || line[i - 1] === ";") &&
        i + 1 < len &&
        (line[i + 1] === "-" || isIdentStart(line[i + 1]!))
      ) {
        let j = i + 1;
        while (j < len && (isIdentPart(line[j]!) || line[j] === "-")) j++;
        pushMergedToken(tokens, line.slice(i, j), "type");
        i = j;
        prevNonWsChar = "a";
        continue;
      }

      // Numbers (hex, binary, float, underscores, suffixes like 100u64 or 10n)
      if (
        isDigit(ch) ||
        (ch === "-" && grammar.isJson && i + 1 < len && isDigit(next))
      ) {
        let j = i + 1;
        if (ch === "0" && (next === "x" || next === "X" || next === "b" || next === "B" || next === "o" || next === "O")) {
          j = i + 2;
          while (j < len && /[0-9a-fA-F_]/.test(line[j]!)) j++;
        } else {
          while (j < len && (isDigit(line[j]!) || line[j] === "_")) j++;
          if (j < len && line[j] === "." && j + 1 < len && isDigit(line[j + 1]!)) {
            j += 2;
            while (j < len && (isDigit(line[j]!) || line[j] === "_")) j++;
          }
          if (j < len && (line[j] === "e" || line[j] === "E")) {
            j++;
            if (j < len && (line[j] === "+" || line[j] === "-")) j++;
            while (j < len && (isDigit(line[j]!) || line[j] === "_")) j++;
          }
        }
        // Optional numeric type suffix (Rust/TS/Kotlin/Swift: u64, f32, n, L)
        while (j < len && /[a-zA-Z0-9]/.test(line[j]!)) j++;
        pushMergedToken(tokens, line.slice(i, j), "number");
        i = j;
        prevNonWsChar = "0";
        continue;
      }

      // Identifiers, keywords, types, functions, properties
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < len && isIdentPart(line[j]!)) j++;
        // Rust macro invocation (println!, vec!, format!)
        const isRustMacro = grammar.isRust && j < len && line[j] === "!";
        if (isRustMacro) j++;

        const word = line.slice(i, j);
        const lookup = grammar.caseInsensitiveKeywords ? word.toLowerCase() : word;

        // Peek ahead past spaces for `(` or `:`
        let k = j;
        while (k < len && line[k] === " ") k++;
        const nextNonWs = k < len ? line[k]! : "";

        let kind: SyntaxTokenKind = "plain";
        if (isRustMacro) {
          kind = "function";
        } else if (grammar.keywords.has(lookup)) {
          kind = "keyword";
        } else if (grammar.types.has(lookup)) {
          kind = "type";
        } else if (nextNonWs === "(") {
          kind = "function";
        } else if (prevNonWsChar === ".") {
          kind = "property";
        } else if (
          !grammar.isSql &&
          !grammar.isBash &&
          nextNonWs === ":" &&
          line[k + 1] !== ":" &&
          (prevNonWsChar === "{" || prevNonWsChar === "," || prevNonWsChar === "" || prevNonWsChar === "(")
        ) {
          kind = "property";
        } else if (
          !grammar.isSql &&
          !grammar.isBash &&
          word.length >= 2 &&
          word[0]! >= "A" &&
          word[0]! <= "Z" &&
          /[a-z]/.test(word)
        ) {
          kind = "type";
        }

        pushMergedToken(tokens, word, kind);
        i = j;
        prevNonWsChar = "a";
        continue;
      }

      // Operators & punctuation
      if (isOperatorChar(ch)) {
        pushMergedToken(tokens, ch, "operator");
        i += 1;
        prevNonWsChar = ch;
        continue;
      }

      // Any other character
      pushMergedToken(tokens, ch, "plain");
      i += 1;
      prevNonWsChar = ch;
    }

    result.push({ lineNumber: lineIdx + 1, tokens });
  }

  return result;
}

export interface TokenizeOptions {
  /** Optional injected native lexer (defaults to `NitroModulesProxy.getHybridClass("oahighlights.OAHighlights")`). */
  readonly nativeLexer?: NativeOAHighlightsLexer | null | undefined;
}

/**
 * Tokenizes `source` into Darklit v2 colorized lines for `Psionic Mono`.
 * Uses native `OAHighlights` (`wasm2c` 153-language lexer) when running in native Hermes,
 * with a zero-dependency TS fallback covering TypeScript/JS, Swift, Kotlin, Rust, Python,
 * JSON, Bash, and SQL in tests and non-native environments.
 */
export function tokenizeCode(
  source: string,
  languageHint?: string,
  options?: TokenizeOptions,
): SyntaxHighlightResult {
  const normalized = normalizeLanguage(languageHint);
  const displayLanguage = formatLanguageLabel(languageHint);
  const langId = resolveHighlightsLanguageId(languageHint);

  const lexer = options?.nativeLexer !== undefined ? options.nativeLexer : getNativeLexer();
  if (lexer && langId > 0 && source.length > 0 && source.length <= 65_536) {
    try {
      const buffer = lexer.tokenize(source, langId);
      if (buffer && buffer.byteLength > 0) {
        return {
          language: normalized,
          displayLanguage,
          engine: "native",
          lines: decodeNativeHighlightBuffer(source, buffer),
        };
      }
    } catch {
      // Fall through cleanly to the TS tokenizer.
    }
  }

  return {
    language: normalized,
    displayLanguage,
    engine: "fallback",
    lines: tokenizeFallback(source, normalized),
  };
}

// ---------------------------------------------------------------------------
// Inline unified diff preview helpers (max 12 visible lines by default)
// ---------------------------------------------------------------------------

export const DEFAULT_INLINE_DIFF_MAX_LINES = 12;

export interface InlineDiffPreview {
  readonly path?: string | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly visibleLines: ReadonlyArray<DiffLine>;
  readonly totalLines: number;
  readonly hiddenLineCount: number;
  readonly truncated: boolean;
}

export interface InlineDiffInput {
  readonly file?: DiffFileModel | undefined;
  readonly lines?: ReadonlyArray<DiffLine> | undefined;
  readonly diffText?: string | undefined;
  readonly path?: string | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly maxVisibleLines?: number | undefined;
}

/**
 * Parses raw unified diff output (`@@ ... @@`, `+added`, `-removed`, context lines)
 * into structured `DiffLine` entries.
 */
export function parseUnifiedDiffLines(rawDiff: string): ReadonlyArray<DiffLine> {
  const normalized = rawDiff.replace(/\r\n/g, "\n").trimEnd();
  if (!normalized) return [];

  const rawLines = normalized.split("\n");
  const out: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;

  for (const line of rawLines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      continue;
    }

    if (line.startsWith("@@")) {
      const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (match) {
        oldLine = Number.parseInt(match[1]!, 10);
        newLine = Number.parseInt(match[2]!, 10);
      }
      out.push({ kind: "hunk", text: line });
      continue;
    }

    if (line.startsWith("+")) {
      out.push({ kind: "add", newLine, text: line.slice(1) });
      newLine += 1;
      continue;
    }

    if (line.startsWith("-")) {
      out.push({ kind: "del", oldLine, text: line.slice(1) });
      oldLine += 1;
      continue;
    }

    const text = line.startsWith(" ") ? line.slice(1) : line;
    out.push({ kind: "context", oldLine, newLine, text });
    oldLine += 1;
    newLine += 1;
  }

  return out;
}

/**
 * Builds a compact inline diff preview strictly capped to `maxVisibleLines` (default 12),
 * computing `+N -M` totals and remaining hidden-line counts.
 */
export function buildInlineDiffPreview(input: InlineDiffInput): InlineDiffPreview {
  const cap = Math.max(1, Math.floor(input.maxVisibleLines ?? DEFAULT_INLINE_DIFF_MAX_LINES));
  const allLines: ReadonlyArray<DiffLine> =
    input.lines ??
    input.file?.lines ??
    (input.diffText ? parseUnifiedDiffLines(input.diffText) : []);

  let computedAdditions = 0;
  let computedDeletions = 0;
  for (const line of allLines) {
    if (line.kind === "add") computedAdditions += 1;
    else if (line.kind === "del") computedDeletions += 1;
  }

  const additions = input.additions ?? input.file?.additions ?? computedAdditions;
  const deletions = input.deletions ?? input.file?.deletions ?? computedDeletions;
  const visibleLines = allLines.slice(0, cap);
  const hiddenLineCount = Math.max(0, allLines.length - visibleLines.length);

  return {
    path: input.path ?? input.file?.path,
    additions,
    deletions,
    visibleLines,
    totalLines: allLines.length,
    hiddenLineCount,
    truncated: hiddenLineCount > 0,
  };
}
