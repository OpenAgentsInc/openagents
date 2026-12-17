import { isPotentiallyMutatingShellCommand } from "../../harness/workingSetRecall.ts"

const SAFE_READ_ONLY_SHELL_BINS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "which",
  "uname",
  "whoami",
  "date",
  "echo",
  "printf",
  "stat",
  "file",
  "rg",
  "grep",
  "tree",
  "dirname",
  "basename",
  "realpath"
])

const SAFE_READ_ONLY_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "describe",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "shortlog",
  "grep"
])

function tokenizeSimpleShellWords(
  command: string
): { readonly ok: boolean; readonly tokens: ReadonlyArray<string> } {
  const tokens: Array<string> = []
  let i = 0
  while (i < command.length) {
    while (i < command.length && (command[i] === " " || command[i] === "\t")) {
      i += 1
    }
    if (i >= command.length) break
    let current = ""
    let hasContent = false
    while (i < command.length && command[i] !== " " && command[i] !== "\t") {
      const ch = command[i]!
      hasContent = true
      if (ch === "\\") {
        if (i + 1 >= command.length) {
          return { ok: false, tokens: [] }
        }
        current += command[i + 1]!
        i += 2
        continue
      }
      if (ch === "'") {
        const close = command.indexOf("'", i + 1)
        if (close === -1) {
          return { ok: false, tokens: [] }
        }
        current += command.slice(i + 1, close)
        i = close + 1
        continue
      }
      if (ch === "$" && command[i + 1] === "'") {
        i += 2
        let closedAnsi = false
        while (i < command.length) {
          if (command[i] === "\\") {
            if (i + 1 >= command.length) return { ok: false, tokens: [] }
            current += command[i + 1]!
            i += 2
            continue
          }
          if (command[i] === "'") {
            i += 1
            closedAnsi = true
            break
          }
          current += command[i]!
          i += 1
        }
        if (!closedAnsi) return { ok: false, tokens: [] }
        continue
      }
      if (ch === '"') {
        i += 1
        let closedDq = false
        while (i < command.length) {
          const dch = command[i]!
          if (dch === "\\") {
            if (i + 1 >= command.length) return { ok: false, tokens: [] }
            current += command[i + 1]!
            i += 2
            continue
          }
          if (dch === '"') {
            i += 1
            closedDq = true
            break
          }
          current += dch
          i += 1
        }
        if (!closedDq) return { ok: false, tokens: [] }
        continue
      }
      current += ch
      i += 1
    }
    if (hasContent) {
      tokens.push(current)
    }
  }
  return { ok: true, tokens }
}

/**
 * Conservative, fail-closed classifier identifying strictly read-only shell commands
 * (no shell chaining, piping, substitution, process substitution, or redirection) safe
 * for parallel execution and read-only classification.
 */
export function isReadOnlyShellCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (/[\n\r;|&`><()]|\$\(|(?:^|[\s=:])=\(/.test(trimmed)) return false

  const lexed = tokenizeSimpleShellWords(trimmed)
  if (!lexed.ok || lexed.tokens.length === 0) return false

  const tokens = lexed.tokens
  const normalizedJoined = tokens.join(" ")
  if (
    isPotentiallyMutatingShellCommand(trimmed) ||
    isPotentiallyMutatingShellCommand(normalizedJoined)
  ) {
    return false
  }

  const bin = tokens[0]
  if (!bin) return false

  // `env` / `printenv` is ONLY read-only & concurrency-safe with zero flags/args (bare `env` / `printenv`).
  if (
    bin === "env" ||
    bin === "/usr/bin/env" ||
    bin === "/bin/env" ||
    bin === "printenv" ||
    bin === "/usr/bin/printenv"
  ) {
    return tokens.length === 1
  }

  if (SAFE_READ_ONLY_SHELL_BINS.has(bin)) {
    if (bin === "rg" || bin === "grep") {
      return !tokens.slice(1).some((t) => t === "--pre" || t.startsWith("--pre="))
    }
    return true
  }

  if (bin === "find") {
    if (/\s-(?:exec|execdir|ok|okdir|delete|fls|fprint|fprint0|fprintf)\b/.test(trimmed)) {
      return false
    }
    return !tokens
      .slice(1)
      .some((t) => /^-(?:exec|execdir|ok|okdir|delete|fls|fprint|fprint0|fprintf)$/.test(t))
  }

  if (bin === "git") {
    // Skip leading `-C <dir>` or `--no-pager` flags before the subcommand
    let idx = 1
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (tok === "-C" || tok === "--git-dir" || tok === "--work-tree") {
        idx += 2
        continue
      }
      if (tok.startsWith("-")) {
        idx += 1
        continue
      }
      break
    }
    const sub = tokens[idx]
    if (!sub) return false
    if (SAFE_READ_ONLY_GIT_SUBCOMMANDS.has(sub)) return true
    if (sub === "branch") {
      const rest = tokens.slice(idx + 1)
      return !rest.some((t) => /^-(?:[dDmMcC]|-delete|-move|-copy|-force|-edit-description)$/.test(t))
    }
    if (sub === "remote") {
      const rest = tokens.slice(idx + 1)
      return rest.length === 0 || (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose"))
    }
    return false
  }

  return false
}
