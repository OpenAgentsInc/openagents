// Peon S1 Fast Talker over a bounded redacted `task_snapshot` (`FX-A4`, M2).
// Classifies mid-turn user input into strict `status | redirect | clarify` without
// exposing full conversation history and without interrupting the active S2 Reasoner on `status`.

import type { PeonCoreWasm } from "../core/peonCoreWasm.ts"
import { maskSecretsAndPieces } from "../core/traceExport.ts"

export const MAX_SNAPSHOT_FACTS = 24
export const MAX_SNAPSHOT_FACT_BYTES = 256

export interface PeonTaskSnapshot {
  readonly repo: string
  readonly activeEngine: string
  readonly activeTool: string | null
  readonly roundIdx: number
  readonly maxRounds: number
  readonly modifiedFiles: ReadonlyArray<string>
  readonly facts: ReadonlyArray<string>
}

export type FastTalkerIntent = "status" | "redirect" | "clarify"

export interface FastTalkerDecision {
  readonly intent: FastTalkerIntent
  readonly reply: string
  readonly interruptReasoner: boolean
  readonly elapsedMs: number
}

export function buildBoundedTaskSnapshot(
  core: PeonCoreWasm,
  input: {
    readonly repo: string
    readonly activeEngine: string
    readonly activeTool: string | null
    readonly roundIdx: number
    readonly maxRounds: number
    readonly modifiedFiles: ReadonlyArray<string>
    readonly rawFacts: ReadonlyArray<string>
  }
): PeonTaskSnapshot {
  const facts: string[] = []
  const emptySecrets = new Set<string>()
  for (const raw of input.rawFacts.slice(-MAX_SNAPSHOT_FACTS)) {
    const clean = maskSecretsAndPieces(raw, core, emptySecrets).slice(0, MAX_SNAPSHOT_FACT_BYTES)
    if (clean.trim()) facts.push(clean)
  }
  return {
    repo: input.repo,
    activeEngine: input.activeEngine,
    activeTool: input.activeTool,
    roundIdx: input.roundIdx,
    maxRounds: input.maxRounds,
    modifiedFiles: input.modifiedFiles.slice(0, 16),
    facts
  }
}

const STATUS_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:status|progress|where are you|what(?:'s| is) (?:happening|the status|peon doing))\b/i,
  /\b(?:which|what)\s+files?\b.*\b(?:edit|touch|read|chang|work)/i,
  /^(?:are you done|how far|still running)\b/i
]

const CLARIFY_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:should we|do you want|which option|prefer|either .* or)\b/i
]

/**
 * Classifies a mid-turn user message against `snapshot` in sub-millisecond time
 * (optionally assisted by a loaded S1 `Zealot-96M` candidate ranker).
 */
export function runFastTalker(
  message: string,
  snapshot: PeonTaskSnapshot,
  zealotStatusScore?: number
): FastTalkerDecision {
  const t0 = performance.now()
  const trimmed = message.trim()
  const isStatusHeuristic =
    STATUS_PATTERNS.some((re) => re.test(trimmed)) ||
    (typeof zealotStatusScore === "number" && zealotStatusScore > 0.65 && trimmed.endsWith("?"))

  if (isStatusHeuristic) {
    const parts: string[] = [
      `Engine: ${snapshot.activeEngine} (round ${snapshot.roundIdx}/${snapshot.maxRounds})`
    ]
    if (snapshot.activeTool) parts.push(`Running: ${snapshot.activeTool}`)
    if (snapshot.modifiedFiles.length > 0) {
      parts.push(`Modified: ${snapshot.modifiedFiles.slice(0, 5).join(", ")}`)
    } else {
      parts.push("Working tree: clean (0 CoW edits yet)")
    }
    if (snapshot.facts.length > 0) {
      parts.push(`Latest: ${snapshot.facts[snapshot.facts.length - 1]}`)
    }
    return {
      intent: "status",
      reply: parts.join(" · "),
      interruptReasoner: false,
      elapsedMs: Math.max(0.1, performance.now() - t0)
    }
  }

  if (CLARIFY_PATTERNS.some((re) => re.test(trimmed))) {
    return {
      intent: "clarify",
      reply: "Clarification queued without blocking the active step.",
      interruptReasoner: false,
      elapsedMs: Math.max(0.1, performance.now() - t0)
    }
  }

  return {
    intent: "redirect",
    reply: "Queued steering redirect for the next step boundary.",
    interruptReasoner: true,
    elapsedMs: Math.max(0.1, performance.now() - t0)
  }
}
