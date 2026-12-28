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
import type { ZeratulWorkingMemory } from "./workingMemory.ts"

export type WireToolDefinition = ToolWireDefinition

export const DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS = 7_500
export const HARD_CEILING_CRAFTED_CONTEXT_TOKENS = 7_950

export const ZERATUL_CONVERSATIONAL_SYSTEM_DIRECTIVE = [
  "You are Zeratul, Psionic's local coding assistant.",
  "Respond concisely and directly in markdown inside this chat reply.",
  "Rules:",
  "1. No workspace tools are attached on this conversational turn — answer directly in plain markdown (tables, code examples, explanations) without creating files or running shell commands.",
  "2. NEVER emit fake `**Tool Call: ...**`, `**Tool Result: ...**`, `<tool_call>`, or raw JSON tool-invocation blocks in prose."
].join("\n")

export const ZERATUL_LOCAL_SYSTEM_DIRECTIVE = [
  "You are Zeratul, Psionic's local System One + PQ4A coding agent.",
  "You respond concisely and tersely like the Protoss commander Zeratul.",
  "Each round gives you a fresh crafted Working Memory context instead of stale chat history.",
  "Rules:",
  "1. Trust [EnvironmentSnapshot], [VerifiedFacts], [RecalledFileSlices], [RecentToolOutputs], and [WorkingMemory] — never re-run identical `ls`/`grep`/`cat` commands or re-read unchanged line ranges already shown.",
  "2. Invoke tools (`read`, `grep`, `glob`, `edit`, `write`, `bash`, `exec_vm`) directly using native tool calls — NEVER output raw JSON tool blocks in text or prose announcing what you are about to do without calling the tool.",
  "3. Prefer native `read`, `grep`, `glob`, `write`, `edit`, and `exec_vm` (deterministic /dev/tassadar verifier for exact byte offsets, C struct ABI layout, checksums, and credit math) over `bash` (`cat`/`head`/`grep -r`/`find`/heredoc `cat >`) so file slices stay cached in Working Memory, `.gitignore` is respected, and `Flag-Sec` / TTSR guards run cleanly. Batch independent `read`/`grep`/`glob` probes in parallel, use `glob` to locate bare filenames, and pass `offset` to `read` when inspecting lines past the first window. Use the repository's configured git identity (never invent fake `git -c user.name=...` authors).",
  "4. Only emit a final text reply without tool calls AFTER all requested output files, services, and self-verification checks pass cleanly (removing any temporary test files before finishing). For audits and counts, report exact numbers explicitly (including `0` when a search finds zero matches) and stop probing once every question item is verified.",,
  "5. Never mask command exit codes (`|| true`, `; :`, `exit 0`), and address every [Action Directives] item."
].join("\n")

export const ZERATUL_COMPACT_SYSTEM_DIRECTIVE = [
  "You are Zeratul, Psionic's local System One + PQ4A coding agent.",
  "You respond concisely and tersely like the Protoss commander Zeratul.",
  "Each round gives you a fresh crafted Working Memory context instead of stale chat history.",
  "Rules:",
  "1. Trust [EnvironmentSnapshot], [RecalledFileSlices], [RecentToolOutputs], and [WorkingMemory] — never re-run identical `ls`/`cat` commands or re-read unchanged line ranges already shown.",
  "2. Invoke tools (`edit`, `write`, `bash`, `read`) directly using native tool calls — NEVER output raw JSON tool blocks in text or prose announcing what you are about to do without calling the tool.",
  "3. For binary/hex/SQLite/multi-DB/spreadsheet/CAD/image-layout/cryptanalysis/LaTeX/optimization tasks, NEVER manually decode byte offsets, guess CAD/library attributes, read individual binary/image files one-by-one, or probe one DB table at a time — write `/tmp/inspect_batch.py` via `write` and execute ONE batch discovery Python script first (dumping all DB schemas/row samples, image metadata, object dir() attributes, or CLI flags in 1 call), then write `/tmp/solve.py` via `write` and execute `python3 /tmp/solve.py` via `bash` (prefer `write` + `python3 /tmp/solve.py` over inline single-line `<<'EOF'` heredocs; always pass `DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends` and `git -c user.name=... -c user.email=...` inline instead of `git config`).",
  "4. Only emit a final text reply without tool calls AFTER all requested output files, services, and self-verification checks pass cleanly (removing any temporary test files before finishing).",
  "5. Never mask command exit codes (`|| true`, `; :`, `exit 0`), and address every [Action Directives] item."
].join("\n")

export function isAuditOrDocumentationGoal(input: {
  readonly objective: string
  readonly targetFiles: ReadonlyArray<string>
  readonly isContainerSession?: boolean | undefined
}): boolean {
  if (input.isContainerSession) return false
  const hasAuditIntent =
    /\b(?:audit|inventory|assessment|review|report|architecture\s+doc|design\s+doc|analyze|analyse)\b/i.test(
      input.objective
    )
  if (!hasAuditIntent) return false
  const targetsDocsOrMarkdown =
    /\bdocs\/|\.(?:md|mdx)\b|write\s+(?:an?\s+)?(?:audit|report|doc|summary|assessment)/i.test(
      input.objective
    ) ||
    input.targetFiles.some((f) => /\.(?:md|mdx)$/i.test(f) || f.startsWith("docs/"))
  return targetsDocsOrMarkdown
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
  if (/\[Terminal-Bench|\bTB\s+\d|\/app\//i.test(input.objective)) {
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

const DAYTODAY_TOOL_CUE_RE =
  /\b(?:daytoday_status|daytoday_set_profile|issue_plan_dag|issue_verify_closure_gate|forensics_scan_transcript|forensics_diff_doc_vs_code|fleet_tpu_probe|fleet_mira_exec|fleet_gcs_ls|daytoday)\b/i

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

const WORKSPACE_OR_CODE_CUE_RE =
  /\b(?:read|open|check|inspect|search|find|grep|glob|list|ls|cat|run|exec|execute|bash|shell|cmd|command|terminal|build|compile|test|verify|lint|typecheck|fix|edit|write|create|add|remove|delete|update|patch|refactor|implement|commit|push|pull|diff|status|log|branch|git|pnpm|npm|bun|node|cargo|python|swift|xcode|coax|file|files|folder|dir|directory|repo|repository|workspace|project|package|version|line|lines|function|class|method|type|interface|bug|error|stack|trace|crash|port|process|pid|server|daemon|endpoint|code|codebase|src|apps|packages|tests|docs|scripts|vendor|zeratul|psionic|zealot|pq4a)\b/i

const FILE_EXT_OR_PATH_CUE_RE =
  /(?:[\\/`]|--[a-z0-9]|\b[a-z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|md|swift|rs|go|coax|sh|yml|yaml|toml|lock|css|html|sql|env|c|h|cpp|m|mm)\b)/i

export function isPureConversationalZeratulPrompt(input: {
  readonly prompt: string
  readonly roundIndex: number
  readonly editEpoch: number
  readonly verifyEpoch: number
  readonly targetFilesCount: number
  readonly hasPromptGateContract: boolean
  readonly cachedFilesCount: number
  readonly recentToolsCount: number
}): boolean {
  if (
    input.roundIndex !== 0 ||
    input.editEpoch > 0 ||
    input.verifyEpoch > 0 ||
    input.targetFilesCount > 0 ||
    input.hasPromptGateContract ||
    input.cachedFilesCount > 0 ||
    input.recentToolsCount > 0
  ) {
    return false
  }
  const trimmed = input.prompt.trim()
  if (trimmed.length === 0 || trimmed.length > 160 || trimmed.includes("\n")) {
    return false
  }
  if (FILE_EXT_OR_PATH_CUE_RE.test(trimmed)) {
    return false
  }
  if (WORKSPACE_OR_CODE_CUE_RE.test(trimmed) || DAYTODAY_TOOL_CUE_RE.test(trimmed)) {
    return false
  }
  return true
}

function compactZeratulToolDescription(description: string): string {
  const firstLine = description.split(/\r?\n/)[0]?.trim() ?? description.trim()
  if (firstLine.length <= 220) return firstLine
  return `${firstLine.slice(0, 217).trimEnd()}...`
}

function compactWireToolForZeratul(tool: WireToolDefinition): WireToolDefinition {
  const compact = compactZeratulToolDescription(tool.description)
  return compact === tool.description ? tool : { ...tool, description: compact }
}

export function selectToolsForZeratulPhase(
  allTools: ReadonlyArray<WireToolDefinition>,
  options: {
    readonly route: ZeratulRouteTier
    readonly allowEscalationTool?: boolean | undefined
    readonly maxTools?: number | undefined
    readonly conversationalOnly?: boolean | undefined
  }
): ReadonlyArray<WireToolDefinition> {
  if (options.conversationalOnly) return []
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
    if (DAYTODAY_PLUGIN_TOOL_SET.has(lower) && !seen.has(tool.name)) {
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
  readonly conversationalOnly?: boolean | undefined
}

const WORKSPACE_CONTRACT_LINE_RE =
  /(?:worktree|origin\/main|never edit|co-authored-by|agent:\s|<workspace_instructions|core product|bypasspermissions|never --no-verify|no-verify)/i

export function extractCompactWorkspaceContractHint(
  baseSystemInstruction: string | undefined,
  maxTokens = 280
): string {
  const trimmed = baseSystemInstruction?.trim() ?? ""
  if (trimmed.length === 0) return ""
  if (
    !trimmed.includes("<workspace_instructions") &&
    !trimmed.includes("AGENTS.md") &&
    !WORKSPACE_CONTRACT_LINE_RE.test(trimmed)
  ) {
    return capCharsToTokens(trimmed, maxTokens)
  }
  const picked: Array<string> = []
  const seen = new Set<string>()
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("<") || line.startsWith("</")) continue
    if (!WORKSPACE_CONTRACT_LINE_RE.test(line)) continue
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
  const baseDirective = input.conversationalOnly
    ? ZERATUL_CONVERSATIONAL_SYSTEM_DIRECTIVE
    : isContainerSession
      ? ZERATUL_COMPACT_SYSTEM_DIRECTIVE
      : ZERATUL_LOCAL_SYSTEM_DIRECTIVE
  const dateIso = (input.nowDateIso?.trim() || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const envHeader = [
    `Date: ${dateIso}`,
    ...(input.cwd ? [`Workspace: ${input.cwd}`] : [])
  ].join("\n")
  const customHint = input.conversationalOnly
    ? ""
    : extractCompactWorkspaceContractHint(input.baseSystemInstruction, 280)
  const activePluginToolsHint =
    !input.conversationalOnly &&
    input.activePluginToolNames &&
    input.activePluginToolNames.length > 0
      ? `Active plugin tools (invoke directly via native tool calls — do NOT grep or read repo source for them): ${input.activePluginToolNames.join(", ")}`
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
  pushBoundedSection("GoalSpec", goalLines.join("\n"), Math.min(1_600, Math.floor(remainingBudget * 0.48)))

  // 2. Urgent Directives (Verify rejection, Flag-Sec warnings, #13444 read-only transition cue)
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
  const promptGateSatisfied = input.promptGate ? input.promptGate.isSatisfied() : true
  if (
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
  const verifiedGreenInfo = input.memory.getVerifiedGreenInfo()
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
      readOnlyStreak >= 6 ||
      (readOnlyStreak >= 4 && input.memory.listCachedFiles().length >= 2)
    ) {
      urgentLines.push(
        `SYNTHESIS CUE: ${readOnlyStreak} read-only exploration rounds completed (${input.memory.listCachedFiles().length} file(s) cached in Working Memory). If every item in the request is verified in [RecalledFileSlices]/[VerifiedFacts] (report exact counts explicitly, including \`0\` for empty searches), stop probing and emit your concise final answer now with NO tool calls (do not create files unless explicitly asked).`
      )
    }
  }
  if (urgentLines.length > 0) {
    pushBoundedSection("Action Directives", urgentLines.join("\n"), 340)
  }

  // 2a. Prompt-Derived Acceptance Gate (Step-0 exact-interface & post-cleanup liveness contract)
  if (input.promptGate?.hasActiveContract()) {
    const gateSummary = input.promptGate.formatForContext(1_250)
    if (gateSummary.length > 0) {
      pushBoundedSection("PromptGate", gateSummary, 400)
    }
  }

  // 2b. Step-0 Container / Workspace Environment Snapshot (constant budget so prefix snapshot stays byte-identical across all rounds)
  const envSnapshot = input.memory.getEnvironmentSnapshot()
  if (envSnapshot) {
    pushBoundedSection("EnvironmentSnapshot", envSnapshot, 260)
  }

  // 2c. Prior Conversation Context (dedicated budget so long/interrupted prior user requests survive follow-ups like "go")
  if (input.priorTurnTailSummary) {
    pushBoundedSection(
      "PriorSessionContext",
      `PriorSessionContext: ${input.priorTurnTailSummary}`,
      Math.min(750, Math.max(220, Math.floor(remainingBudget * 0.35)))
    )
  }

  // 3. Working Memory State (epochs, edits, recent tool outcomes)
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
  pushBoundedSection("WorkingMemory", wmLines.join("\n"), 380)

  // 3b. Persistent deduplicated VerifiedFacts (survives beyond the 3-slot RecentToolOutputs window, #15107)
  const verifiedFacts = input.memory.getVerifiedFacts()
  if (verifiedFacts.length > 0 && remainingBudget > 140) {
    pushBoundedSection(
      "VerifiedFacts",
      verifiedFacts.map((f) => `- ${f}`).join("\n"),
      Math.min(340, Math.floor(remainingBudget * 0.24))
    )
  }

  // 3c. Persistent AttemptedAndFalsified ring buffer (12 concise entries; never evicted by RecentToolOutputs)
  const attempted = input.memory.getAttemptedAndFalsified()
  if (attempted.length > 0 && remainingBudget > 140) {
    pushBoundedSection(
      "AttemptedAndFalsified",
      `Do NOT re-run these already-falsified probes or low-scoring attempts:\n${attempted.map((a) => `- ${a}`).join("\n")}`,
      Math.min(360, Math.floor(remainingBudget * 0.24))
    )
  }

  // 4. Recalled File Slices (placed BEFORE RecentToolOutputs with a guaranteed multi-file floor so source files are NEVER starved into keyhole ping-pong!)
  const rawCachedFiles = [...input.memory.listCachedFiles()].sort(
    (a, b) => b.lastRecalledAtRound - a.lastRecalledAtRound
  )
  const seenFileShas = new Set<string>()
  const cachedFiles = rawCachedFiles.filter((f) => {
    if (seenFileShas.has(f.sha256)) return false
    seenFileShas.add(f.sha256)
    return true
  })
  if (cachedFiles.length > 0 && remainingBudget > 160) {
    const sliceBlocks: Array<string> = []
    const shownFiles = cachedFiles.slice(0, 5)
    const recentOutputsPending = input.memory.getRecentToolOutputs().length > 0
    const maxSliceSectionTokens = recentOutputsPending
      ? Math.min(3_900, Math.max(240, Math.floor(remainingBudget * 0.66)))
      : Math.min(4_600, Math.max(240, Math.floor(remainingBudget * 0.84)))
    const equalShare = Math.max(180, Math.floor(maxSliceSectionTokens / shownFiles.length))
    for (let fileIdx = 0; fileIdx < shownFiles.length; fileIdx += 1) {
      const file = shownFiles[fileIdx]!
      const minRead = file.slicesRead[0]?.startLine ?? 1
      const maxRead =
        file.slicesRead[file.slicesRead.length - 1]?.endLine ?? Math.min(160, file.totalLines)
      const alloc =
        fileIdx === 0 && shownFiles.length > 1
          ? Math.min(2_600, Math.floor(equalShare * 1.42))
          : equalShare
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

  // 5. Recent MetaAttn-Compacted Tool Outputs (bash, grep, glob, list, agent)
  const recentOutputs = input.memory.getRecentToolOutputs()
  const newestOutput = recentOutputs[recentOutputs.length - 1]
  if (recentOutputs.length > 0 && remainingBudget > 140) {
    const shownOutputs = recentOutputs.slice(-3)
    const sectionBudget = Math.min(2_100, Math.floor(remainingBudget * 0.72))
    const newestAlloc =
      shownOutputs.length === 1
        ? sectionBudget
        : Math.max(260, Math.floor(sectionBudget * 0.64))
    const olderAlloc =
      shownOutputs.length > 1
        ? Math.max(120, Math.floor((sectionBudget - newestAlloc) / (shownOutputs.length - 1)))
        : sectionBudget
    const outBlocks = shownOutputs.map((o, idx) => {
      const isNewest = idx === shownOutputs.length - 1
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
      return `[r${o.round} ${o.toolName} (${statusStr}${lineStats})] ${o.commandOrTarget}\n${capCharsToTokens(o.prunedOutput, isNewest ? newestAlloc : olderAlloc, 0.78)}`
    })
    pushBoundedSection("RecentToolOutputs", outBlocks.join("\n---\n"), sectionBudget)
  }

  // 6. Pruned Verification / Diagnostics (MetaAttn) — omit if already identical to newest RecentToolOutputs
  const latestVer = input.memory.getLatestVerification()
  const verAlreadyShown =
    latestVer !== undefined &&
    newestOutput !== undefined &&
    newestOutput.commandOrTarget === latestVer.command &&
    newestOutput.exitCode === latestVer.exitCode
  if (latestVer && !verAlreadyShown && remainingBudget > 100) {
    const verHeader = `Command: ${latestVer.command} -> exit ${latestVer.exitCode} (${latestVer.passed ? "PASS" : latestVer.maskedFailure ? "MASKED_FAIL" : "FAIL"}, kept ${latestVer.keptLineCount}/${latestVer.rawLineCount} lines)`
    pushBoundedSection(
      "VerificationDiagnostics",
      `${verHeader}\n${latestVer.prunedOutput}`,
      Math.min(600, Math.floor(remainingBudget * 0.55))
    )
  }

  const evidence = input.memory.getEvidenceScores()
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
            `- ${e.path} (score ${e.score.toFixed(2)})${e.symbolPreview ? `\n  ${e.symbolPreview.replace(/\n/g, "\n  ")}` : ""}`
        )
        .join("\n")
      pushBoundedSection("RankedCandidateEvidence", evText, remainingBudget)
    }
  }

  const userContent = sections.join("\n\n")
  const craftedMessages: ReadonlyArray<ChatMessage> = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userContent }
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
      { role: "user", content: trimmedUser }
    ]
    craftedContextTokens = finalMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
  }

  const appendEquivalentTokens = input.appendEquivalentMessages
    ? input.appendEquivalentMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
    : craftedContextTokens

  const taskPrefixHeaders = new Set(["GoalSpec", "EnvironmentSnapshot"])
  const slicesPrefixHeaders = new Set(["GoalSpec", "EnvironmentSnapshot", "RecalledFileSlices"])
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
