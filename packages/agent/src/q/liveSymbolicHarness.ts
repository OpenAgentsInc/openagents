// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q6.1–Q6.3 live symbolic harness state, Epoch-Compiled Context, and persistence)
/**
 * Live `OpenAgentsEngine` / `oaWorkerHarnessPlugin` Integration for Agent Q's
 * Symbolic State Ledger, Epoch-Compiled Context, Budget Mode Deltas, Step-0
 * Briefing, and Hypothesis/Landmark Guards (`packages/agent/src/q/liveSymbolicHarness.ts`).
 *
 * Implements `docs/agent-q/symbolic-reasoning-lessons.md` §2 & Contracts 1–5, 8.1.
 */
import fs from "node:fs"
import path from "node:path"
import { Schema } from "effect"
import type { TrackedWorkspaceCmd, TrackedWorkspaceFile } from "../oaHarnessCore.ts"
import {
  QHypothesisTracker,
  QLandmarkAndReversibilityGuard
} from "./stepZeroAndGuards.ts"
import {
  QSymbolicStateLedgerSchema,
  createInitialSymbolicStateLedger,
  renderEpochCompiledLedgerPrompt,
  type QSymbolicStateLedger
} from "./symbolicLedger.ts"

export type QBudgetMode = "thorough" | "fast" | "minimal-actions"

export type QEpochBoundaryReason =
  | "subgoal_locked"
  | "hypothesis_falsified"
  | "pressure_threshold"

export const Q_LEDGER_TOOL_NAME = "q_ledger"

export interface QStagedPredictionSpec {
  readonly commandOrSignature?: string | undefined
  readonly expectedExit: number
  readonly expectedSignalSubstring?: string | undefined
  readonly testsHypothesisId: string
}

export interface QLiveSymbolicSessionRuntime {
  ledger: QSymbolicStateLedger
  budgetMode: QBudgetMode
  lastEmittedBudgetMode: QBudgetMode | null
  pendingEpochBoundaryReason: QEpochBoundaryReason | null
  epochRecompiles: number
  zeroLlmToolPrunes: number
  stage1PrunedRawCount: number
  stepZeroBriefing: string | null
  stepZeroElapsedMs: number
  stepZeroUsedOlmicroSidecar: boolean
  sessionTainted: boolean
  taintSources: Array<string>
  ranDistinguishingProbeSinceHypotheses: boolean
  regressedSubgoalsCount: number
  stagedPrediction: QStagedPredictionSpec | null
  readonly subgoalAffectedPaths: Map<string, ReadonlyArray<string>>
  readonly oneShotTaintApprovals: Set<string>
  readonly hypothesisTracker: QHypothesisTracker
  readonly landmarkGuard: QLandmarkAndReversibilityGuard
  readonly pendingPredictionsByCallId: Map<
    string,
    {
      readonly expectedExit: number
      readonly expectedSignalSubstring?: string | undefined
      readonly testsHypothesisId?: string | undefined
      readonly approachSignature: string
    }
  >
}

export const DEFAULT_Q_EPOCH_PRESSURE_RATIO = 0.75
export const DEFAULT_Q_POST_PRUNE_RELIEF_RATIO = 0.65

export const resolveQBudgetModeFromPrompt = (
  promptText: string,
  currentMode: QBudgetMode = "thorough"
): QBudgetMode => {
  const clean = promptText.trim()
  if (/^(?:\/goal\b|\[Objective Verification)/i.test(clean) || /\bthorough\s+mode\b/i.test(clean)) {
    return "thorough"
  }
  if (/^\/fast\b/i.test(clean) || /\bfast\s+mode\b/i.test(clean)) {
    return "fast"
  }
  if (/^\/minimal(?:-actions)?\b/i.test(clean) || /\bminimal[- ]actions\s+mode\b/i.test(clean)) {
    return "minimal-actions"
  }
  return currentMode
}

export const formatQBudgetModeDeltaBlock = (mode: QBudgetMode): string => {
  const guidance =
    mode === "fast"
      ? "minimize wall-clock latency (`T_agent`); prefer single-pass targeted edits and scoped unit checks."
      : mode === "minimal-actions"
        ? "minimize total tool actions (`Turns`); batch reads/checks and verify hypotheses with the fewest probes."
        : "prioritize `Pass@1` accuracy and full end-to-end verification (`$0.00` local compute)."
  return [
    "<context_delta>",
    `[Agent Q Budget Objective: ${mode}] ${guidance}`,
    "</context_delta>"
  ].join("\n")
}

export const resolveSessionSymbolicLedgerPath = (
  sessionsRoot: string,
  sessionID: string
): string => {
  const safeSid = String(sessionID).replace(/[^A-Za-z0-9_.-]/g, "_") || "default"
  return path.join(sessionsRoot, safeSid, "q-symbolic-ledger.json")
}

export const loadPersistedSymbolicLedger = (
  ledgerPath: string
): QSymbolicStateLedger | null => {
  try {
    if (!fs.existsSync(ledgerPath)) return null
    const raw = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as unknown
    return Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)(raw)
  } catch {
    return null
  }
}

export const persistSessionSymbolicLedger = (
  ledgerPath: string,
  ledger: QSymbolicStateLedger
): void => {
  try {
    const valid = Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)(ledger)
    const dir = path.dirname(ledgerPath)
    fs.mkdirSync(dir, { recursive: true })
    const tmpPath = `${ledgerPath}.tmp.${process.pid}.${Date.now()}`
    fs.writeFileSync(tmpPath, `${JSON.stringify(valid, null, 2)}\n`, "utf8")
    fs.renameSync(tmpPath, ledgerPath)
  } catch {
    // Best-effort persistence: never crash an active turn on disk permission errors.
  }
}

/**
 * Extracts bounded compaction-immune rules from `INVARIANTS.md` (if present in `cwd`)
 * plus explicit user security/boundary constraints so epoch recompiles never lose gotchas.
 */
export const extractWorkspaceCompactionImmuneConstraints = (
  cwd: string,
  userSecurityConstraints: ReadonlyArray<string>
): ReadonlyArray<{ readonly scopePath: string; readonly rule: string }> => {
  const out: Array<{ readonly scopePath: string; readonly rule: string }> = []
  const seen = new Set<string>()

  const pushRule = (scopePath: string, rawRule: string): void => {
    const rule = rawRule.replace(/\s+/g, " ").trim().slice(0, 220)
    if (!rule) return
    const key = `${scopePath}::${rule}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ scopePath, rule })
  }

  for (const constraint of userSecurityConstraints) {
    pushRule("user-prompt", constraint)
  }

  const invariantsPath = path.join(cwd, "INVARIANTS.md")
  try {
    if (fs.existsSync(invariantsPath) && fs.statSync(invariantsPath).isFile()) {
      const text = fs.readFileSync(invariantsPath, "utf8")
      const bullets = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith("- ") || l.startsWith("* "))
        .slice(0, 6)
      for (const b of bullets) {
        pushRule("INVARIANTS.md", b.slice(2))
      }
    }
  } catch {
    // optional workspace file
  }

  return out.slice(0, 12)
}

export const createLiveSymbolicSessionRuntime = (options: {
  readonly sessionsRoot: string
  readonly sessionID: string
  readonly cwd: string
  readonly initialPromptText: string
  readonly userSecurityConstraints: ReadonlyArray<string>
}): QLiveSymbolicSessionRuntime => {
  const ledgerPath = resolveSessionSymbolicLedgerPath(options.sessionsRoot, options.sessionID)
  const persisted = loadPersistedSymbolicLedger(ledgerPath)
  const baseLedger =
    persisted ??
    createInitialSymbolicStateLedger(
      options.initialPromptText.trim() || "(interactive coding session)"
    )
  const immune = extractWorkspaceCompactionImmuneConstraints(
    options.cwd,
    options.userSecurityConstraints
  )
  const mergedLedger: QSymbolicStateLedger = {
    ...baseLedger,
    compactionImmuneConstraints:
      immune.length > 0 ? [...immune] : [...baseLedger.compactionImmuneConstraints]
  }

  const hypothesisTracker = new QHypothesisTracker()
  for (const h of mergedLedger.activeHypotheses) {
    hypothesisTracker.addHypothesis(h.id, h.claim, h.distinguishingProbe)
  }
  for (const d of mergedLedger.falsifiedDeadEnds) {
    hypothesisTracker.seedFalsifiedDeadEnd(d.approachSignature, d.counterexampleSummary, d.witnessSeq)
  }
  const landmarkGuard = new QLandmarkAndReversibilityGuard(6)
  for (const sg of mergedLedger.subgoals) {
    landmarkGuard.registerSubgoal(sg.id, sg.title, sg.verifyCommand)
    if (sg.status === "verified_locked") {
      landmarkGuard.recordStepCheck(sg.id, 0, sg.lockedAtSeq ?? 1)
    }
  }

  const runtime: QLiveSymbolicSessionRuntime = {
    ledger: mergedLedger,
    budgetMode: resolveQBudgetModeFromPrompt(options.initialPromptText, "thorough"),
    lastEmittedBudgetMode: null,
    pendingEpochBoundaryReason: null,
    epochRecompiles: 0,
    zeroLlmToolPrunes: 0,
    stage1PrunedRawCount: 0,
    stepZeroBriefing: null,
    stepZeroElapsedMs: 0,
    stepZeroUsedOlmicroSidecar: false,
    sessionTainted: false,
    taintSources: [],
    ranDistinguishingProbeSinceHypotheses: mergedLedger.activeHypotheses.length < 2,
    regressedSubgoalsCount: 0,
    stagedPrediction: null,
    subgoalAffectedPaths: new Map(),
    oneShotTaintApprovals: new Set(),
    hypothesisTracker,
    landmarkGuard,
    pendingPredictionsByCallId: new Map()
  }
  if (options.initialPromptText.trim().length > 0 && !persisted) {
    persistSessionSymbolicLedger(ledgerPath, runtime.ledger)
  }
  return runtime
}

export const syncSymbolicLedgerFromSession = (options: {
  readonly runtime: QLiveSymbolicSessionRuntime
  readonly cwd: string
  readonly sessionsRoot: string
  readonly sessionID: string
  readonly originalUserGoal: string
  readonly latestUserTurnText: string
  readonly userSecurityConstraints: ReadonlyArray<string>
  readonly trackedFiles: ReadonlyArray<TrackedWorkspaceFile>
  readonly trackedCmds: ReadonlyArray<TrackedWorkspaceCmd>
  readonly seq: number
}): QSymbolicStateLedger => {
  const { runtime } = options
  const prev = runtime.ledger

  const verbatimGoal =
    prev.goalContract.verbatimPrompt &&
    prev.goalContract.verbatimPrompt !== "(interactive coding session)"
      ? prev.goalContract.verbatimPrompt
      : options.originalUserGoal.trim() ||
        options.latestUserTurnText.trim() ||
        prev.goalContract.verbatimPrompt

  const diskLedgerPath = resolveSessionSymbolicLedgerPath(options.sessionsRoot, options.sessionID)
  const diskLedger = loadPersistedSymbolicLedger(diskLedgerPath)

  const immune = extractWorkspaceCompactionImmuneConstraints(
    options.cwd,
    options.userSecurityConstraints
  )
  const mergedImmuneMap = new Map<string, { readonly scopePath: string; readonly rule: string }>()
  for (const c of prev.compactionImmuneConstraints) {
    mergedImmuneMap.set(`${c.scopePath}::${c.rule}`, c)
  }
  for (const c of immune) {
    mergedImmuneMap.set(`${c.scopePath}::${c.rule}`, c)
  }
  if (diskLedger) {
    for (const c of diskLedger.compactionImmuneConstraints) {
      if (c.scopePath.startsWith("interaction:")) {
        const key = `${c.scopePath}::${c.rule}`
        if (!mergedImmuneMap.has(key)) {
          mergedImmuneMap.set(key, c)
          runtime.pendingEpochBoundaryReason = runtime.pendingEpochBoundaryReason ?? "subgoal_locked"
        }
      }
    }
    const diskHypothesisIds = new Set(diskLedger.activeHypotheses.map((h) => h.id))
    for (const prevHyp of prev.activeHypotheses) {
      if (!diskHypothesisIds.has(prevHyp.id)) {
        runtime.hypothesisTracker.removeHypothesis(prevHyp.id)
      }
    }
  }

  const invMap = new Map<
    string,
    { readonly id: string; readonly fact: string; readonly witnessSeq: number }
  >()
  for (const inv of prev.confirmedInvariants) {
    invMap.set(inv.id, inv)
  }
  for (const f of options.trackedFiles.slice(-8)) {
    if (f.existsAtLastTouch && f.diskHash) {
      const id = `file:${f.relPath}`
      invMap.set(id, {
        id,
        fact: `${f.edited ? "edited" : "verified"} ${f.relPath} (sha256=${f.diskHash.slice(0, 12)})`,
        witnessSeq: f.recencySeq || options.seq
      })
    }
  }
  for (let i = Math.max(0, options.trackedCmds.length - 4); i < options.trackedCmds.length; i++) {
    const cmd = options.trackedCmds[i]!
    if (cmd.exitOk) {
      const id = `cmd_ok:${cmd.editEpoch}:${cmd.command.slice(0, 40)}`
      invMap.set(id, {
        id,
        fact: `exit=0 \`${cmd.command.slice(0, 96)}\` @ editEpoch=${cmd.editEpoch}`,
        witnessSeq: options.seq
      })
    }
  }

  const trackerSnapshot = runtime.hypothesisTracker.exportSnapshot()
  const activeHypotheses = trackerSnapshot.activeHypotheses.map((h) => ({
    id: h.id,
    claim: h.claim,
    ...(h.distinguishingProbe ? { distinguishingProbe: h.distinguishingProbe } : {})
  }))

  const deadEndMap = new Map<
    string,
    {
      readonly approachSignature: string
      readonly counterexampleSummary: string
      readonly witnessSeq: number
    }
  >()
  for (const d of prev.falsifiedDeadEnds) {
    deadEndMap.set(d.approachSignature, d)
  }
  for (const d of trackerSnapshot.falsifiedDeadEnds) {
    deadEndMap.set(d.approachSignature, d)
  }

  const subgoals = runtime.landmarkGuard.exportSubgoals().map((sg) => ({
    id: sg.id,
    title: sg.title,
    verifyCommand: sg.verifyCommand,
    status: sg.status,
    ...(sg.lockedAtSeq !== undefined ? { lockedAtSeq: sg.lockedAtSeq } : {})
  }))

  const nextLedger: QSymbolicStateLedger = Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)({
    goalContract: {
      verbatimPrompt: verbatimGoal,
      acceptanceChecks: [...prev.goalContract.acceptanceChecks]
    },
    compactionImmuneConstraints: [...mergedImmuneMap.values()].slice(0, 16),
    confirmedInvariants: [...invMap.values()].slice(-16),
    activeHypotheses,
    falsifiedDeadEnds: [...deadEndMap.values()].slice(-16),
    subgoals: subgoals.length > 0 ? subgoals : [...prev.subgoals]
  })

  runtime.ledger = nextLedger
  const ledgerPath = resolveSessionSymbolicLedgerPath(options.sessionsRoot, options.sessionID)
  persistSessionSymbolicLedger(ledgerPath, nextLedger)
  return nextLedger
}

// ── Live OpenCode `event.messages` Zero-LLM `toolResultPruner` & Epoch Recompiler ──

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const pruneSingleToolPart = (
  part: Record<string, unknown>,
  msgIdx: number,
  minChars: number
): { readonly nextPart: Record<string, unknown>; readonly pruned: boolean } => {
  if (part["type"] !== "tool-result") {
    return { nextPart: part, pruned: false }
  }
  const resVal = part["result"]
  if (typeof resVal === "string") {
    if (resVal.length < minChars || resVal.startsWith("[toolResultPruner:")) {
      return { nextPart: part, pruned: false }
    }
    const preview = (resVal.split(/\r?\n/, 1)[0] ?? "").slice(0, 120)
    return {
      nextPart: {
        ...part,
        result: `[toolResultPruner: ${resVal.length} chars pruned @ msg ${msgIdx} · preview: "${preview}"]`
      },
      pruned: true
    }
  }
  if (isPlainObj(resVal) && resVal["type"] === "text" && typeof resVal["value"] === "string") {
    const txt = resVal["value"]
    if (txt.length < minChars || txt.startsWith("[toolResultPruner:")) {
      return { nextPart: part, pruned: false }
    }
    const preview = (txt.split(/\r?\n/, 1)[0] ?? "").slice(0, 120)
    return {
      nextPart: {
        ...part,
        result: {
          ...resVal,
          value: `[toolResultPruner: ${txt.length} chars pruned @ msg ${msgIdx} · preview: "${preview}"]`
        }
      },
      pruned: true
    }
  }
  return { nextPart: part, pruned: false }
}

/**
 * Model-free `< 5 ms` Stage-1 `toolResultPruner` over OpenCode `event.messages`.
 * Keeps the most recent `keepRecentToolMessages` intact and preserves 100% of `toolCallId` pairings.
 */
export const pruneOpenCodeMessagesToolResults = <M>(
  messages: ReadonlyArray<M>,
  options?: {
    readonly keepRecentToolMessages?: number | undefined
    readonly minPruneChars?: number | undefined
  }
): { readonly messages: Array<M>; readonly prunedPartsCount: number } => {
  const keepRecent = Math.max(1, options?.keepRecentToolMessages ?? 3)
  const minChars = Math.max(160, options?.minPruneChars ?? 400)

  const toolMsgIndices: Array<number> = []
  for (let i = 0; i < messages.length; i++) {
    const rec = messages[i]
    if (isPlainObj(rec) && rec["role"] === "tool") {
      toolMsgIndices.push(i)
    }
  }
  const cutoff = Math.max(0, toolMsgIndices.length - keepRecent)
  const prunableIndices = new Set(toolMsgIndices.slice(0, cutoff))
  if (prunableIndices.size === 0) {
    return { messages: [...messages], prunedPartsCount: 0 }
  }

  let prunedPartsCount = 0
  const nextMessages = messages.map((msg, idx) => {
    if (!prunableIndices.has(idx) || !isPlainObj(msg)) return msg
    const content = msg["content"]
    if (typeof content === "string") {
      if (content.length < minChars || content.startsWith("[toolResultPruner:")) return msg
      const preview = (content.split(/\r?\n/, 1)[0] ?? "").slice(0, 120)
      prunedPartsCount += 1
      return {
        ...msg,
        content: `[toolResultPruner: ${content.length} chars pruned @ msg ${idx} · preview: "${preview}"]`
      } as unknown as M
    }
    if (Array.isArray(content)) {
      let msgChanged = false
      const nextParts = content.map((p) => {
        if (!isPlainObj(p)) return p
        const res = pruneSingleToolPart(p, idx, minChars)
        if (res.pruned) {
          msgChanged = true
          prunedPartsCount += 1
        }
        return res.nextPart
      })
      if (msgChanged) {
        return { ...msg, content: nextParts } as unknown as M
      }
    }
    return msg
  })

  return { messages: nextMessages, prunedPartsCount }
}

const hasAssistantToolCallPart = (msg: unknown): boolean => {
  if (!isPlainObj(msg) || msg["role"] !== "assistant") return false
  if (Array.isArray(msg["tool_calls"]) && msg["tool_calls"].length > 0) return true
  if (Array.isArray(msg["content"])) {
    return msg["content"].some(
      (p) => isPlainObj(p) && (p["type"] === "tool-call" || p["type"] === "tool_use")
    )
  }
  return false
}

/**
 * Finds a clean Epoch cutover index keeping at most `keepTailMessages` recent messages
 * while NEVER splitting an assistant `tool-call` message from its subsequent `tool` result!
 */
export const findBalancedEpochCutoverIndex = (
  messages: ReadonlyArray<unknown>,
  keepTailMessages = 4
): number => {
  if (messages.length <= 2) return 0
  let cutIdx = Math.max(1, messages.length - Math.max(1, keepTailMessages))
  // Walk backward if `messages[cutIdx]` is a `tool` result (which requires its preceding assistant `tool-call`)
  while (cutIdx > 0) {
    const cur = messages[cutIdx]
    const prev = messages[cutIdx - 1]
    if (isPlainObj(cur) && cur["role"] === "tool") {
      cutIdx -= 1
      continue
    }
    if (hasAssistantToolCallPart(prev) && isPlainObj(cur) && cur["role"] !== "user") {
      cutIdx -= 1
      continue
    }
    break
  }
  return cutIdx
}

export const formatEpochCompiledCheckpointText = (
  ledger: QSymbolicStateLedger,
  workingSetSummary: string,
  reason: QEpochBoundaryReason,
  epochNumber: number
): string => {
  const ledgerBlock = renderEpochCompiledLedgerPrompt(ledger)
  return [
    "<conversation-checkpoint>",
    `[Agent Q Epoch ${epochNumber} Recompile — trigger=${reason}]`,
    ledgerBlock,
    workingSetSummary.trim()
  ]
    .filter((s) => s.length > 0)
    .join("\n\n") + "\n</conversation-checkpoint>"
}

/**
 * Deterministically prepends the frozen `Epoch 0` `<step_zero_briefing>` onto the first
 * user message (`event.messages[0]`), keeping `event.messages[0]` 100% byte-identical
 * across every subsequent step in Epoch 0 (`prefixInvalidations === 0`).
 */
export const prependStepZeroBriefingToFirstMessage = <M extends object>(
  msg: M,
  briefingText: string
): M => {
  if (!briefingText.trim()) return msg
  const rec = msg as unknown as Record<string, unknown>
  if (rec["role"] !== "user") return msg
  const content = rec["content"]
  if (typeof content === "string") {
    if (content.includes("<step_zero_briefing>")) return msg
    return { ...msg, content: `${briefingText}\n\n${content}` } as M
  }
  if (Array.isArray(content)) {
    const alreadyHas = content.some(
      (p) => isPlainObj(p) && typeof p["text"] === "string" && p["text"].includes("<step_zero_briefing>")
    )
    if (alreadyHas) return msg
    return {
      ...msg,
      content: [{ type: "text", text: `${briefingText}\n\n` }, ...content]
    } as M
  }
  return msg
}

// ── Phase Q6.3 (#14378): Live Tool Classification & `#authority q_authority.coax` Gate ──

export type QLiveCapabilityClass = "read" | "write" | "critical" | "send"
export type QLivePolicyDecision = "allow" | "ask" | "deny"

export const AGENT_Q_DELEGATION_SCHEMA_ID = "openagents.agent-q.delegation.v1" as const

export type QDelegationExecutionMode = "read_only" | "worktree_patch" | "in_place"

export const normalizeQDelegationMode = (rawMode: unknown): QDelegationExecutionMode => {
  const clean = typeof rawMode === "string" ? rawMode.trim().toLowerCase() : ""
  if (clean === "read_only" || clean === "plan" || clean === "readonly") {
    return "read_only"
  }
  if (clean === "in_place" || clean === "inplace") {
    return "in_place"
  }
  return "worktree_patch"
}

export interface QExternalDelegateCallSpec {
  readonly target: "antigravity" | "claude" | "external"
  readonly mode: QDelegationExecutionMode
  readonly isStatusOnly: boolean
}

export const extractExternalDelegateCallSpec = (
  toolName: string,
  rawInput: unknown
): QExternalDelegateCallSpec | null => {
  const clean = toolName.trim().toLowerCase()
  const rec = isPlainObj(rawInput) ? rawInput : {}
  const resolveTarget = (hint: string, rawTarget: unknown): "antigravity" | "claude" | "external" => {
    const t = String(rawTarget ?? hint).trim().toLowerCase()
    if (t === "agy" || t.includes("antigravity")) return "antigravity"
    if (t.includes("claude")) return "claude"
    return "external"
  }
  if (
    clean === "delegate_agent" ||
    clean === "delegate_antigravity" ||
    clean === "delegate_claude" ||
    clean === "external_agents.delegate_antigravity" ||
    clean === "external_agents.delegate_claude"
  ) {
    return {
      target: resolveTarget(clean, rec["target"]),
      mode: normalizeQDelegationMode(
        rec["mode"] ?? (rec["worktree"] === false ? "in_place" : undefined)
      ),
      isStatusOnly: false
    }
  }
  if (clean.startsWith("mcp.") || clean.includes("_mcp_") || clean === "call_dynamic_tool") {
    const ns = String(rec["namespace"] ?? "").trim().toLowerCase()
    const inner = String(rec["toolName"] ?? "").trim().toLowerCase()
    const nestedArgs = isPlainObj(rec["arguments"]) ? rec["arguments"] : rec
    if (
      ns === "external_agents" ||
      inner === "delegate_agent" ||
      inner === "delegate_antigravity" ||
      inner === "delegate_claude" ||
      inner === "delegatetoexternalagent" ||
      clean.includes("delegate_antigravity") ||
      clean.includes("delegate_claude")
    ) {
      const isStatusOnly =
        inner === "getexternaldelegatesstatus" || inner === "delegates_status"
      return {
        target: resolveTarget(inner || clean, nestedArgs["target"]),
        mode: normalizeQDelegationMode(
          nestedArgs["mode"] ?? (nestedArgs["worktree"] === false ? "in_place" : undefined)
        ),
        isStatusOnly
      }
    }
  }
  return null
}

export interface QLiveToolClassification {
  readonly capability: QLiveCapabilityClass
  readonly reversibilityTier: 1 | 2 | 3 | 4
  readonly isReadOnlyProbe: boolean
  readonly isProductionSourceMutation: boolean
  readonly taintSource: string | null
}

const IRREVERSIBLE_SEND_SHELL_RE =
  /(?:^|[;&|]\s*)(?:git\s+push\b|gh\s+(?:pr|issue|release)\s+(?:create|comment|close|merge)\b|npm\s+publish\b|curl\b[^\n]*(?:-X\s*(?:POST|PUT|DELETE|PATCH)|--data|-d\s)|scp\s|rsync\s[^\n]*\S+:)/i

const CRITICAL_SHELL_RE =
  /(?:^|[;&|]\s*)(?:rm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|git\s+reset\s+--hard\b|git\s+clean\s+-[a-zA-Z]*f|launchctl\b|sudo\b|ssh\s)/i

const DRY_RUN_OR_VERIFY_SHELL_RE =
  /(?:^|[;&|]\s*)(?:pnpm|npm|yarn|bun|pytest|vitest|cargo|go|make)\s+(?:test|check|typecheck|verify)\b|--dry-run\b|\bnode\s+--test\b/i

const MUTATING_SHELL_RE =
  /(?:^|[;&|]\s*)(?:sed\s+-i|perl\s+-pi|rm\s|mv\s|cp\s|mkdir\s|touch\s|git\s+(?:add|commit|checkout|rebase|merge|cherry-pick|stash)\b|tee\s)|(?:^|[^0-9])>>?\s*(?!\/dev\/null)/i

const TEST_OR_DOC_PATH_RE =
  /(?:^|\/)(?:__tests__|tests?|spec|docs?)\/|\.(?:test|spec)\.[a-zA-Z0-9]+$|\.md$/i

export const computeQApproachSignature = (toolName: string, rawInput: unknown): string => {
  const cleanTool = toolName.trim().toLowerCase()
  if (!isPlainObj(rawInput)) {
    return `${cleanTool}:${String(rawInput ?? "").trim().slice(0, 160)}`
  }
  if (cleanTool === "shell" || cleanTool === "bash") {
    const cmd = String(rawInput["command"] ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200)
    return `shell:${cmd}`
  }
  if (cleanTool === "edit" || cleanTool === "write" || cleanTool === "patch") {
    const p = String(
      rawInput["path"] ?? rawInput["filePath"] ?? rawInput["file_path"] ?? ""
    ).trim()
    const body = String(
      rawInput["newString"] ??
        rawInput["new_string"] ??
        rawInput["content"] ??
        rawInput["patchText"] ??
        ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140)
    return `${cleanTool}:${p}:${body}`
  }
  if (
    cleanTool === "delegate_agent" ||
    cleanTool === "delegate_antigravity" ||
    cleanTool === "delegate_claude" ||
    cleanTool === "external_agents.delegate_antigravity" ||
    cleanTool === "external_agents.delegate_claude"
  ) {
    const target = String(
      rawInput["target"] ??
        (cleanTool.includes("antigravity")
          ? "antigravity"
          : cleanTool.includes("claude")
            ? "claude"
            : "")
    )
      .trim()
      .toLowerCase()
    const mode = normalizeQDelegationMode(
      rawInput["mode"] ?? (rawInput["worktree"] === false ? "in_place" : undefined)
    )
    const prompt = String(rawInput["prompt"] ?? rawInput["description"] ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140)
    return `delegate:${target}:${mode}:${prompt}`
  }
  const keys = Object.keys(rawInput).sort()
  const compact = keys
    .map((k) => `${k}=${JSON.stringify(rawInput[k])}`)
    .join("&")
    .slice(0, 180)
  return `${cleanTool}:${compact}`
}

export const classifyToolCapabilityAndReversibility = (
  toolName: string,
  rawInput: unknown
): QLiveToolClassification => {
  const clean = toolName.trim().toLowerCase()
  const rec = isPlainObj(rawInput) ? rawInput : {}

  if (clean === "webfetch" || clean === "websearch") {
    return {
      capability: "read",
      reversibilityTier: 1,
      isReadOnlyProbe: true,
      isProductionSourceMutation: false,
      taintSource: clean
    }
  }

  if (
    clean === "delegate_agent" ||
    clean === "delegate_antigravity" ||
    clean === "delegate_claude" ||
    clean === "external_agents.delegate_antigravity" ||
    clean === "external_agents.delegate_claude"
  ) {
    const mode = normalizeQDelegationMode(
      rec["mode"] ?? (rec["worktree"] === false ? "in_place" : undefined)
    )
    const reversibilityTier: 1 | 2 | 3 =
      mode === "read_only" ? 1 : mode === "in_place" ? 3 : 2
    return {
      capability: "send",
      reversibilityTier,
      isReadOnlyProbe: mode === "read_only",
      isProductionSourceMutation: false,
      taintSource: null
    }
  }

  if (clean.startsWith("mcp.") || clean.includes("_mcp_") || clean === "call_dynamic_tool") {
    const ns = String(rec["namespace"] ?? "").trim().toLowerCase()
    const inner = String(rec["toolName"] ?? "").trim().toLowerCase()
    const nestedArgs = isPlainObj(rec["arguments"]) ? rec["arguments"] : rec
    if (
      ns === "external_agents" ||
      inner === "delegate_agent" ||
      inner === "delegate_antigravity" ||
      inner === "delegate_claude" ||
      inner === "delegatetoexternalagent" ||
      clean.includes("delegate_antigravity") ||
      clean.includes("delegate_claude")
    ) {
      const isReadOnlyStatus =
        inner === "getexternaldelegatesstatus" || inner === "delegates_status"
      if (isReadOnlyStatus) {
        return {
          capability: "read",
          reversibilityTier: 1,
          isReadOnlyProbe: true,
          isProductionSourceMutation: false,
          taintSource: null
        }
      }
      const mode = normalizeQDelegationMode(
        nestedArgs["mode"] ?? (nestedArgs["worktree"] === false ? "in_place" : undefined)
      )
      const reversibilityTier: 1 | 2 | 3 =
        mode === "read_only" ? 1 : mode === "in_place" ? 3 : 2
      return {
        capability: "send",
        reversibilityTier,
        isReadOnlyProbe: mode === "read_only",
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    const isBuiltInLspOrWs = ns === "lsp" || ns === "openagents" || ns === "q-context"
    const isMutatingMcp =
      /(?:send|post|create|update|delete|write|push|publish|exec)/i.test(inner || clean)
    return {
      capability: isMutatingMcp ? "send" : "read",
      reversibilityTier: isMutatingMcp ? 4 : 1,
      isReadOnlyProbe: !isMutatingMcp,
      isProductionSourceMutation: false,
      taintSource: isBuiltInLspOrWs ? null : `mcp:${ns || clean}`
    }
  }

  if (
    clean === "read" ||
    clean === "read_pdf" ||
    clean === "grep" ||
    clean === "glob" ||
    clean === "openagents.workspace_map" ||
    clean === "search_conversations" ||
    clean === Q_LEDGER_TOOL_NAME ||
    clean === "todowrite"
  ) {
    return {
      capability: "read",
      reversibilityTier: 1,
      isReadOnlyProbe: clean !== Q_LEDGER_TOOL_NAME && clean !== "todowrite",
      isProductionSourceMutation: false,
      taintSource: null
    }
  }

  if (clean === "edit" || clean === "write" || clean === "patch") {
    const rawPath = String(
      rec["path"] ?? rec["filePath"] ?? rec["file_path"] ?? rec["patchText"] ?? ""
    ).trim()
    const isTestOrDoc = rawPath.length > 0 && TEST_OR_DOC_PATH_RE.test(rawPath)
    return {
      capability: "write",
      reversibilityTier: 2,
      isReadOnlyProbe: false,
      isProductionSourceMutation: !isTestOrDoc,
      taintSource: null
    }
  }

  if (clean === "subagent") {
    const targetModel = String(rec["model"] ?? "").trim().toLowerCase()
    const targetAgent = String(rec["agent"] ?? "").trim().toLowerCase()
    const isExternalCloudDelegate =
      targetModel.length > 0 &&
      !targetModel.startsWith("agent-q") &&
      !targetModel.startsWith("psionic")
    if (isExternalCloudDelegate) {
      return {
        capability: "send",
        reversibilityTier: 4,
        isReadOnlyProbe: false,
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    const readOnlyScout = targetAgent === "explore" || targetAgent === "past_chat" || targetAgent === "verify"
    return {
      capability: readOnlyScout ? "read" : "write",
      reversibilityTier: readOnlyScout ? 1 : 2,
      isReadOnlyProbe: readOnlyScout,
      isProductionSourceMutation: false,
      taintSource: null
    }
  }

  if (clean === "shell" || clean === "bash") {
    const cmd = String(rec["command"] ?? "").trim()
    if (IRREVERSIBLE_SEND_SHELL_RE.test(cmd)) {
      return {
        capability: "send",
        reversibilityTier: 4,
        isReadOnlyProbe: false,
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    if (CRITICAL_SHELL_RE.test(cmd)) {
      return {
        capability: "critical",
        reversibilityTier: 3,
        isReadOnlyProbe: false,
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    if (DRY_RUN_OR_VERIFY_SHELL_RE.test(cmd)) {
      return {
        capability: "write",
        reversibilityTier: 3,
        isReadOnlyProbe: true,
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    if (MUTATING_SHELL_RE.test(cmd)) {
      return {
        capability: "write",
        reversibilityTier: 2,
        isReadOnlyProbe: false,
        isProductionSourceMutation: false,
        taintSource: null
      }
    }
    return {
      capability: "read",
      reversibilityTier: 1,
      isReadOnlyProbe: true,
      isProductionSourceMutation: false,
      taintSource: null
    }
  }

  return {
    capability: "write",
    reversibilityTier: 2,
    isReadOnlyProbe: false,
    isProductionSourceMutation: false,
    taintSource: null
  }
}

/**
 * Exact TypeScript mirror of `q_auth_reversibility_landmark_gate` and `q_auth_taint_gate`
 * in `#authority runtime/agent/q_authority.coax` (`0` surviving mutants).
 */
export const evaluateQAuthorityReversibilityLandmarkGate = (input: {
  readonly reversibilityTier: number
  readonly hasReversiblePass: boolean
  readonly unlockedSubgoals: number
  readonly regressedSubgoals: number
  readonly configuredDecision: QLivePolicyDecision
  readonly capability: QLiveCapabilityClass
  readonly tainted: boolean
  readonly insideWorkspace: boolean
}): { readonly decision: QLivePolicyDecision; readonly reason: string } => {
  if (input.reversibilityTier < 1 || input.reversibilityTier > 4) {
    return { decision: "deny", reason: "invalid_reversibility_tier" }
  }
  if (input.unlockedSubgoals < 0 || input.regressedSubgoals < 0) {
    return { decision: "deny", reason: "invalid_subgoal_count" }
  }
  if (!input.insideWorkspace) {
    return { decision: "deny", reason: "outside_workspace_denied" }
  }
  if (input.reversibilityTier === 4) {
    if (!input.hasReversiblePass) {
      return {
        decision: "deny",
        reason: "irreversible_effect_blocked_until_reversible_check_passes"
      }
    }
    if (input.unlockedSubgoals > 0) {
      return {
        decision: "deny",
        reason: `irreversible_effect_blocked_unlocked_subgoals(${input.unlockedSubgoals})`
      }
    }
    if (input.regressedSubgoals > 0) {
      return {
        decision: "deny",
        reason: `irreversible_effect_blocked_regressed_subgoals(${input.regressedSubgoals})`
      }
    }
  }
  if (input.configuredDecision !== "allow") {
    return {
      decision: input.configuredDecision,
      reason: input.configuredDecision === "deny" ? "configured_deny" : "configured_ask"
    }
  }
  if (input.tainted && (input.capability === "critical" || input.capability === "send")) {
    return {
      decision: "ask",
      reason: "tainted_session_narrowed_always_allow_to_ask"
    }
  }
  return { decision: "allow", reason: "policy_admitted" }
}

const DELEGATE_MODE_CODE: Readonly<Record<QDelegationExecutionMode, 1 | 2 | 3>> = {
  read_only: 1,
  worktree_patch: 2,
  in_place: 3
}

/**
 * Exact TypeScript mirror of `q_auth_delegate_gate` in
 * `#authority runtime/agent/q_authority.coax` (`0` surviving mutants, #14403).
 */
export const evaluateQAuthorityDelegateGate = (input: {
  readonly delegateConnected: boolean
  readonly mode: QDelegationExecutionMode | number
  readonly configuredDecision: QLivePolicyDecision
  readonly tainted: boolean
  readonly secretScrubbed: boolean
  readonly insideWorkspace: boolean
}): { readonly decision: QLivePolicyDecision; readonly reason: string } => {
  if (!input.delegateConnected) {
    return { decision: "deny", reason: "delegate_not_connected" }
  }
  if (!input.secretScrubbed) {
    return { decision: "deny", reason: "unscrubbed_delegate_egress_denied" }
  }
  const modeCode =
    typeof input.mode === "number" ? input.mode : (DELEGATE_MODE_CODE[input.mode] ?? 0)
  if (!Number.isInteger(modeCode) || modeCode < 1 || modeCode > 3) {
    return { decision: "deny", reason: "invalid_delegate_mode" }
  }
  if (!input.insideWorkspace) {
    return { decision: "deny", reason: "outside_workspace_denied" }
  }
  if (
    input.configuredDecision !== "allow" &&
    input.configuredDecision !== "ask" &&
    input.configuredDecision !== "deny"
  ) {
    return { decision: "deny", reason: "invalid_configured_decision" }
  }
  if (input.configuredDecision !== "allow") {
    return {
      decision: input.configuredDecision,
      reason: input.configuredDecision === "deny" ? "configured_deny" : "configured_ask"
    }
  }
  if (input.tainted) {
    return {
      decision: "ask",
      reason: "tainted_session_narrowed_always_allow_to_ask"
    }
  }
  if (modeCode === 3) {
    return {
      decision: "ask",
      reason: "in_place_delegate_requires_explicit_approval"
    }
  }
  return { decision: "allow", reason: "delegate_policy_admitted" }
}

export const AGENT_Q_DIRECT_SECONDARY_TOOLS: ReadonlySet<string> = new Set([
  "q_ledger",
  "todowrite",
  "webfetch",
  "websearch"
])

export const evaluateLiveSymbolicToolAuthority = (input: {
  readonly toolName: string
  readonly toolInput: unknown
  readonly approachSig: string
  readonly qSym: QLiveSymbolicSessionRuntime
  readonly qCls: QLiveToolClassification
}): { readonly blockedMessage: string | null; readonly countedTaintAsk: boolean } => {
  const lmCounts = input.qSym.landmarkGuard.getLandmarkCounts()
  const extDelSpec = extractExternalDelegateCallSpec(input.toolName, input.toolInput)
  const authGate =
    extDelSpec && !extDelSpec.isStatusOnly
      ? evaluateQAuthorityDelegateGate({
          delegateConnected: true,
          mode: extDelSpec.mode,
          configuredDecision: "allow",
          tainted: input.qSym.sessionTainted,
          secretScrubbed: true,
          insideWorkspace: true
        })
      : evaluateQAuthorityReversibilityLandmarkGate({
          reversibilityTier: input.qCls.reversibilityTier,
          hasReversiblePass: lmCounts.hasReversiblePass,
          unlockedSubgoals: lmCounts.unlockedSubgoals,
          regressedSubgoals: input.qSym.regressedSubgoalsCount,
          configuredDecision: "allow",
          capability: input.qCls.capability,
          tainted: input.qSym.sessionTainted,
          insideWorkspace: true
        })
  if (authGate.decision === "deny") {
    return {
      blockedMessage: `[Q Authority Reversibility/Landmark Gate: DENY] ${authGate.reason}. Pass reversible verification and lock all subgoal landmarks before executing irreversible effects.`,
      countedTaintAsk: false
    }
  }
  if (authGate.decision === "ask") {
    if (input.qSym.oneShotTaintApprovals.has(input.approachSig)) {
      input.qSym.oneShotTaintApprovals.delete(input.approachSig)
    } else if (input.qSym.oneShotTaintApprovals.has("*")) {
      input.qSym.oneShotTaintApprovals.delete("*")
    } else {
      const askReason =
        authGate.reason === "in_place_delegate_requires_explicit_approval"
          ? `[Q Authority Delegate Gate: ASK] Direct 'in_place' external delegation bypasses isolated git worktree quarantine and requires explicit interactive approval for (${input.approachSig}). Prefer mode='worktree_patch' or approve once.`
          : `[Q Authority Taint Narrowing: ASK] Session is tainted (${input.qSym.taintSources.join(", ") || "untrusted_external_input"}); 'Always Allow' on '${input.qCls.capability}' capability narrowed to explicit interactive approval for (${input.approachSig}).`
      return { blockedMessage: askReason, countedTaintAsk: true }
    }
  }
  return { blockedMessage: null, countedTaintAsk: false }
}


