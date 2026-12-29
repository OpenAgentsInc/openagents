/**
 * Zero-regex text normalization and typed shell syntax lexer for Zeratul (`#15161`).
 *
 * Replaces fragile multi-hundred-character regex cathedrals with deterministic,
 * quote-aware character and token scanners so shell invariants (`isReadOnlyBashCommand`,
 * `detectMaskedVerificationCommand`, `isVerificationShellCommand`, redirect targets,
 * heredoc stripping) are strict syntax/runtime invariants with zero regexes.
 */

export function splitLines(text: string): Array<string> {
  if (text.length === 0) return [""]
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")
}

export function collapseWhitespace(text: string): string {
  let out = ""
  let inWs = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    const isWs = c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11
    if (isWs) {
      if (out.length > 0) inWs = true
    } else {
      if (inWs) {
        out += " "
        inWs = false
      }
      out += text[i]!
    }
  }
  return out
}

export function normalizeSlashes(text: string): string {
  return text.replaceAll("\\", "/")
}

export function stripLeadingDotSlash(raw: string): string {
  let s = raw
  while (s.startsWith("./")) s = s.slice(2)
  return s
}

export function stripLeadingAppPrefix(raw: string): string {
  if (!raw.startsWith("/app/")) return raw
  let idx = 5
  while (idx < raw.length && raw.charCodeAt(idx) === 47) idx += 1
  return raw.slice(idx)
}

export function stripTrailingSlashes(raw: string): string {
  let end = raw.length
  while (end > 0 && raw.charCodeAt(end - 1) === 47) end -= 1
  return raw.slice(0, end)
}

export function stripLeadingTabs(line: string): string {
  let i = 0
  while (i < line.length && line.charCodeAt(i) === 9) i += 1
  return i === 0 ? line : line.slice(i)
}

export function stripBacktickSpans(text: string): string {
  if (!text.includes("`")) return text
  let out = ""
  let i = 0
  while (i < text.length) {
    const open = text.indexOf("`", i)
    if (open < 0) {
      out += text.slice(i)
      break
    }
    out += text.slice(i, open)
    const close = text.indexOf("`", open + 1)
    if (close < 0) {
      out += text.slice(open)
      break
    }
    out += " "
    i = close + 1
  }
  return out
}

export function stripXmlTagBlocks(text: string, tagNames: ReadonlyArray<string>): string {
  let out = text
  for (const rawTag of tagNames) {
    const tag = rawTag.toLowerCase()
    const openPrefix = `<${tag}`
    const closeTag = `</${tag}>`
    let safety = 0
    while (safety < 64) {
      safety += 1
      const lower = out.toLowerCase()
      const start = lower.indexOf(openPrefix)
      if (start < 0) break
      const afterName = start + openPrefix.length
      if (afterName < out.length) {
        const ch = out.charCodeAt(afterName)
        const boundary = ch === 62 || ch === 47 || ch === 32 || ch === 9 || ch === 10 || ch === 13
        if (!boundary) break
      }
      const openEnd = out.indexOf(">", afterName)
      if (openEnd < 0) break
      if (out.charCodeAt(openEnd - 1) === 47) {
        out = out.slice(0, start) + out.slice(openEnd + 1)
        continue
      }
      const closeStart = lower.indexOf(closeTag, openEnd + 1)
      if (closeStart < 0) {
        out = out.slice(0, start) + out.slice(openEnd + 1)
        continue
      }
      out = out.slice(0, start) + out.slice(closeStart + closeTag.length)
    }
  }
  return out
}

export function extractXmlTagInner(text: string, tagName: string): string | undefined {
  const lower = text.toLowerCase()
  const openPrefix = `<${tagName.toLowerCase()}`
  const closeTag = `</${tagName.toLowerCase()}>`
  const start = lower.indexOf(openPrefix)
  if (start < 0) return undefined
  const afterName = start + openPrefix.length
  if (afterName < text.length) {
    const ch = text.charCodeAt(afterName)
    if (ch !== 62 && ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) return undefined
  }
  const openEnd = text.indexOf(">", afterName)
  if (openEnd < 0) return undefined
  const closeStart = lower.indexOf(closeTag, openEnd + 1)
  if (closeStart < 0) return undefined
  return text.slice(openEnd + 1, closeStart)
}

export function stripAnsiEscapes(text: string): string {
  if (!text.includes("\x1b[")) return text
  let out = ""
  let i = 0
  while (i < text.length) {
    if (text.charCodeAt(i) === 27 && text.charCodeAt(i + 1) === 91) {
      let j = i + 2
      while (j < text.length) {
        const c = text.charCodeAt(j)
        if ((c >= 48 && c <= 57) || c === 59) {
          j += 1
          continue
        }
        break
      }
      if (j < text.length && text.charCodeAt(j) === 109) {
        i = j + 1
        continue
      }
    }
    out += text[i]!
    i += 1
  }
  return out
}

export function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("```")) return trimmed
  const nl = trimmed.indexOf("\n")
  if (nl < 0) return trimmed
  let body = trimmed.slice(nl + 1)
  if (body.endsWith("\n```")) {
    body = body.slice(0, -4)
  } else if (body.endsWith("```")) {
    body = body.slice(0, -3)
  }
  return body.trim()
}

export function isAsciiLetter(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

export function isAsciiDigit(c: number): boolean {
  return c >= 48 && c <= 57
}

export function isAsciiWordChar(c: number): boolean {
  return isAsciiLetter(c) || isAsciiDigit(c) || c === 95
}

export function isDigitsOnly(s: string): boolean {
  if (s.length === 0) return false
  for (let i = 0; i < s.length; i += 1) {
    if (!isAsciiDigit(s.charCodeAt(i))) return false
  }
  return true
}

export function extractAsciiWordsLower(text: string): Array<string> {
  const words: Array<string> = []
  const lower = text.toLowerCase()
  let start = -1
  for (let i = 0; i <= lower.length; i += 1) {
    const ok = i < lower.length && isAsciiWordChar(lower.charCodeAt(i))
    if (ok && start < 0) {
      start = i
    } else if (!ok && start >= 0) {
      words.push(lower.slice(start, i))
      start = -1
    }
  }
  return words
}

export function hasExtensionInSet(filePath: string, exts: ReadonlySet<string>): boolean {
  const clean = normalizeSlashes(filePath.trim()).toLowerCase()
  const slashIdx = clean.lastIndexOf("/")
  const base = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean
  const dotIdx = base.lastIndexOf(".")
  if (dotIdx <= 0 || dotIdx === base.length - 1) return false
  return exts.has(base.slice(dotIdx + 1))
}

const JS_TS_EXTS = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"])

export function isJsTsTestFilePath(filePath: string, includeTearAndPbt = true): boolean {
  const lower = normalizeSlashes(filePath.trim()).toLowerCase()
  if (!hasExtensionInSet(lower, JS_TS_EXTS)) return false
  const slashIdx = lower.lastIndexOf("/")
  const base = slashIdx >= 0 ? lower.slice(slashIdx + 1) : lower
  const lastDot = base.lastIndexOf(".")
  const stem = lastDot > 0 ? base.slice(0, lastDot) : base
  if (stem.endsWith(".test") || stem.endsWith(".spec")) return true
  if (includeTearAndPbt && (stem.endsWith(".tear") || stem.endsWith(".pbt"))) return true
  return false
}

const KNOWN_PATH_EXTS = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs",
  "py", "rs", "go", "c", "cc", "cpp", "cxx", "h", "hpp", "m", "mm",
  "java", "rb", "sh", "zsh", "bash", "sql", "db", "sqlite", "sqlite3",
  "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "xml", "html", "css", "scss", "md", "mdx", "txt", "csv", "tsv",
  "tex", "pdf", "log", "env", "lock", "coax", "metal", "swift", "kt",
  "gradle", "mk", "proto", "wasm", "dq8", "zct1"
])

const KNOWN_ROOT_FILENAMES = new Set([
  "makefile",
  "dockerfile",
  "cmakelists.txt",
  "cargo.toml",
  "package.json",
  "tsconfig.json",
  "output_data"
])

const WORKSPACE_DIR_PREFIXES: ReadonlyArray<string> = [
  "docs/", "apps/", "packages/", "src/", "tests/", "scripts/", "evals/", "runtime/", "protocols/"
]

function isPathTokenChar(c: number): boolean {
  return (
    isAsciiLetter(c) ||
    isAsciiDigit(c) ||
    c === 47 || // /
    c === 46 || // .
    c === 45 || // -
    c === 95 || // _
    c === 64 || // @
    c === 126   // ~
  )
}

export function extractFilePathsFromText(
  text: string,
  options?: { readonly requireSlash?: boolean | undefined; readonly excludeTmp?: boolean | undefined }
): Array<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  let i = 0
  while (i < text.length) {
    if (!isPathTokenChar(text.charCodeAt(i))) {
      i += 1
      continue
    }
    let j = i
    while (j < text.length && isPathTokenChar(text.charCodeAt(j))) j += 1
    let tok = text.slice(i, j)
    i = j
    while (tok.length > 0 && (tok.endsWith(".") || tok.endsWith("-") || tok.endsWith(":"))) {
      tok = tok.slice(0, -1)
    }
    if (tok.length < 3 || tok.startsWith("http") || tok.includes("//")) continue
    if (options?.excludeTmp && tok.startsWith("/tmp/")) continue
    const hasSlash = tok.includes("/")
    if (options?.requireSlash && !hasSlash) continue
    const lower = tok.toLowerCase()
    const valid =
      (hasSlash && hasExtensionInSet(tok, KNOWN_PATH_EXTS)) ||
      (hasSlash && tok.endsWith("/") && tok.length >= 5 && WORKSPACE_DIR_PREFIXES.some((p) => tok.startsWith(p))) ||
      (!options?.requireSlash &&
        (hasExtensionInSet(tok, KNOWN_PATH_EXTS) || KNOWN_ROOT_FILENAMES.has(lower))) ||
      (hasSlash &&
        (tok.startsWith("/") || tok.startsWith("./") || tok.startsWith("../") || tok.startsWith("~/")) &&
        tok.length >= 4 &&
        !tok.endsWith("/"))
    if (!valid) continue
    if (!seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
    }
  }
  return out
}

export function stripShellHeredocBodies(command: string): string {
  const lines = splitLines(command)
  const kept: Array<string> = []
  const pending: Array<{ readonly delim: string; readonly stripTabs: boolean }> = []

  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0]!
      const candidate = current.stripTabs ? stripLeadingTabs(line) : line
      if (candidate.trim() === current.delim) {
        pending.shift()
      }
      continue
    }
    // Scan line for `<<` / `<<-` heredoc delimiters outside quotes
    let inSingle = false
    let inDouble = false
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!
      if (ch === "\\" && !inSingle) {
        i += 1
        continue
      }
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle
        continue
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble
        continue
      }
      if (!inSingle && !inDouble && ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
        let pos = i + 2
        let stripTabs = false
        if (line[pos] === "-") {
          stripTabs = true
          pos += 1
        }
        while (pos < line.length && (line[pos] === " " || line[pos] === "\t")) pos += 1
        if (pos >= line.length) break
        let delim = ""
        if (line[pos] === "'" || line[pos] === '"') {
          const q = line[pos]!
          const close = line.indexOf(q, pos + 1)
          if (close > pos + 1) {
            delim = line.slice(pos + 1, close)
            i = close
          }
        } else {
          if (line[pos] === "\\") pos += 1
          let end = pos
          while (end < line.length) {
            const c = line[end]!
            if (
              c === " " ||
              c === "\t" ||
              c === ";" ||
              c === "&" ||
              c === "|" ||
              c === "<" ||
              c === ">" ||
              c === "(" ||
              c === ")"
            ) {
              break
            }
            end += 1
          }
          delim = line.slice(pos, end)
          i = end - 1
        }
        if (delim.length > 0) {
          pending.push({ delim, stripTabs })
        }
      }
    }
    kept.push(line)
  }
  return kept.join("\n")
}

export interface ShellToken {
  readonly text: string
  readonly quoted: boolean
}

export interface ShellRedirect {
  readonly op: ">" | ">>"
  readonly target: string
}

export interface ShellClause {
  readonly opBefore: "" | ";" | "&&" | "||" | "|" | "\n"
  readonly tokens: Array<ShellToken>
  readonly redirects: Array<ShellRedirect>
  readonly hasHeredoc: boolean
}

export function splitShellClauses(command: string): Array<ShellClause> {
  const surface = stripShellHeredocBodies(command)
  const clauses: Array<ShellClause> = []
  let opBefore: ShellClause["opBefore"] = ""
  let tokens: Array<ShellToken> = []
  let redirects: Array<ShellRedirect> = []
  let hasHeredoc = false
  let pendingRedirOp: ">" | ">>" | null = null

  const flushClause = (nextOp: ShellClause["opBefore"]): void => {
    if (tokens.length > 0 || redirects.length > 0 || hasHeredoc) {
      clauses.push({ opBefore, tokens, redirects, hasHeredoc })
    }
    opBefore = nextOp
    tokens = []
    redirects = []
    hasHeredoc = false
    pendingRedirOp = null
  }

  let cur = ""
  let curQuoted = false
  let hasCur = false
  let inSingle = false
  let inDouble = false

  const flushToken = (): void => {
    if (!hasCur) return
    if (pendingRedirOp) {
      redirects.push({ op: pendingRedirOp, target: cur })
      pendingRedirOp = null
    } else {
      tokens.push({ text: cur, quoted: curQuoted })
    }
    cur = ""
    curQuoted = false
    hasCur = false
  }

  for (let i = 0; i < surface.length; i += 1) {
    const ch = surface[i]!
    if (inSingle) {
      if (ch === "'") {
        inSingle = false
      } else {
        cur += ch
      }
      continue
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < surface.length) {
        cur += surface[i + 1]!
        i += 1
        continue
      }
      if (ch === '"') {
        inDouble = false
      } else {
        cur += ch
      }
      continue
    }
    if (ch === "'") {
      inSingle = true
      curQuoted = true
      hasCur = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      curQuoted = true
      hasCur = true
      continue
    }
    if (ch === "\\" && i + 1 < surface.length) {
      cur += surface[i + 1]!
      hasCur = true
      i += 1
      continue
    }
    if (ch === "#" && !hasCur) {
      while (i < surface.length && surface[i] !== "\n") i += 1
      flushClause("\n")
      continue
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      flushToken()
      continue
    }
    if (ch === "\n") {
      flushToken()
      flushClause("\n")
      continue
    }
    if (ch === ";") {
      flushToken()
      flushClause(";")
      continue
    }
    if (ch === "&" && surface[i + 1] === "&") {
      flushToken()
      flushClause("&&")
      i += 1
      continue
    }
    if (ch === "&" && surface[i + 1] === ">") {
      flushToken()
      if (surface[i + 2] === ">") {
        pendingRedirOp = ">>"
        i += 2
      } else {
        pendingRedirOp = ">"
        i += 1
      }
      continue
    }
    if (ch === "|") {
      flushToken()
      if (surface[i + 1] === "|") {
        flushClause("||")
        i += 1
      } else {
        flushClause("|")
      }
      continue
    }
    if (ch === "(" || ch === ")") {
      flushToken()
      continue
    }
    if (ch === "<" && surface[i + 1] === "<") {
      flushToken()
      hasHeredoc = true
      i += surface[i + 2] === "<" || surface[i + 2] === "-" ? 2 : 1
      continue
    }
    if (ch === ">") {
      // Handle `2>&1` / `>&2` fd duplication (not a file write)
      if (surface[i + 1] === "&") {
        // Drop preceding single-digit fd token like `2` in `2>&1`
        if (hasCur && cur.length === 1 && isAsciiDigit(cur.charCodeAt(0))) {
          cur = ""
          hasCur = false
          curQuoted = false
        } else {
          flushToken()
        }
        i += 1
        while (i + 1 < surface.length && (isAsciiDigit(surface.charCodeAt(i + 1)) || surface[i + 1] === "-")) {
          i += 1
        }
        continue
      }
      // Drop preceding single-digit fd like `1>` or `2>`
      if (hasCur && cur.length === 1 && isAsciiDigit(cur.charCodeAt(0))) {
        cur = ""
        hasCur = false
        curQuoted = false
      } else {
        flushToken()
      }
      if (surface[i + 1] === ">") {
        pendingRedirOp = ">>"
        i += 1
      } else {
        pendingRedirOp = ">"
      }
      continue
    }
    cur += ch
    hasCur = true
  }
  flushToken()
  flushClause("")
  return clauses
}

function isEnvAssignToken(tok: ShellToken): boolean {
  if (tok.quoted) return false
  const eq = tok.text.indexOf("=")
  if (eq <= 0) return false
  for (let i = 0; i < eq; i += 1) {
    if (!isAsciiWordChar(tok.text.charCodeAt(i))) return false
  }
  return true
}

const SHELL_PREFIX_WRAPPERS = new Set(["sudo", "env", "nohup", "setsid", "exec", "time", "command"])

function unwrapClauseCommand(clause: ShellClause): {
  readonly cmd: string
  readonly args: ReadonlyArray<ShellToken>
} {
  let idx = 0
  const toks = clause.tokens
  while (idx < toks.length) {
    const t = toks[idx]!
    if (isEnvAssignToken(t)) {
      idx += 1
      continue
    }
    const base = baseCommandName(t.text)
    if (SHELL_PREFIX_WRAPPERS.has(base)) {
      idx += 1
      // Skip short flags on sudo/env/command (e.g. `sudo -u root` or `command -v` handled separately)
      if (base === "command" && toks[idx]?.text === "-v") {
        return { cmd: "command", args: toks.slice(idx) }
      }
      while (idx < toks.length && !toks[idx]!.quoted && toks[idx]!.text.startsWith("-")) {
        idx += 1
      }
      continue
    }
    if (base === "timeout") {
      idx += 1
      while (idx < toks.length && !toks[idx]!.quoted && toks[idx]!.text.startsWith("-")) {
        idx += 1
      }
      if (idx < toks.length) idx += 1 // duration arg
      continue
    }
    break
  }
  if (idx >= toks.length) return { cmd: "", args: [] }
  return {
    cmd: baseCommandName(toks[idx]!.text),
    args: toks.slice(idx + 1)
  }
}

function baseCommandName(raw: string): string {
  const lower = raw.trim().toLowerCase()
  const slash = lower.lastIndexOf("/")
  return slash >= 0 ? lower.slice(slash + 1) : lower
}

export function isScratchTempPath(rawPath: string): boolean {
  const trimmed = stripLeadingDotSlash(normalizeSlashes(rawPath.trim()))
  return (
    trimmed === "/tmp" ||
    trimmed.startsWith("/tmp/") ||
    trimmed === "/private/tmp" ||
    trimmed.startsWith("/private/tmp/") ||
    trimmed === "tmp" ||
    trimmed.startsWith("tmp/")
  )
}

function isSafeRedirectTarget(target: string): boolean {
  const t = target.trim()
  return (
    t === "/dev/null" ||
    t.startsWith("/dev/tcp/") ||
    t.startsWith("/tmp/") ||
    t.startsWith("/private/tmp/") ||
    t.startsWith("$TMPDIR") ||
    t.startsWith("${TMPDIR")
  )
}

export function detectMaskedVerificationCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  const clauses = splitShellClauses(trimmed)
  for (let i = 0; i < clauses.length; i += 1) {
    const cl = clauses[i]!
    const { cmd, args } = unwrapClauseCommand(cl)
    if (cl.opBefore === "||") {
      if (cmd === "true" || cmd === ":" || (cmd === "echo" && i === clauses.length - 1)) {
        return true
      }
      if (cmd === "exit" && args[0]?.text === "0") return true
    }
    if (cl.opBefore === ";" && i === clauses.length - 1) {
      if (cmd === "true" || cmd === ":" || (cmd === "exit" && args[0]?.text === "0")) {
        return true
      }
    }
  }
  return false
}

const MUTATING_SIMPLE_COMMANDS = new Set([
  "rm", "mv", "cp", "mkdir", "rmdir", "touch", "chmod", "chown", "ln", "truncate",
  "tee", "patch", "install", "make", "cmake", "gcc", "g++", "clang", "rustc",
  "kill", "pkill", "killall", "pypiserver"
])

const GIT_MUTATING_SUBCOMMANDS = new Set([
  "add", "commit", "push", "reset", "rebase", "filter-branch", "filter-repo",
  "checkout", "switch", "merge", "cherry-pick", "clean", "gc", "init", "clone",
  "bundle", "tag", "am", "apply", "rm", "mv", "update-ref", "stash"
])

const SYSTEMCTL_RO_SUBCOMMANDS = new Set(["status", "is-active", "is-enabled", "show"])

const SQL_MUTATING_WORDS = new Set([
  "insert", "update", "delete", "create", "drop", "alter", "replace",
  "vacuum", "attach", "reindex", "wal_checkpoint"
])

const PYTHON_WRITE_CUES = [
  "write_text", "write_bytes", "unlink", "rmtree", "makedirs", "replace(", "rename(",
  "subprocess", "setup.py build", "json.dump(", "shutil.copy", "shutil.move",
  ".to_csv(", ".to_excel(", ".to_parquet(", ".save(", ".saveas("
]

function isLocalPipVerifyClause(cmd: string, args: ReadonlyArray<ShellToken>): boolean {
  const texts = args.map((a) => a.text)
  let pipInstall = false
  if ((cmd === "pip" || cmd === "pip3") && texts[0] === "install") {
    pipInstall = true
  } else if (cmd === "uv" && (texts[0] === "pip" || texts[0] === "pip3") && texts[1] === "install") {
    pipInstall = true
  } else if (
    (cmd === "python" || cmd === "python3") &&
    texts[0] === "-m" &&
    (texts[1] === "pip" || texts[1] === "pip3") &&
    texts[2] === "install"
  ) {
    pipInstall = true
  }
  if (!pipInstall) return false
  for (let i = 0; i < texts.length; i += 1) {
    const t = texts[i]!
    if (t === "--dry-run" || t === "--find-links" || t.startsWith("--find-links=")) return true
    if (t.startsWith("--index-url=http://localhost") || t.startsWith("--index-url=http://127.0.0.1") ||
        t.startsWith("--index-url=https://localhost") || t.startsWith("--index-url=https://127.0.0.1")) {
      return true
    }
    if (t === "--index-url" && i + 1 < texts.length) {
      const next = texts[i + 1]!
      if (
        next.startsWith("http://localhost") ||
        next.startsWith("http://127.0.0.1") ||
        next.startsWith("https://localhost") ||
        next.startsWith("https://127.0.0.1")
      ) {
        return true
      }
    }
  }
  return false
}

function isSafeTempCleanupClause(cmd: string, args: ReadonlyArray<ShellToken>): boolean {
  if (cmd !== "rm" && cmd !== "mkdir") return false
  const paths: Array<string> = []
  for (const a of args) {
    if (!a.quoted && a.text.startsWith("-")) continue
    paths.push(a.text)
  }
  if (paths.length === 0) return false
  return paths.every((p) => p.startsWith("/tmp/") || p.startsWith("/private/tmp/") || p.endsWith(".gcov"))
}

function hasPythonWriteCall(raw: string, allowTmpOnly = false): boolean {
  const lower = raw.toLowerCase()
  for (const cue of PYTHON_WRITE_CUES) {
    let idx = lower.indexOf(cue)
    while (idx >= 0) {
      if (!allowTmpOnly) return true
      // If allowTmpOnly, permit `.save('/tmp/...')` / `.to_csv('/tmp/...')` / `Path('/tmp/...').write_text`
      const windowAfter = lower.slice(idx, idx + 48)
      const windowBefore = lower.slice(Math.max(0, idx - 48), idx)
      const isTmp =
        windowAfter.includes("'/tmp/") ||
        windowAfter.includes('"/tmp/') ||
        windowBefore.includes("'/tmp/") ||
        windowBefore.includes('"/tmp/')
      if (!isTmp) return true
      idx = lower.indexOf(cue, idx + cue.length)
    }
  }
  // Check `open(..., 'w' | 'a' | '+')`
  let openIdx = lower.indexOf("open(")
  while (openIdx >= 0) {
    const closeIdx = lower.indexOf(")", openIdx)
    const snippet = closeIdx > openIdx ? lower.slice(openIdx, Math.min(closeIdx + 1, openIdx + 180)) : lower.slice(openIdx, openIdx + 180)
    const hasWriteMode =
      snippet.includes("'w") ||
      snippet.includes('"w') ||
      snippet.includes("'a") ||
      snippet.includes('"a') ||
      snippet.includes("'+") ||
      snippet.includes('"+') ||
      snippet.includes("+'") ||
      snippet.includes('+"')
    if (hasWriteMode) {
      if (!allowTmpOnly || (!snippet.includes("'/tmp/") && !snippet.includes('"/tmp/'))) {
        return true
      }
    }
    openIdx = lower.indexOf("open(", openIdx + 5)
  }
  return false
}

function isClauseMutating(clause: ShellClause, rawCommand: string): boolean {
  for (const r of clause.redirects) {
    if (!isSafeRedirectTarget(r.target)) return true
  }
  const { cmd, args } = unwrapClauseCommand(clause)
  if (cmd.length === 0) return false
  if (isSafeTempCleanupClause(cmd, args)) return false
  if (isLocalPipVerifyClause(cmd, args)) return false

  if (cmd === "tee") {
    const targets = args.filter((a) => a.quoted || !a.text.startsWith("-")).map((a) => a.text)
    if (targets.length === 0) return true
    return targets.some((t) => !isSafeRedirectTarget(t))
  }
  if (MUTATING_SIMPLE_COMMANDS.has(cmd)) return true
  if (cmd === "sed" || cmd === "perl") {
    return args.some((a) => !a.quoted && (a.text === "-i" || a.text.startsWith("-i")))
  }
  if (cmd === "dd") {
    return args.some((a) => a.text.startsWith("of=") && !isSafeRedirectTarget(a.text.slice(3)))
  }
  if (cmd === "git") {
    let subIdx = 0
    while (subIdx < args.length && !args[subIdx]!.quoted && args[subIdx]!.text.startsWith("-")) {
      const f = args[subIdx]!.text
      subIdx += f === "-C" || f === "-c" || f === "--git-dir" || f === "--work-tree" ? 2 : 1
    }
    const sub = args[subIdx]?.text.toLowerCase() ?? ""
    return GIT_MUTATING_SUBCOMMANDS.has(sub)
  }
  if (cmd === "apt" || cmd === "apt-get") {
    return args.some((a) => a.text === "install" || a.text === "remove" || a.text === "purge")
  }
  if (cmd === "pip" || cmd === "pip3") {
    return args[0]?.text === "install" || args[0]?.text === "wheel"
  }
  if (cmd === "uv") {
    return (
      (args[0]?.text === "pip" || args[0]?.text === "pip3") &&
      (args[1]?.text === "install" || args[1]?.text === "wheel")
    )
  }
  if (cmd === "npm") return args[0]?.text === "install" || args[0]?.text === "ci"
  if (cmd === "pnpm") return args[0]?.text === "add" || args[0]?.text === "install"
  if (cmd === "cargo") return args[0]?.text === "build"
  if (cmd === "service") return (args[1]?.text.toLowerCase() ?? "") !== "status"
  if (cmd === "systemctl") {
    const sub = args[0]?.text.toLowerCase() ?? ""
    return !SYSTEMCTL_RO_SUBCOMMANDS.has(sub) && !sub.startsWith("list-")
  }
  if (cmd === "supervisorctl") return (args[0]?.text.toLowerCase() ?? "") !== "status"
  if (cmd === "nginx") {
    const firstFlag = args[0]?.text ?? ""
    return firstFlag !== "-t" && firstFlag !== "-T" && firstFlag !== "-v" && firstFlag !== "-V"
  }
  if (cmd === "sqlite3") {
    const words = extractAsciiWordsLower(args.map((a) => a.text).join(" "))
    return words.some((w) => SQL_MUTATING_WORDS.has(w))
  }
  if (cmd === "python" || cmd === "python3") {
    if (
      args[0]?.text === "-m" &&
      (args[1]?.text === "pip" || args[1]?.text === "pip3") &&
      (args[2]?.text === "install" || args[2]?.text === "wheel")
    ) {
      return true
    }
    if (args[0]?.text === "-m" && (args[1]?.text === "build" || args[1]?.text === "pypiserver")) {
      return true
    }
    // Check both inline args and raw command (for heredoc python bodies)
    const body = clause.hasHeredoc ? rawCommand : args.map((a) => a.text).join(" ")
    return hasPythonWriteCall(body, false)
  }
  return false
}

export function isReadOnlyBashCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return true
  const clauses = splitShellClauses(trimmed)
  for (const cl of clauses) {
    if (isClauseMutating(cl, trimmed)) return false
  }
  return true
}

function isSystemEnvInstallClause(clause: ShellClause): boolean {
  const { cmd, args } = unwrapClauseCommand(clause)
  const texts = args.map((a) => a.text)
  if (cmd === "apt" || cmd === "apt-get") {
    const hasOp = texts.includes("update") || texts.includes("install")
    if (!hasOp) return false
    return !texts.some((t) => t.endsWith(".deb"))
  }
  if (cmd === "apk") return texts[0] === "add"
  if (cmd === "yum" || cmd === "dnf") return texts[0] === "install"
  const isPipInstall =
    ((cmd === "pip" || cmd === "pip3") && texts[0] === "install") ||
    (cmd === "uv" && (texts[0] === "pip" || texts[0] === "pip3") && texts[1] === "install") ||
    ((cmd === "python" || cmd === "python3") &&
      texts[0] === "-m" &&
      (texts[1] === "pip" || texts[1] === "pip3") &&
      texts[2] === "install")
  if (!isPipInstall) return false
  return !texts.some((t) => t === "." || t === "/app" || t.startsWith("/app/"))
}

export function isEnvironmentOrScratchPrepBash(command: string): boolean {
  if (isReadOnlyBashCommand(command)) return true
  const trimmed = command.trim()
  const clauses = splitShellClauses(trimmed)
  for (const cl of clauses) {
    if (isSystemEnvInstallClause(cl)) continue
    const { cmd } = unwrapClauseCommand(cl)
    // Allow cat/tee heredoc or redirect strictly into /tmp/
    if (
      (cmd === "cat" || cmd === "tee") &&
      cl.redirects.every((r) => isSafeRedirectTarget(r.target)) &&
      cl.tokens.slice(1).every((t) => t.text.startsWith("-") || isSafeRedirectTarget(t.text) || cl.hasHeredoc)
    ) {
      continue
    }
    if (
      (cmd === "python" || cmd === "python3") &&
      cl.tokens[1]?.text !== "-m" &&
      cl.redirects.every((r) => isSafeRedirectTarget(r.target))
    ) {
      const body = cl.hasHeredoc ? trimmed : cl.tokens.slice(1).map((t) => t.text).join(" ")
      if (!hasPythonWriteCall(body, true)) continue
    }
    if (isClauseMutating(cl, trimmed)) return false
  }
  return true
}

const VERIFY_TOOL_BINARIES = new Set([
  "vitest", "jest", "pytest", "tsc", "tsgo", "typecheck", "mypy", "pyright", "oxlint", "eslint",
  "pdflatex", "latexmk", "gcov"
])

const POST_EDIT_TEST_BINARIES = new Set([
  "vitest", "jest", "pytest", "tsc", "tsgo", "mypy", "pyright", "oxlint", "eslint"
])

const COMPREHENSIVE_SELFTEST_BINARIES = new Set(["pytest", "vitest", "jest"])

function isSelftestScriptPath(raw: string): boolean {
  const lower = raw.toLowerCase()
  if (
    lower.startsWith("/tmp/selftest") ||
    lower.startsWith("/tmp/verify") ||
    lower.startsWith("/tmp/check_") ||
    lower.startsWith("/tmp/test_")
  ) {
    return true
  }
  if (lower.endsWith(".py")) {
    const base = baseCommandName(lower)
    return (
      base.includes("benchmark") ||
      base.includes("selftest") ||
      base.includes("verify") ||
      base.includes("test_")
    )
  }
  return false
}

function classifyClauseVerification(clause: ShellClause): {
  readonly isVerify: boolean
  readonly isPostEditTest: boolean
  readonly isSelftest: boolean
} {
  const { cmd, args } = unwrapClauseCommand(clause)
  if (!cmd) return { isVerify: false, isPostEditTest: false, isSelftest: false }
  // Never inspect quoted data arguments of commit/echo/printf/grep
  if (cmd === "echo" || cmd === "printf" || cmd === "grep" || cmd === "egrep" || cmd === "fgrep" || cmd === "rg") {
    return { isVerify: false, isPostEditTest: false, isSelftest: false }
  }
  if (cmd === "git") {
    return { isVerify: false, isPostEditTest: false, isSelftest: false }
  }
  if (isLocalPipVerifyClause(cmd, args)) {
    return { isVerify: true, isPostEditTest: false, isSelftest: false }
  }
  if (isSelftestScriptPath(cmd)) {
    return { isVerify: true, isPostEditTest: false, isSelftest: true }
  }
  if (VERIFY_TOOL_BINARIES.has(cmd)) {
    return {
      isVerify: true,
      isPostEditTest: POST_EDIT_TEST_BINARIES.has(cmd),
      isSelftest: COMPREHENSIVE_SELFTEST_BINARIES.has(cmd)
    }
  }
  const argTexts = args.map((a) => a.text.toLowerCase())
  if (cmd === "coax") {
    const sub = argTexts[0] ?? ""
    if (sub === "test" || sub === "mutate") {
      return { isVerify: true, isPostEditTest: true, isSelftest: sub === "test" }
    }
  }
  if (cmd === "cargo") {
    const sub = argTexts[0] ?? ""
    if (sub === "test" || sub === "check") {
      return { isVerify: true, isPostEditTest: true, isSelftest: sub === "test" }
    }
  }
  if ((cmd === "go" || cmd === "swift" || cmd === "bun") && argTexts[0] === "test") {
    return { isVerify: true, isPostEditTest: true, isSelftest: true }
  }
  if (cmd === "node" && argTexts.includes("--test")) {
    return { isVerify: true, isPostEditTest: true, isSelftest: true }
  }
  if (cmd === "make" && (argTexts[0] === "test" || argTexts[0] === "check")) {
    return { isVerify: true, isPostEditTest: true, isSelftest: true }
  }
  if (cmd === "nginx" && (argTexts[0] === "-t" || argTexts[0] === "-T")) {
    return { isVerify: true, isPostEditTest: false, isSelftest: false }
  }
  if (cmd === "npm") {
    const sub = argTexts[0] === "run" ? (argTexts[1] ?? "") : (argTexts[0] ?? "")
    if (sub === "test" || sub === "check" || sub === "typecheck" || sub === "verify") {
      return { isVerify: true, isPostEditTest: true, isSelftest: sub === "test" }
    }
  }
  if (cmd === "pnpm") {
    let idx = 0
    while (idx < argTexts.length && argTexts[idx]!.startsWith("-")) {
      idx += argTexts[idx] === "--dir" || argTexts[idx] === "-C" ? 2 : 1
    }
    const sub = argTexts[idx] === "run" || argTexts[idx] === "exec" ? (argTexts[idx + 1] ?? "") : (argTexts[idx] ?? "")
    if (
      sub === "test" ||
      sub === "check" ||
      sub === "typecheck" ||
      sub === "verify" ||
      sub === "lint" ||
      sub === "vitest" ||
      sub === "tsc" ||
      sub === "tsgo"
    ) {
      return {
        isVerify: true,
        isPostEditTest: sub !== "lint",
        isSelftest: sub === "test" || sub === "vitest"
      }
    }
  }
  if (cmd === "python" || cmd === "python3") {
    if (argTexts[0] === "-m" && (argTexts[1] === "pytest" || argTexts[1] === "unittest")) {
      return { isVerify: true, isPostEditTest: true, isSelftest: true }
    }
    if (argTexts.some(isSelftestScriptPath)) {
      return { isVerify: true, isPostEditTest: false, isSelftest: true }
    }
  }
  if (cmd === "bash" || cmd === "sh") {
    if (argTexts[0] === "-c" && args[1]?.text) {
      return {
        isVerify: isVerificationShellCommand(args[1].text),
        isPostEditTest: isPostEditTestOrTypecheckCommand(args[1].text),
        isSelftest: isComprehensiveSelftestCommand(args[1].text)
      }
    }
    if (argTexts.some(isSelftestScriptPath)) {
      return { isVerify: true, isPostEditTest: false, isSelftest: true }
    }
  }
  if (argTexts.some((t) => t.startsWith("/tmp/selftest") || t.startsWith("/tmp/verify"))) {
    return { isVerify: true, isPostEditTest: false, isSelftest: true }
  }
  return { isVerify: false, isPostEditTest: false, isSelftest: false }
}

export function isVerificationShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  return splitShellClauses(trimmed).some((cl) => classifyClauseVerification(cl).isVerify)
}

export function isPostEditTestOrTypecheckCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0 || detectMaskedVerificationCommand(trimmed)) return false
  return splitShellClauses(trimmed).some((cl) => classifyClauseVerification(cl).isPostEditTest)
}

export function isComprehensiveSelftestCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  return splitShellClauses(trimmed).some((cl) => classifyClauseVerification(cl).isSelftest)
}

export function isBlindGrepBashCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0 || !isReadOnlyBashCommand(trimmed)) return false
  const clauses = splitShellClauses(trimmed)
  if (clauses.some((cl) => {
    const { cmd } = unwrapClauseCommand(cl)
    return cmd === "python" || cmd === "python3"
  })) {
    return false
  }
  for (const cl of clauses) {
    const { cmd } = unwrapClauseCommand(cl)
    if (cmd === "cd" || cmd === "set") continue
    return cmd === "grep" || cmd === "egrep" || cmd === "fgrep" || cmd === "rg"
  }
  return false
}

const NOISY_BUILD_OR_TEST_BINARIES = new Set([
  "apt-get", "apt", "pip", "pip3", "npm", "pnpm", "yarn", "make", "cmake", "ninja",
  "gcc", "g++", "clang", "rustc", "javac", "mvn", "gradle", "pdflatex", "xelatex",
  "lualatex", "latexmk", "pytest", "vitest", "jest", "tsc", "tsgo"
])

export function isNoisyBuildOrErrorLogCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  for (const cl of splitShellClauses(trimmed)) {
    const { cmd, args } = unwrapClauseCommand(cl)
    if (NOISY_BUILD_OR_TEST_BINARIES.has(cmd)) return true
    const sub = args[0]?.text.toLowerCase() ?? ""
    if (cmd === "uv" && sub === "pip") return true
    if (cmd === "bun" && (sub === "install" || sub === "test")) return true
    if (cmd === "cargo" && (sub === "build" || sub === "test" || sub === "check")) return true
    if (cmd === "go" && (sub === "build" || sub === "test")) return true
  }
  return false
}

export function extractBashWrittenTargetsForFlagSec(command: string): ReadonlyArray<string> {
  const targets: Array<string> = []
  const seen = new Set<string>()
  const pushTarget = (raw: string): void => {
    const clean = raw.trim()
    if (clean.length === 0 || clean.startsWith("&") || isSafeRedirectTarget(clean)) return
    if (!seen.has(clean)) {
      seen.add(clean)
      targets.push(clean)
    }
  }
  for (const cl of splitShellClauses(command)) {
    for (const r of cl.redirects) pushTarget(r.target)
    const { cmd, args } = unwrapClauseCommand(cl)
    if (cmd === "tee") {
      for (const a of args) {
        if (a.quoted || !a.text.startsWith("-")) pushTarget(a.text)
      }
    }
  }
  return targets
}

const READ_ONLY_PROBE_BINARIES = new Set([
  "ls", "cat", "head", "tail", "awk", "wc", "rg", "grep", "egrep", "fgrep", "find",
  "stat", "file", "pwd", "echo", "printf", "which", "type", "jq", "tr", "cut", "sort",
  "uniq", "xxd", "hexdump", "od", "strings", "shasum", "sha256sum", "md5", "df", "du",
  "ps", "uname", "env", "printenv"
])

const GIT_RO_PROBE_SUBCOMMANDS = new Set([
  "status", "log", "diff", "show", "branch", "rev-parse", "ls-files", "grep", "remote"
])

export function normalizeReadOnlyBashForProbe(command: string): string | undefined {
  const trimmed = collapseWhitespace(command)
  if (trimmed.length === 0 || !isReadOnlyBashCommand(trimmed)) return undefined
  const clauses = splitShellClauses(trimmed)
  let firstActiveIdx = 0
  while (firstActiveIdx < clauses.length) {
    const { cmd } = unwrapClauseCommand(clauses[firstActiveIdx]!)
    if (cmd === "cd" || cmd === "set") {
      firstActiveIdx += 1
      continue
    }
    break
  }
  if (firstActiveIdx >= clauses.length) return undefined
  const active = clauses.slice(firstActiveIdx)
  const lead = unwrapClauseCommand(active[0]!)
  const isReadOnlyLead =
    READ_ONLY_PROBE_BINARIES.has(lead.cmd) ||
    (lead.cmd === "sed" && lead.args[0]?.text === "-n") ||
    (lead.cmd === "git" &&
      (() => {
        let idx = 0
        while (idx < lead.args.length && !lead.args[idx]!.quoted && lead.args[idx]!.text.startsWith("-")) {
          idx += lead.args[idx]!.text === "-C" ? 2 : 1
        }
        return GIT_RO_PROBE_SUBCOMMANDS.has(lead.args[idx]?.text.toLowerCase() ?? "")
      })())
  if (!isReadOnlyLead) return undefined
  return active
    .map((cl, i) => {
      const prefix = i === 0 ? "" : ` ${cl.opBefore === "\n" ? ";" : cl.opBefore} `
      const body = cl.tokens.map((t) => (t.quoted ? `"${t.text}"` : t.text)).join(" ")
      return `${prefix}${body}`
    })
    .join("")
    .trim()
}

export function isExploratoryZeroMatchBashCommand(command: string): boolean {
  const clauses = splitShellClauses(command)
  if (clauses.length === 0) return false
  const { cmd, args } = unwrapClauseCommand(clauses[0]!)
  return (
    cmd === "which" ||
    cmd === "type" ||
    cmd === "pgrep" ||
    cmd === "grep" ||
    cmd === "egrep" ||
    cmd === "fgrep" ||
    cmd === "rg" ||
    (cmd === "command" && args[0]?.text === "-v")
  )
}
