import crypto from "node:crypto"
import path from "node:path"
import {
  isIgnoredWorkspaceDir
} from "./systemPrompt.ts"
import {
  collectGitDirtyPaths,
  hashFileOnDisk
} from "./workingSetRecall.ts"

// ============================================================================
// 7. ToolPulse Runtime Cueing & Sliding-Window Loop Breaker (`2611.19275`, `#14225`)
// ============================================================================

export const LOOP_WINDOW_SIZE = 16
export const LOOP_CYCLE_LOOKBACK = 12
export const PSIONIC_READ_ONLY_SPIN_CUE_STEPS = 18
export const TURN_STEP_WRAPUP_CUE = 70
export const TURN_STEP_HARD_CAP = 80
export const DUPLICATE_TOOL_HARD_BLOCK_MESSAGE =
  "Duplicate read/command blocked (already executed 2× since last edit with unchanged result). Use the information you already have to edit code now, change strategy, or reply to the user."

export const formatDuplicateToolHardBlockMessage = (priorOutputSnippet?: string): string => {
  const clean = (priorOutputSnippet ?? "").trim()
  if (!clean) return DUPLICATE_TOOL_HARD_BLOCK_MESSAGE
  const bounded = clean.length > 420 ? `${clean.slice(0, 417).trimEnd()}...` : clean
  return `${DUPLICATE_TOOL_HARD_BLOCK_MESSAGE}\n\nPrior observed output from this exact call:\n${bounded}`
}

const normalizeShellCommandForLoopSig = (rawCommand: string): string => {
  let cmd = rawCommand.replace(/\s+/g, " ").trim()
  // Strip outer display-only tail/head/cat/stderr-redirect wrappers so repeated identical
  // inspections with minor pagination tweaks collapse to the same loop signature (#14225).
  let prev = ""
  while (cmd !== prev) {
    prev = cmd
    cmd = cmd
      .replace(/\s+2>&1\s*$/i, "")
      .replace(/\s*\|\s*(?:head|tail)\s+(?:-(?:n|c)\s*\d+|-\d+)\s*$/i, "")
      .replace(/\s*\|\s*(?:head|tail)\s*$/i, "")
      .replace(/\s*\|\s*cat\s*$/i, "")
      .trim()
  }
  return cmd
}

const canonicalizeValueForLoopSig = (val: unknown): unknown => {
  if (typeof val === "string") return val.replace(/\s+/g, " ").trim()
  if (Array.isArray(val)) return val.map(canonicalizeValueForLoopSig)
  if (typeof val === "object" && val !== null) {
    const rec = val as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(rec).sort()) {
      out[k] = canonicalizeValueForLoopSig(rec[k])
    }
    return out
  }
  return val
}

export const canonicalizeToolCallInput = (toolName: string, input: unknown): string => {
  const lowerTool = toolName.trim().toLowerCase()
  if (lowerTool === "shell" || lowerTool === "bash") {
    if (typeof input === "string") {
      return normalizeShellCommandForLoopSig(input)
    }
    if (typeof input === "object" && input !== null) {
      const rec = input as Record<string, unknown>
      const rawCmd = typeof rec["command"] === "string" ? rec["command"] : ""
      if (rawCmd.trim().length > 0) {
        const workdir =
          typeof rec["workdir"] === "string"
            ? rec["workdir"].trim()
            : typeof rec["cwd"] === "string"
              ? rec["cwd"].trim()
              : ""
        const normCmd = normalizeShellCommandForLoopSig(rawCmd)
        return workdir ? `${workdir}::${normCmd}` : normCmd
      }
    }
  }
  try {
    return JSON.stringify(canonicalizeValueForLoopSig(input ?? {}))
  } catch {
    return String(input).replace(/\s+/g, " ").trim()
  }
}

export const computeToolCallSig = (toolName: string, input: unknown): string => {
  const canonical = canonicalizeToolCallInput(toolName, input)
  const lower = toolName.trim().toLowerCase()
  const normTool = lower === "bash" ? "shell" : lower
  return crypto
    .createHash("sha256")
    .update(`${normTool}|${canonical}`)
    .digest("hex")
    .slice(0, 16)
}

export interface ToolCallWindowEntry {
  readonly sig: string
  readonly tool: string
  readonly summary: string
  readonly editEpoch: number
}

export type LoopBreakerAction = "allow" | "warn" | "hard_block" | "fire_loop"

export interface LoopBreakerEvaluation {
  readonly occurrenceNumber: number
  readonly isPeriodicCycle: boolean
  readonly action: LoopBreakerAction
  readonly reason: string
}

/**
 * Evaluates an incoming `(tool, canonicalInput, editEpoch)` call against a sliding window
 * of the last 16 tool calls (`#14225`):
 *   - Catches both strict consecutive repeats (`A, A, A`) and periodic cycles (`A, B, A, B`
 *     or `>= 3` identical calls within the last 12 calls with `editEpoch` unchanged).
 *   - 2nd occurrence -> `"warn"` (append concise cue in `execute.after`)
 *   - 3rd–4th occurrence -> `"hard_block"` (refuse execution in `execute.before`)
 *   - 5th+ occurrence OR 2 consecutive hard blocks -> `"fire_loop"` (halt turn cleanly)
 */
export const evaluateToolCallLoopWindow = (
  window: ReadonlyArray<ToolCallWindowEntry>,
  candidate: ToolCallWindowEntry,
  consecutiveHardBlocks: number
): LoopBreakerEvaluation => {
  const lookback = window.slice(-LOOP_CYCLE_LOOKBACK)
  let priorMatches = 0
  let consecutiveSame = 0
  for (let i = lookback.length - 1; i >= 0; i--) {
    const entry = lookback[i]!
    if (entry.sig === candidate.sig && entry.editEpoch === candidate.editEpoch) {
      priorMatches += 1
    }
  }
  for (let i = window.length - 1; i >= 0; i--) {
    const entry = window[i]!
    if (entry.sig === candidate.sig && entry.editEpoch === candidate.editEpoch) {
      consecutiveSame += 1
    } else {
      break
    }
  }

  const occurrenceNumber = priorMatches + 1

  // Detect periodic cycle (period 2..4) ending in `candidate` with unchanged `editEpoch`
  const seq = [...window, candidate]
  let isPeriodicCycle = false
  for (let period = 2; period <= 4; period++) {
    const needed = period * 2
    if (seq.length < needed) continue
    const tail = seq.slice(seq.length - needed)
    if (tail.some((e) => e.editEpoch !== candidate.editEpoch)) continue
    const distinct = new Set(tail.slice(0, period).map((e) => e.sig))
    if (distinct.size < 2) continue
    let matches = true
    for (let i = period; i < tail.length; i++) {
      if (tail[i]!.sig !== tail[i % period]!.sig) {
        matches = false
        break
      }
    }
    if (matches) {
      isPeriodicCycle = true
      break
    }
  }

  if (occurrenceNumber >= 5) {
    return {
      occurrenceNumber,
      isPeriodicCycle,
      action: "fire_loop",
      reason: `Tool call "${candidate.summary}" repeated ${occurrenceNumber}× within the last ${LOOP_CYCLE_LOOKBACK} calls without any code edit.`
    }
  }

  if (occurrenceNumber >= 3) {
    if (consecutiveHardBlocks >= 1) {
      return {
        occurrenceNumber,
        isPeriodicCycle,
        action: "fire_loop",
        reason: isPeriodicCycle
          ? `Periodic tool-call cycle involving "${candidate.summary}" triggered ${consecutiveHardBlocks + 1} consecutive duplicate hard blocks without progress.`
          : `Repeated tool call "${candidate.summary}" triggered ${consecutiveHardBlocks + 1} consecutive duplicate hard blocks without progress.`
      }
    }
    return {
      occurrenceNumber,
      isPeriodicCycle,
      action: "hard_block",
      reason: isPeriodicCycle
        ? `Periodic cycle detected: "${candidate.summary}" repeated ${occurrenceNumber}× since last edit.`
        : `Duplicate call detected (${consecutiveSame + 1}× consecutive / ${occurrenceNumber}× in window): "${candidate.summary}".`
    }
  }

  if (occurrenceNumber === 2) {
    return {
      occurrenceNumber,
      isPeriodicCycle,
      action: "warn",
      reason: isPeriodicCycle
        ? `Periodic cycle warning: "${candidate.summary}" is repeating an identical inspection since last edit.`
        : `Duplicate call warning: "${candidate.summary}" already ran since last edit.`
    }
  }

  return {
    occurrenceNumber: 1,
    isPeriodicCycle: false,
    action: "allow",
    reason: ""
  }
}

export const computeNormalizedReasoningHash = (reasoningText: string): string => {
  const norm = reasoningText
    .toLowerCase()
    .replace(/\b\d+\b/g, "#")
    .replace(/\s+/g, " ")
    .trim()
  if (norm.length < 24) return ""
  return crypto.createHash("sha256").update(norm.slice(0, 1200)).digest("hex").slice(0, 16)
}

const extractAssistantReasoningFromMessage = (raw: unknown): string => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return ""
  const rec = raw as Record<string, unknown>
  if (rec["role"] !== "assistant") return ""
  if (typeof rec["reasoning_content"] === "string" && rec["reasoning_content"].trim().length > 0) {
    return rec["reasoning_content"]
  }
  if (typeof rec["reasoning"] === "string" && rec["reasoning"].trim().length > 0) {
    return rec["reasoning"]
  }
  const content = rec["content"]
  if (Array.isArray(content)) {
    const parts: Array<string> = []
    for (const part of content) {
      if (typeof part !== "object" || part === null) continue
      const p = part as Record<string, unknown>
      if (p["type"] === "reasoning" || p["type"] === "thinking") {
        const txt = typeof p["text"] === "string" ? p["text"] : typeof p["reasoning"] === "string" ? p["reasoning"] : ""
        if (txt.trim().length > 0) parts.push(txt)
      }
    }
    return parts.join("\n")
  }
  return ""
}

const normalizeReasoningForBlockCompare = (reasoningText: string): string =>
  reasoningText
    .toLowerCase()
    .replace(/\b\d+\b/g, "#")
    .replace(/\s+/g, " ")
    .trim()

const extractReasoningFingerprints = (reasoningText: string): ReadonlySet<string> => {
  const fps = new Set<string>()
  const norm = normalizeReasoningForBlockCompare(reasoningText)
  if (norm.length < 24) return fps
  fps.add(crypto.createHash("sha256").update(norm.slice(0, 1200)).digest("hex").slice(0, 16))
  // Also fingerprint trailing 220-char block and >=110-char paragraphs so prepending
  // "I'm stuck in a read loop..." onto an identical memorized continuation still triggers.
  if (norm.length >= 220) {
    fps.add(
      `tail:${crypto.createHash("sha256").update(norm.slice(-220)).digest("hex").slice(0, 16)}`
    )
  }
  const rawParas = reasoningText.split(/\n\s*\n/)
  for (const para of rawParas) {
    const pNorm = normalizeReasoningForBlockCompare(para)
    if (pNorm.length >= 110) {
      fps.add(
        `para:${crypto.createHash("sha256").update(pNorm.slice(0, 400)).digest("hex").slice(0, 16)}`
      )
    }
  }
  return fps
}

const hasSharedReasoningFingerprint = (
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): boolean => {
  for (const fp of a) {
    if (b.has(fp)) return true
  }
  return false
}

/**
 * Measures cross-turn induction-head reasoning repetition severity across the last 6 assistant
 * messages (`#14226`):
 *   - `0`: no recent repetition
 *   - `1`: latest assistant reasoning matches 1 earlier assistant message in the 6-turn window
 *   - `2`: latest assistant reasoning repeats the immediately preceding assistant turn OR >=2
 *          earlier assistant turns in the window (full hash OR shared paragraph/tail continuation).
 */
export const detectReasoningRepeatSeverity = (messages: ReadonlyArray<unknown>): 0 | 1 | 2 => {
  const recent: Array<{ readonly hash: string; readonly fps: ReadonlySet<string> }> = []
  for (let i = messages.length - 1; i >= 0 && recent.length < 6; i--) {
    const raw = messages[i]
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    if ((raw as Record<string, unknown>)["role"] !== "assistant") continue
    const reasoning = extractAssistantReasoningFromMessage(raw)
    recent.push({
      hash: computeNormalizedReasoningHash(reasoning),
      fps: extractReasoningFingerprints(reasoning)
    })
  }
  if (recent.length < 2) return 0
  const latest = recent[0]!
  if (latest.fps.size === 0) return 0

  let matchCount = 0
  let matchedImmediatePrev = false
  for (let i = 1; i < recent.length; i++) {
    const prior = recent[i]!
    const matched =
      (latest.hash.length > 0 && latest.hash === prior.hash) ||
      hasSharedReasoningFingerprint(latest.fps, prior.fps)
    if (matched) {
      matchCount += 1
      if (i === 1) matchedImmediatePrev = true
    }
  }
  if (matchCount >= 2 || matchedImmediatePrev) return 2
  if (matchCount === 1) return 1
  return 0
}

/**
 * Returns true when recent assistant turns in `messages` exhibit cross-turn reasoning copying
 * (either consecutive or within the last 6 assistant turns, full hash or repeated continuation block).
 */
export const detectConsecutiveReasoningRepeat = (messages: ReadonlyArray<unknown>): boolean =>
  detectReasoningRepeatSeverity(messages) > 0

export const isPotentiallyMutatingShellCommand = (command: string): boolean => {
  const cmd = command.trim()
  if (!cmd) return false
  if (
    /\b(?:python3?|node\s+-e|perl\s+-i|sed\s+-i|tee|mv|cp|rm|touch|patch|git\s+(?:apply|checkout\s+--|restore))\b/i.test(
      cmd
    )
  ) {
    return true
  }
  // Check file redirection (`>` or `>>`) while ignoring `2>&1`, `1>&2`, and `/dev/null`
  const strippedRedirects = cmd
    .replace(/\b[12]?>&\s*[12]\b/g, "")
    .replace(/>>?\s*\/dev\/null\b/g, "")
  return /(?:^|[^0-9&<>=])>>?\s*[^\s&|;>]+/.test(strippedRedirects)
}

export const extractShellTargetPaths = (command: string, cwd: string): Array<string> => {
  if (!command.trim() || !cwd) return []
  const found = new Set<string>()
  const addCandidate = (raw: string) => {
    const cleaned = raw.trim().replace(/^['"]|['"]$/g, "").replace(/[),;:\]]+$/, "")
    if (!cleaned || cleaned.startsWith("-") || cleaned === "/dev/null" || cleaned.includes("://")) return
    if (cleaned.length > 260 || cleaned.includes("\n")) return
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(cwd, cleaned)
    const rel = path.relative(cwd, abs).replace(/\\/g, "/")
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return
    if (isIgnoredWorkspaceDir(rel.split("/")[0] ?? "")) return
    found.add(rel)
  }

  // 1. Shell redirection targets (`> path`, `>> path`) and `tee [-a] path`
  const redirRe = /(?:^|[^0-9&<>=])>>?\s*(['"]?[^\s'"|;&)]+['"]?)/g
  let m: RegExpExecArray | null
  while ((m = redirRe.exec(command)) !== null) {
    addCandidate(m[1]!)
  }
  const teeRe = /\btee(?:\s+-a)?\s+(['"]?[^\s'"|;&)]+['"]?)/g
  while ((m = teeRe.exec(command)) !== null) {
    addCandidate(m[1]!)
  }
  // 2. Quoted path literals with file extensions (covers python3 open("..."), Path("..."), sed -i '...' path, etc.)
  const quotedPathRe = /['"]([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,10})['"]/g
  while ((m = quotedPathRe.exec(command)) !== null) {
    addCandidate(m[1]!)
  }
  // 3. Unquoted relative file paths with extensions
  const barePathRe = /(?:^|[\s=])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,10})(?=$|[\s;|&)])/g
  while ((m = barePathRe.exec(command)) !== null) {
    addCandidate(m[1]!)
  }

  return [...found].slice(0, 32)
}

export interface ShellMutationSnapshot {
  readonly dirtyPaths: ReadonlySet<string>
  readonly fileStates: ReadonlyMap<string, { readonly exists: boolean; readonly hash: string }>
}

export const captureShellMutationSnapshot = (opts: {
  readonly cwd: string
  readonly command: string
  readonly trackedRelPaths: ReadonlyArray<string>
}): ShellMutationSnapshot => {
  const dirtyList = collectGitDirtyPaths(opts.cwd).map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""))
  const dirtyPaths = new Set(dirtyList)
  const candidates = new Set<string>()
  for (const p of dirtyList.slice(0, 64)) candidates.add(p)
  for (const p of opts.trackedRelPaths.slice(0, 64)) {
    candidates.add(p.replace(/\\/g, "/").replace(/^\.\//, ""))
  }
  for (const p of extractShellTargetPaths(opts.command, opts.cwd)) {
    candidates.add(p)
  }

  const fileStates = new Map<string, { readonly exists: boolean; readonly hash: string }>()
  for (const rel of candidates) {
    if (!rel) continue
    const abs = path.resolve(opts.cwd, rel)
    fileStates.set(rel, hashFileOnDisk(abs))
  }
  return { dirtyPaths, fileStates }
}

/**
 * Compares post-shell workspace state against a pre-command snapshot + session-start dirty
 * baseline (`#14227`) to identify files actually created or modified by a `shell` command
 * without false-positiving on unrelated pre-existing dirty files.
 */
export const detectShellModifiedFiles = (opts: {
  readonly cwd: string
  readonly command: string
  readonly before: ShellMutationSnapshot
  readonly initialDirtyPaths: ReadonlySet<string>
}): Array<string> => {
  const afterDirtyList = collectGitDirtyPaths(opts.cwd).map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""))
  const checkSet = new Set<string>(opts.before.fileStates.keys())
  for (const p of afterDirtyList.slice(0, 64)) checkSet.add(p)
  for (const p of extractShellTargetPaths(opts.command, opts.cwd)) checkSet.add(p)

  const modified: Array<string> = []
  for (const rel of checkSet) {
    if (!rel) continue
    const abs = path.resolve(opts.cwd, rel)
    const afterState = hashFileOnDisk(abs)
    const beforeState = opts.before.fileStates.get(rel)
    if (beforeState) {
      if (afterState.exists && (!beforeState.exists || afterState.hash !== beforeState.hash)) {
        modified.push(rel)
      }
    } else if (afterState.exists && !opts.before.dirtyPaths.has(rel) && !opts.initialDirtyPaths.has(rel)) {
      modified.push(rel)
    }
  }
  return modified
}

export const isGoalModePrompt = (promptText: string): boolean => {
  const trimmed = promptText.trim()
  if (!trimmed) return false
  return /^\/goal\b/i.test(trimmed) || trimmed.includes("[GOAL_COMPLETE]")
}

export const formatFireLoopStatusSummary = (opts: {
  readonly triggerKind?: string | undefined
  readonly reason: string
  readonly editedFiles: ReadonlyArray<string>
  readonly viewedFiles: ReadonlyArray<string>
  readonly toolSteps: number
}): string => {
  const headline =
    opts.triggerKind === "step_cap"
      ? `[FireLoop] Stopped this turn automatically at the per-turn step cap.`
      : `[FireLoop] Stopped this turn automatically to prevent a tool-call loop.`
  const lines: Array<string> = [
    headline,
    `- Reason: ${opts.reason}`,
    `- Steps executed this turn: ${opts.toolSteps}`
  ]
  if (opts.editedFiles.length > 0) {
    lines.push(`- Files edited: ${opts.editedFiles.slice(0, 10).join(", ")}`)
  } else {
    lines.push(`- Files edited: (none)`)
  }
  if (opts.viewedFiles.length > 0) {
    lines.push(`- Files inspected: ${opts.viewedFiles.slice(0, 10).join(", ")}`)
  }
  lines.push(
    opts.triggerKind === "step_cap"
      ? `How would you like to proceed? Reply "continue" to pick up where it left off, or start with /goal for unbounded runs.`
      : `How would you like to proceed? You can narrow the target file/change or supply additional guidance.`
  )
  return lines.join("\n")
}

/**
 * ToolPulse Error Signature for Failure Inertia detection (`arXiv:2611.19275` Eq. 8-9).
 * Picks the first diagnostic line containing error/exception/failed/not found/denied/mismatch,
 * strips digits so shifted line numbers/PIDs still match, and hashes it.
 */
export const computeToolPulseErrorSig = (toolName: string, resultText: string): string => {
  const lines = resultText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return `${toolName}|empty`
  const diagRe = /error|exception|failed|not found|denied|mismatch/i
  const chosen = lines.find((l) => diagRe.test(l)) ?? lines[0]!
  const norm = `${toolName}|${chosen.replace(/[0-9]+/g, "").replace(/\s+/g, " ").slice(0, 220)}`
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 16)
}

