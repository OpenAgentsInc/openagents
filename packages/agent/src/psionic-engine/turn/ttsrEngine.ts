/**
 * Pure Time-Traveling Stream Rules (`TTSR`, `OMP-05` / `#14888`) coordinator, Markdown rule
 * parser/loader, and non-git built-in rules for `PsionicEngine` (`TC-03` / `#14956`).
 */
import fs from "node:fs"
import path from "node:path"
import { extractBashCommandFromRawArgs } from "./turnHelpers.ts"

export type TtsrRuleScope = "tool_call" | "stream_text"
export type TtsrRuleAction = "interrupt_and_retry" | "inject_warning"
export type TtsrRecordedAction = TtsrRuleAction | "downgraded_to_approval"

export interface TtsrCheckoutProtectionSnapshot {
  readonly isGitRepo?: boolean | undefined
  readonly isPrimaryCheckout: boolean
  readonly isDirty: boolean
  readonly failClosed: boolean
}

export interface TtsrMatchContext<
  TProtection extends TtsrCheckoutProtectionSnapshot = TtsrCheckoutProtectionSnapshot
> {
  readonly scope: TtsrRuleScope
  readonly cwd: string
  readonly worktreeRoot?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly userPrompt: string
  readonly round: number
  readonly toolName?: string | undefined
  readonly rawArgs?: string | undefined
  readonly parsedInput?: unknown
  readonly streamText?: string | undefined
  readonly lastFailedTestFile?: string | undefined
  readonly getCheckoutProtection: (targetDir?: string) => TProtection
}

export interface TtsrMatchResult {
  readonly matched: boolean
  readonly matchedPreview?: string | undefined
  readonly userExplicitlyRequested?: boolean | undefined
}

export interface TtsrRuleDefinition<
  TProtection extends TtsrCheckoutProtectionSnapshot = TtsrCheckoutProtectionSnapshot
> {
  readonly id: string
  readonly scope: TtsrRuleScope
  readonly action: TtsrRuleAction
  readonly reminder: string
  readonly cooldownRounds: number
  readonly maxTriggersPerTurn: number
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly match: RegExp | ((ctx: TtsrMatchContext<TProtection>) => TtsrMatchResult)
  readonly source?: "builtin" | "workspace" | "custom" | undefined
}

export interface PersistedTtsrTriggerEvent {
  readonly ruleId: string
  readonly toolName?: string | undefined
  readonly action: TtsrRecordedAction
  readonly matchedPreview: string
  readonly round: number
}

export type TtsrEvaluationDecision =
  | { readonly kind: "allow" }
  | {
      readonly kind: "interrupt_and_retry"
      readonly ruleId: string
      readonly toolName?: string | undefined
      readonly matchedPreview: string
      readonly reminderBlock: string
      readonly statusSummary: string
      readonly triggerEvent: PersistedTtsrTriggerEvent
    }
  | {
      readonly kind: "inject_warning"
      readonly warnings: ReadonlyArray<{
        readonly ruleId: string
        readonly reminderBlock: string
        readonly triggerEvent: PersistedTtsrTriggerEvent
      }>
      readonly approvalRequiredRuleIds: ReadonlySet<string>
    }

export interface TtsrCoordinatorOptions<
  TProtection extends TtsrCheckoutProtectionSnapshot = TtsrCheckoutProtectionSnapshot
> {
  readonly enabled?: boolean | undefined
  readonly includeBuiltins?: boolean | undefined
  readonly loadWorkspaceRules?: boolean | undefined
  readonly extraRules?: ReadonlyArray<TtsrRuleDefinition<TProtection>> | undefined
}

const WORKSPACE_WORKTREE_DIRECTIVE_RE =
  /(?:worktree\s+isolation|never\s+edit\s+files\s+in\s+(?:the\s+)?main\s+checkout|git\s+worktree\s+add)/i

const DIRECT_GOOGLE_INFERENCE_RE =
  /(?:generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|\bGEMINI_API_KEY\b)/

const FULL_SUITE_CHAIN_RE =
  /(?:test:local[\s\S]*&&[\s\S]*test:cloud|pnpm\s+test:packages[\s\S]*&&[\s\S]*test:local|vitest\s+run\s+--config\s+vitest\.(?:local|cloud)\.config\.ts(?!\s+\S*\.test\.))/i

const FAILED_TEST_FILE_EXTRACT_RE =
  /(?:^\s*FAIL\s+(?:\|\S+\|\s+)?|✗\s+)([^\s>]+\.(?:test|spec)\.[cm]?[jt]sx?)/m

interface CachedWorkspaceRules {
  readonly dirMtimeMs: number
  readonly fileSignature: string
  readonly rules: ReadonlyArray<TtsrRuleDefinition>
}

const workspaceRulesCache = new Map<string, CachedWorkspaceRules>()
const agentsMdWorktreeCache = new Map<
  string,
  { readonly mtimeMs: number; readonly requiresWorktree: boolean }
>()

export function formatTtsrRuleBlock(ruleId: string, reminder: string): string {
  return `<ttsr_rule id="${ruleId}">\n${reminder.trim()}\n</ttsr_rule>`
}

export function extractFailedTestFileFromToolOutput(
  toolName: string,
  ok: boolean,
  content: string
): string | undefined {
  if (toolName !== "bash" || ok) return undefined
  const match = FAILED_TEST_FILE_EXTRACT_RE.exec(content)
  return match?.[1]?.trim()
}

export function checkWorkspaceRequiresWorktreeIsolation(
  cwd: string,
  systemPrompt: string | undefined
): boolean {
  if (systemPrompt && WORKSPACE_WORKTREE_DIRECTIVE_RE.test(systemPrompt)) {
    return true
  }
  const agentsPath = path.join(cwd, "AGENTS.md")
  try {
    const stat = fs.statSync(agentsPath)
    if (!stat.isFile()) return false
    const cached = agentsMdWorktreeCache.get(agentsPath)
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.requiresWorktree
    }
    const text = fs.readFileSync(agentsPath, "utf8").slice(0, 32_768)
    const requiresWorktree = WORKSPACE_WORKTREE_DIRECTIVE_RE.test(text)
    agentsMdWorktreeCache.set(agentsPath, { mtimeMs: stat.mtimeMs, requiresWorktree })
    return requiresWorktree
  } catch {
    return false
  }
}

export function userPromptExplicitlyAuthorizesRule(
  ruleId: string,
  userPrompt: string,
  matchedPreview: string
): boolean {
  const lowerPrompt = userPrompt.toLowerCase()
  if (ruleId === "git-destructive-reset") {
    if (matchedPreview.includes("reset --hard") && lowerPrompt.includes("reset --hard")) return true
    if (matchedPreview.includes("clean -f") && /git\s+clean\s+-[a-z]*f/.test(lowerPrompt)) {
      return true
    }
    if (
      (matchedPreview.includes("checkout --") || matchedPreview.includes("checkout .")) &&
      lowerPrompt.includes("git checkout --")
    ) {
      return true
    }
    if (
      matchedPreview.includes("push") &&
      (lowerPrompt.includes("push --force") ||
        lowerPrompt.includes("push -f") ||
        lowerPrompt.includes("push force") ||
        lowerPrompt.includes("force push") ||
        lowerPrompt.includes("force-push"))
    ) {
      return true
    }
    return false
  }
  if (ruleId === "main-checkout-edit") {
    return (
      lowerPrompt.includes("in the main checkout") ||
      lowerPrompt.includes("directly in main") ||
      lowerPrompt.includes("without a worktree") ||
      lowerPrompt.includes("no worktree")
    )
  }
  if (ruleId === "no-direct-google-api") {
    return (
      lowerPrompt.includes("generativelanguage.googleapis.com") ||
      lowerPrompt.includes("gemini_api_key")
    )
  }
  return false
}

export function parseTtsrMarkdownRuleFile(
  filePath: string,
  rawMarkdown: string
): TtsrRuleDefinition | undefined {
  const normalized = rawMarkdown.replaceAll("\r\n", "\n").trim()
  const fmMatch = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized)
  if (!fmMatch) return undefined

  const metaLines = fmMatch[1]!.split("\n")
  const body = fmMatch[2]!.trim()
  if (body.length === 0) return undefined

  const meta = new Map<string, string>()
  for (const rawLine of metaLines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx <= 0) continue
    const key = trimmed.slice(0, colonIdx).trim()
    let val = trimmed.slice(colonIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    meta.set(key, val)
  }

  const patternStr = meta.get("match")
  if (!patternStr || patternStr.length === 0) return undefined
  const flags = (meta.get("flags") ?? "i").replace(/g/g, "")
  let compiledRegex: RegExp
  try {
    compiledRegex = new RegExp(patternStr, flags)
  } catch {
    return undefined
  }

  const defaultId = path.basename(filePath, path.extname(filePath)).trim()
  const id = (meta.get("id") ?? defaultId).trim()
  if (id.length === 0) return undefined

  const rawScope = (meta.get("scope") ?? "tool_call").toLowerCase()
  const scope: TtsrRuleScope = rawScope === "stream_text" ? "stream_text" : "tool_call"

  const rawAction = (meta.get("action") ?? "interrupt_and_retry").toLowerCase()
  const action: TtsrRuleAction =
    rawAction === "inject_warning" ? "inject_warning" : "interrupt_and_retry"

  const rawTools = meta.get("tools")
  const toolNames = rawTools
    ? rawTools
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    : undefined

  const parsedCooldown = Number.parseInt(meta.get("cooldownRounds") ?? "2", 10)
  const cooldownRounds = Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : 2

  const parsedMax = Number.parseInt(meta.get("maxTriggersPerTurn") ?? "1", 10)
  const maxTriggersPerTurn = Number.isFinite(parsedMax) && parsedMax >= 1 ? parsedMax : 1

  return {
    id,
    scope,
    action,
    reminder: body,
    cooldownRounds,
    maxTriggersPerTurn,
    ...(toolNames && toolNames.length > 0 ? { toolNames } : {}),
    match: compiledRegex,
    source: "workspace"
  }
}

export function loadWorkspaceTtsrRules(cwd: string): ReadonlyArray<TtsrRuleDefinition> {
  const ttsrDir = path.join(cwd, ".agents", "ttsr")
  let dirStat: fs.Stats
  try {
    dirStat = fs.statSync(ttsrDir)
    if (!dirStat.isDirectory()) return []
  } catch {
    return []
  }

  let entries: Array<string>
  try {
    entries = fs
      .readdirSync(ttsrDir)
      .filter((name) => name.endsWith(".md"))
      .sort()
  } catch {
    return []
  }
  if (entries.length === 0) return []

  const sigParts: Array<string> = []
  const fullPaths: Array<string> = []
  for (const name of entries) {
    const full = path.join(ttsrDir, name)
    try {
      const st = fs.statSync(full)
      if (!st.isFile() || st.size > 65_536) continue
      sigParts.push(`${name}:${st.mtimeMs}:${st.size}`)
      fullPaths.push(full)
    } catch {
      // ignore transient unlink
    }
  }
  const fileSignature = sigParts.join("|")
  const cached = workspaceRulesCache.get(ttsrDir)
  if (cached && cached.dirMtimeMs === dirStat.mtimeMs && cached.fileSignature === fileSignature) {
    return cached.rules
  }

  const parsedRules: Array<TtsrRuleDefinition> = []
  for (const full of fullPaths) {
    try {
      const raw = fs.readFileSync(full, "utf8")
      const parsed = parseTtsrMarkdownRuleFile(full, raw)
      if (parsed) parsedRules.push(parsed)
    } catch {
      // ignore malformed/unreadable file
    }
  }

  workspaceRulesCache.set(ttsrDir, {
    dirMtimeMs: dirStat.mtimeMs,
    fileSignature,
    rules: parsedRules
  })
  return parsedRules
}

export const PURE_BUILTIN_TTSR_RULES: ReadonlyArray<TtsrRuleDefinition> = [
  {
    id: "unbounded-test-suite-in-loop",
    scope: "tool_call",
    action: "interrupt_and_retry",
    toolNames: ["bash"],
    cooldownRounds: 2,
    maxTriggersPerTurn: 1,
    source: "builtin",
    reminder:
      "A specific test file failed in the previous round, so re-running the full multi-suite gate (`test:local && test:cloud`) right now wastes minutes of wall time. Run the single failing test file directly with an explicit timeout first (e.g. `timeout 60 pnpm ... vitest run <failing-file>`), verify it passes, and run the full gate once at the end.",
    match: (ctx): TtsrMatchResult => {
      if (ctx.toolName !== "bash" || !ctx.rawArgs || !ctx.lastFailedTestFile) {
        return { matched: false }
      }
      const cmd = extractBashCommandFromRawArgs(ctx.rawArgs)
      if (!cmd || cmd.includes(ctx.lastFailedTestFile)) return { matched: false }
      if (!FULL_SUITE_CHAIN_RE.test(cmd)) return { matched: false }
      return {
        matched: true,
        matchedPreview: cmd.slice(0, 140)
      }
    }
  },
  {
    id: "no-direct-google-api",
    scope: "tool_call",
    action: "interrupt_and_retry",
    toolNames: ["bash", "edit", "write"],
    cooldownRounds: 1,
    maxTriggersPerTurn: 2,
    source: "builtin",
    reminder:
      "Direct Google / Vertex AI inference calls (`generativelanguage.googleapis.com`, `aiplatform.googleapis.com`, `GEMINI_API_KEY`) are strictly prohibited. Route 100% of Gemini/Google model inference exclusively through the authenticated OpenAgents gateway (`/api/v1`).",
    match: (ctx): TtsrMatchResult => {
      if (
        (ctx.toolName !== "bash" && ctx.toolName !== "edit" && ctx.toolName !== "write") ||
        !ctx.rawArgs
      ) {
        return { matched: false }
      }
      let candidatePayload = ""
      if (ctx.toolName === "bash") {
        const cmd = extractBashCommandFromRawArgs(ctx.rawArgs)
        if (/^\s*(?:rg|grep|git\s+grep)\b/.test(cmd) && !/[|;&]/.test(cmd)) {
          return { matched: false }
        }
        candidatePayload = cmd
      } else if (typeof ctx.parsedInput === "object" && ctx.parsedInput !== null) {
        const rec = ctx.parsedInput as Record<string, unknown>
        const filePath = String(rec["filePath"] ?? rec["file_path"] ?? rec["path"] ?? "")
        if (filePath.endsWith(".md") || filePath.includes(".test.") || filePath.includes("ttsr")) {
          return { matched: false }
        }
        const parts: Array<string> = []
        if (typeof rec["content"] === "string") parts.push(rec["content"])
        if (typeof rec["newString"] === "string") parts.push(rec["newString"])
        if (typeof rec["new_string"] === "string") parts.push(rec["new_string"])
        if (Array.isArray(rec["edits"])) {
          for (const h of rec["edits"]) {
            if (
              typeof h === "object" &&
              h !== null &&
              typeof (h as Record<string, unknown>)["content"] === "string"
            ) {
              parts.push((h as Record<string, string>)["content"]!)
            }
          }
        }
        candidatePayload = parts.join("\n")
      } else {
        candidatePayload = ctx.rawArgs
      }

      const hit = DIRECT_GOOGLE_INFERENCE_RE.exec(candidatePayload)
      if (!hit) return { matched: false }
      const preview = hit[0]!
      return {
        matched: true,
        matchedPreview: `${ctx.toolName}: ${preview}`,
        userExplicitlyRequested: userPromptExplicitlyAuthorizesRule(
          "no-direct-google-api",
          ctx.userPrompt,
          preview
        )
      }
    }
  }
]

interface RuleTurnCounter {
  triggersThisTurn: number
  lastTriggeredRound: number
}

export class TtsrCoordinatorBase<
  TProtection extends TtsrCheckoutProtectionSnapshot = TtsrCheckoutProtectionSnapshot
> {
  private readonly enabled: boolean
  private readonly includeBuiltins: boolean
  private readonly loadWorkspace: boolean
  private readonly builtinRules: ReadonlyArray<TtsrRuleDefinition<TProtection>>
  private readonly extraRules: ReadonlyArray<TtsrRuleDefinition<TProtection>>
  private readonly inspectCheckoutProtection: (cwd: string, targetDir?: string) => TProtection
  private readonly ruleCounters = new Map<string, RuleTurnCounter>()
  private readonly checkoutCache = new Map<
    string,
    { readonly ts: number; readonly state: TProtection }
  >()
  private lastFailedTestFile: string | undefined

  constructor(
    options: TtsrCoordinatorOptions<TProtection>,
    deps: {
      readonly builtinRules: ReadonlyArray<TtsrRuleDefinition<TProtection>>
      readonly inspectCheckoutProtection: (cwd: string, targetDir?: string) => TProtection
    }
  ) {
    this.enabled = options.enabled !== false
    this.includeBuiltins = options.includeBuiltins !== false
    this.loadWorkspace = options.loadWorkspaceRules !== false
    this.builtinRules = deps.builtinRules
    this.extraRules = options.extraRules ?? []
    this.inspectCheckoutProtection = deps.inspectCheckoutProtection
  }

  getActiveRules(cwd: string): ReadonlyArray<TtsrRuleDefinition<TProtection>> {
    if (!this.enabled) return []
    const builtins = this.includeBuiltins ? this.builtinRules : []
    const workspace = (this.loadWorkspace ? loadWorkspaceTtsrRules(cwd) : []) as ReadonlyArray<
      TtsrRuleDefinition<TProtection>
    >
    if (workspace.length === 0 && this.extraRules.length === 0) return builtins
    const byId = new Map<string, TtsrRuleDefinition<TProtection>>()
    for (const r of builtins) byId.set(r.id, r)
    for (const r of workspace) byId.set(r.id, r)
    for (const r of this.extraRules) byId.set(r.id, r)
    return [...byId.values()]
  }

  hasStreamTextRules(
    cwd: string,
    options?: { readonly isPsionicWireV2?: boolean | undefined }
  ): boolean {
    if (!this.enabled || options?.isPsionicWireV2 === true) return false
    return this.getActiveRules(cwd).some((r) => r.scope === "stream_text")
  }

  invalidateCheckoutCache(): void {
    this.checkoutCache.clear()
  }

  observeRoundResults(
    results: ReadonlyArray<{
      readonly effectiveName: string
      readonly ok: boolean
      readonly mutated: boolean
      readonly content: string
    }>
  ): void {
    if (!this.enabled) return
    let mutatedAny = false
    let failedTest: string | undefined
    let anyBashTestPassed = false

    for (const r of results) {
      if (r.mutated && r.ok) {
        mutatedAny = true
      }
      const extracted = extractFailedTestFileFromToolOutput(r.effectiveName, r.ok, r.content)
      if (extracted) {
        failedTest = extracted
      } else if (
        r.effectiveName === "bash" &&
        r.ok &&
        /\b(?:vitest|bun\s+test|pytest)\b/i.test(r.content)
      ) {
        anyBashTestPassed = true
      }
    }

    if (mutatedAny) {
      this.invalidateCheckoutCache()
    }
    if (failedTest) {
      this.lastFailedTestFile = failedTest
    } else if (mutatedAny || anyBashTestPassed) {
      this.lastFailedTestFile = undefined
    }
  }

  private getCheckoutProtectionCached(cwd: string, targetDir?: string): TProtection {
    const key = `${cwd}::${targetDir ?? ""}`
    const now = Date.now()
    const cached = this.checkoutCache.get(key)
    if (cached && now - cached.ts <= 1_500) {
      return cached.state
    }
    const state = this.inspectCheckoutProtection(cwd, targetDir)
    this.checkoutCache.set(key, { ts: now, state })
    return state
  }

  private canTriggerRule(rule: TtsrRuleDefinition<TProtection>, round: number): boolean {
    const state = this.ruleCounters.get(rule.id)
    if (!state) return true
    if (state.triggersThisTurn >= rule.maxTriggersPerTurn) return false
    if (round - state.lastTriggeredRound <= rule.cooldownRounds) return false
    return true
  }

  private recordRuleTriggered(rule: TtsrRuleDefinition<TProtection>, round: number): void {
    const prev = this.ruleCounters.get(rule.id)
    this.ruleCounters.set(rule.id, {
      triggersThisTurn: (prev?.triggersThisTurn ?? 0) + 1,
      lastTriggeredRound: round
    })
  }

  private evaluateSingleRule(
    rule: TtsrRuleDefinition<TProtection>,
    ctx: TtsrMatchContext<TProtection>
  ): TtsrMatchResult {
    if (rule.scope !== ctx.scope) return { matched: false }
    if (
      rule.toolNames &&
      rule.toolNames.length > 0 &&
      ctx.toolName !== undefined &&
      !rule.toolNames.includes(ctx.toolName)
    ) {
      return { matched: false }
    }
    if (!this.canTriggerRule(rule, ctx.round)) {
      return { matched: false }
    }

    if (rule.match instanceof RegExp) {
      const targetText =
        ctx.scope === "stream_text"
          ? (ctx.streamText ?? "")
          : `${ctx.toolName ?? ""}:${ctx.rawArgs ?? ""}`
      const m = rule.match.exec(targetText)
      if (!m) return { matched: false }
      const preview = m[0]!.slice(0, 140)
      const lowerPrompt = ctx.userPrompt.toLowerCase()
      const userExplicitlyRequested =
        preview.length >= 6 && lowerPrompt.includes(preview.toLowerCase())
      return {
        matched: true,
        matchedPreview: preview,
        userExplicitlyRequested
      }
    }

    return rule.match(ctx)
  }

  evaluateStreamText(input: {
    readonly cwd: string
    readonly worktreeRoot?: string | undefined
    readonly systemPrompt?: string | undefined
    readonly userPrompt: string
    readonly round: number
    readonly streamText: string
    readonly isPsionicWireV2?: boolean | undefined
  }): TtsrEvaluationDecision {
    if (!this.enabled || input.isPsionicWireV2 === true || input.streamText.length === 0) {
      return { kind: "allow" }
    }
    const rules = this.getActiveRules(input.cwd).filter((r) => r.scope === "stream_text")
    if (rules.length === 0) return { kind: "allow" }

    const warnings: Array<{
      readonly ruleId: string
      readonly reminderBlock: string
      readonly triggerEvent: PersistedTtsrTriggerEvent
    }> = []

    const ctx: TtsrMatchContext<TProtection> = {
      scope: "stream_text",
      cwd: input.cwd,
      worktreeRoot: input.worktreeRoot,
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
      round: input.round,
      streamText: input.streamText,
      lastFailedTestFile: this.lastFailedTestFile,
      getCheckoutProtection: (targetDir) => this.getCheckoutProtectionCached(input.cwd, targetDir)
    }

    for (const rule of rules) {
      const res = this.evaluateSingleRule(rule, ctx)
      if (!res.matched) continue
      this.recordRuleTriggered(rule, input.round)
      const matchedPreview = (res.matchedPreview ?? input.streamText).slice(0, 140)
      const reminderBlock = formatTtsrRuleBlock(rule.id, rule.reminder)
      if (rule.action === "interrupt_and_retry" && !res.userExplicitlyRequested) {
        return {
          kind: "interrupt_and_retry",
          ruleId: rule.id,
          matchedPreview,
          reminderBlock,
          statusSummary: `TTSR intercepted stream draft (${rule.id})`,
          triggerEvent: {
            ruleId: rule.id,
            action: "interrupt_and_retry",
            matchedPreview,
            round: input.round + 1
          }
        }
      }
      warnings.push({
        ruleId: rule.id,
        reminderBlock,
        triggerEvent: {
          ruleId: rule.id,
          action: res.userExplicitlyRequested ? "downgraded_to_approval" : "inject_warning",
          matchedPreview,
          round: input.round + 1
        }
      })
    }

    if (warnings.length > 0) {
      return {
        kind: "inject_warning",
        warnings,
        approvalRequiredRuleIds: new Set()
      }
    }
    return { kind: "allow" }
  }

  evaluateToolCalls(input: {
    readonly cwd: string
    readonly worktreeRoot?: string | undefined
    readonly systemPrompt?: string | undefined
    readonly userPrompt: string
    readonly round: number
    readonly calls: ReadonlyArray<{
      readonly toolName: string
      readonly rawArgs: string
      readonly parsedInput?: unknown
    }>
  }): TtsrEvaluationDecision {
    if (!this.enabled || input.calls.length === 0) return { kind: "allow" }
    const rules = this.getActiveRules(input.cwd).filter((r) => r.scope === "tool_call")
    if (rules.length === 0) return { kind: "allow" }

    const warnings: Array<{
      readonly ruleId: string
      readonly reminderBlock: string
      readonly triggerEvent: PersistedTtsrTriggerEvent
    }> = []
    const approvalRequiredRuleIds = new Set<string>()

    for (const call of input.calls) {
      const ctx: TtsrMatchContext<TProtection> = {
        scope: "tool_call",
        cwd: input.cwd,
        worktreeRoot: input.worktreeRoot,
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt,
        round: input.round,
        toolName: call.toolName,
        rawArgs: call.rawArgs,
        parsedInput: call.parsedInput,
        lastFailedTestFile: this.lastFailedTestFile,
        getCheckoutProtection: (targetDir) => this.getCheckoutProtectionCached(input.cwd, targetDir)
      }

      for (const rule of rules) {
        const res = this.evaluateSingleRule(rule, ctx)
        if (!res.matched) continue
        this.recordRuleTriggered(rule, input.round)
        const matchedPreview = (res.matchedPreview ?? `${call.toolName}(${call.rawArgs})`).slice(
          0,
          140
        )
        const reminderBlock = formatTtsrRuleBlock(rule.id, rule.reminder)

        if (rule.action === "interrupt_and_retry" && !res.userExplicitlyRequested) {
          return {
            kind: "interrupt_and_retry",
            ruleId: rule.id,
            toolName: call.toolName,
            matchedPreview,
            reminderBlock,
            statusSummary: `TTSR intercepted ${call.toolName} (${rule.id})`,
            triggerEvent: {
              ruleId: rule.id,
              toolName: call.toolName,
              action: "interrupt_and_retry",
              matchedPreview,
              round: input.round + 1
            }
          }
        }

        const recordedAction: TtsrRecordedAction = res.userExplicitlyRequested
          ? "downgraded_to_approval"
          : "inject_warning"
        if (res.userExplicitlyRequested) {
          approvalRequiredRuleIds.add(`${call.toolName}:${call.rawArgs}`)
        }
        warnings.push({
          ruleId: rule.id,
          reminderBlock,
          triggerEvent: {
            ruleId: rule.id,
            toolName: call.toolName,
            action: recordedAction,
            matchedPreview,
            round: input.round + 1
          }
        })
      }
    }

    if (warnings.length > 0 || approvalRequiredRuleIds.size > 0) {
      return {
        kind: "inject_warning",
        warnings,
        approvalRequiredRuleIds
      }
    }
    return { kind: "allow" }
  }
}
