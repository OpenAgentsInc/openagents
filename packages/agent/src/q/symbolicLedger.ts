// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 QSymbolicStateLedger & crash-safe three-stage compaction)
/**
 * Agent Q Typed Symbolic State Ledger, Model-Free `toolResultPruner` & Crash-Safe Compaction
 * (`packages/agent/src/q/symbolicLedger.ts`).
 *
 * Implements `symbolic-reasoning-lessons.md` §2 & Contract 1 + `MASTER_SPEC.md` §4.4:
 * 1. `QSymbolicStateLedger`: Schema-validated structured state (`goalContract`,
 *    `compactionImmuneConstraints`, `confirmedInvariants`, `activeHypotheses`,
 *    `falsifiedDeadEnds`, `subgoals`) carried verbatim across epoch boundaries.
 * 2. `createToolResultPrunerProjection`: Model-free pure projection that masks stale/verbose
 *    tool outputs older than `keepRecentToolResults`, finishing in `< 5 ms` with **zero LLM calls**
 *    when deterministic pruning brings token pressure below threshold.
 * 3. `executeSymbolicCompactionBracket`: Writes `compaction/start` *first*, validates balanced
 *    `tool_calls <-> tool/result` pairing before/after, compiles the Epoch prefix from
 *    `QSymbolicStateLedger`, writes `compaction/summary`, and writes `compaction/end` *last*.
 */
import { Schema } from "effect"
import {
  deriveProjectedMessages,
  type QDerivedChatMessage,
  type QMessageProjection,
  type QSessionEvent
} from "./events.ts"

export const QSymbolicSubgoalStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "verified_locked"
])

export const QSymbolicStateLedgerSchema = Schema.Struct({
  goalContract: Schema.Struct({
    verbatimPrompt: Schema.String,
    acceptanceChecks: Schema.Array(Schema.String)
  }),
  compactionImmuneConstraints: Schema.Array(
    Schema.Struct({
      scopePath: Schema.String,
      rule: Schema.String
    })
  ),
  confirmedInvariants: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      fact: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  activeHypotheses: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      claim: Schema.String,
      distinguishingProbe: Schema.optional(Schema.String)
    })
  ),
  falsifiedDeadEnds: Schema.Array(
    Schema.Struct({
      approachSignature: Schema.String,
      counterexampleSummary: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  subgoals: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      verifyCommand: Schema.String,
      status: QSymbolicSubgoalStatusSchema,
      lockedAtSeq: Schema.optional(Schema.Number)
    })
  )
})
export type QSymbolicStateLedger = typeof QSymbolicStateLedgerSchema.Type

export const createInitialSymbolicStateLedger = (
  verbatimPrompt: string,
  acceptanceChecks: ReadonlyArray<string> = []
): QSymbolicStateLedger =>
  Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)({
    goalContract: {
      verbatimPrompt,
      acceptanceChecks: [...acceptanceChecks]
    },
    compactionImmuneConstraints: [],
    confirmedInvariants: [],
    activeHypotheses: [],
    falsifiedDeadEnds: [],
    subgoals: []
  })

export const renderEpochCompiledLedgerPrompt = (ledger: QSymbolicStateLedger): string => {
  const valid = Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)(ledger)
  const sections: Array<string> = [
    "<q_symbolic_state_ledger>",
    `[GOAL CONTRACT]\n${valid.goalContract.verbatimPrompt}`
  ]
  if (valid.goalContract.acceptanceChecks.length > 0) {
    sections.push(
      `[ACCEPTANCE CHECKS]\n${valid.goalContract.acceptanceChecks.map((c) => `- ${c}`).join("\n")}`
    )
  }
  if (valid.compactionImmuneConstraints.length > 0) {
    sections.push(
      `[COMPACTION-IMMUNE CONSTRAINTS]\n${valid.compactionImmuneConstraints
        .map((c) => `- (${c.scopePath}) ${c.rule}`)
        .join("\n")}`
    )
  }
  if (valid.confirmedInvariants.length > 0) {
    sections.push(
      `[CONFIRMED INVARIANTS]\n${valid.confirmedInvariants
        .map((inv) => `- [${inv.id} @ seq ${inv.witnessSeq}] ${inv.fact}`)
        .join("\n")}`
    )
  }
  if (valid.activeHypotheses.length > 0) {
    sections.push(
      `[ACTIVE HYPOTHESES]\n${valid.activeHypotheses
        .map(
          (h) =>
            `- [${h.id}] ${h.claim}${h.distinguishingProbe ? ` (probe: ${h.distinguishingProbe})` : ""}`
        )
        .join("\n")}`
    )
  }
  if (valid.falsifiedDeadEnds.length > 0) {
    sections.push(
      `[FALSIFIED DEAD ENDS — DO NOT REPEAT]\n${valid.falsifiedDeadEnds
        .map((d) => `- sig="${d.approachSignature}" @ seq ${d.witnessSeq}: ${d.counterexampleSummary}`)
        .join("\n")}`
    )
  }
  if (valid.subgoals.length > 0) {
    sections.push(
      `[MONOTONIC SUBGOALS]\n${valid.subgoals
        .map((g) => `- [${g.status}] ${g.id}: ${g.title} (verify: \`${g.verifyCommand}\`)`)
        .join("\n")}`
    )
  }
  sections.push("</q_symbolic_state_ledger>")
  return sections.join("\n\n")
}

/**
 * Rewinds `QSymbolicStateLedger` to `targetSeq` on `Edit from here` / checkpoint restore
 * (`#14419` Wave T3-N4, `#49964`):
 * - Drops `confirmedInvariants` and `falsifiedDeadEnds` with `witnessSeq > targetSeq` so Agent Q
 *   never hallucinates reverted edits or reverted dead ends as verified facts.
 * - Resets `subgoals` whose `lockedAtSeq > targetSeq` (or whose `id` is in `retiredSubgoalIds`)
 *   back to `"pending"` and removes `lockedAtSeq`.
 * - Preserves `goalContract` and `compactionImmuneConstraints` intact.
 */
export const rewindSymbolicLedgerToSeq = (
  ledger: QSymbolicStateLedger,
  targetSeq: number,
  retiredSubgoalIds?: ReadonlySet<string>
): QSymbolicStateLedger => {
  const valid = Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)(ledger)
  return Schema.decodeUnknownSync(QSymbolicStateLedgerSchema)({
    goalContract: {
      verbatimPrompt: valid.goalContract.verbatimPrompt,
      acceptanceChecks: [...valid.goalContract.acceptanceChecks]
    },
    compactionImmuneConstraints: valid.compactionImmuneConstraints.map((c) => ({ ...c })),
    confirmedInvariants: valid.confirmedInvariants
      .filter((inv) => inv.witnessSeq <= targetSeq)
      .map((inv) => ({ ...inv })),
    activeHypotheses: valid.activeHypotheses.map((h) => ({ ...h })),
    falsifiedDeadEnds: valid.falsifiedDeadEnds
      .filter((d) => d.witnessSeq <= targetSeq)
      .map((d) => ({ ...d })),
    subgoals: valid.subgoals.map((g) => {
      const lockedAfterTarget = g.lockedAtSeq !== undefined && g.lockedAtSeq > targetSeq
      const explicitlyRetired = retiredSubgoalIds?.has(g.id) === true
      if (lockedAfterTarget || explicitlyRetired) {
        return {
          id: g.id,
          title: g.title,
          verifyCommand: g.verifyCommand,
          status: "pending" as const
        }
      }
      return { ...g }
    })
  })
}

export const estimateMessagesTokenCount = (messages: ReadonlyArray<QDerivedChatMessage>): number => {
  let chars = 0
  for (const m of messages) {
    chars += m.content.length + (m.reasoningContent?.length ?? 0)
    for (const tc of m.toolCalls ?? []) {
      chars += tc.name.length + tc.argumentsJson.length
    }
  }
  return Math.ceil(chars / 3.8)
}

export const verifyToolPairingBalance = (messages: ReadonlyArray<QDerivedChatMessage>): boolean => {
  const expectedToolIds = new Set<string>()
  for (const m of messages) {
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        expectedToolIds.add(tc.id)
      }
    } else if (m.role === "tool") {
      if (!m.toolCallId || !expectedToolIds.has(m.toolCallId)) {
        return false
      }
      expectedToolIds.delete(m.toolCallId)
    }
  }
  return expectedToolIds.size === 0
}

export interface ToolResultPrunerOptions {
  readonly keepRecentToolResults?: number | undefined
  readonly minPruneCharLength?: number | undefined
}

/**
 * Pure model-free `toolResultPruner` projection (`< 5 ms`, `0` LLM calls):
 * Replaces verbose older `tool` message bodies (`> minPruneCharLength`) with a compact
 * 1-line digest while preserving `toolCallId` pairing and the most recent `keepRecentToolResults`.
 */
export const createToolResultPrunerProjection = (
  options?: ToolResultPrunerOptions | undefined
): QMessageProjection => {
  const keepRecent = Math.max(1, options?.keepRecentToolResults ?? 4)
  const minChars = Math.max(128, options?.minPruneCharLength ?? 400)

  return (messages) => {
    const toolIndices: Array<number> = []
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]?.role === "tool") {
        toolIndices.push(i)
      }
    }
    const protectedStart = Math.max(0, toolIndices.length - keepRecent)
    const prunableSet = new Set(toolIndices.slice(0, protectedStart))
    if (prunableSet.size === 0) return messages

    return messages.map((msg, idx) => {
      if (!prunableSet.has(idx) || msg.content.length < minChars) {
        return msg
      }
      const firstLine = msg.content.split(/\r?\n/, 1)[0]?.slice(0, 120) ?? ""
      return {
        ...msg,
        content: `[toolResultPruner: ${msg.content.length} chars pruned @ seq ${msg.seq} · preview: "${firstLine}"]`
      }
    })
  }
}

export interface ExecuteCompactionBracketInput {
  readonly compactionId: string
  readonly events: ReadonlyArray<QSessionEvent>
  readonly ledger: QSymbolicStateLedger
  readonly contextTokenLimit: number
  readonly targetPressureRatio?: number | undefined
  readonly keepTailEventCount?: number | undefined
  readonly appendEvent: (ev: QSessionEvent) => void
  readonly simulateCrashBeforeEnd?: boolean | undefined
}

export interface ExecuteCompactionBracketResult {
  readonly action: "none" | "pruned_zero_llm" | "compiled_symbolic_epoch" | "crashed_open_lock"
  readonly tokensBefore: number
  readonly tokensAfter: number
  readonly toolPairingBalancedBefore: boolean
  readonly toolPairingBalancedAfter: boolean
  readonly elapsedMs: number
}

export const executeSymbolicCompactionBracket = (
  input: ExecuteCompactionBracketInput
): ExecuteCompactionBracketResult => {
  const t0 = performance.now()
  const targetRatio = input.targetPressureRatio ?? 0.75
  const budgetCeiling = Math.floor(input.contextTokenLimit * targetRatio)

  const beforeMsgs = deriveProjectedMessages(input.events)
  const toolPairingBalancedBefore = verifyToolPairingBalance(beforeMsgs)
  const tokensBefore = estimateMessagesTokenCount(beforeMsgs)

  if (tokensBefore <= budgetCeiling) {
    return {
      action: "none",
      tokensBefore,
      tokensAfter: tokensBefore,
      toolPairingBalancedBefore,
      toolPairingBalancedAfter: toolPairingBalancedBefore,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100
    }
  }

  // Stage 1: Model-free `toolResultPruner` check (`0` LLM calls if pruning clears threshold!)
  const pruner = createToolResultPrunerProjection({ keepRecentToolResults: 1, minPruneCharLength: 240 })
  const prunedMsgs = deriveProjectedMessages(input.events, [pruner])
  const prunedTokens = estimateMessagesTokenCount(prunedMsgs)
  if (prunedTokens <= budgetCeiling) {
    const balancedAfterPrune = verifyToolPairingBalance(prunedMsgs)
    return {
      action: "pruned_zero_llm",
      tokensBefore,
      tokensAfter: prunedTokens,
      toolPairingBalancedBefore,
      toolPairingBalancedAfter: balancedAfterPrune,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100
    }
  }

  // Stage 2 & 3: Crash-safe `compaction/start .. compaction/summary .. compaction/end` bracket
  let nextSeq = input.events.length > 0 ? Math.max(...input.events.map((e) => e.seq)) + 1 : 1
  const keepTail = Math.max(0, input.keepTailEventCount ?? 2)
  const nonSystemEvents = input.events.filter((e) => e.type !== "system/message")
  const shadowIndex = Math.max(0, nonSystemEvents.length - keepTail - 1)
  // Never split an assistant tool_call from its matching tool/result at the shadow boundary!
  let shadowedThroughSeq = nonSystemEvents[shadowIndex]?.seq ?? 0
  for (let i = shadowIndex; i >= 0; i -= 1) {
    const ev = nonSystemEvents[i]!
    if (ev.type === "assistant/message" && ev.toolCalls && ev.toolCalls.length > 0) {
      shadowedThroughSeq = i > 0 ? nonSystemEvents[i - 1]!.seq : 0
    } else {
      break
    }
  }

  const startEv: QSessionEvent = {
    seq: nextSeq++,
    type: "compaction/start",
    compactionId: input.compactionId,
    upToSeq: shadowedThroughSeq,
    timestampMs: Date.now()
  }
  input.appendEvent(startEv)

  if (input.simulateCrashBeforeEnd) {
    return {
      action: "crashed_open_lock",
      tokensBefore,
      tokensAfter: tokensBefore,
      toolPairingBalancedBefore,
      toolPairingBalancedAfter: toolPairingBalancedBefore,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100
    }
  }

  const renderedLedgerPrompt = renderEpochCompiledLedgerPrompt(input.ledger)
  const summaryEv: QSessionEvent = {
    seq: nextSeq++,
    type: "compaction/summary",
    compactionId: input.compactionId,
    shadowedThroughSeq,
    renderedLedgerPrompt
  }
  input.appendEvent(summaryEv)

  const endEv: QSessionEvent = {
    seq: nextSeq++,
    type: "compaction/end",
    compactionId: input.compactionId,
    timestampMs: Date.now()
  }
  input.appendEvent(endEv)

  const updatedLog = [...input.events, startEv, summaryEv, endEv]
  const afterMsgs = deriveProjectedMessages(updatedLog)
  const toolPairingBalancedAfter = verifyToolPairingBalance(afterMsgs)
  const tokensAfter = estimateMessagesTokenCount(afterMsgs)

  return {
    action: "compiled_symbolic_epoch",
    tokensBefore,
    tokensAfter,
    toolPairingBalancedBefore,
    toolPairingBalancedAfter,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100
  }
}
