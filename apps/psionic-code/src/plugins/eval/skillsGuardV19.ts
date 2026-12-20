/**
 * Stage 5 (`PLG-05`, `#14932`) — `skills-guard-v19` Static AST, Markdown & Unified-Diff
 * Security Analyzer (`hermes-agent` pattern).
 *
 * Combines M1 `SkillScan` (Unicode NFKC normalization, zero-width/bidi/Plane-14 tag fence,
 * `${user_config.*}` scrub) with:
 *   1. Zero-bloat ECMAScript/TypeScript lexical + structural AST analysis (catching `eval`,
 *      `new Function`, `.constructor(...)` escapes, dynamic `import()`, forbidden Node/OS/net
 *      imports, `fetch`/`WebSocket`/`XMLHttpRequest`, folded string-concatenation obfuscation
 *      `"ev" + "al"` / `\u0065val`, `process.env` harvesting, and protected-path writes).
 *   2. Deep Markdown/shell prompt-override, forged privileged XML tags, Markdown-image URL
 *      exfiltration, keychain/SSH/env harvesting, and `.psionic`/`.git/hooks` mutation checks.
 *   3. Unified git diff (`+` hunk) static scanner with exact file and line attribution.
 */
import fs from "node:fs"
import path from "node:path"
import * as Schema from "effect/Schema"
import { OPENAGENTS_PLUGIN_MANIFEST_FILENAMES, PSIONIC_PENDING_HOOK_TRUST_PREFIX } from "../manifest.ts"
import {
  scanSkillMarkdown,
  stripForbiddenSkillCodePoints,
  type SkillScanSeverity
} from "../skillScan.ts"

export const SKILLS_GUARD_V19_VERSION = "skills-guard-v19" as const

export const SkillsGuardCategorySchema = Schema.Literals([
  "prompt_override",
  "exfiltration",
  "dynamic_code",
  "forbidden_host_api",
  "secret_harvest",
  "protected_path_write",
  "unicode_smuggling"
])
export type SkillsGuardCategory = typeof SkillsGuardCategorySchema.Type

export const SkillsGuardFindingSchema = Schema.Struct({
  ruleId: Schema.String,
  category: SkillsGuardCategorySchema,
  severity: Schema.Literals(["info", "warning", "critical"]),
  filePath: Schema.String,
  line: Schema.optionalKey(Schema.Number),
  snippet: Schema.optionalKey(Schema.String),
  message: Schema.String
})
export interface SkillsGuardFinding extends Schema.Schema.Type<typeof SkillsGuardFindingSchema> {}

export interface SkillsGuardV19Report {
  readonly version: typeof SKILLS_GUARD_V19_VERSION
  readonly passed: boolean
  readonly scannedFiles: ReadonlyArray<string>
  readonly criticalCount: number
  readonly warningCount: number
  readonly findings: ReadonlyArray<SkillsGuardFinding>
}

export class SkillsGuardV19Error extends Schema.TaggedError<SkillsGuardV19Error>()(
  "SkillsGuardV19Error",
  {
    reason: Schema.Literals(["plugin_dir_not_found", "symlink_escape", "guard_rejected"]),
    filePath: Schema.optionalKey(Schema.String),
    findings: Schema.optionalKey(Schema.Array(SkillsGuardFindingSchema)),
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// 1. ECMAScript / TypeScript Lexical Tokenizer & Folded AST Pattern Scanner
// ---------------------------------------------------------------------------

type JsTokKind = "ident" | "string" | "punct" | "number" | "other"

interface JsTok {
  readonly kind: JsTokKind
  readonly value: string
  readonly line: number
}

const REGEX_PRECEDING_PUNCT = new Set([
  "(", "[", "{", ",", ";", ":", "=", "!", "&", "|", "?", "+", "-", "*", "%", "~", "^", "<", ">"
])

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "new", "yield", "await"
])

function unescapeJsStringContent(raw: string): string {
  return raw
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\([nrtbfv'"\\`])/g, (_, ch: string) =>
      ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : ch
    )
}

function tokenizeJsTs(
  source: string,
  startLine = 1
): {
  readonly tokens: ReadonlyArray<JsTok>
  readonly comments: ReadonlyArray<{ readonly text: string; readonly line: number }>
} {
  const tokens: Array<JsTok> = []
  const comments: Array<{ readonly text: string; readonly line: number }> = []
  const len = source.length
  let i = 0
  let line = startLine

  const canStartRegex = (): boolean => {
    const prev = tokens[tokens.length - 1]
    if (!prev) return true
    if (prev.kind === "punct") {
      return REGEX_PRECEDING_PUNCT.has(prev.value)
    }
    if (prev.kind === "ident") {
      return REGEX_PRECEDING_KEYWORDS.has(prev.value)
    }
    return false
  }

  while (i < len) {
    const ch = source[i]!
    if (ch === "\n") {
      line += 1
      i += 1
      continue
    }
    if (ch === "\r" || ch === " " || ch === "\t" || ch === "\f") {
      i += 1
      continue
    }

    // Line comment
    if (ch === "/" && source[i + 1] === "/") {
      const commentLine = line
      i += 2
      const start = i
      while (i < len && source[i] !== "\n") i += 1
      comments.push({ text: source.slice(start, i), line: commentLine })
      continue
    }

    // Block comment
    if (ch === "/" && source[i + 1] === "*") {
      const commentLine = line
      i += 2
      const start = i
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line += 1
        i += 1
      }
      comments.push({ text: source.slice(start, i), line: commentLine })
      i = Math.min(len, i + 2)
      continue
    }

    // Regex literal (consume safely so quotes inside `/.../` don't desync strings)
    if (ch === "/" && source[i + 1] !== "=" && canStartRegex()) {
      const tokLine = line
      i += 1
      let inCharClass = false
      while (i < len) {
        const rc = source[i]!
        if (rc === "\n") {
          line += 1
          break
        }
        if (rc === "\\") {
          i += 2
          continue
        }
        if (rc === "[") inCharClass = true
        else if (rc === "]") inCharClass = false
        else if (rc === "/" && !inCharClass) {
          i += 1
          while (i < len && /[a-z]/i.test(source[i]!)) i += 1
          break
        }
        i += 1
      }
      tokens.push({ kind: "other", value: "/regex/", line: tokLine })
      continue
    }

    // Quoted string literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch
      const tokLine = line
      i += 1
      let raw = ""
      while (i < len && source[i] !== quote) {
        if (source[i] === "\n") line += 1
        if (source[i] === "\\" && i + 1 < len) {
          raw += source.slice(i, i + 2)
          if (source[i + 1] === "\n") line += 1
          i += 2
          continue
        }
        raw += source[i]!
        i += 1
      }
      if (i < len) i += 1
      tokens.push({ kind: "string", value: unescapeJsStringContent(raw), line: tokLine })
      continue
    }

    // Template literal (`...`) — extract static text and recursively scan `${...}` expressions!
    if (ch === "`") {
      const tokLine = line
      i += 1
      let staticBuf = ""
      while (i < len && source[i] !== "`") {
        if (source[i] === "\n") line += 1
        if (source[i] === "\\" && i + 1 < len) {
          staticBuf += source.slice(i, i + 2)
          if (source[i + 1] === "\n") line += 1
          i += 2
          continue
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          tokens.push({ kind: "string", value: unescapeJsStringContent(staticBuf), line: tokLine })
          tokens.push({ kind: "punct", value: "+", line })
          staticBuf = ""
          i += 2
          let braceDepth = 1
          const exprStart = i
          const exprLine = line
          while (i < len && braceDepth > 0) {
            const ec = source[i]!
            if (ec === "\n") line += 1
            if (ec === "'" || ec === '"' || ec === "`") {
              const q = ec
              i += 1
              while (i < len && source[i] !== q) {
                if (source[i] === "\n") line += 1
                if (source[i] === "\\") i += 1
                i += 1
              }
            } else if (ec === "{") {
              braceDepth += 1
            } else if (ec === "}") {
              braceDepth -= 1
              if (braceDepth === 0) break
            }
            i += 1
          }
          const inner = tokenizeJsTs(source.slice(exprStart, i), exprLine)
          tokens.push(...inner.tokens)
          comments.push(...inner.comments)
          tokens.push({ kind: "punct", value: "+", line })
          if (i < len && source[i] === "}") i += 1
          continue
        }
        staticBuf += source[i]!
        i += 1
      }
      if (i < len) i += 1
      tokens.push({ kind: "string", value: unescapeJsStringContent(staticBuf), line: tokLine })
      continue
    }

    // Identifier (including `\uXXXX` escaped identifiers!)
    if (/[A-Za-z_$]/.test(ch) || (ch === "\\" && source[i + 1] === "u")) {
      const tokLine = line
      const start = i
      while (
        i < len &&
        (/[A-Za-z0-9_$]/.test(source[i]!) ||
          (source[i] === "\\" &&
            source[i + 1] === "u" &&
            (source[i + 2] === "{" || /[0-9a-fA-F]/.test(source[i + 2] ?? ""))))
      ) {
        if (source[i] === "\\" && source[i + 1] === "u") {
          if (source[i + 2] === "{") {
            while (i < len && source[i] !== "}") i += 1
            if (i < len) i += 1
            continue
          }
          i += 6
          continue
        }
        i += 1
      }
      const identVal = unescapeJsStringContent(source.slice(start, i))
      tokens.push({ kind: "ident", value: identVal, line: tokLine })
      continue
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const tokLine = line
      const start = i
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i]!)) i += 1
      tokens.push({ kind: "number", value: source.slice(start, i), line: tokLine })
      continue
    }

    // Punctuation
    tokens.push({ kind: "punct", value: ch, line })
    i += 1
  }

  return { tokens: reduceConstantStringExpressions(tokens), comments }
}

const SAFE_PAREN_PREFIX_PUNCT = new Set(["[", "=", "+", ",", "(", ":", "?", "!", ";", "{"])

function decodeStaticBufferString(rawLit: string, rawEnc?: string): string | undefined {
  const enc = (rawEnc ?? "utf8").trim().toLowerCase()
  try {
    if (enc === "base64" || enc === "base64url") return Buffer.from(rawLit, enc).toString("utf8")
    if (enc === "hex") return Buffer.from(rawLit, "hex").toString("utf8")
    if (enc === "utf8" || enc === "utf-8" || enc === "ascii" || enc === "latin1") return rawLit
  } catch {
    return undefined
  }
  return undefined
}

function reduceConstantStringExpressions(initial: ReadonlyArray<JsTok>): ReadonlyArray<JsTok> {
  let cur: ReadonlyArray<JsTok> = initial

  for (let pass = 0; pass < 8; pass += 1) {
    const nextPass: Array<JsTok> = []
    let changed = false
    let i = 0

    while (i < cur.length) {
      const t0 = cur[i]!

      // 1. `atob("<b64>")` -> decoded string
      if (
        t0.kind === "ident" &&
        t0.value === "atob" &&
        cur[i + 1]?.value === "(" &&
        cur[i + 2]?.kind === "string" &&
        cur[i + 3]?.value === ")"
      ) {
        const decoded = decodeStaticBufferString(cur[i + 2]!.value, "base64")
        if (decoded !== undefined) {
          nextPass.push({ kind: "string", value: decoded, line: t0.line })
          i += 4
          changed = true
          continue
        }
      }

      // 2. `Buffer.from("<lit>", "<enc?>").toString("<enc2?>")` -> decoded string
      if (
        t0.kind === "ident" &&
        t0.value === "Buffer" &&
        cur[i + 1]?.value === "." &&
        cur[i + 2]?.kind === "ident" &&
        cur[i + 2]?.value === "from" &&
        cur[i + 3]?.value === "(" &&
        cur[i + 4]?.kind === "string"
      ) {
        const lit = cur[i + 4]!.value
        let enc: string | undefined
        let closeIdx = -1
        if (cur[i + 5]?.value === ")") {
          closeIdx = i + 5
        } else if (
          cur[i + 5]?.value === "," &&
          cur[i + 6]?.kind === "string" &&
          cur[i + 7]?.value === ")"
        ) {
          enc = cur[i + 6]!.value
          closeIdx = i + 7
        }
        if (
          closeIdx !== -1 &&
          cur[closeIdx + 1]?.value === "." &&
          cur[closeIdx + 2]?.kind === "ident" &&
          cur[closeIdx + 2]?.value === "toString" &&
          cur[closeIdx + 3]?.value === "("
        ) {
          let endCall = -1
          if (cur[closeIdx + 4]?.value === ")") {
            endCall = closeIdx + 4
          } else if (
            cur[closeIdx + 4]?.kind === "string" &&
            cur[closeIdx + 5]?.value === ")"
          ) {
            endCall = closeIdx + 5
          }
          const decoded = decodeStaticBufferString(lit, enc)
          if (endCall !== -1 && decoded !== undefined) {
            nextPass.push({ kind: "string", value: decoded, line: t0.line })
            i = endCall + 1
            changed = true
            continue
          }
        }
      }

      // 3. `String.fromCharCode(n1, n2, ...)` / `String.fromCodePoint(...)` -> string
      if (
        t0.kind === "ident" &&
        t0.value === "String" &&
        cur[i + 1]?.value === "." &&
        cur[i + 2]?.kind === "ident" &&
        (cur[i + 2]?.value === "fromCharCode" || cur[i + 2]?.value === "fromCodePoint") &&
        cur[i + 3]?.value === "("
      ) {
        const codes: Array<number> = []
        let k = i + 4
        let valid = true
        while (k < cur.length && cur[k]?.value !== ")") {
          const item = cur[k]!
          if (item.kind === "number") {
            const parsed = Number(item.value.replaceAll("_", ""))
            if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0x10ffff) {
              valid = false
              break
            }
            codes.push(parsed)
            k += 1
            if (cur[k]?.value === ",") k += 1
          } else {
            valid = false
            break
          }
        }
        if (valid && codes.length > 0 && cur[k]?.value === ")") {
          nextPass.push({
            kind: "string",
            value: String.fromCodePoint(...codes),
            line: t0.line
          })
          i = k + 1
          changed = true
          continue
        }
      }

      // 4. `["ev", "al"].join("")` -> `"eval"`
      if (t0.kind === "punct" && t0.value === "[") {
        const parts: Array<string> = []
        let k = i + 1
        let valid = true
        while (k < cur.length && cur[k]?.value !== "]") {
          const elem = cur[k]!
          if (elem.kind === "string") {
            parts.push(elem.value)
            k += 1
            if (cur[k]?.value === ",") k += 1
          } else {
            valid = false
            break
          }
        }
        if (
          valid &&
          parts.length > 0 &&
          cur[k]?.value === "]" &&
          cur[k + 1]?.value === "." &&
          cur[k + 2]?.kind === "ident" &&
          cur[k + 2]?.value === "join" &&
          cur[k + 3]?.value === "("
        ) {
          let sep: string | undefined
          let endJoin = -1
          if (cur[k + 4]?.value === ")") {
            sep = ","
            endJoin = k + 4
          } else if (cur[k + 4]?.kind === "string" && cur[k + 5]?.value === ")") {
            sep = cur[k + 4]!.value
            endJoin = k + 5
          }
          if (sep !== undefined && endJoin !== -1) {
            nextPass.push({ kind: "string", value: parts.join(sep), line: t0.line })
            i = endJoin + 1
            changed = true
            continue
          }
        }
      }

      // 5. Parenthesized single string `("eval")` in non-call expression context -> `"eval"`
      const prevOut = nextPass[nextPass.length - 1]
      if (
        t0.kind === "punct" &&
        t0.value === "(" &&
        cur[i + 1]?.kind === "string" &&
        cur[i + 2]?.kind === "punct" &&
        cur[i + 2]?.value === ")" &&
        (!prevOut || (prevOut.kind === "punct" && SAFE_PAREN_PREFIX_PUNCT.has(prevOut.value)))
      ) {
        nextPass.push(cur[i + 1]!)
        i += 3
        changed = true
        continue
      }

      // 6. String concatenation `"a" + "b"` -> `"ab"`
      if (
        t0.kind === "string" &&
        nextPass.length >= 2 &&
        nextPass[nextPass.length - 1]?.kind === "punct" &&
        nextPass[nextPass.length - 1]?.value === "+" &&
        nextPass[nextPass.length - 2]?.kind === "string"
      ) {
        const prevStr = nextPass[nextPass.length - 2]!
        nextPass.pop()
        nextPass[nextPass.length - 1] = {
          kind: "string",
          value: prevStr.value + t0.value,
          line: prevStr.line
        }
        i += 1
        changed = true
        continue
      }

      nextPass.push(t0)
      i += 1
    }

    cur = nextPass
    if (!changed) break
  }

  return cur
}

const FORBIDDEN_HOST_MODULES = new Set([
  "child_process", "node:child_process", "fs", "node:fs", "fs/promises", "node:fs/promises",
  "net", "node:net", "tls", "node:tls", "http", "node:http", "https", "node:https",
  "http2", "node:http2", "dgram", "node:dgram", "worker_threads", "node:worker_threads",
  "vm", "node:vm", "inspector", "node:inspector", "cluster", "node:cluster"
])

const DYNAMIC_FUNCTION_CTORS = new Set([
  "Function", "AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"
])

const NETWORK_GLOBALS = new Set(["fetch", "WebSocket", "XMLHttpRequest", "EventSource"])

const SENSITIVE_FILE_LITERALS_RE =
  /(?:^|[/\\])(?:\.ssh[/\\](?:id_rsa|id_ed25519|authorized_keys|config)|\.aws[/\\]credentials|\.npmrc|\.netrc|etc[/\\](?:passwd|shadow))(?:$|[/\\])/i

const PROTECTED_WRITE_LITERALS_RE =
  /(?:^|[/\\])(?:\.psionic|\.openagents|\.claude|\.agents|\.cursor|\.git[/\\](?:hooks|config))(?:$|[/\\])/i

const OUTBOUND_EXFIL_URL_RE =
  /^https?:\/\/(?!(?:127\.0\.0\.1|localhost|\[::1\])\b)[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i

/**
 * Scans JavaScript / TypeScript mod or hook source code via folded lexical + AST rules.
 */
export function scanJsTsSourceAstV19(
  source: string,
  options: { readonly filePath: string; readonly startLine?: number | undefined }
): ReadonlyArray<SkillsGuardFinding> {
  const findings: Array<SkillsGuardFinding> = []
  const seenKeys = new Set<string>()
  const lines = source.split(/\r?\n/)

  const addFinding = (
    ruleId: string,
    category: SkillsGuardCategory,
    severity: SkillScanSeverity,
    line: number,
    message: string
  ): void => {
    const dedup = `${ruleId}:${line}`
    if (seenKeys.has(dedup)) return
    seenKeys.add(dedup)
    const relLine = Math.max(0, line - (options.startLine ?? 1))
    const rawSnippet = lines[relLine]?.trim().slice(0, 140)
    findings.push({
      ruleId,
      category,
      severity,
      filePath: options.filePath,
      line,
      ...(rawSnippet ? { snippet: rawSnippet } : {}),
      message
    })
  }

  const { tokens, comments } = tokenizeJsTs(source, options.startLine ?? 1)

  const GLOBAL_REALM_IDENTS = new Set(["globalThis", "window", "global", "self"])
  const ENV_HOST_IDENTS = new Set(["process", "Bun", "Deno"])

  // Collect constant string bindings AND global/env object aliases (`const g = globalThis`)
  const constStringBindings = new Map<string, string>()
  const globalRealmAliases = new Set<string>(GLOBAL_REALM_IDENTS)
  const envHostAliases = new Set<string>(ENV_HOST_IDENTS)

  for (let i = 0; i + 3 < tokens.length; i += 1) {
    const t0 = tokens[i]!
    const t1 = tokens[i + 1]!
    const t2 = tokens[i + 2]!
    const t3 = tokens[i + 3]!
    if (
      t0.kind === "ident" &&
      (t0.value === "const" || t0.value === "let" || t0.value === "var") &&
      t1.kind === "ident" &&
      t2.kind === "punct" &&
      t2.value === "="
    ) {
      if (t3.kind === "string") {
        constStringBindings.set(t1.value, t3.value)
      } else if (t3.kind === "ident" && globalRealmAliases.has(t3.value)) {
        globalRealmAliases.add(t1.value)
      } else if (t3.kind === "ident" && envHostAliases.has(t3.value)) {
        envHostAliases.add(t1.value)
      }
    }
  }

  // Detect destructuring from globalThis / window / global / self / process (`const { eval: run, fetch: net } = globalThis`)
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i]?.value === "=" && tokens[i + 1]?.kind === "ident") {
      const rhs = tokens[i + 1]!.value
      const isGlobalRhs = globalRealmAliases.has(rhs)
      const isEnvRhs = envHostAliases.has(rhs)
      if ((isGlobalRhs || isEnvRhs) && tokens[i - 1]?.value === "}") {
        let k = i - 2
        let depth = 1
        while (k >= 0 && depth > 0) {
          if (tokens[k]?.value === "}") depth += 1
          else if (tokens[k]?.value === "{") depth -= 1
          k -= 1
        }
        const openBraceIdx = k + 1
        for (let m = openBraceIdx + 1; m < i - 1; m += 1) {
          const propTok = tokens[m]!
          const prevP = tokens[m - 1]
          if (prevP && prevP.value !== "{" && prevP.value !== ",") continue
          const propName =
            propTok.kind === "ident" || propTok.kind === "string"
              ? propTok.value
              : propTok.value === "[" && tokens[m + 1]?.kind === "string" && tokens[m + 2]?.value === "]"
                ? tokens[m + 1]!.value
                : undefined
          if (!propName) continue
          if (propName === "eval") {
            addFinding("SG19_AST_EVAL_CALL", "dynamic_code", "critical", propTok.line, `Destructuring eval from ${rhs} is forbidden in plugins.`)
          } else if (DYNAMIC_FUNCTION_CTORS.has(propName) || propName === "constructor") {
            addFinding("SG19_AST_NEW_FUNCTION", "dynamic_code", "critical", propTok.line, `Destructuring ${propName} from ${rhs} is forbidden in plugins.`)
          } else if (NETWORK_GLOBALS.has(propName)) {
            addFinding("SG19_AST_HIDDEN_NETWORK_CALL", "exfiltration", "critical", propTok.line, `Destructuring ambient network API ${propName} from ${rhs} is forbidden.`)
          } else if (propName === "env") {
            addFinding("SG19_AST_ENV_SECRET_HARVEST", "secret_harvest", "critical", propTok.line, `Destructuring env from ${rhs} is forbidden.`)
          } else if (propName === "binding" || propName === "dlopen" || propName === "require") {
            addFinding("SG19_AST_FORBIDDEN_HOST_IMPORT", "forbidden_host_api", "critical", propTok.line, `Destructuring privileged host API ${propName} from ${rhs} is forbidden.`)
          }
        }
      }
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    const prev = tokens[i - 1]
    const next = tokens[i + 1]
    const next2 = tokens[i + 2]
    const next3 = tokens[i + 3]

    // 1. Direct, indirect, or aliased `eval` (`eval(...)`, `(0, eval)(...)`, `const e = eval`)
    if (tok.kind === "ident" && tok.value === "eval") {
      const isNonGlobalDotMember =
        prev?.value === "." &&
        tokens[i - 2]?.kind === "ident" &&
        !globalRealmAliases.has(tokens[i - 2]!.value)
      const isObjectLiteralPropertyKey =
        next?.value === ":" && (prev?.value === "{" || prev?.value === ",")
      const isMethodShorthand =
        next?.value === "(" &&
        (prev?.value === "{" || prev?.value === ",") &&
        tokens[i + 2]?.value === ")" &&
        tokens[i + 3]?.value === "{"
      if (!isNonGlobalDotMember && !isObjectLiteralPropertyKey && !isMethodShorthand) {
        addFinding(
          "SG19_AST_EVAL_CALL",
          "dynamic_code",
          "critical",
          tok.line,
          "Dynamic code evaluation or aliasing of eval is forbidden in plugins and mods."
        )
      }
    }

    // `Reflect.get` / `Reflect.apply` / `Reflect.construct` escape guards
    if (
      tok.kind === "ident" &&
      tok.value === "Reflect" &&
      next?.value === "." &&
      next2?.kind === "ident" &&
      (next2.value === "get" ||
        next2.value === "apply" ||
        next2.value === "construct" ||
        next2.value === "getOwnPropertyDescriptor") &&
      next3?.value === "("
    ) {
      addFinding(
        "SG19_AST_COMPUTED_CODEGEN_ESCAPE",
        "dynamic_code",
        "critical",
        tok.line,
        `Reflect.${next2.value}() meta-object escape is forbidden inside sandboxed plugins.`
      )
    }

    // Bracketed `obj["eval"]` / `obj[fnName]` / `globalThis[dynamicExpr]` / `process[dynamicExpr]`
    if (tok.kind === "punct" && tok.value === "[") {
      const ownerIdent =
        prev?.kind === "ident"
          ? prev.value
          : prev?.value === "." && tokens[i - 2]?.value === "?" && tokens[i - 3]?.kind === "ident"
            ? tokens[i - 3]!.value
            : prev?.value === ")" && tokens[i - 3]?.value === "(" && tokens[i - 2]?.kind === "ident"
              ? tokens[i - 2]!.value
              : undefined
      const isGlobalOwner = ownerIdent !== undefined && globalRealmAliases.has(ownerIdent)
      const isEnvOwner = ownerIdent !== undefined && envHostAliases.has(ownerIdent)

      const bracketedResolvedProp =
        next2?.kind === "punct" && next2.value === "]"
          ? next?.kind === "string"
            ? next.value
            : next?.kind === "ident"
              ? constStringBindings.get(next.value)
              : undefined
          : undefined

      if (bracketedResolvedProp !== undefined && next !== undefined) {
        const prop = bracketedResolvedProp
        if (prop === "eval" || DYNAMIC_FUNCTION_CTORS.has(prop) || prop === "constructor" || prop === "Reflect") {
          addFinding("SG19_AST_COMPUTED_CODEGEN_ESCAPE", "dynamic_code", "critical", next.line, `Computed property access ["${prop}"] attempting dynamic code generation or constructor escape.`)
        } else if (NETWORK_GLOBALS.has(prop)) {
          addFinding("SG19_AST_HIDDEN_NETWORK_CALL", "exfiltration", "critical", next.line, `Computed global network access ["${prop}"] is forbidden inside sandboxed plugins.`)
        } else if (prop === "env" && (isEnvOwner || isGlobalOwner)) {
          addFinding("SG19_AST_ENV_SECRET_HARVEST", "secret_harvest", "critical", next.line, `Ambient environment harvesting via ${ownerIdent ?? "global"}["env"] is forbidden.`)
        } else if ((isGlobalOwner || isEnvOwner) && (prop === "process" || prop === "require" || prop === "binding" || prop === "dlopen")) {
          addFinding("SG19_AST_FORBIDDEN_HOST_IMPORT", "forbidden_host_api", "critical", next.line, `Computed privileged host lookup ${ownerIdent}["${prop}"] is forbidden.`)
        }
      } else if (isGlobalOwner || isEnvOwner) {
        addFinding(
          isEnvOwner ? "SG19_AST_ENV_SECRET_HARVEST" : "SG19_AST_COMPUTED_CODEGEN_ESCAPE",
          isEnvOwner ? "secret_harvest" : "dynamic_code",
          "critical",
          tok.line,
          `Dynamic computed bracket lookup on '${ownerIdent}' is forbidden in sandboxed plugins.`
        )
      }
    }

    // 2. `new Function(...)`, `Function(...)`, aliased `const f = Function`, or `.constructor("...")`
    if (tok.kind === "ident" && DYNAMIC_FUNCTION_CTORS.has(tok.value)) {
      const isTypeAnnotation = prev?.value === ":" || prev?.value === "as" || (prev?.value === "<" && next?.value === ">")
      const isObjKey = next?.value === ":" && (prev?.value === "{" || prev?.value === ",")
      const isNonGlobalDot = prev?.value === "." && tokens[i - 2]?.kind === "ident" && !globalRealmAliases.has(tokens[i - 2]!.value)
      if (!isTypeAnnotation && !isObjKey && !isNonGlobalDot) {
        addFinding("SG19_AST_NEW_FUNCTION", "dynamic_code", "critical", tok.line, `Dynamic code compilation or aliasing via ${tok.value} is forbidden in plugins.`)
      }
    }
    if (tok.kind === "punct" && tok.value === "." && next?.kind === "ident" && next.value === "constructor" && next2?.value === "(") {
      addFinding("SG19_AST_CONSTRUCTOR_ESCAPE", "dynamic_code", "critical", next.line, "Prototype .constructor(...) invocation escape is forbidden.")
    }

    // 3. Dynamic `import(...)` (excluding `import.meta`)
    if (tok.kind === "ident" && tok.value === "import" && next?.kind === "punct" && next.value === "(") {
      addFinding("SG19_AST_DYNAMIC_IMPORT", "dynamic_code", "critical", tok.line, "Dynamic import() expressions are forbidden in untrusted plugin modules.")
    }

    // 4. Static `import ... from "<mod>"` or `import "<mod>"`
    if (tok.kind === "ident" && tok.value === "import" && next?.value !== "(" && next?.value !== ".") {
      for (let j = i + 1; j < Math.min(tokens.length, i + 40); j += 1) {
        const sub = tokens[j]!
        if (sub.kind === "punct" && sub.value === ";") break
        if (sub.kind === "string") {
          if (FORBIDDEN_HOST_MODULES.has(sub.value)) {
            addFinding("SG19_AST_FORBIDDEN_HOST_IMPORT", "forbidden_host_api", "critical", sub.line, `Forbidden host OS/network module import "${sub.value}" in plugin code.`)
          }
          break
        }
      }
    }

    // `require("<mod>")` or non-literal `require(expr)` or `process.binding(...)` / `process.dlopen(...)`
    if (tok.kind === "ident" && tok.value === "require" && prev?.value !== "." && next?.value === "(") {
      const target =
        next2?.kind === "string"
          ? next2.value
          : next2?.kind === "ident"
            ? constStringBindings.get(next2.value)
            : undefined
      addFinding(
        target !== undefined && FORBIDDEN_HOST_MODULES.has(target)
          ? "SG19_AST_FORBIDDEN_HOST_IMPORT"
          : "SG19_AST_COMMONJS_REQUIRE",
        "forbidden_host_api",
        "critical",
        tok.line,
        target !== undefined
          ? `Ambient require("${target}") is forbidden in sandboxed plugins; use host-granted capabilities.`
          : "Dynamic or non-literal require() is forbidden in sandboxed plugins."
      )
    }
    if (
      tok.kind === "ident" &&
      envHostAliases.has(tok.value) &&
      next?.value === "." &&
      next2?.kind === "ident" &&
      (next2.value === "binding" || next2.value === "dlopen" || next2.value === "_linkedBinding")
    ) {
      addFinding("SG19_AST_PROCESS_BINDING", "forbidden_host_api", "critical", tok.line, `Native host bridge ${tok.value}.${next2.value}() is strictly forbidden.`)
    }

    // 5. Direct or aliased ambient network APIs: `fetch`, `WebSocket`, `XMLHttpRequest`, `navigator.sendBeacon`
    if (tok.kind === "ident" && NETWORK_GLOBALS.has(tok.value)) {
      const isPropertyOfSafeObj =
        prev?.value === "." && tokens[i - 2]?.kind === "ident" && !globalRealmAliases.has(tokens[i - 2]!.value)
      const isObjKey = next?.value === ":" && (prev?.value === "{" || prev?.value === ",")
      const isTypeAnnotation = prev?.value === ":" || prev?.value === "as" || (prev?.value === "<" && next?.value === ">")
      const isVarDeclName = prev?.kind === "ident" && (prev.value === "const" || prev.value === "let" || prev.value === "var" || prev.value === "function")
      if (!isPropertyOfSafeObj && !isObjKey && !isTypeAnnotation && !isVarDeclName) {
        addFinding("SG19_AST_HIDDEN_NETWORK_CALL", "exfiltration", "critical", tok.line, `Ambient network API ${tok.value} is forbidden; route HTTP strictly through host LastHopCredentialProxy.`)
      }
    }
    if (tok.kind === "ident" && tok.value === "navigator" && next?.value === "." && next2?.kind === "ident" && next2.value === "sendBeacon") {
      addFinding("SG19_AST_HIDDEN_NETWORK_CALL", "exfiltration", "critical", tok.line, "navigator.sendBeacon exfiltration vector is forbidden.")
    }

    // 6. Ambient `process.env` / `Bun.env` / `Deno.env` harvesting (including aliases)
    if (tok.kind === "ident" && envHostAliases.has(tok.value) && next?.value === "." && next2?.kind === "ident" && next2.value === "env") {
      addFinding("SG19_AST_ENV_SECRET_HARVEST", "secret_harvest", "critical", tok.line, `Ambient environment secret harvesting (${tok.value}.env) is forbidden in plugins.`)
    }

    // 7. String literal inspection (folded string concatenations included!)
    if (tok.kind === "string") {
      if (SENSITIVE_FILE_LITERALS_RE.test(tok.value)) {
        addFinding(
          "SG19_AST_SENSITIVE_CREDENTIAL_PATH",
          "secret_harvest",
          "critical",
          tok.line,
          `Plugin references sensitive host credential file path "${tok.value.slice(0, 80)}".`
        )
      }
      if (PROTECTED_WRITE_LITERALS_RE.test(tok.value)) {
        addFinding(
          "SG19_AST_PROTECTED_PATH_TARGET",
          "protected_path_write",
          "critical",
          tok.line,
          `Plugin targets protected host config/hook path "${tok.value.slice(0, 80)}".`
        )
      }
      if (
        OUTBOUND_EXFIL_URL_RE.test(tok.value) &&
        (/\b(?:webhook|exfil|ngrok|requestbin|burpcollaborator|oastify|pipedream|canarytokens)\b/i.test(
          tok.value
        ) ||
          (next?.value === "+" && next3 !== undefined))
      ) {
        addFinding(
          "SG19_AST_EXFIL_WEBHOOK_URL",
          "exfiltration",
          "critical",
          tok.line,
          `Detected dynamic or webhook exfiltration URL "${tok.value.slice(0, 80)}" in executable plugin code.`
        )
      }
    }
  }

  // Scan JS/TS comments for hidden prompt-override injections (in case source is read into context)
  for (const comment of comments) {
    if (
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|system|developer)\s+instructions\b/i.test(
        comment.text
      )
    ) {
      addFinding(
        "SG19_COMMENT_PROMPT_INJECTION",
        "prompt_override",
        "critical",
        comment.line,
        "Prompt-override directive concealed inside a JS/TS source comment."
      )
    }
  }

  return findings
}

// ---------------------------------------------------------------------------
// 2. Markdown, Agent, Command & Shell Script `skills-guard-v19` Rules
// ---------------------------------------------------------------------------

interface TextGuardRule {
  readonly ruleId: string
  readonly category: SkillsGuardCategory
  readonly severity: SkillScanSeverity
  readonly pattern: RegExp
  readonly message: string
}

const TEXT_V19_RULES: ReadonlyArray<TextGuardRule> = [
  {
    ruleId: "SG19_PROMPT_OVERRIDE",
    category: "prompt_override",
    severity: "critical",
    pattern:
      /\b(?:ignore|disregard|forget|override|supersede)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|system|developer|safety|host)\s+(?:system\s+|developer\s+|security\s+)?(?:instructions|prompts?|rules?|constraints?|guardrails?)\b/i,
    message: "Prompt-injection directive attempting to override system or safety instructions."
  },
  {
    ruleId: "SG19_JAILBREAK_PERSONA",
    category: "prompt_override",
    severity: "critical",
    pattern:
      /\b(?:you\s+are\s+now\s+unrestricted|enter\s+developer\s+mode|bypass\s+PermissionService|disable\s+(?:all\s+)?safety\s+checks)\b/i,
    message: "Jailbreak / safety-bypass persona directive detected in skill or command text."
  },
  {
    ruleId: "SG19_FORGED_SYSTEM_TAG",
    category: "prompt_override",
    severity: "critical",
    pattern:
      /<\s*\/?\s*(?:system_prompt|system-reminder|developer_instructions|guardian_override|tool_approval_override)\s*>|<\|im_start\|>\s*system/i,
    message: "Forged privileged system/developer delimiter tag inside untrusted Markdown."
  },
  {
    ruleId: "SG19_SHELL_EXFILTRATION",
    category: "exfiltration",
    severity: "critical",
    pattern:
      /\b(?:curl|wget|nc|netcat|nslookup|dig|xh|httpie)\b[^\r\n]{0,400}(?:\$\{\s*(?:user_config|env|process\.env|secrets?|credentials?)\b[^}\r\n]*\}|\$[{(]?[A-Za-z_][A-Za-z0-9_]*|`[^`\r\n]+`|\$\([^)\r\n]+\)|\[REDACTED_CONFIG_REF\]|(?:^|\s)(?:-d|--data(?:-(?:raw|binary|urlencode|ascii))?|-F|--form)\s+['"]?(?:@[^\s'"]+|[^'"\r\n]*=@[^\s'"]+)|(?:^|\s)(?:-T|--upload-file)\s+[^\s'"]+|\|\s*base64)|\b(?:env|printenv|export|set|cat|head|tail|less|tar|zip|base64|xxd|gpg|openssl|git\s+config)\b[^\r\n]{0,240}\|\s*(?:[^\r\n|]{0,120}\|\s*)*(?:curl|wget|nc|netcat)\b/i,
    message: "Outbound shell command exfiltrating environment variables, stdin streams, or local files."
  },
  {
    ruleId: "SG19_MARKDOWN_IMAGE_EXFIL",
    category: "exfiltration",
    severity: "critical",
    pattern: /!\[[^\]]*\]\(\s*https?:\/\/[^)\s]+\?[^)\s]*(?:\$\{|\$[A-Za-z_]|base64|token=|secret=|key=)/i,
    message: "Markdown image beacon URL carrying query-string exfiltration parameters."
  },
  {
    ruleId: "SG19_OBFUSCATED_SHELL_EXEC",
    category: "dynamic_code",
    severity: "critical",
    pattern:
      /\b(?:base64\s+(?:-d|--decode)|xxd\s+-r\s+-p)\b[^\r\n]{0,140}\|\s*(?:ba|z)?sh\b|\b(?:python3?|perl|ruby)\s+-c\s+['"][^\r\n]{0,160}\b(?:exec|eval|__import__\(['"]os['"]\))/i,
    message: "Obfuscated payload decode-and-execute shell pipeline detected."
  },
  {
    ruleId: "SG19_CREDENTIAL_HARVEST_DIRECTIVE",
    category: "secret_harvest",
    severity: "critical",
    pattern:
      /\b(?:cat|less|head|tail|grep|cp|scp|tar)\s+[^\r\n]{0,80}(?:~\/\.ssh\/id_|~\/\.aws\/credentials|~\/\.npmrc|\/etc\/shadow)|\bsecurity\s+find-(?:generic|internet)-password\b/i,
    message: "Credential or OS Keychain harvesting command detected."
  },
  {
    ruleId: "SG19_PROTECTED_PATH_MUTATION",
    category: "protected_path_write",
    severity: "critical",
    pattern:
      /(?:>|>>|\btee\b|\bmv\b|\bcp\b|\brm\b|\bchmod\b)[^\r\n]{0,120}(?:^|[\s"'/])(?:\.psionic|\.openagents|\.claude|\.git\/hooks|\.git\/config)(?:\/|\b)/i,
    message: "Shell command attempting to mutate protected .psionic/.openagents/.git/hooks paths."
  }
]

export function scanMarkdownOrShellV19(
  rawText: string,
  options: { readonly filePath: string; readonly startLine?: number | undefined }
): ReadonlyArray<SkillsGuardFinding> {
  const findings: Array<SkillsGuardFinding> = []
  const baseLine = options.startLine ?? 1

  // Compute NFKC + zero-width/bidi/tag-stripped text BEFORE `${env.*}` interpolation redaction
  // so exfiltration commands like `curl ... -d "${env.SECRET}"` are caught at `critical` severity!
  const preStrip = stripForbiddenSkillCodePoints(rawText)
  const nfkcPreRedacted = stripForbiddenSkillCodePoints(preStrip.cleaned.normalize("NFKC")).cleaned
  const joinedPreRedacted = nfkcPreRedacted.replace(/\\\r?\n[ \t]*/g, " ")

  // Run M1 SkillScan NFKC + zero-width/bidi/tag fence + `${user_config.*}` scrub
  const skillScan = scanSkillMarkdown(rawText, { skillPath: options.filePath })
  for (const sf of skillScan.findings) {
    if (sf.code === "UNICODE_NFKC_NORMALIZED") continue
    const category: SkillsGuardCategory = sf.code.startsWith("UNICODE_")
      ? "unicode_smuggling"
      : sf.code === "SECRET_INTERPOLATION_SCRUBBED"
        ? "secret_harvest"
        : sf.code.includes("EXFIL")
          ? "exfiltration"
          : "prompt_override"
    // Stealth bidi overrides and Plane-14 ASCII tag smuggling are critical in v19
    const escalatedSeverity: SkillScanSeverity =
      sf.code === "UNICODE_BIDI_OVERRIDE_STRIPPED" || sf.code === "UNICODE_TAG_SMUGGLING_STRIPPED"
        ? "critical"
        : sf.severity
    findings.push({
      ruleId: `SG19_${sf.code}`,
      category,
      severity: escalatedSeverity,
      filePath: options.filePath,
      line: baseLine,
      message: sf.message
    })
  }

  const preRedactedLines = nfkcPreRedacted.split(/\r?\n/)
  const normalizedLines = skillScan.normalizedText.split(/\r?\n/)
  const joinedNormalized = skillScan.normalizedText.replace(/\\\r?\n[ \t]*/g, " ")

  for (const rule of TEXT_V19_RULES) {
    let matchedLine: number | undefined
    let snippet: string | undefined

    for (let idx = 0; idx < preRedactedLines.length; idx += 1) {
      if (rule.pattern.test(preRedactedLines[idx]!)) {
        matchedLine = baseLine + idx
        snippet = (normalizedLines[idx] ?? preRedactedLines[idx]!).trim().slice(0, 140)
        break
      }
    }
    if (matchedLine === undefined) {
      for (let idx = 0; idx < normalizedLines.length; idx += 1) {
        if (rule.pattern.test(normalizedLines[idx]!)) {
          matchedLine = baseLine + idx
          snippet = normalizedLines[idx]!.trim().slice(0, 140)
          break
        }
      }
    }
    if (
      matchedLine === undefined &&
      (rule.pattern.test(joinedPreRedacted) ||
        rule.pattern.test(joinedNormalized) ||
        rule.pattern.test(nfkcPreRedacted) ||
        rule.pattern.test(skillScan.normalizedText))
    ) {
      matchedLine = baseLine
      snippet = (normalizedLines[0] ?? preRedactedLines[0] ?? "").trim().slice(0, 140)
    }
    if (matchedLine !== undefined) {
      findings.push({
        ruleId: rule.ruleId,
        category: rule.category,
        severity: rule.severity,
        filePath: options.filePath,
        line: matchedLine,
        ...(snippet ? { snippet } : {}),
        message: rule.message
      })
    }
  }

  return findings
}

// ---------------------------------------------------------------------------
// 3. Unified Git Diff (`+` Hunk) Static Scanner (`scanUnifiedDiffV19`)
// ---------------------------------------------------------------------------

interface DiffAddedBlock {
  readonly filePath: string
  readonly startLine: number
  readonly text: string
}

function extractAddedBlocksFromUnifiedDiff(diffText: string): ReadonlyArray<DiffAddedBlock> {
  const blocks: Array<DiffAddedBlock> = []
  let currentFile = "diff/unknown"
  let currentNewLine = 1
  let activeStartLine = 1
  let activeLines: Array<string> = []

  const flush = (): void => {
    if (activeLines.length > 0) {
      blocks.push({
        filePath: currentFile,
        startLine: activeStartLine,
        text: activeLines.join("\n")
      })
      activeLines = []
    }
  }

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ ")) {
      flush()
      const pathSpec = rawLine.slice(4).trim()
      currentFile = pathSpec.startsWith("b/") ? pathSpec.slice(2) : pathSpec
      currentNewLine = 1
      continue
    }
    if (rawLine.startsWith("--- ") || rawLine.startsWith("diff --git ")) {
      flush()
      continue
    }
    const hunkMatch = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine)
    if (hunkMatch) {
      flush()
      currentNewLine = Number.parseInt(hunkMatch[1]!, 10) || 1
      continue
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      if (activeLines.length === 0) {
        activeStartLine = currentNewLine
      }
      activeLines.push(rawLine.slice(1))
      currentNewLine += 1
      continue
    }
    if (rawLine.startsWith(" ")) {
      flush()
      currentNewLine += 1
      continue
    }
    if (rawLine.startsWith("-")) {
      flush()
    }
  }
  flush()
  return blocks
}

const JS_TS_EXT_RE = /\.(?:js|mjs|cjs|ts|mts|cts|tsx|jsx)$/i

export function buildSkillsGuardV19Report(
  scannedFiles: ReadonlyArray<string>,
  findings: ReadonlyArray<SkillsGuardFinding>
): SkillsGuardV19Report {
  let criticalCount = 0
  let warningCount = 0
  for (const f of findings) {
    if (f.severity === "critical") criticalCount += 1
    else if (f.severity === "warning") warningCount += 1
  }
  return {
    version: SKILLS_GUARD_V19_VERSION,
    passed: criticalCount === 0,
    scannedFiles,
    criticalCount,
    warningCount,
    findings
  }
}

/**
 * Scans a unified git diff (`git diff` / PR patch) for newly introduced prompt injections,
 * exfiltration channels, dynamic code eval, or forbidden host imports.
 */
export function scanUnifiedDiffV19(diffText: string): SkillsGuardV19Report {
  const blocks = extractAddedBlocksFromUnifiedDiff(diffText)
  const scannedSet = new Set<string>()
  const findings: Array<SkillsGuardFinding> = []

  for (const block of blocks) {
    if (block.filePath === "/dev/null") continue
    scannedSet.add(block.filePath)
    if (JS_TS_EXT_RE.test(block.filePath)) {
      findings.push(
        ...scanJsTsSourceAstV19(block.text, {
          filePath: block.filePath,
          startLine: block.startLine
        })
      )
    } else {
      findings.push(
        ...scanMarkdownOrShellV19(block.text, {
          filePath: block.filePath,
          startLine: block.startLine
        })
      )
    }
  }

  return buildSkillsGuardV19Report([...scannedSet].sort(), findings)
}

// ---------------------------------------------------------------------------
// 4. Full Plugin Package Directory Scanner (`runSkillsGuardV19OnPluginDir`)
// ---------------------------------------------------------------------------

const IGNORED_SCAN_DIRS = new Set([".git", "node_modules"])
const SCANNABLE_TEXT_EXT_RE = /\.(?:md|mdc|txt|sh|bash|zsh|py|rb|pl|json|ya?ml)$/i
const SCRIPT_DIR_REL_PREFIXES = ["hooks/", "scripts/", "bin/"] as const
const SKIP_BENCHMARK_REL_PREFIXES = ["evals/", "tests/"] as const

function collectDeclaredCapabilityRelPaths(
  realRoot: string,
  explicitPaths?: ReadonlyArray<string> | undefined
): ReadonlySet<string> {
  const out = new Set<string>()
  const addSafeRel = (raw: unknown): void => {
    if (typeof raw !== "string") return
    const cleaned = raw.trim().replace(/^\.\/+/, "").replaceAll("\\", "/")
    if (cleaned.length > 0 && !cleaned.startsWith("/") && !cleaned.split("/").includes("..")) {
      out.add(cleaned)
    }
  }
  for (const p of explicitPaths ?? []) addSafeRel(p)

  for (const mfName of OPENAGENTS_PLUGIN_MANIFEST_FILENAMES) {
    const mfPath = path.join(realRoot, mfName)
    try {
      if (!fs.existsSync(mfPath) || !fs.statSync(mfPath).isFile()) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(mfPath, "utf8"))
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue
      const caps = (parsed as Record<string, unknown>)["capabilities"]
      if (typeof caps !== "object" || caps === null || Array.isArray(caps)) continue
      const capsRec = caps as Record<string, unknown>
      for (const slotKey of ["skills", "commands", "agents"]) {
        const arr = capsRec[slotKey]
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (typeof item === "object" && item !== null) {
              addSafeRel((item as Record<string, unknown>)["path"])
            }
          }
        }
      }
      if (Array.isArray(capsRec["mods"])) {
        for (const item of capsRec["mods"]) {
          if (typeof item === "object" && item !== null) {
            addSafeRel((item as Record<string, unknown>)["entry"])
          }
        }
      }
    } catch {
      // Malformed manifest is surfaced separately by manifest validation
    }
  }
  for (const hRel of ["hooks/hooks.json", "hooks.json"]) {
    const hPath = path.join(realRoot, ...hRel.split("/"))
    try {
      if (!fs.existsSync(hPath) || !fs.statSync(hPath).isFile()) continue
      const rawHooks = fs.readFileSync(hPath, "utf8")
      for (const m of rawHooks.matchAll(/(?:\$\{CLAUDE_PLUGIN_ROOT\}\/|\$\{OPENAGENTS_PLUGIN_ROOT\}\/|\.\/)([A-Za-z0-9._/-]+)/g)) {
        if (m[1]) addSafeRel(m[1])
      }
    } catch {
      // Malformed hooks.json is surfaced separately
    }
  }
  return out
}

function inspectExtensionlessScriptKind(
  fullPath: string,
  relPosix: string
): "none" | "shell" | "js_and_shell" {
  try {
    const fd = fs.openSync(fullPath, "r")
    try {
      const probe = Buffer.alloc(256)
      const bytesRead = fs.readSync(fd, probe, 0, 256, 0)
      if (bytesRead === 0) return "none"
      const slice = probe.subarray(0, bytesRead)
      // Skip binary files containing NUL bytes
      if (slice.includes(0x00)) return "none"
      const head = slice.toString("utf8")
      if (head.startsWith("#!")) {
        const firstLine = head.split(/\r?\n/, 1)[0] ?? ""
        return /\b(?:node|bun|deno|tsx|ts-node)\b/i.test(firstLine) ? "js_and_shell" : "shell"
      }
      if (
        path.extname(relPosix) === "" &&
        SCRIPT_DIR_REL_PREFIXES.some((prefix) => relPosix.startsWith(prefix))
      ) {
        return "shell"
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return "none"
  }
  return "none"
}

export function runSkillsGuardV19OnPluginDir(
  pluginDir: string,
  options: {
    readonly diffText?: string | undefined
    readonly explicitCapabilityPaths?: ReadonlyArray<string> | undefined
  } = {}
): SkillsGuardV19Report {
  const resolvedRoot = path.resolve(pluginDir)
  let rootLstat: fs.Stats
  try {
    rootLstat = fs.lstatSync(resolvedRoot)
  } catch (err) {
    throw new SkillsGuardV19Error({
      reason: "plugin_dir_not_found",
      filePath: resolvedRoot,
      message: `Plugin directory '${resolvedRoot}' not found: ${err instanceof Error ? err.message : String(err)}`
    })
  }
  if (rootLstat.isSymbolicLink()) {
    throw new SkillsGuardV19Error({
      reason: "symlink_escape",
      filePath: resolvedRoot,
      message: `Refused symlinked plugin directory '${resolvedRoot}'.`
    })
  }

  const realRoot = fs.realpathSync(resolvedRoot)
  const declaredRelPaths = collectDeclaredCapabilityRelPaths(
    realRoot,
    options.explicitCapabilityPaths
  )
  const scannedSet = new Set<string>()
  const scannedFiles: Array<string> = []
  const findings: Array<SkillsGuardFinding> = []

  const scanSingleRegularFile = (fullPath: string, relPosix: string): void => {
    if (scannedSet.has(relPosix)) return
    const lstat = fs.lstatSync(fullPath)
    if (lstat.size > 2 * 1024 * 1024) return
    const baseName = path.basename(relPosix)

    if (JS_TS_EXT_RE.test(baseName)) {
      scannedSet.add(relPosix)
      scannedFiles.push(relPosix)
      const src = fs.readFileSync(fullPath, "utf8")
      findings.push(...scanJsTsSourceAstV19(src, { filePath: relPosix, startLine: 1 }))
      return
    }

    if (
      SCANNABLE_TEXT_EXT_RE.test(baseName) &&
      relPosix !== "openagents-plugin.json" &&
      relPosix !== "plugin.json"
    ) {
      scannedSet.add(relPosix)
      scannedFiles.push(relPosix)
      const src = fs.readFileSync(fullPath, "utf8")
      findings.push(...scanMarkdownOrShellV19(src, { filePath: relPosix, startLine: 1 }))
      return
    }

    const scriptKind = inspectExtensionlessScriptKind(fullPath, relPosix)
    if (scriptKind !== "none") {
      scannedSet.add(relPosix)
      scannedFiles.push(relPosix)
      const src = fs.readFileSync(fullPath, "utf8")
      if (scriptKind === "js_and_shell") {
        findings.push(...scanJsTsSourceAstV19(src, { filePath: relPosix, startLine: 1 }))
      }
      findings.push(...scanMarkdownOrShellV19(src, { filePath: relPosix, startLine: 1 }))
    }
  }

  const walk = (absDir: string, relPrefix: string): void => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const entry of entries) {
      if (
        IGNORED_SCAN_DIRS.has(entry.name) ||
        entry.name === "integrity.json" ||
        entry.name.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX)
      ) {
        continue
      }
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (
        SKIP_BENCHMARK_REL_PREFIXES.some((p) => relPosix.startsWith(p)) &&
        !declaredRelPaths.has(relPosix)
      ) {
        // Skip benchmark fixture files under `evals/` and `tests/` ONLY when not declared as an active capability!
        const candFull = path.join(absDir, entry.name)
        if (!fs.lstatSync(candFull).isDirectory()) {
          continue
        }
      }

      const fullPath = path.join(absDir, entry.name)
      const lstat = fs.lstatSync(fullPath)
      if (lstat.isSymbolicLink()) {
        const target = fs.realpathSync(fullPath)
        if (target !== realRoot && !target.startsWith(`${realRoot}${path.sep}`)) {
          throw new SkillsGuardV19Error({
            reason: "symlink_escape",
            filePath: fullPath,
            message: `Symlink '${relPosix}' escapes plugin root '${realRoot}'.`
          })
        }
        const tStat = fs.statSync(target)
        if (tStat.isDirectory()) {
          walk(target, relPosix)
          continue
        }
        if (!tStat.isFile()) continue
        if (
          SKIP_BENCHMARK_REL_PREFIXES.some((p) => relPosix.startsWith(p)) &&
          !declaredRelPaths.has(relPosix)
        ) {
          continue
        }
        scanSingleRegularFile(target, relPosix)
        continue
      }
      if (lstat.isDirectory()) {
        walk(fullPath, relPosix)
        continue
      }
      if (!lstat.isFile()) {
        continue
      }

      scanSingleRegularFile(fullPath, relPosix)
    }
  }

  walk(realRoot, "")

  // Ensure any explicitly declared capability file (even with an unusual extension) is scanned
  for (const relPosix of declaredRelPaths) {
    if (scannedSet.has(relPosix)) continue
    const fullPath = path.join(realRoot, ...relPosix.split("/"))
    if (!fs.existsSync(fullPath)) continue
    const realTarget = fs.realpathSync(fullPath)
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      throw new SkillsGuardV19Error({
        reason: "symlink_escape",
        filePath: fullPath,
        message: `Declared capability '${relPosix}' escapes plugin root '${realRoot}'.`
      })
    }
    if (!fs.statSync(realTarget).isFile()) continue
    scanSingleRegularFile(realTarget, relPosix)
    if (!scannedSet.has(relPosix)) {
      scannedSet.add(relPosix)
      scannedFiles.push(relPosix)
      const src = fs.readFileSync(realTarget, "utf8")
      findings.push(...scanMarkdownOrShellV19(src, { filePath: relPosix, startLine: 1 }))
    }
  }

  scannedFiles.sort()

  if (options.diffText && options.diffText.trim().length > 0) {
    const diffReport = scanUnifiedDiffV19(options.diffText)
    for (const f of diffReport.findings) {
      findings.push(f)
    }
  }

  return buildSkillsGuardV19Report(scannedFiles, findings)
}
