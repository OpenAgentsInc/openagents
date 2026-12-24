// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 module for Terminal-Bench /tbench slash command parsing & run autocomplete).
import { Schema } from "effect"

export type TBenchSlashSubcommand =
  | "run"
  | "load"
  | "random"
  | "list"
  | "sync"
  | "verify"
  | "status"
  | "reset"
  | "stop"
  | "help"

export type TBenchSuiteFilter = "auto" | "tb4" | "tb2"

export type TBenchCompareMode = "zealot"

export type TBenchHarnessName = "psionic" | "agy" | "claude" | "codex" | "opencode"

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
  readonly allowSealedHoldout: boolean
  readonly compareMode?: TBenchCompareMode | undefined
  readonly harness?: TBenchHarnessName | undefined
  readonly harnessModel?: string | undefined
  readonly timeoutSec?: number | undefined
  readonly extraPrompt: string
}

const TBENCH_COMMAND_RE = /^\/(?:tbench|bench|tb|terminal-bench)(?:\s+([\s\S]*))?$/i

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
      allowSealedHoldout: false,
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
  let allowSealedHoldout = false
  let compareMode: TBenchCompareMode | undefined
  let harness: TBenchHarnessName | undefined
  let harnessModel: string | undefined
  let timeoutSec: number | undefined
  const positional: Array<string> = []

  const parseHarnessName = (val: string): TBenchHarnessName | null => {
    const h = val.trim().toLowerCase()
    if (h === "psionic" || h === "psionic-code" || h === "default") return "psionic"
    if (h === "agy" || h === "antigravity") return "agy"
    if (h === "claude" || h === "claude-code") return "claude"
    if (h === "codex" || h === "codex-cli") return "codex"
    if (h === "opencode") return "opencode"
    return null
  }

  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i]!
    const lower = tok.toLowerCase()
    if (lower.startsWith("--harness=")) {
      const parsedH = parseHarnessName(tok.slice("--harness=".length))
      if (parsedH) harness = parsedH
      continue
    }
    if (lower === "--harness" && i + 1 < rawTokens.length) {
      const parsedH = parseHarnessName(rawTokens[i + 1]!)
      if (parsedH) {
        harness = parsedH
        i += 1
        continue
      }
    }
    if (lower.startsWith("--model=")) {
      const m = tok.slice("--model=".length).trim()
      if (m) harnessModel = m
      continue
    }
    if ((lower === "--model" || lower === "-m") && i + 1 < rawTokens.length) {
      const m = rawTokens[i + 1]!.trim()
      if (m) {
        harnessModel = m
        i += 1
        continue
      }
    }
    if (lower.startsWith("--timeout-sec=") || lower.startsWith("--timeout=")) {
      const eq = tok.indexOf("=")
      const n = Number(tok.slice(eq + 1))
      if (Number.isFinite(n) && n > 0) timeoutSec = Math.round(n)
      continue
    }
    if ((lower === "--timeout-sec" || lower === "--timeout") && i + 1 < rawTokens.length) {
      const n = Number(rawTokens[i + 1]!)
      if (Number.isFinite(n) && n > 0) {
        timeoutSec = Math.round(n)
        i += 1
        continue
      }
    }
    if (lower === "--compare=zealot" || lower === "--ab-zealot") {
      compareMode = "zealot"
      continue
    }
    if (lower === "--compare" && i + 1 < rawTokens.length) {
      const nextCmp = rawTokens[i + 1]!.trim().toLowerCase()
      if (nextCmp === "zealot" || nextCmp === "zealot-gate" || nextCmp === "zealot-gate-96m-q8-v1" || nextCmp === "openagents/zealot" || nextCmp === "openagents/zealot-gate-96m-q8-v1") {
        compareMode = "zealot"
        i += 1
        continue
      }
    }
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
    if (lower === "--allow-sealed-holdout" || lower === "--allow-holdout") {
      allowSealedHoldout = true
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
      allowSealedHoldout,
      extraPrompt: trailingLines
    }
  }
  if (head === "sync" || head === "update" || head === "refresh") {
    return {
      rawCommand: trimmed,
      subcommand: "sync",
      taskQuery: "",
      filter: "",
      suite,
      loadOnly,
      noVerify,
      rebuild,
      pullImage,
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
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
      allowSealedHoldout,
      ...(compareMode !== undefined ? { compareMode } : {}),
      ...(harness !== undefined ? { harness } : {}),
      ...(harnessModel !== undefined ? { harnessModel } : {}),
      ...(timeoutSec !== undefined ? { timeoutSec } : {}),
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
      allowSealedHoldout,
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
    allowSealedHoldout,
    ...(compareMode !== undefined ? { compareMode } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...(harnessModel !== undefined ? { harnessModel } : {}),
    ...(timeoutSec !== undefined ? { timeoutSec } : {}),
    extraPrompt: combinedExtra
  }
}

export const ComposerTBenchTaskOption = Schema.Struct({
  slug: Schema.String,
  suite: Schema.Literals(["tb4", "tb2", "custom"]),
  suiteLabel: Schema.String,
  category: Schema.optional(Schema.String),
  difficulty: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  hasPrebuiltImage: Schema.optional(Schema.Boolean)
})
export type ComposerTBenchTaskOption = typeof ComposerTBenchTaskOption.Type

export interface TBenchSubcommandAutocompleteDef {
  readonly subcommand: string
  readonly label: string
  readonly detail: string
  readonly trailingSpace?: boolean | undefined
}

export const BUILTIN_TBENCH_SUBCOMMAND_OPTIONS: ReadonlyArray<TBenchSubcommandAutocompleteDef> = [
  {
    subcommand: "random",
    label: "random",
    detail: "Pick a random Terminal-Bench task and start Agent Q practice"
  },
  {
    subcommand: "verify",
    label: "verify",
    detail: "Run official Terminal-Bench verifier against the active container"
  },
  {
    subcommand: "status",
    label: "status",
    detail: "Inspect active Terminal-Bench container, uptime, and latest reward"
  },
  {
    subcommand: "reset",
    label: "reset",
    detail: "Reset active Terminal-Bench container back to clean initial /app"
  },
  {
    subcommand: "stop",
    label: "stop",
    detail: "Stop and remove active Terminal-Bench container"
  },
  {
    subcommand: "load",
    label: "load",
    detail: "Boot and attach a task container without auto-submitting the prompt",
    trailingSpace: true
  },
  {
    subcommand: "list",
    label: "list",
    detail: "Print available Terminal-Bench tasks in the chat transcript"
  },
  {
    subcommand: "sync",
    label: "sync",
    detail: "Sync or update Terminal-Bench tasks in ~/.openagents/tbench"
  }
]

/**
 * Built-in fallback Terminal-Bench run catalog used before Electron `ideGetState` hydrates
 * the live host catalog (or in standalone web/test environments).
 *
 * Strictly restricted to Ch 247 Dev/Anchor splits (`tb41_dev` and `tb2_anchor12_dev` in
 * `evals/terminal-bench/splits/tb41-splits.json`) so blind `tb41_confirm` and sealed `tb41_vault` /
 * `tb2_vault10_holdout` tasks are never surfaced by default autocomplete.
 */
export const BUILTIN_TBENCH_AUTOCOMPLETE_TASKS: ReadonlyArray<ComposerTBenchTaskOption> = [
  {
    slug: "db-wal-recovery",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "databases",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "nginx-request-logging",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "system-administration",
    difficulty: "easy",
    hasPrebuiltImage: true
  },
  {
    slug: "sqlite-with-gcov",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "software-engineering",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "configure-git-webserver",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "software-engineering",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "filter-js-from-html",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "security",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "git-leak-recovery",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "security",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "pypi-server",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "system-administration",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "query-optimize",
    suite: "tb2",
    suiteLabel: "TB 2.0",
    category: "databases",
    difficulty: "medium",
    hasPrebuiltImage: true
  },
  {
    slug: "payments-pipeline-fix",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Software",
    difficulty: "tb4.1"
  },
  {
    slug: "vf2-speedup-networkx",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Software",
    difficulty: "tb4.1"
  },
  {
    slug: "html-js-filter",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Security",
    difficulty: "tb4.1"
  },
  {
    slug: "freecad-impeller",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Hardware",
    difficulty: "tb4.1"
  },
  {
    slug: "production-planning",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Operations",
    difficulty: "tb4.1"
  },
  {
    slug: "gsea-proteomics",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Science",
    difficulty: "tb4.1"
  },
  {
    slug: "vllm-deepseek-streaming",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "ML",
    difficulty: "tb4.1"
  },
  {
    slug: "layout-config-recreation",
    suite: "tb4",
    suiteLabel: "TB 4.1",
    category: "Media",
    difficulty: "tb4.1"
  }
]

const TBENCH_ARG_TRIGGER_RE =
  /^\s*(\/(?:tbench|bench|tb|terminal-bench)[ \t]+(?:(?:--(?:tb4|tb41|tb2|legacy|load-only|no-run|container-only|no-verify|skip-verify|rebuild|build|pull|allow-sealed-holdout|allow-holdout)[ \t]+)*(?:(run|start|load|list|ls|tasks)[ \t]+)?))([^\s]*)$/i

export interface DetectedTBenchArgTrigger {
  readonly query: string
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly suiteFilter: TBenchSuiteFilter
  readonly taskOnly: boolean
}

/**
 * Detects when the caret sits in the task-name argument slot after `/tbench `,
 * `/tb `, `/terminal-bench `, `/tbench load `, or `/tbench run `.
 */
export const detectTBenchArgTrigger = (
  textBeforeCursor: string
): DetectedTBenchArgTrigger | null => {
  if (textBeforeCursor.includes("\n")) return null
  const match = TBENCH_ARG_TRIGGER_RE.exec(textBeforeCursor)
  if (!match) return null
  const prefixPart = match[1] ?? ""
  const subVerb = (match[2] ?? "").toLowerCase()
  const partialArg = match[3] ?? ""
  // Do not autocomplete task names while typing a `--flag` token itself
  if (partialArg.startsWith("-")) return null

  const lowerPrefix = prefixPart.toLowerCase()
  const suiteFilter: TBenchSuiteFilter =
    /(?:^|\s)--(?:tb4|tb41)(?=\s|$)/.test(lowerPrefix)
      ? "tb4"
      : /(?:^|\s)--(?:tb2|legacy)(?=\s|$)/.test(lowerPrefix)
        ? "tb2"
        : "auto"

  const rangeEnd = textBeforeCursor.length
  const rangeStart = rangeEnd - partialArg.length
  return {
    query: partialArg,
    rangeStart,
    rangeEnd,
    suiteFilter,
    taskOnly: subVerb.length > 0
  }
}

export type TBenchPopoverItem =
  | {
    readonly id: string
    readonly kind: "tbench-task"
    readonly label: string
    readonly detail: string
    readonly slug: string
    readonly suite: "tb4" | "tb2" | "custom"
  }
  | {
    readonly id: string
    readonly kind: "tbench-subcommand"
    readonly label: string
    readonly detail: string
    readonly subcommand: string
    readonly trailingSpace?: boolean | undefined
  }

export const buildTBenchArgPopoverItems = (input: {
  readonly query: string
  readonly suiteFilter?: TBenchSuiteFilter | undefined
  readonly taskOnly?: boolean | undefined
  readonly tbenchTasks?: ReadonlyArray<ComposerTBenchTaskOption> | undefined
  readonly limit: number
  readonly scoreFn: (candidate: string, rawQuery: string) => number | null
}): ReadonlyArray<TBenchPopoverItem> => {
  const rawQ = input.query.trim()
  let effectiveSuite: TBenchSuiteFilter = input.suiteFilter ?? "auto"
  let q = rawQ.toLowerCase()
  if (/^(?:tb4|tb4\.1|tasks)[/:]/i.test(q)) {
    effectiveSuite = "tb4"
    q = q.replace(/^(?:tb4|tb4\.1|tasks)[/:]/i, "")
  } else if (/^(?:tb2|tb2\.0|legacy)[/:]/i.test(q)) {
    effectiveSuite = "tb2"
    q = q.replace(/^(?:tb2|tb2\.0|legacy)[/:]/i, "")
  } else if (q === "tb4" || q === "tb4.1") {
    effectiveSuite = "tb4"
    q = ""
  } else if (q === "tb2" || q === "tb2.0" || q === "legacy") {
    effectiveSuite = "tb2"
    q = ""
  }

  const catalog =
    input.tbenchTasks && input.tbenchTasks.length > 0
      ? input.tbenchTasks
      : BUILTIN_TBENCH_AUTOCOMPLETE_TASKS

  const scored: Array<{
    readonly item: TBenchPopoverItem
    readonly score: number
    readonly order: number
  }> = []

  for (const task of catalog) {
    if (effectiveSuite !== "auto" && task.suite !== effectiveSuite) continue
    const detailParts = [
      task.suiteLabel,
      task.category ?? "",
      task.difficulty &&
      task.difficulty.toLowerCase() !== task.suiteLabel.toLowerCase().replace(/\s+/g, "")
        ? task.difficulty
        : ""
    ].filter((p) => p.length > 0)
    const detailText = detailParts.join(" · ")

    if (q.length === 0) {
      scored.push({
        score: 0,
        order: 0,
        item: {
          id: `tbench-task:${task.suite}:${task.slug}`,
          kind: "tbench-task",
          label: task.slug,
          detail: detailText,
          slug: task.slug,
          suite: task.suite
        }
      })
      continue
    }

    const sSlug = input.scoreFn(task.slug, q)
    const sId = input.scoreFn(`${task.suite}/${task.slug}`, q)
    const sSuite = input.scoreFn(task.suiteLabel, q)
    const sCat = task.category ? input.scoreFn(task.category, q) : null
    const sDiff = task.difficulty ? input.scoreFn(task.difficulty, q) : null
    const sDesc = task.description ? input.scoreFn(task.description, q) : null

    let best: number | null = null
    for (const c of [
      sSlug,
      sId !== null ? sId + 4 : null,
      sCat !== null ? sCat + 18 : null,
      sDiff !== null ? sDiff + 20 : null,
      sSuite !== null ? sSuite + 22 : null,
      sDesc !== null ? sDesc + 28 : null
    ]) {
      if (c !== null && (best === null || c < best)) best = c
    }
    if (best === null) continue

    scored.push({
      score: best,
      order: 0,
      item: {
        id: `tbench-task:${task.suite}:${task.slug}`,
        kind: "tbench-task",
        label: task.slug,
        detail: detailText,
        slug: task.slug,
        suite: task.suite
      }
    })
  }

  if (!input.taskOnly && effectiveSuite === "auto") {
    for (const sub of BUILTIN_TBENCH_SUBCOMMAND_OPTIONS) {
      if (q.length === 0) {
        scored.push({
          score: 50,
          order: 1,
          item: {
            id: `tbench-sub:${sub.subcommand}`,
            kind: "tbench-subcommand",
            label: sub.label,
            detail: sub.detail,
            subcommand: sub.subcommand,
            ...(sub.trailingSpace ? { trailingSpace: true } : {})
          }
        })
        continue
      }
      const sCmd = input.scoreFn(sub.subcommand, q)
      const sDetail = input.scoreFn(sub.detail, q)
      const best =
        sCmd !== null && sDetail !== null
          ? Math.min(sCmd + 0.5, sDetail + 24)
          : sCmd !== null
            ? sCmd + 0.5
            : sDetail !== null
              ? sDetail + 24
              : null
      if (best === null) continue
      scored.push({
        score: best,
        order: 1,
        item: {
          id: `tbench-sub:${sub.subcommand}`,
          kind: "tbench-subcommand",
          label: sub.label,
          detail: sub.detail,
          subcommand: sub.subcommand,
          ...(sub.trailingSpace ? { trailingSpace: true } : {})
        }
      })
    }
  }

  scored.sort(
    (a, b) => a.score - b.score || a.order - b.order || a.item.label.localeCompare(b.item.label)
  )
  return scored.slice(0, input.limit).map((s) => s.item)
}
