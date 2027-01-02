/**
 * Zeratul v0 Ephemeral Crafted Context Compiler (`contextCompiler.ts`).
 *
 * Replaces append-only KV transcript growth with a fresh, laser-focused `1K–4K` token
 * prompt synthesized per round from `ZeratulWorkingMemory`:
 *   - Compact Zeratul execution contract
 *   - `GoalSpec` (objective, acceptance criteria, constraints, steering notes)
 *   - `WorkingMemory` state (epochs, `#13444` read-only streak transition cue, `Flag-Sec` warnings, `Verify` directives)
 *   - Top `Zealot-Evidence` symbol skeletons + recalled code slices (`recall(path, a, b)`)
 *   - `Zealot-MetaAttn` pruned test/build diagnostics
 *   - Minimal phase-selected wire tool subset
 */
import { formatHashline } from "../../tools/workspace/hashline.ts"
import type { ToolWireDefinition } from "../../tools/workspaceTools.ts"
import type { ChatMessage } from "../providers/index.ts"
import { formatVerifiedGreenBanner } from "./controllerGates.ts"
import type { ZeratulPromptGate } from "./promptGate.ts"
import { isWorkspaceMutationGoal, type ZeratulRouteTier } from "./systemOneClient.ts"
import { splitLines } from "./textAndShellSyntax.ts"
import type { ZeratulWorkingMemory } from "./workingMemory.ts"

export type WireToolDefinition = ToolWireDefinition

export const LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS = 4_096
export const DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS = LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS
export const HARD_CEILING_CRAFTED_CONTEXT_TOKENS = 7_950
export const MAX_LOCAL_FILE_SLOTS = 4

export const ZERATUL_LOCAL_SYSTEM_DIRECTIVE = [
  "You are Zeratul, Psionic's local coding agent. Be concise, direct, and factual.",
  "Each round supplies Working Memory and native tools (`read`, `grep`, `glob`, `edit`, `write`, `bash`, `exec_vm`).",
  "Batch read-only calls in parallel; for plain questions, reply directly in markdown without calling tools.",
  "Verify edits with real checks and report observed outcomes."
].join("\n")

export const ON_DEMAND_PLUGIN_TOOL_NAME = "manage_plugins" as const

export const ZERATUL_BARE_SYSTEM_DIRECTIVE = [
  "You are Zeratul running in Bare (weights-only) mode with all plugins and tools disabled.",
  "Be concise, direct, and factual, replying directly in markdown from conversation context.",
  "If a request asks to read files, inspect config, run commands, or edit the workspace, explain plainly that Bare mode has no tools or plugins enabled and the user can enable plugins in the sidebar."
].join("\n")

export const ZERATUL_BARE_PLUGIN_DISCOVERY_DIRECTIVE = [
  "You are Zeratul running in Bare (weights-only) mode with workspace plugins currently disabled, except the on-demand `manage_plugins` tool is available for this turn.",
  "Use `manage_plugins` to inspect plugins (`action: \"list\"`), define/install a new local plugin directly from chat (`action: \"create\"` with `name`, `description`, `instructions`, `skills`, `commands`, or `agents`), uninstall a user-defined plugin (`action: \"delete\"`), or enable/disable/reset plugins (`action: \"enable\"`, `\"disable\"`, `\"reset_defaults\"`, `\"disable_all\"`).",
  "Always call `manage_plugins` instead of guessing plugin IDs or claiming you cannot inspect, define, or enable plugins. Be concise, direct, and factual."
].join("\n")

export const ZERATUL_COMPACT_SYSTEM_DIRECTIVE = ZERATUL_LOCAL_SYSTEM_DIRECTIVE

export function isAuditOrDocumentationGoal(input: {
  readonly objective: string
  readonly targetFiles: ReadonlyArray<string>
  readonly isContainerSession?: boolean | undefined
}): boolean {
  if (input.isContainerSession) return false
  if (input.targetFiles.length > 0) {
    return input.targetFiles.every((f) => {
      const lower = f.toLowerCase()
      return lower.endsWith(".md") || lower.endsWith(".mdx") || lower.startsWith("docs/")
    })
  }
  const lowerObj = input.objective.toLowerCase()
  return lowerObj.includes("docs/") || lowerObj.includes(".md")
}

export function isZeratulContainerOrTBenchContext(input: {
  readonly cwd?: string | undefined
  readonly objective: string
  readonly envSnapshot?: string | undefined
}): boolean {
  const cwd = (input.cwd ?? "").trim()
  if (
    cwd === "/app" ||
    cwd.startsWith("/app/") ||
    cwd === "/workspace" ||
    cwd.startsWith("/workspace/")
  ) {
    return true
  }
  const objLower = input.objective.toLowerCase()
  if (objLower.includes("[terminal-bench") || objLower.includes("/app/")) {
    return true
  }
  if (input.envSnapshot && input.envSnapshot.includes("=== RUNTIMES ===")) {
    return true
  }
  return false
}

const CORE_CODE_TOOLS = new Set([
  "read",
  "read_file",
  "grep",
  "rg",
  "glob",
  "list",
  "ls",
  "edit",
  "edit_file",
  "write",
  "write_file",
  "bash",
  "shell",
  "exec_vm",
  "tassadar"
])

const OPTIONAL_ORCHESTRATION_TOOLS = new Set([
  "agent",
  "ask_user_question",
  "todo_write",
  "todowrite"
])

export const DAYTODAY_FIRST_PARTY_TOOL_NAMES = [
  "daytoday_status",
  "daytoday_set_profile",
  "issue_plan_dag",
  "issue_verify_closure_gate",
  "forensics_scan_transcript",
  "forensics_diff_doc_vs_code",
  "fleet_tpu_probe",
  "fleet_mira_exec",
  "fleet_gcs_ls"
] as const

const DAYTODAY_PLUGIN_TOOL_SET = new Set<string>(DAYTODAY_FIRST_PARTY_TOOL_NAMES)

export function isDayToDayPluginToolName(toolName: string): boolean {
  return DAYTODAY_PLUGIN_TOOL_SET.has(toolName.trim().toLowerCase())
}

export function estimateTextTokensFast(text: string): number {
  if (text.length === 0) return 0
  return Math.ceil(text.length / 3.5)
}

function estimateMessageTokens(msg: ChatMessage): number {
  const base = estimateTextTokensFast(typeof msg.content === "string" ? msg.content : "")
  const toolCallsExtra =
    msg.toolCalls && msg.toolCalls.length > 0
      ? msg.toolCalls.reduce(
          (sum, tc) => sum + estimateTextTokensFast(tc.name) + estimateTextTokensFast(tc.arguments) + 8,
          0
        )
      : 0
  return base + toolCallsExtra + 6
}

export function compactZeratulToolDescription(description: string): string {
  const firstLine = splitLines(description)[0]?.trim() ?? description.trim()
  if (firstLine.length <= 220) return firstLine
  return `${firstLine.slice(0, 217).trimEnd()}...`
}

export function compactWireToolForZeratul(tool: WireToolDefinition): WireToolDefinition {
  const compact = compactZeratulToolDescription(tool.description)
  return compact === tool.description ? tool : { ...tool, description: compact }
}

export function selectToolsForZeratulPhase(
  allTools: ReadonlyArray<WireToolDefinition>,
  options: {
    readonly route: ZeratulRouteTier
    readonly allowEscalationTool?: boolean | undefined
    readonly maxTools?: number | undefined
  }
): ReadonlyArray<WireToolDefinition> {
  if (allTools.length <= 8) return allTools.map(compactWireToolForZeratul)
  const maxTools = options.maxTools ?? 9
  const picked: Array<WireToolDefinition> = []
  const seen = new Set<string>()

  for (const tool of allTools) {
    const lower = tool.name.toLowerCase()
    if (CORE_CODE_TOOLS.has(lower)) {
      picked.push(compactWireToolForZeratul(tool))
      seen.add(tool.name)
    }
  }

  for (const tool of allTools) {
    const lower = tool.name.toLowerCase()
    if (
      (DAYTODAY_PLUGIN_TOOL_SET.has(lower) || lower === ON_DEMAND_PLUGIN_TOOL_NAME) &&
      !seen.has(tool.name)
    ) {
      picked.push(compactWireToolForZeratul(tool))
      seen.add(tool.name)
    }
  }

  const effectiveMaxTools =
    options.maxTools !== undefined ? options.maxTools : Math.max(maxTools, picked.length)

  if (options.allowEscalationTool) {
    for (const tool of allTools) {
      if (tool.name.toLowerCase() === "agent" && !seen.has(tool.name)) {
        picked.push(compactWireToolForZeratul(tool))
        seen.add(tool.name)
      }
    }
  }

  for (const tool of allTools) {
    if (picked.length >= effectiveMaxTools) break
    if (seen.has(tool.name)) continue
    if (OPTIONAL_ORCHESTRATION_TOOLS.has(tool.name.toLowerCase())) {
      picked.push(compactWireToolForZeratul(tool))
      seen.add(tool.name)
    }
  }

  if (picked.length === 0) {
    return allTools.slice(0, effectiveMaxTools).map(compactWireToolForZeratul)
  }
  return picked.slice(0, effectiveMaxTools)
}

function capCharsToTokens(text: string, maxTokens: number, headFraction = 0.65): string {
  const maxChars = Math.max(0, Math.floor(maxTokens * 3.3))
  if (text.length <= maxChars) return text
  if (maxChars < 80) return text.slice(0, maxChars)
  const clampedHead = Math.min(0.9, Math.max(0.5, headFraction))
  const head = Math.floor(maxChars * clampedHead)
  const tail = Math.max(0, maxChars - head - 28)
  return `${text.slice(0, head)}\n...[trimmed]...\n${text.slice(text.length - tail)}`
}

export interface CompileZeratulRoundContextInput {
  readonly memory: ZeratulWorkingMemory
  readonly promptGate?: ZeratulPromptGate | undefined
  readonly cwd?: string | undefined
  readonly nowDateIso?: string | undefined
  readonly baseSystemInstruction?: string | undefined
  readonly route: ZeratulRouteTier
  readonly roundIndex: number
  readonly maxCraftedTokens?: number | undefined
  readonly appendEquivalentMessages?: ReadonlyArray<ChatMessage> | undefined
  readonly priorTurnTailSummary?: string | undefined
  readonly activePluginToolNames?: ReadonlyArray<string> | undefined
  readonly selectedToolNames?: ReadonlyArray<string> | undefined
  /** Total tools enabled in the session prior to per-round action-gate pruning (`0` = true Bare mode). */
  readonly availableToolCount?: number | undefined
}

const WORKSPACE_CONTRACT_TOKENS: ReadonlyArray<string> = [
  "worktree",
  "origin/main",
  "never edit",
  "co-authored-by",
  "agent:",
  "<workspace_instructions",
  "core product",
  "bypasspermissions",
  "never --no-verify",
  "no-verify"
]

function hasWorkspaceContractMarker(text: string): boolean {
  const lower = text.toLowerCase()
  return WORKSPACE_CONTRACT_TOKENS.some((tok) => lower.includes(tok))
}

export function extractCompactWorkspaceContractHint(
  baseSystemInstruction: string | undefined,
  maxTokens = 280
): string {
  const trimmed = baseSystemInstruction?.trim() ?? ""
  if (trimmed.length === 0) return ""
  if (
    !trimmed.includes("<workspace_instructions") &&
    !trimmed.includes("AGENTS.md") &&
    !hasWorkspaceContractMarker(trimmed)
  ) {
    return capCharsToTokens(trimmed, maxTokens)
  }
  const picked: Array<string> = []
  const seen = new Set<string>()
  for (const rawLine of splitLines(trimmed)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("<") || line.startsWith("</")) continue
    if (!hasWorkspaceContractMarker(line)) continue
    const clean = line.length > 260 ? `${line.slice(0, 257).trimEnd()}...` : line
    if (!seen.has(clean)) {
      seen.add(clean)
      picked.push(clean)
      if (picked.length >= 6) break
    }
  }
  if (picked.length === 0) {
    return capCharsToTokens(trimmed, maxTokens)
  }
  return capCharsToTokens(`Workspace contract:\n${picked.join("\n")}`, maxTokens)
}

export interface CompiledZeratulRoundContext {
  readonly systemPrompt: string
  readonly messages: ReadonlyArray<ChatMessage>
  readonly craftedContextTokens: number
  readonly appendEquivalentTokens: number
  readonly savedTokensVsAppend: number
  readonly stableTaskUserPrefix: string
  readonly volatileAfterTaskSuffix: string
  readonly stableWithSlicesUserPrefix?: string | undefined
  readonly volatileAfterSlicesSuffix?: string | undefined
}

export function compileZeratulRoundContext(
  input: CompileZeratulRoundContextInput
): CompiledZeratulRoundContext {
  const targetMaxTokens = Math.min(
    HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
    Math.max(768, input.maxCraftedTokens ?? DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS)
  )

  const goalForDirective = input.memory.getGoalSpec()
  const isContainerSession = isZeratulContainerOrTBenchContext({
    cwd: input.cwd,
    objective: goalForDirective.objective,
    envSnapshot: input.memory.getEnvironmentSnapshot()
  })
  const isBareNoTools =
    input.availableToolCount !== undefined
      ? input.availableToolCount === 0
      : input.selectedToolNames !== undefined && input.selectedToolNames.length === 0
  const isBarePluginOnly =
    input.selectedToolNames !== undefined &&
    input.selectedToolNames.length === 1 &&
    input.selectedToolNames[0] === ON_DEMAND_PLUGIN_TOOL_NAME &&
    (input.availableToolCount === undefined || input.availableToolCount <= 1)
  const baseDirective = isBareNoTools
    ? ZERATUL_BARE_SYSTEM_DIRECTIVE
    : isBarePluginOnly
      ? ZERATUL_BARE_PLUGIN_DISCOVERY_DIRECTIVE
      : ZERATUL_LOCAL_SYSTEM_DIRECTIVE
  const dateIso = (input.nowDateIso?.trim() || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const envHeader = [
    `Date: ${dateIso}`,
    ...(input.cwd ? [`Workspace: ${input.cwd}`] : [])
  ].join("\n")
  const customHint = extractCompactWorkspaceContractHint(input.baseSystemInstruction, 280)
  const activePluginToolsHint =
    input.activePluginToolNames && input.activePluginToolNames.length > 0
      ? `Active plugin tools: ${input.activePluginToolNames.join(", ")}`
      : ""
  const systemPrompt = [baseDirective, activePluginToolsHint, envHeader, customHint]
    .filter((s) => s.length > 0)
    .join("\n\n")

  const systemTokens = estimateTextTokensFast(systemPrompt) + 12
  let remainingBudget = Math.max(400, targetMaxTokens - systemTokens - 48)

  const sections: Array<string> = []
  const taggedSections: Array<{ readonly header: string; readonly block: string }> = []
  const pushBoundedSection = (header: string, body: string, maxSectionTokens: number): void => {
    const trimmed = body.trim()
    if (trimmed.length === 0 || remainingBudget <= 32) return
    const alloc = Math.min(remainingBudget, maxSectionTokens)
    const block = `[${header}]\n${capCharsToTokens(trimmed, alloc)}`
    const used = estimateTextTokensFast(block) + 4
    if (used > remainingBudget && sections.length > 0) {
      const tighter = `[${header}]\n${capCharsToTokens(trimmed, Math.max(24, remainingBudget - 12))}`
      sections.push(tighter)
      taggedSections.push({ header, block: tighter })
      remainingBudget = Math.max(0, remainingBudget - estimateTextTokensFast(tighter) - 4)
      return
    }
    sections.push(block)
    taggedSections.push({ header, block })
    remainingBudget = Math.max(0, remainingBudget - used)
  }

  // =========================================================================
  // PHASE A — BYTE-IDENTICAL STATIC ROUND-0 PREFIX (maximizes local KV cache)
  // =========================================================================

  // 1. GoalSpec (highest priority, never dropped; never duplicate bullets already verbatim in `goal.objective`)
  const goal = input.memory.getGoalSpec()
  const goalLines = [goal.objective]
  const extraAcceptance = goal.acceptanceCriteria.filter((c) => !goal.objective.includes(c))
  if (extraAcceptance.length > 0) {
    goalLines.push(
      "Acceptance:",
      ...extraAcceptance.map((c) => `- ${c}`)
    )
  }
  const extraConstraints = goal.constraints.filter((c) => !goal.objective.includes(c))
  if (extraConstraints.length > 0) {
    goalLines.push(
      "Constraints:",
      ...extraConstraints.map((c) => `- ${c}`)
    )
  }
  if (goal.steeringNotes.length > 0) {
    goalLines.push(
      "Live Steering:",
      ...goal.steeringNotes.map((n) => `- ${n}`)
    )
  }
  pushBoundedSection("GoalSpec", goalLines.join("\n"), Math.min(1_200, Math.floor(remainingBudget * 0.42)))

  // 2. Step-0 Container / Workspace Environment Snapshot (constant budget so prefix snapshot stays byte-identical across all rounds)
  const envSnapshot = input.memory.getEnvironmentSnapshot()
  if (envSnapshot) {
    pushBoundedSection("EnvironmentSnapshot", envSnapshot, 260)
  }

  // 3. Prior Conversation Context (dedicated budget so long/interrupted prior user requests survive follow-ups like "go")
  if (input.priorTurnTailSummary) {
    pushBoundedSection(
      "PriorSessionContext",
      `PriorSessionContext: ${input.priorTurnTailSummary}`,
      Math.min(520, Math.max(200, Math.floor(remainingBudget * 0.25)))
    )
  }

  // 4. Frozen Round-0 S1 Workspace Index (`oa.zealot.evidence.v3.7` top ranked files — never mutates mid-turn)
  const round0Index = isBareNoTools || isBarePluginOnly ? [] : input.memory.getRound0WorkspaceIndex()
  if (round0Index.length > 0 && remainingBudget > 180) {
    pushBoundedSection("WorkspaceIndex", round0Index.join(", "), 120)
  }

  // 5. Bounded Top-4 FileSlots (`RecalledFileSlices`) — ordered monotonically by first insertion order
  // so Round-0 pre-fetched files stay at byte offset 0 across Rounds 1..N (preserving >= 70% KV-prefix cache!).
  const rawCachedFiles = [...input.memory.listCachedFiles()].sort((a, b) => {
    const recency = b.lastRecalledAtRound - a.lastRecalledAtRound
    if (recency !== 0) return recency
    return (a.firstRecalledOrder ?? Number.MAX_SAFE_INTEGER) - (b.firstRecalledOrder ?? Number.MAX_SAFE_INTEGER)
  })
  const seenFileShas = new Set<string>()
  const dedupedCachedFiles = rawCachedFiles.filter((f) => {
    if (seenFileShas.has(f.sha256)) return false
    seenFileShas.add(f.sha256)
    return true
  })
  const cachedFiles = dedupedCachedFiles
    .slice(0, MAX_LOCAL_FILE_SLOTS)
    .sort(
      (a, b) =>
        (a.firstRecalledOrder ?? Number.MAX_SAFE_INTEGER) -
        (b.firstRecalledOrder ?? Number.MAX_SAFE_INTEGER)
    )
  if (cachedFiles.length > 0 && remainingBudget > 220) {
    const sliceBlocks: Array<string> = []
    const recentOutputsPending = input.memory.getRecentToolOutputs().length > 0
    const reserveForEvidenceAndTail = Math.min(900, Math.floor(remainingBudget * 0.34))
    const slicePool = Math.max(240, remainingBudget - reserveForEvidenceAndTail)
    const maxSliceSectionTokens = recentOutputsPending
      ? Math.min(2_400, Math.max(240, Math.floor(slicePool * 0.85)))
      : Math.min(2_800, Math.max(240, slicePool))
    // Keep per-slot cap deterministic (`<= 600` tokens per pre-fetched/recalled file slot) so
    // adding a 2nd/3rd slot never shrinks/rewrites slot #1's bytes and invalidates KV cache!
    const perSlotCap = Math.min(620, Math.max(180, Math.floor(maxSliceSectionTokens / Math.max(1, cachedFiles.length))))
    for (let fileIdx = 0; fileIdx < cachedFiles.length; fileIdx += 1) {
      const file = cachedFiles[fileIdx]!
      const minRead = file.slicesRead[0]?.startLine ?? 1
      const maxRead =
        file.slicesRead[file.slicesRead.length - 1]?.endLine ?? Math.min(120, file.totalLines)
      const alloc = perSlotCap
      const fullSpanPad = String(Math.max(1, maxRead)).length
      const fullSpanText = file.lines
        .slice(Math.max(0, minRead - 1), Math.min(file.totalLines, maxRead))
        .map((l, idx) => formatHashline(minRead + idx, l, fullSpanPad))
        .join("\n")

      let shownStart = minRead
      let shownEnd = Math.min(file.totalLines, maxRead)
      let bodyText = fullSpanText
      if (estimateTextTokensFast(fullSpanText) > alloc) {
        const focus = file.lastRequestedRange
        shownStart = Math.max(1, focus.startLine)
        shownEnd = Math.min(Math.max(1, file.totalLines), Math.max(shownStart, focus.endLine))
        const focusPad = String(Math.max(1, shownEnd)).length
        const focusedText = file.lines
          .slice(shownStart - 1, shownEnd)
          .map((l, idx) => formatHashline(shownStart + idx, l, focusPad))
          .join("\n")
        bodyText = capCharsToTokens(focusedText, alloc, 0.85)
      }
      const rangesStr = file.slicesRead.map((r) => `${r.startLine}-${r.endLine}`).join(",")
      sliceBlocks.push(
        `File: ${file.path} (sha256:${file.sha256.slice(0, 12)}, lines ${file.totalLines}, showing ${shownStart}-${shownEnd}, read [${rangesStr}])\n${bodyText}`
      )
    }
    pushBoundedSection(
      "RecalledFileSlices",
      `Already loaded in context (answer or edit directly without calling read again on these shown line ranges):\n\n${sliceBlocks.join("\n\n")}`,
      maxSliceSectionTokens
    )
  }

  // =========================================================================
  // PHASE B — MONOTONICALLY APPENDED EVIDENCE RING (`<= 1 KB` compacted items)
  // =========================================================================

  // 6. Recent Compacted Tool Outputs (`EvidenceRing`: bash, grep, glob, list, agent)
  const recentOutputs = input.memory.getRecentToolOutputs()
  const newestOutput = recentOutputs[recentOutputs.length - 1]
  if (recentOutputs.length > 0 && remainingBudget > 160) {
    const shownOutputs = recentOutputs.slice(-4)
    const sectionBudget = Math.min(960, Math.floor(remainingBudget * 0.45))
    const perOutputAlloc = Math.max(140, Math.floor(sectionBudget / shownOutputs.length))
    const outBlocks = shownOutputs.map((o) => {
      const statusStr =
        o.exitCode !== undefined
          ? `exit ${o.exitCode}`
          : o.ok
            ? "ok"
            : "err"
      const lineStats =
        o.rawLineCount > o.keptLineCount
          ? `, kept ${o.keptLineCount}/${o.rawLineCount}L`
          : ""
      return `[r${o.round} ${o.toolName} (${statusStr}${lineStats})] ${o.commandOrTarget}\n${capCharsToTokens(o.prunedOutput, perOutputAlloc, 0.78)}`
    })
    pushBoundedSection("RecentToolOutputs", outBlocks.join("\n---\n"), sectionBudget)
  }

  // 7. Persistent deduplicated VerifiedFacts (survives beyond RecentToolOutputs window, #15107)
  const verifiedFacts = input.memory.getVerifiedFacts()
  if (verifiedFacts.length > 0 && remainingBudget > 140) {
    pushBoundedSection(
      "VerifiedFacts",
      verifiedFacts.map((f) => `- ${f}`).join("\n"),
      Math.min(280, Math.floor(remainingBudget * 0.28))
    )
  }

  // 8. Persistent AttemptedAndFalsified ring buffer (12 concise entries)
  const attempted = input.memory.getAttemptedAndFalsified()
  if (attempted.length > 0 && remainingBudget > 120) {
    pushBoundedSection(
      "AttemptedAndFalsified",
      `Do NOT re-run these already-falsified probes or low-scoring attempts:\n${attempted.map((a) => `- ${a}`).join("\n")}`,
      Math.min(260, Math.floor(remainingBudget * 0.25))
    )
  }

  // =========================================================================
  // PHASE C — VOLATILE PER-ROUND TAIL (kept at end so KV prefix stays cached)
  // =========================================================================

  // 9. Explicit `[AlreadyExecuted]` Anti-Duplicate Ledger (prevents duplicate tool attempts!)
  const executedProbes = input.memory.getExecutedProbeSummaries(12)
  if (executedProbes.length > 0 && remainingBudget > 100) {
    pushBoundedSection(
      "AlreadyExecuted",
      `Already executed at current editEpoch (do NOT repeat identical calls):\n${executedProbes.map((p) => `- ${p}`).join("\n")}`,
      Math.min(220, Math.floor(remainingBudget * 0.25))
    )
  }

  // 10. Working Memory State (epochs, edits, recent steps)
  const verifiedGreenInfo = input.memory.getVerifiedGreenInfo()
  const promptGateSatisfied = input.promptGate ? input.promptGate.isSatisfied() : true
  const latestVerForWm = input.memory.getLatestVerification()
  const wmLines: Array<string> = [
    `Round: ${input.roundIndex + 1} · Route: ${input.route} · EditEpoch: ${input.memory.getEditEpoch()} · VerifyEpoch: ${input.memory.getVerifyEpoch()} · UnverifiedEdits: ${input.memory.hasUnverifiedEdits() ? "yes" : "no"}`
  ]
  if (verifiedGreenInfo && promptGateSatisfied) {
    wmLines.push(formatVerifiedGreenBanner(verifiedGreenInfo))
  } else if (
    input.memory.getEditEpoch() > 0 &&
    !input.memory.hasUnverifiedEdits() &&
    latestVerForWm?.passed
  ) {
    wmLines.push(
      `LastCheckStatus: Post-mutation check v${latestVerForWm.epoch} exited 0 after e${input.memory.getEditEpoch()}. Confirm all GoalSpec output files and criteria are genuinely satisfied before emitting a final answer.`
    )
  }
  const specialistDigest = input.memory.getSystem2SpecialistDigest()
  if (specialistDigest) {
    wmLines.push(`SpecialistVerifiedSummary: ${specialistDigest.slice(0, 1_400)}`)
  }
  const edits = input.memory.getEditHistory()
  if (edits.length > 0) {
    wmLines.push(
      "Edits:",
      ...edits
        .slice(-5)
        .map(
          (e) =>
            `- [e${e.epoch}] ${e.path} (${e.toolName}: +${e.addedLines}/-${e.removedLines}) ${e.diffSummary}`
        )
    )
  }
  const recentTools = input.memory.getRecentToolDigest()
  if (recentTools.length > 0) {
    wmLines.push(
      "RecentSteps:",
      ...recentTools
        .slice(-6)
        .map((t) => `- [r${t.round}] ${t.toolName} (${t.ok ? "ok" : "err"}): ${t.summary}`)
    )
  }
  pushBoundedSection("WorkingMemory", wmLines.join("\n"), 320)

  // 11. Prompt-Derived Acceptance Gate
  if (input.promptGate?.hasActiveContract() && remainingBudget > 80) {
    const gateSummary = input.promptGate.formatForContext(1_250)
    if (gateSummary.length > 0) {
      pushBoundedSection("PromptGate", gateSummary, 320)
    }
  }

  // 12. Urgent Action Directives (Verify rejection, Flag-Sec warnings, #13444 read-only transition cue)
  const urgentLines: Array<string> = []
  const batchInspectionNudge = input.memory.getBatchInspectionNudge()
  if (batchInspectionNudge) {
    urgentLines.push(batchInspectionNudge)
  }
  const preferReadNudge = input.memory.getPreferNativeReadNudge()
  if (preferReadNudge) {
    urgentLines.push(preferReadNudge)
  }
  const preferSearchNudge = input.memory.getPreferNativeSearchNudge()
  if (preferSearchNudge) {
    urgentLines.push(preferSearchNudge)
  }
  const verifyDirective = input.memory.getPendingVerifyDirective()
  if (verifyDirective) {
    urgentLines.push(
      verifyDirective.startsWith("System-Two specialist")
        ? verifyDirective
        : `VERIFY REQUIRED: ${verifyDirective}`
    )
  }
  const roundsSinceS2 = input.memory.getRoundsSinceSystem2Escalation()
  if (
    !verifyDirective &&
    roundsSinceS2 !== undefined &&
    roundsSinceS2 >= 1 &&
    input.memory.isSystem2SpecialistVerifiedComplete() &&
    !input.memory.hasUnverifiedEdits() &&
    input.memory.getLatestVerification()?.passed &&
    promptGateSatisfied
  ) {
    urgentLines.push(
      "SPECIALIST VERIFIED COMPLETE: System-Two specialist completed and verified the solution, and your post-escalation check passed. Emit your concise final summary NOW with NO tool calls."
    )
  }
  const secFindings = input.memory.getActiveSecurityFindings()
  if (secFindings.length > 0) {
    for (const f of secFindings.slice(0, 4)) {
      urgentLines.push(
        `FLAG-SEC (${f.severity.toUpperCase()} · ${f.ruleId}) ${f.path}:${f.lineNumber} -> ${f.excerpt}`
      )
    }
  }
  if (verifiedGreenInfo && promptGateSatisfied) {
    urgentLines.unshift(formatVerifiedGreenBanner(verifiedGreenInfo))
  }
  if (input.memory.getDuplicateOutputStreak() >= 1) {
    const dupDetail = input.memory.getLastDuplicateProbeDetail()
    urgentLines.push(
      dupDetail
        ? `DUPLICATE CALL DETECTED: \`${dupDetail.command}\` already returned identical output in r${dupDetail.priorRound}. Do NOT re-run it — trust [VerifiedFacts] and move to a new step or emit your final reply.`
        : "DUPLICATE CALL DETECTED: Your last command returned identical output to the previous round. Do NOT re-run it — if all GoalSpec requirements are verified clean, respond now with NO tool calls; otherwise execute a different step."
    )
  }
  const readOnlyStreak = input.memory.getConsecutiveReadOnlyRounds()
  const isMutationGoal =
    input.memory.getEditEpoch() > 0 ||
    Boolean(input.promptGate?.hasActiveContract()) ||
    isWorkspaceMutationGoal({
      goalPrompt: goal.objective,
      targetFiles: goal.targetFiles,
      checklistItemCount: goal.acceptanceCriteria.length + goal.constraints.length
    })
  const isAuditGoal = isAuditOrDocumentationGoal({
    objective: goal.objective,
    targetFiles: goal.targetFiles,
    isContainerSession
  })
  if (readOnlyStreak >= 3) {
    if (
      input.memory.getEditEpoch() > 0 &&
      !input.memory.hasUnverifiedEdits() &&
      input.memory.getLatestVerification()?.passed &&
      promptGateSatisfied
    ) {
      urgentLines.push(
        "COMPLETION CUE: Workspace mutations and post-edit verification checks have already passed cleanly. Do not keep re-checking unchanged outputs — remove any temporary files if needed, or emit your concise final summary now with NO tool calls."
      )
    } else if (isMutationGoal && isAuditGoal) {
      if (readOnlyStreak >= 6) {
        const recalledCount = input.memory.listCachedFiles().length
        urgentLines.push(
          recalledCount === 0
            ? `AUDIT TRANSITION CUE: ${readOnlyStreak} read-only rounds executed with 0 recalled source files. Call \`read\` on 2-3 key source/config files to verify your claims directly, then write the audit document via \`write\`.`
            : `AUDIT TRANSITION CUE: ${readOnlyStreak} read-only rounds completed with ${recalledCount} recalled source file(s). Stop repeating exploratory probes and write the requested audit/documentation file via \`write\` now.`
        )
      }
    } else if (isMutationGoal) {
      urgentLines.push(
        `TRANSITION CUE (#13444): ${readOnlyStreak} consecutive read-only rounds executed. Stop repeating exploratory probes and write the solution/script or run verification now.`
      )
    } else if (
      readOnlyStreak >= 4 ||
      (readOnlyStreak >= 2 && input.memory.listCachedFiles().length >= 3)
    ) {
      urgentLines.push(
        `SYNTHESIS CUE: ${readOnlyStreak} read-only exploration rounds completed (${input.memory.listCachedFiles().length} file(s) cached in Working Memory). If every item in the request is verified in [RecalledFileSlices]/[VerifiedFacts] (report exact counts explicitly, including \`0\` for empty searches), stop probing and emit your concise final answer now with NO tool calls (do not create files unless explicitly asked).`
      )
    }
  }
  if (urgentLines.length > 0) {
    pushBoundedSection("Action Directives", urgentLines.join("\n"), 300)
  }

  // 13. Pruned Verification / Diagnostics (MetaAttn) — omit if already identical to newest RecentToolOutputs
  const latestVer = input.memory.getLatestVerification()
  const verAlreadyShown =
    latestVer !== undefined &&
    newestOutput !== undefined &&
    newestOutput.commandOrTarget === latestVer.command &&
    newestOutput.exitCode === latestVer.exitCode
  if (latestVer && !verAlreadyShown && remainingBudget > 80) {
    const verHeader = `Command: ${latestVer.command} -> exit ${latestVer.exitCode} (${latestVer.passed ? "PASS" : latestVer.maskedFailure ? "MASKED_FAIL" : "FAIL"}, kept ${latestVer.keptLineCount}/${latestVer.rawLineCount} lines)`
    pushBoundedSection(
      "VerificationDiagnostics",
      `${verHeader}\n${latestVer.prunedOutput}`,
      Math.min(420, Math.floor(remainingBudget * 0.55))
    )
  }

  // 14. Unread Ranked Candidate Evidence (omitted in Bare mode)
  const evidence = isBareNoTools || isBarePluginOnly ? [] : input.memory.getEvidenceScores()
  if (evidence.length > 0 && remainingBudget > 80) {
    const cachedPaths = new Set(cachedFiles.map((f) => f.path))
    const minEvidenceScore = goal.targetFiles.length > 0 ? 0 : 0.12
    const unreadTop = evidence
      .filter((e) => !cachedPaths.has(e.path) && e.score >= minEvidenceScore)
      .slice(0, 5)
    if (unreadTop.length > 0) {
      const evText = unreadTop
        .map(
          (e) =>
            `- ${e.path} (score ${e.score.toFixed(2)})${e.symbolPreview ? `\n  ${e.symbolPreview.replaceAll("\n", "\n  ")}` : ""}`
        )
        .join("\n")
      pushBoundedSection("RankedCandidateEvidence", evText, remainingBudget)
    }
  }

  // Preserve active image attachments from the current user turn (and any subsequent
  // tool-attached images) so multimodal local endpoints (e.g. Qwen4 with --mmproj) still
  // receive screenshots/images under `zeratul-crafted` context compilation.
  const activeTurnImages: Array<NonNullable<ChatMessage["images"]>[number]> = []
  if (input.appendEquivalentMessages && input.appendEquivalentMessages.length > 0) {
    let lastUserIdx = -1
    for (let i = input.appendEquivalentMessages.length - 1; i >= 0; i -= 1) {
      if (input.appendEquivalentMessages[i]?.role === "user") {
        lastUserIdx = i
        break
      }
    }
    const startIdx = lastUserIdx >= 0 ? lastUserIdx : 0
    for (let i = startIdx; i < input.appendEquivalentMessages.length; i += 1) {
      const imgs = input.appendEquivalentMessages[i]?.images
      if (imgs && imgs.length > 0) {
        for (const img of imgs) {
          activeTurnImages.push(img)
        }
      }
    }
  }

  const userContent = sections.join("\n\n")
  const craftedMessages: ReadonlyArray<ChatMessage> = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: userContent,
      ...(activeTurnImages.length > 0 ? { images: activeTurnImages } : {})
    }
  ]

  let craftedContextTokens = craftedMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
  let finalMessages = craftedMessages

  let wasHardCapped = false
  // Hard cap guarantee: strictly <= targetMaxTokens (< 4K tokens) for arbitrary inputs!
  if (craftedContextTokens > targetMaxTokens) {
    wasHardCapped = true
    const allowedUserTokens = Math.max(128, targetMaxTokens - systemTokens - 16)
    const trimmedUser = capCharsToTokens(userContent, allowedUserTokens)
    finalMessages = [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: trimmedUser,
        ...(activeTurnImages.length > 0 ? { images: activeTurnImages } : {})
      }
    ]
    craftedContextTokens = finalMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
  }

  const appendEquivalentTokens = input.appendEquivalentMessages
    ? input.appendEquivalentMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
    : craftedContextTokens

  const taskPrefixHeaders = new Set(["GoalSpec", "EnvironmentSnapshot", "PriorSessionContext", "WorkspaceIndex"])
  const slicesPrefixHeaders = new Set([
    "GoalSpec",
    "EnvironmentSnapshot",
    "PriorSessionContext",
    "WorkspaceIndex",
    "RecalledFileSlices"
  ])
  const hasRecalledSlices = taggedSections.some((s) => s.header === "RecalledFileSlices")
  const stableTaskUserPrefix = wasHardCapped
    ? ""
    : taggedSections
        .filter((s) => taskPrefixHeaders.has(s.header))
        .map((s) => s.block)
        .join("\n\n")
  const volatileAfterTaskSuffix = wasHardCapped
    ? (finalMessages[1]?.content ?? "")
    : taggedSections
        .filter((s) => !taskPrefixHeaders.has(s.header))
        .map((s) => s.block)
        .join("\n\n")
  const stableWithSlicesUserPrefix =
    !wasHardCapped && hasRecalledSlices
      ? taggedSections
          .filter((s) => slicesPrefixHeaders.has(s.header))
          .map((s) => s.block)
          .join("\n\n")
      : undefined
  const volatileAfterSlicesSuffix =
    !wasHardCapped && hasRecalledSlices
      ? taggedSections
          .filter((s) => !slicesPrefixHeaders.has(s.header))
          .map((s) => s.block)
          .join("\n\n")
      : undefined

  return {
    systemPrompt,
    messages: finalMessages,
    craftedContextTokens,
    appendEquivalentTokens,
    savedTokensVsAppend: Math.max(0, appendEquivalentTokens - craftedContextTokens),
    stableTaskUserPrefix,
    volatileAfterTaskSuffix,
    ...(stableWithSlicesUserPrefix !== undefined ? { stableWithSlicesUserPrefix } : {}),
    ...(volatileAfterSlicesSuffix !== undefined ? { volatileAfterSlicesSuffix } : {})
  }
}
