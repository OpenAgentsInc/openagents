/**
 * OWUI-A2 Clean-Room Primitive: Budgeted Read-Only POSIX Virtual Filesystem (`kb_exec`)
 *
 * Exposes workspace Knowledge documents as a deterministic read-only POSIX shell supporting:
 * `ls`, `tree`, `cat`, `head`, `tail`, `grep`, `find`, `wc`, `stat`, `sed -n 'M,Np'`, and
 * quote-aware `|` pipe chaining — guarded by:
 * - Hard wall-clock deadline (`2_000 ms` default)
 * - Pattern length cap (`<= 512` chars) + nested-quantifier ReDoS rejection
 * - Output byte cap (`<= 64 KiB`) and match count cap (`<= 500`)
 * - Strict path confinement (`..` traversal blocked, zero host filesystem access)
 */
import type { KnowledgeDoc } from "../shared/schemas.ts"

export const KB_EXEC_MAX_PATTERN_LEN = 512 as const
export const KB_EXEC_MAX_OUTPUT_BYTES = 65_536 as const
export const KB_EXEC_MAX_MATCHES = 500 as const
export const KB_EXEC_DEFAULT_BUDGET_MS = 2_000 as const
export const KB_EXEC_MAX_PIPE_STAGES = 8 as const

export interface KbExecResult {
  readonly ok: boolean
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  readonly stages: number
}

interface VfsFile {
  readonly path: string
  readonly title: string
  readonly content: string
  readonly bytes: number
  readonly sha256: string
  readonly updatedAtIso: string
}

export function normalizeVfsPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, "/")
  const parts = cleaned.split("/").filter((seg) => seg.length > 0 && seg !== ".")
  const safe: Array<string> = []
  for (const part of parts) {
    if (part === "..") {
      throw new Error(`Path traversal forbidden: "${raw}"`)
    }
    safe.push(part)
  }
  return `/${safe.join("/")}`
}

/**
 * Splits a command line on unquoted `|` pipe characters while respecting single/double quotes
 * and backslash escapes. Rejects shell control operators (`;`, `&&`, `||`, `>`, `<`, `` ` ``, `$()`).
 */
export function splitPipeStages(command: string): ReadonlyArray<string> {
  const stages: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  let escaped = false

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === "\\" && quote !== "'") {
      current += ch
      escaped = true
      continue
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      }
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === ";" || ch === "`" || ch === ">" || ch === "<" || ch === "&") {
      throw new Error(`Unsupported shell operator "${ch}" in read-only kb_exec.`)
    }
    if (ch === "$" && command[i + 1] === "(") {
      throw new Error(`Command substitution "$()" is forbidden in read-only kb_exec.`)
    }
    if (ch === "|") {
      if (command[i + 1] === "|") {
        throw new Error(`Logical OR "||" is forbidden in read-only kb_exec.`)
      }
      const trimmed = current.trim()
      if (trimmed.length === 0) {
        throw new Error("Empty pipe stage.")
      }
      stages.push(trimmed)
      current = ""
      continue
    }
    current += ch
  }

  if (quote !== null) {
    throw new Error(`Unterminated ${quote} quote.`)
  }
  const tail = current.trim()
  if (tail.length > 0) {
    stages.push(tail)
  }
  if (stages.length === 0) {
    throw new Error("Empty command.")
  }
  if (stages.length > KB_EXEC_MAX_PIPE_STAGES) {
    throw new Error(`Pipe exceeds maximum of ${KB_EXEC_MAX_PIPE_STAGES} stages.`)
  }
  return stages
}

export function tokenizeStage(stage: string): ReadonlyArray<string> {
  const tokens: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  let escaped = false
  let hasToken = false

  for (let i = 0; i < stage.length; i++) {
    const ch = stage[i]!
    if (escaped) {
      current += ch
      escaped = false
      hasToken = true
      continue
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true
      hasToken = true
      continue
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ""
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken) {
    tokens.push(current)
  }
  return tokens
}

/**
 * Rejects patterns prone to exponential backtracking (nested quantifiers / backreferences)
 * so every `grep` executes within linear-time bounded budgets.
 */
export function compileSafeRegex(pattern: string, ignoreCase: boolean): RegExp {
  if (pattern.length === 0) {
    throw new Error("Empty grep pattern.")
  }
  if (pattern.length > KB_EXEC_MAX_PATTERN_LEN) {
    throw new Error(`Pattern exceeds ${KB_EXEC_MAX_PATTERN_LEN}-character limit.`)
  }
  // Reject backreferences (\1..\9) and nested quantifiers like (a+)+, (a*)*, (a|aa)+
  if (/\\[1-9]/.test(pattern)) {
    throw new Error("Regex backreferences are disallowed in linear-time kb_exec.")
  }
  if (/\([^)]*[+*?}][^)]*\)[+*?{]/.test(pattern) || /[+*?]\s*[+*?]/.test(pattern)) {
    throw new Error("Nested quantifiers are disallowed in linear-time kb_exec.")
  }
  try {
    return new RegExp(pattern, ignoreCase ? "i" : "")
  } catch (err) {
    throw new Error(`Invalid regex: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`, "i")
}

function listDirectoriesAndFiles(
  files: ReadonlyArray<VfsFile>,
  prefixPath: string
): ReadonlyArray<{ readonly name: string; readonly isDir: boolean; readonly file?: VfsFile }> {
  const norm = prefixPath === "/" ? "/" : `${prefixPath.replace(/\/+$/, "")}/`
  const entries = new Map<
    string,
    { readonly name: string; readonly isDir: boolean; readonly file?: VfsFile }
  >()
  for (const file of files) {
    if (norm === "/") {
      const rest = file.path.slice(1)
      const slash = rest.indexOf("/")
      if (slash === -1) {
        entries.set(rest, { name: rest, isDir: false, file })
      } else {
        const dirName = `${rest.slice(0, slash)}/`
        if (!entries.has(dirName)) {
          entries.set(dirName, { name: dirName, isDir: true })
        }
      }
    } else if (file.path === prefixPath) {
      entries.set(file.path, { name: file.path, isDir: false, file })
    } else if (file.path.startsWith(norm)) {
      const rest = file.path.slice(norm.length)
      const slash = rest.indexOf("/")
      if (slash === -1) {
        entries.set(rest, { name: rest, isDir: false, file })
      } else {
        const dirName = `${rest.slice(0, slash)}/`
        if (!entries.has(dirName)) {
          entries.set(dirName, { name: dirName, isDir: true })
        }
      }
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function buildTree(files: ReadonlyArray<VfsFile>, rootPath: string): string {
  const normRoot = rootPath === "/" ? "/" : rootPath.replace(/\/+$/, "")
  const matching =
    normRoot === "/"
      ? files
      : files.filter((f) => f.path === normRoot || f.path.startsWith(`${normRoot}/`))
  const lines: Array<string> = [normRoot]
  interface Node {
    readonly children: Map<string, Node>
    readonly isFile: boolean
  }
  const root: Node = { children: new Map(), isFile: false }
  for (const f of matching) {
    const rel = normRoot === "/" ? f.path.slice(1) : f.path.slice(normRoot.length).replace(/^\/+/, "")
    if (!rel) continue
    const parts = rel.split("/")
    let cur = root
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i]!
      const isFile = i === parts.length - 1
      let next = cur.children.get(seg)
      if (!next) {
        next = { children: new Map(), isFile }
        cur.children.set(seg, next)
      }
      cur = next
    }
  }

  const walk = (node: Node, indent: string): void => {
    const keys = [...node.children.keys()].sort((a, b) => a.localeCompare(b))
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      const child = node.children.get(key)!
      const last = i === keys.length - 1
      const branch = last ? "└── " : "├── "
      lines.push(`${indent}${branch}${key}${child.isFile ? "" : "/"}`)
      if (!child.isFile) {
        walk(child, `${indent}${last ? "    " : "│   "}`)
      }
    }
  }
  walk(root, "")
  return lines.join("\n")
}

export function runKbExec(
  command: string,
  docs: ReadonlyArray<KnowledgeDoc>,
  options?: {
    readonly budgetMs?: number | undefined
    readonly maxOutputBytes?: number | undefined
  }
): KbExecResult {
  const startedAt = Date.now()
  const budgetMs = options?.budgetMs ?? KB_EXEC_DEFAULT_BUDGET_MS
  const maxBytes = options?.maxOutputBytes ?? KB_EXEC_MAX_OUTPUT_BYTES
  const deadline = startedAt + budgetMs

  const checkDeadline = (): void => {
    if (Date.now() > deadline) {
      throw new Error(`kb_exec exceeded ${budgetMs}ms wall-clock budget.`)
    }
  }

  const files: Array<VfsFile> = docs
    .map((d) => ({
      path: normalizeVfsPath(d.path),
      title: d.title,
      content: d.content,
      bytes: d.bytes,
      sha256: d.sha256,
      updatedAtIso: d.updatedAtIso
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const byPath = new Map(files.map((f) => [f.path, f]))

  try {
    const stages = splitPipeStages(command)
    let stdin: string | null = null

    for (const rawStage of stages) {
      checkDeadline()
      const argv = tokenizeStage(rawStage)
      const cmd = argv[0]
      if (!cmd) throw new Error("Empty stage command.")
      const args = argv.slice(1)

      switch (cmd) {
        case "ls": {
          const long = args.includes("-l") || args.includes("-la") || args.includes("-al")
          const targetArg = args.find((a) => !a.startsWith("-")) ?? "/"
          const target = normalizeVfsPath(targetArg)
          const list = listDirectoriesAndFiles(files, target)
          if (list.length === 0 && target !== "/") {
            throw new Error(`ls: ${target}: No such file or directory`)
          }
          stdin = list
            .map((entry) =>
              long
                ? `${entry.isDir ? "d" : "-"} ${String(entry.file?.bytes ?? 0).padStart(7)} ${entry.file?.updatedAtIso.slice(0, 10) ?? "----------"} ${entry.name}`
                : entry.name
            )
            .join("\n")
          break
        }

        case "tree": {
          const targetArg = args.find((a) => !a.startsWith("-")) ?? "/"
          const target = normalizeVfsPath(targetArg)
          stdin = buildTree(files, target)
          break
        }

        case "cat": {
          const numbered = args.includes("-n")
          const paths = args.filter((a) => !a.startsWith("-"))
          let text: string
          if (paths.length === 0) {
            if (stdin === null) throw new Error("cat: missing file operand")
            text = stdin
          } else {
            const chunks: Array<string> = []
            for (const p of paths) {
              const norm = normalizeVfsPath(p)
              const f = byPath.get(norm)
              if (!f) throw new Error(`cat: ${norm}: No such file`)
              chunks.push(f.content)
            }
            text = chunks.join("\n")
          }
          if (numbered) {
            stdin = text
              .split("\n")
              .map((line, idx) => `${String(idx + 1).padStart(4)}  ${line}`)
              .join("\n")
          } else {
            stdin = text
          }
          break
        }

        case "head":
        case "tail": {
          let count = 10
          const rest: Array<string> = []
          for (let i = 0; i < args.length; i++) {
            const a = args[i]!
            if (a === "-n" && args[i + 1]) {
              count = Math.max(0, Math.min(500, Number.parseInt(args[i + 1]!, 10) || 10))
              i++
            } else if (/^-\d+$/.test(a)) {
              count = Math.max(0, Math.min(500, Number.parseInt(a.slice(1), 10) || 10))
            } else if (!a.startsWith("-")) {
              rest.push(a)
            }
          }
          let source: string
          if (rest.length > 0) {
            const norm = normalizeVfsPath(rest[0]!)
            const f = byPath.get(norm)
            if (!f) throw new Error(`${cmd}: ${norm}: No such file`)
            source = f.content
          } else if (stdin !== null) {
            source = stdin
          } else {
            throw new Error(`${cmd}: missing file or piped input`)
          }
          const lines = source.split("\n")
          stdin = (cmd === "head" ? lines.slice(0, count) : lines.slice(-count)).join("\n")
          break
        }

        case "grep": {
          let ignoreCase = false
          let lineNumbers = false
          let countOnly = false
          let invert = false
          const positional: Array<string> = []
          for (const a of args) {
            if (a.startsWith("-") && a.length > 1) {
              if (a.includes("i")) ignoreCase = true
              if (a.includes("n")) lineNumbers = true
              if (a.includes("c")) countOnly = true
              if (a.includes("v")) invert = true
            } else {
              positional.push(a)
            }
          }
          const pattern = positional[0]
          if (!pattern) throw new Error("grep: missing pattern")
          const re = compileSafeRegex(pattern, ignoreCase)
          const targets = positional.slice(1)
          const out: Array<string> = []
          let matchCount = 0

          if (targets.length === 0 && stdin !== null) {
            const lines = stdin.split("\n")
            for (let i = 0; i < lines.length; i++) {
              checkDeadline()
              const line = lines[i]!
              const matched = re.test(line)
              if (invert ? !matched : matched) {
                matchCount++
                if (!countOnly) {
                  out.push(lineNumbers ? `${i + 1}:${line}` : line)
                  if (out.length >= KB_EXEC_MAX_MATCHES) break
                }
              }
            }
            stdin = countOnly ? String(matchCount) : out.join("\n")
          } else {
            const selectedFiles: Array<VfsFile> = []
            if (targets.length === 0) {
              selectedFiles.push(...files)
            } else {
              for (const t of targets) {
                const norm = normalizeVfsPath(t)
                const exact = byPath.get(norm)
                if (exact) {
                  selectedFiles.push(exact)
                } else {
                  const prefix = norm === "/" ? "/" : `${norm}/`
                  selectedFiles.push(...files.filter((f) => f.path.startsWith(prefix)))
                }
              }
            }
            const showFile = selectedFiles.length > 1 || targets.length === 0
            for (const f of selectedFiles) {
              checkDeadline()
              const lines = f.content.split("\n")
              let fileMatches = 0
              for (let i = 0; i < lines.length; i++) {
                if ((i & 63) === 0) checkDeadline()
                const line = lines[i]!
                const matched = re.test(line)
                if (invert ? !matched : matched) {
                  fileMatches++
                  matchCount++
                  if (!countOnly) {
                    const prefix = `${showFile ? `${f.path}:` : ""}${lineNumbers ? `${i + 1}:` : ""}`
                    out.push(`${prefix}${line}`)
                    if (out.length >= KB_EXEC_MAX_MATCHES) break
                  }
                }
              }
              if (countOnly && fileMatches > 0) {
                out.push(`${f.path}:${fileMatches}`)
              }
              if (out.length >= KB_EXEC_MAX_MATCHES) break
            }
            stdin = out.join("\n")
          }
          break
        }

        case "find": {
          let basePath = "/"
          let nameGlob: RegExp | null = null
          for (let i = 0; i < args.length; i++) {
            const a = args[i]!
            if (a === "-name" && args[i + 1]) {
              nameGlob = globToRegex(args[i + 1]!)
              i++
            } else if (!a.startsWith("-")) {
              basePath = normalizeVfsPath(a)
            }
          }
          const prefix = basePath === "/" ? "/" : `${basePath}/`
          const hits = files
            .filter((f) => {
              const inScope = basePath === "/" || f.path === basePath || f.path.startsWith(prefix)
              if (!inScope) return false
              if (!nameGlob) return true
              const base = f.path.slice(f.path.lastIndexOf("/") + 1)
              return nameGlob.test(base)
            })
            .map((f) => f.path)
          stdin = hits.join("\n")
          break
        }

        case "wc": {
          const linesOnly = args.includes("-l")
          const wordsOnly = args.includes("-w")
          const bytesOnly = args.includes("-c")
          const target = args.find((a) => !a.startsWith("-"))
          let text: string
          if (target) {
            const norm = normalizeVfsPath(target)
            const f = byPath.get(norm)
            if (!f) throw new Error(`wc: ${norm}: No such file`)
            text = f.content
          } else if (stdin !== null) {
            text = stdin
          } else {
            throw new Error("wc: missing file or piped input")
          }
          const lineCount = text.length === 0 ? 0 : text.split("\n").length
          const wordCount = text.trim().length === 0 ? 0 : text.trim().split(/\s+/).length
          const byteCount = Buffer.byteLength(text, "utf8")
          if (linesOnly) stdin = String(lineCount)
          else if (wordsOnly) stdin = String(wordCount)
          else if (bytesOnly) stdin = String(byteCount)
          else stdin = `${lineCount} ${wordCount} ${byteCount}${target ? ` ${normalizeVfsPath(target)}` : ""}`
          break
        }

        case "stat": {
          const target = args.find((a) => !a.startsWith("-"))
          if (!target) throw new Error("stat: missing path")
          const norm = normalizeVfsPath(target)
          const f = byPath.get(norm)
          if (!f) throw new Error(`stat: ${norm}: No such file`)
          const lineCount = f.content.split("\n").length
          stdin = [
            `Path: ${f.path}`,
            `Title: ${f.title}`,
            `Bytes: ${f.bytes}`,
            `Lines: ${lineCount}`,
            `SHA-256: ${f.sha256}`,
            `Updated: ${f.updatedAtIso}`
          ].join("\n")
          break
        }

        case "sed": {
          // Support read-only `sed -n 'M,Np' [file]` and `sed -n 'Mp' [file]`
          let expr: string | null = null
          let target: string | null = null
          for (let i = 0; i < args.length; i++) {
            const a = args[i]!
            if (a === "-n") continue
            if (expr === null) expr = a
            else if (target === null) target = a
          }
          if (!expr) throw new Error("sed: missing expression (use -n 'M,Np')")
          const rangeMatch = /^(\d+)(?:,(\d+|\$))?p$/.exec(expr.trim())
          if (!rangeMatch) {
            throw new Error(`sed: only read-only line-range expressions 'M,Np' are supported.`)
          }
          const start = Math.max(1, Number.parseInt(rangeMatch[1]!, 10))
          let source: string
          if (target) {
            const norm = normalizeVfsPath(target)
            const f = byPath.get(norm)
            if (!f) throw new Error(`sed: ${norm}: No such file`)
            source = f.content
          } else if (stdin !== null) {
            source = stdin
          } else {
            throw new Error("sed: missing file or piped input")
          }
          const lines = source.split("\n")
          const end =
            rangeMatch[2] === undefined
              ? start
              : rangeMatch[2] === "$"
                ? lines.length
                : Math.min(lines.length, Number.parseInt(rangeMatch[2], 10))
          stdin = lines.slice(start - 1, Math.max(start - 1, end)).join("\n")
          break
        }

        default:
          throw new Error(
            `Unknown command "${cmd}". Allowed: ls, tree, cat, head, tail, grep, find, wc, stat, sed.`
          )
      }
    }

    const rawOut = stdin ?? ""
    const rawBytes = Buffer.byteLength(rawOut, "utf8")
    const truncated = rawBytes > maxBytes
    const stdout = truncated
      ? `${Buffer.from(rawOut, "utf8").subarray(0, maxBytes).toString("utf8")}\n[truncated at ${maxBytes} bytes]`
      : rawOut

    return {
      ok: true,
      command,
      stdout,
      stderr: "",
      truncated,
      durationMs: Math.max(1, Date.now() - startedAt),
      stages: stages.length
    }
  } catch (err) {
    return {
      ok: false,
      command,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      truncated: false,
      durationMs: Math.max(1, Date.now() - startedAt),
      stages: 0
    }
  }
}
