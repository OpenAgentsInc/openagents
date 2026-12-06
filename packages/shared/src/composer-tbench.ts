// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 module for Terminal-Bench /tbench slash command parsing).
export type TBenchSlashSubcommand =
  | "run"
  | "load"
  | "random"
  | "list"
  | "verify"
  | "status"
  | "reset"
  | "stop"
  | "help"

export type TBenchSuiteFilter = "auto" | "tb4" | "tb2"

export interface ParsedTBenchSlashCommand {
  readonly rawCommand: string
  readonly subcommand: TBenchSlashSubcommand
  readonly taskQuery: string
  readonly filter: string
  readonly suite: TBenchSuiteFilter
  readonly loadOnly: boolean
  readonly noVerify: boolean
  readonly rebuild: boolean
  readonly pullImage: boolean
  readonly extraPrompt: string
}

const TBENCH_COMMAND_RE = /^\/(?:tbench|tb|terminal-bench)(?:\s+([\s\S]*))?$/i

const tokenizeFirstLineArgs = (raw: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    const token = m[1] ?? m[2] ?? m[3] ?? ""
    if (token.length > 0) out.push(token)
  }
  return out
}

const normalizeSuiteToken = (raw: string): TBenchSuiteFilter | null => {
  const lower = raw.trim().toLowerCase()
  if (lower === "tb4" || lower === "tb4.1" || lower === "4.1" || lower === "tasks" || lower === "v4") {
    return "tb4"
  }
  if (lower === "tb2" || lower === "tb2.0" || lower === "tb2.1" || lower === "2.0" || lower === "legacy" || lower === "v2") {
    return "tb2"
  }
  if (lower === "auto" || lower === "all") {
    return "auto"
  }
  return null
}

/**
 * Parses `/tbench`, `/tb`, or `/terminal-bench` slash commands from the Desktop composer.
 *
 * Examples:
 * - `/tbench` or `/tbench list [filter]` -> list available Terminal-Bench tasks
 * - `/tbench fix-git` or `/tbench run html-js-filter` -> load container + run Agent Q + verify
 * - `/tbench random [tb2|tb4|easy|medium|hard|<filter>]` -> pick random matching task & run
 * - `/tbench load db-wal-recovery` or `/tbench fix-git --load-only` -> load container without auto-prompting
 * - `/tbench verify` -> run official Terminal-Bench verifier against the live container snapshot
 * - `/tbench status` -> inspect active container, image, uptime, and last reward
 * - `/tbench reset` -> reset active task container back to clean initial `/app`
 * - `/tbench stop` -> stop and remove active task container
 */
export const parseTBenchSlashCommand = (prompt: string): ParsedTBenchSlashCommand | null => {
  const trimmed = prompt.trim()
  const match = TBENCH_COMMAND_RE.exec(trimmed)
  if (!match) return null

  const rawBody = (match[1] ?? "").trim()
  if (rawBody.length === 0) {
    return {
      rawCommand: trimmed,
      subcommand: "list",
      taskQuery: "",
      filter: "",
      suite: "auto",
      loadOnly: false,
      noVerify: false,
      rebuild: false,
      pullImage: false,
      extraPrompt: ""
    }
  }

  const newlineIdx = rawBody.indexOf("\n")
  const firstLine = (newlineIdx >= 0 ? rawBody.slice(0, newlineIdx) : rawBody).trim()
  const trailingLines = newlineIdx >= 0 ? rawBody.slice(newlineIdx + 1).trim() : ""
  const rawTokens = tokenizeFirstLineArgs(firstLine)

  let suite: TBenchSuiteFilter = "auto"
  let loadOnly = false
  let noVerify = false
  let rebuild = false
  let pullImage = false
  const positional: Array<string> = []

  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]!
    const lower = tok.toLowerCase()
    if (lower === "--load-only" || lower === "--no-run" || lower === "--container-only") {
      loadOnly = true
      continue
    }
    if (lower === "--no-verify" || lower === "--skip-verify") {
      noVerify = true
      continue
    }
    if (lower === "--rebuild" || lower === "--build") {
      rebuild = true
      continue
    }
    if (lower === "--pull") {
      pullImage = true
      continue
    }
    if (lower === "--tb4" || lower === "--tb41") {
      suite = "tb4"
      continue
    }
    if (lower === "--tb2" || lower === "--legacy") {
      suite = "tb2"
      continue
    }
    if (lower.startsWith("--suite=")) {
      const parsedSuite = normalizeSuiteToken(lower.slice("--suite=".length))
      if (parsedSuite) suite = parsedSuite
      continue
    }
    if (lower === "--suite" && i + 1 < rawTokens.length) {
      const parsedSuite = normalizeSuiteToken(rawTokens[i + 1]!)
      if (parsedSuite) {
        suite = parsedSuite
        i += 1
        continue
      }
    }
    positional.push(tok)
  }

  const head = (positional[0] ?? "").toLowerCase()
  if (head === "help" || head === "--help" || head === "-h" || head === "?") {
    return {
      rawCommand: trimmed,
      subcommand: "help",
      taskQuery: "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "list" || head === "ls" || head === "tasks") {
    const restFilter = positional.slice(1).join(" ").trim()
    const suiteFromFirst = positional[1] ? normalizeSuiteToken(positional[1]) : null
    return {
      rawCommand: trimmed,
      subcommand: "list",
      taskQuery: "",
      filter: suiteFromFirst ? positional.slice(2).join(" ").trim() : restFilter,
      suite: suiteFromFirst ?? suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "status" || head === "info") {
    return {
      rawCommand: trimmed,
      subcommand: "status",
      taskQuery: "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "stop" || head === "down" || head === "clean" || head === "close") {
    return {
      rawCommand: trimmed,
      subcommand: "stop",
      taskQuery: "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "verify" || head === "grade" || head === "test" || head === "check") {
    return {
      rawCommand: trimmed,
      subcommand: "verify",
      taskQuery: positional[1] ?? "",
      filter: "",
      suite,
      loadOnly,
      noVerify: false,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "reset" || head === "restart") {
    return {
      rawCommand: trimmed,
      subcommand: "reset",
      taskQuery: positional[1] ?? "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "random" || head === "rand" || head === "practice") {
    const maybeSuite = positional[1] ? normalizeSuiteToken(positional[1]) : null
    const filterTokens = maybeSuite ? positional.slice(2) : positional.slice(1)
    return {
      rawCommand: trimmed,
      subcommand: "random",
      taskQuery: "",
      filter: filterTokens.join(" ").trim(),
      suite: maybeSuite ?? suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: trailingLines
    }
  }
  if (head === "load") {
    const taskTok = positional[1] ?? ""
    const inlineExtra = positional.slice(2).join(" ").trim()
    const combinedExtra = [inlineExtra, trailingLines].filter((s) => s.length > 0).join("\n")
    return {
      rawCommand: trimmed,
      subcommand: taskTok.length > 0 ? "load" : "help",
      taskQuery: taskTok,
      filter: "",
      suite,
      loadOnly: true,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: combinedExtra
    }
  }
  if (head === "run" || head === "start") {
    const taskTok = positional[1] ?? ""
    const inlineExtra = positional.slice(2).join(" ").trim()
    const combinedExtra = [inlineExtra, trailingLines].filter((s) => s.length > 0).join("\n")
    return {
      rawCommand: trimmed,
      subcommand: taskTok.length > 0 ? (loadOnly ? "load" : "run") : "list",
      taskQuery: taskTok,
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: combinedExtra
    }
  }

  const taskQuery = positional[0] ?? ""
  const inlineExtra = positional.slice(1).join(" ").trim()
  const combinedExtra = [inlineExtra, trailingLines].filter((s) => s.length > 0).join("\n")
  if (taskQuery.length === 0) {
    return {
      rawCommand: trimmed,
      subcommand: "list",
      taskQuery: "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      extraPrompt: combinedExtra
    }
  }

  return {
    rawCommand: trimmed,
    subcommand: loadOnly ? "load" : "run",
    taskQuery,
    filter: "",
    suite,
    loadOnly,
    noVerify,
    rebuild,
    pullImage,
    extraPrompt: combinedExtra
  }
}
