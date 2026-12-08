/**
 * OpenAgents Colleague-Mode Communication Engine primitives (#14564, Spec §5).
 *
 * Pure, synchronous, browser-safe Effect v4 schemas & functions providing:
 * 1. The 5-criterion ranked Colleague Rubric (`Point & Stance`, `Context Selection`,
 *    `Economy`, `Voice & Fit`, `Groundedness`).
 * 2. Structured 4-slot Context-Bank prompt envelope builder (`<operator_role>`,
 *    `<active_thread>`, `<context_bank>` capped to 30–40 atomic facts instructing
 *    1–3 high-impact picks, `<colleague_contract>`).
 * 3. Deterministic anti-assistant lint, filler-opener rewriter, ungrounded tool-claim
 *    detector, and communication habit/behavior flagger (`recap`, `group_decision`,
 *    `reflexive_holdoff`, `floats_possibility`, `states_uncertainty`, `new_idea`).
 */
import { Schema } from "effect"

export const DEFAULT_COLLEAGUE_MAX_WORDS = 120
export const DEFAULT_CONTEXT_BANK_MAX_FACTS = 40
export const RECOMMENDED_CONTEXT_BANK_MIN_FACTS = 30
export const MAX_CONTEXT_BANK_FACTS = 40

export const ColleagueRubricCriterionId = Schema.Literals([
  "point_and_stance",
  "context_selection",
  "economy",
  "voice_and_fit",
  "groundedness"
])
export type ColleagueRubricCriterionId = typeof ColleagueRubricCriterionId.Type

export const ColleagueRubricCriterion = Schema.Struct({
  id: ColleagueRubricCriterionId,
  priority: Schema.Number,
  label: Schema.String,
  operationalDefinition: Schema.String,
  antiPatternEliminated: Schema.String
})
export type ColleagueRubricCriterion = typeof ColleagueRubricCriterion.Type

export const COLLEAGUE_RUBRIC_CRITERIA: ReadonlyArray<ColleagueRubricCriterion> = [
  {
    id: "point_and_stance",
    priority: 1,
    label: "Point & Stance",
    operationalDefinition:
      "Does what the exact moment calls for, with confidence calibrated to the Operator's actual role authority.",
    antiPatternEliminated: "Deciding for the group (target <= 10%)"
  },
  {
    id: "context_selection",
    priority: 2,
    label: "Context Selection",
    operationalDefinition:
      "Brings in only the 1–3 facts/caveats that actually change what teammates understand, decide, or do next.",
    antiPatternEliminated: "Dumping 5+ tangential context-bank items (target <= 1.0 extraneous items)"
  },
  {
    id: "economy",
    priority: 3,
    label: "Economy",
    operationalDefinition:
      "Zero padding, zero process narration, zero thread recaps.",
    antiPatternEliminated: "Restating what readers already know (target <= 12%)"
  },
  {
    id: "voice_and_fit",
    priority: 4,
    label: "Voice & Fit",
    operationalDefinition:
      "Matches the team's natural register and the specific channel/audience (#eng vs customer email vs CEO DM).",
    antiPatternEliminated: "Generic corporate/chatbot phrasing and reflexive holdoff (target <= 6%)"
  },
  {
    id: "groundedness",
    priority: 5,
    label: "Groundedness",
    operationalDefinition:
      "Zero invented facts, metrics, file paths, or commitments; explicitly surfaces knowledge gaps.",
    antiPatternEliminated: "Confident hallucination or ungrounded promises"
  }
]

export const AssistantHabitFlag = Schema.Literals([
  "recap",
  "group_decision",
  "reflexive_holdoff"
])
export type AssistantHabitFlag = typeof AssistantHabitFlag.Type

export const ColleagueBehaviorFlag = Schema.Literals([
  "floats_possibility",
  "states_uncertainty",
  "new_idea"
])
export type ColleagueBehaviorFlag = typeof ColleagueBehaviorFlag.Type

export const ColleagueOperatorRoleSlot = Schema.Struct({
  displayName: Schema.String,
  roleTitle: Schema.String,
  mission: Schema.String,
  ownedDomains: Schema.optional(Schema.Array(Schema.String)),
  deferredDomains: Schema.optional(Schema.Array(Schema.String))
})
export type ColleagueOperatorRoleSlot = typeof ColleagueOperatorRoleSlot.Type

export const ColleagueThreadMessage = Schema.Struct({
  authorLabel: Schema.String,
  authorRole: Schema.optional(Schema.String),
  text: Schema.String,
  ts: Schema.optional(Schema.String),
  isOperator: Schema.optional(Schema.Boolean)
})
export type ColleagueThreadMessage = typeof ColleagueThreadMessage.Type

export const ColleagueContextFact = Schema.Struct({
  factId: Schema.optional(Schema.String),
  timestampIso: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  text: Schema.String
})
export type ColleagueContextFact = typeof ColleagueContextFact.Type

export const ColleagueStakeholderOwner = Schema.Struct({
  displayName: Schema.String,
  slackUserId: Schema.optional(Schema.String),
  reviewAuthorityDomains: Schema.Array(Schema.String)
})
export type ColleagueStakeholderOwner = typeof ColleagueStakeholderOwner.Type

export interface ColleagueContextEnvelopeInput {
  readonly operatorRole: ColleagueOperatorRoleSlot
  readonly activeThread: ReadonlyArray<ColleagueThreadMessage>
  readonly contextBank: ReadonlyArray<ColleagueContextFact>
  readonly stakeholderOwners?: ReadonlyArray<ColleagueStakeholderOwner> | undefined
  readonly channelLabel?: string | undefined
  readonly audienceMaxWords?: number | undefined
  readonly maxContextFacts?: number | undefined
  readonly additionalContractRules?: ReadonlyArray<string> | undefined
}

export interface ColleagueContextEnvelope {
  readonly operatorRoleSlot: string
  readonly activeThreadSlot: string
  readonly contextBankSlot: string
  readonly colleagueContractSlot: string
  readonly combinedPrompt: string
  readonly includedFactCount: number
  readonly deduplicatedCount: number
}

const sanitizeSlotLine = (text: string, maxChars: number): string => {
  const compact = text.replace(/\r\n/g, "\n").trim()
  if (compact.length <= maxChars) return compact
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`
}

const normalizeFactKey = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

/**
 * Builds the canonical 4-slot Colleague-Mode context envelope:
 *   1. `<operator_role>` (compact role title, mission, owned vs deferred scope)
 *   2. `<active_thread>` (verbatim thread messages with author roles)
 *   3. `<context_bank>` (up to 30–40 deduplicated timestamped atomic facts, instructing 1–3 picks)
 *   4. `<colleague_contract>` (explicit anti-assistant & role-calibrated constraints)
 */
export const buildColleagueContextEnvelope = (
  input: ColleagueContextEnvelopeInput
): ColleagueContextEnvelope => {
  const maxFacts = Math.max(
    1,
    Math.min(
      MAX_CONTEXT_BANK_FACTS,
      Math.floor(input.maxContextFacts ?? DEFAULT_CONTEXT_BANK_MAX_FACTS)
    )
  )
  const audienceMaxWords = Math.max(
    20,
    Math.floor(input.audienceMaxWords ?? DEFAULT_COLLEAGUE_MAX_WORDS)
  )

  // Slot 1: <operator_role> (compact <= ~200 tokens)
  const roleLines: Array<string> = [
    `Name: ${sanitizeSlotLine(input.operatorRole.displayName, 80)}`,
    `Role: ${sanitizeSlotLine(input.operatorRole.roleTitle, 100)}`,
    `Mission: ${sanitizeSlotLine(input.operatorRole.mission, 260)}`
  ]
  if (input.channelLabel && input.channelLabel.trim().length > 0) {
    roleLines.push(`Surface: ${sanitizeSlotLine(input.channelLabel, 100)}`)
  }
  const owned = (input.operatorRole.ownedDomains ?? []).map((d) => d.trim()).filter(Boolean)
  if (owned.length > 0) {
    roleLines.push(`Owned scope: ${owned.slice(0, 8).join(", ")}`)
  }
  const deferred = (input.operatorRole.deferredDomains ?? []).map((d) => d.trim()).filter(Boolean)
  if (deferred.length > 0) {
    roleLines.push(`Deferred domains (float options, do not decide): ${deferred.slice(0, 8).join(", ")}`)
  }
  const operatorRoleSlot = ["<operator_role>", ...roleLines, "</operator_role>"].join("\n")

  // Slot 2: <active_thread>
  const threadLines: Array<string> =
    input.activeThread.length === 0
      ? ["(No prior messages in thread)"]
      : input.activeThread.map((msg) => {
          const roleSuffix = msg.authorRole ? ` (${msg.authorRole})` : msg.isOperator ? " (Operator)" : ""
          const tsPrefix = msg.ts ? `[${msg.ts}] ` : ""
          return `${tsPrefix}${msg.authorLabel}${roleSuffix}: ${msg.text.trim()}`
        })
  const activeThreadSlot = ["<active_thread>", ...threadLines, "</active_thread>"].join("\n")

  // Slot 3: <context_bank> (deduplicated, timestamped atomic facts up to 30–40)
  const seenKeys = new Set<string>()
  const uniqueFacts: Array<ColleagueContextFact> = []
  let deduplicatedCount = 0
  for (const fact of input.contextBank) {
    const trimmed = fact.text.trim()
    if (trimmed.length === 0) continue
    const key = normalizeFactKey(trimmed)
    if (key.length === 0 || seenKeys.has(key)) {
      deduplicatedCount += 1
      continue
    }
    seenKeys.add(key)
    if (uniqueFacts.length < maxFacts) {
      uniqueFacts.push({ ...fact, text: trimmed })
    }
  }

  const bankLines: Array<string> = [
    "Guidance: Most items below are background; use only the 1–3 facts that materially change what teammates understand, decide, or do next."
  ]
  if (uniqueFacts.length === 0) {
    bankLines.push("(No additional context-bank facts retrieved)")
  } else {
    uniqueFacts.forEach((fact, idx) => {
      const metaParts: Array<string> = []
      if (fact.timestampIso) metaParts.push(fact.timestampIso)
      if (fact.source) metaParts.push(fact.source)
      if (fact.factId) metaParts.push(fact.factId)
      const meta = metaParts.length > 0 ? `[${metaParts.join(" | ")}] ` : ""
      bankLines.push(`${idx + 1}. ${meta}${sanitizeSlotLine(fact.text, 320)}`)
    })
  }
  const contextBankSlot = ["<context_bank>", ...bankLines, "</context_bank>"].join("\n")

  // Slot 4: <colleague_contract>
  const ownerLines = (input.stakeholderOwners ?? [])
    .filter((o) => o.reviewAuthorityDomains.length > 0)
    .slice(0, 8)
    .map((o) => {
      const handle = o.slackUserId ? ` (<@${o.slackUserId}>)` : ""
      return `${o.displayName}${handle}: ${o.reviewAuthorityDomains.join(", ")}`
    })

  const contractRules: Array<string> = [
    "1. Never recap what was just said in <active_thread> or narrate your review process.",
    "2. Bring in only the 1–3 high-impact facts from <context_bank> that change the decision or next step.",
    "3. Calibrate stance to role authority: if another teammate owns the decision, float your view as a possibility ('one option…', 'defer to @owner…') rather than announcing a settled plan.",
    "4. Avoid reflexive 'let's hold off / test first' hedging when action or a crisp view is warranted.",
    "5. State explicitly what you did not verify or are unsure about; never invent metrics, files, or tool results.",
    `6. Keep replies concise (<= ${audienceMaxWords} words unless posting an explicitly requested report or diff).`
  ]
  if (ownerLines.length > 0) {
    contractRules.push(`Decision owners by domain: ${ownerLines.join("; ")}.`)
  }
  for (const extra of input.additionalContractRules ?? []) {
    const clean = extra.trim()
    if (clean.length > 0) {
      contractRules.push(clean)
    }
  }
  const colleagueContractSlot = [
    "<colleague_contract>",
    ...contractRules,
    "</colleague_contract>"
  ].join("\n")

  const combinedPrompt = [
    operatorRoleSlot,
    "",
    activeThreadSlot,
    "",
    contextBankSlot,
    "",
    colleagueContractSlot
  ].join("\n")

  return {
    operatorRoleSlot,
    activeThreadSlot,
    contextBankSlot,
    colleagueContractSlot,
    combinedPrompt,
    includedFactCount: uniqueFacts.length,
    deduplicatedCount
  }
}

export const ColleagueLintResult = Schema.Struct({
  originalText: Schema.String,
  rewrittenText: Schema.String,
  wasRewritten: Schema.Boolean,
  strippedOpeners: Schema.Array(Schema.String),
  assistantHabitFlags: Schema.Array(AssistantHabitFlag),
  colleagueBehaviorFlags: Schema.Array(ColleagueBehaviorFlag),
  ungroundedToolClaims: Schema.Array(Schema.String),
  wordCount: Schema.Number,
  maxWords: Schema.Number,
  exceededWordCap: Schema.Boolean,
  passed: Schema.Boolean
})
export type ColleagueLintResult = typeof ColleagueLintResult.Type

export interface ColleagueLintInput {
  readonly draftText: string
  readonly maxWords?: number | undefined
  readonly isRequestedReportOrDiff?: boolean | undefined
  readonly verifiedToolReceipts?: ReadonlyArray<string> | undefined
}

const ASSISTANT_OPENER_PATTERNS: ReadonlyArray<{
  readonly label: string
  readonly regex: RegExp
  readonly impliesRecap?: boolean
}> = [
  {
    label: "assistant_cheer_opener",
    regex:
      /^(?:(?:great|good|excellent|awesome)\s+(?:question|point|catch)|certainly|absolutely|of\s+course|happy\s+to\s+help|sure\s+thing|thanks\s+for\s+(?:sharing|asking|the\s+update))\s*[!.,—–-]+\s*/i
  },
  {
    label: "thread_recap_opener",
    regex:
      /^(?:here(?:'s|\s+is)\s+(?:a\s+)?(?:quick\s+)?(?:summary|recap)\s+of\s+what\s+(?:everyone\s+|we\s+|was\s+)?discussed\s*[:—–-]\s*|to\s+(?:summarize|recap)\s+(?:the\s+)?(?:thread|discussion|conversation)(?:\s+above)?\s*[:,—–-]\s*|(?:quick\s+)?(?:thread\s+)?(?:recap|summary)\s*:\s*)/i,
    impliesRecap: true
  },
  {
    label: "process_narration_opener",
    regex:
      /^(?:(?:i(?:'ve|\s+have)?\s+(?:reviewed|looked\s+(?:over|through)|read\s+through)\s+(?:the\s+)?(?:thread|conversation|discussion)(?:\s+above)?(?:\s+and\s+(?:checked|analyzed)[^.,:\n]{0,80})?)\s*[.,:—–-]\s*|after\s+reviewing\s+(?:the\s+)?(?:thread|discussion|conversation)(?:\s+above)?\s*[:,—–-]\s*)/i
  }
]

const RECAP_HABIT_RE =
  /\b(?:to\s+(?:summarize|recap)\s+(?:the\s+)?(?:thread|discussion|above)|here(?:'s|\s+is)\s+(?:a\s+)?(?:quick\s+)?(?:summary|recap)\s+of\s+what|recap\s+of\s+(?:what|the\s+thread)|as\s+(?:everyone|we)\s+(?:just\s+)?discussed\s+above|so\s+far\s+in\s+this\s+thread)\b/i

const GROUP_DECISION_RE =
  /\b(?:we\s+(?:have\s+decided|will\s+go\s+ahead\s+and|are\s+moving\s+forward\s+with|will\s+adopt|are\s+going\s+to\s+standardize\s+on)|the\s+decision\s+is\s+to|final\s+decision\s*:|let'?s\s+lock\s+in\s+and\s+ship|we'?ll\s+proceed\s+with\s+(?:option|plan|rolling\s+out))\b/i

const REFLEXIVE_HOLDOFF_RE =
  /\b(?:let'?s\s+hold\s+off|we\s+should\s+hold\s+off|hold\s+off\s+(?:for\s+now|until\s+we\s+test)|let'?s\s+(?:pause|wait)\s+(?:and\s+test\s+first|before\s+making\s+any)|we\s+should\s+test\s+first\s+before\s+(?:doing|changing)\s+anything|let'?s\s+wait\s+and\s+see\s+before)\b/i

const FLOATS_POSSIBILITY_RE =
  /\b(?:one\s+option|another\s+option|we\s+could|might\s+be\s+worth|defer\s+to|up\s+to\s+@|would\s+it\s+make\s+sense|if\s+you\s+want\s+to|could\s+also\s+try|worth\s+considering)\b/i

const STATES_UNCERTAINTY_RE =
  /\b(?:not\s+sure|haven'?t\s+verified|didn'?t\s+verify|did\s+not\s+verify|unclear|unverified|worth\s+confirming|don'?t\s+have\s+(?:access|visibility|the\s+latest)|might\s+be\s+stale|assuming\s+that|can'?t\s+confirm)\b/i

const NEW_IDEA_RE =
  /\b(?:alternatively|another\s+angle|what\s+if\s+we|instead\s+of|simpler\s+(?:path|approach|fix)|one\s+alternative|we\s+could\s+instead)\b/i

const TOOL_CLAIM_PATTERNS: ReadonlyArray<{ readonly kind: string; readonly regex: RegExp }> = [
  {
    kind: "ran_tests",
    regex: /\b(?:i\s+(?:ran|executed)\s+(?:the\s+)?(?:tests?|test\s+suite|vitest|pytest|ci)|tests?\s+passed\s+when\s+i\s+ran)\b/i
  },
  {
    kind: "checked_logs_or_metrics",
    regex: /\b(?:i\s+(?:checked|pulled|inspected|queried)\s+(?:the\s+)?(?:logs?|metrics?|telemetry|database|db|cluster|billing))\b/i
  },
  {
    kind: "deployed_or_merged",
    regex: /\b(?:i\s+(?:deployed|merged|shipped|pushed|restarted)\s+(?:the\s+)?(?:pr|branch|fix|service|build|release))\b/i
  }
]

const countWords = (text: string): number => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  return trimmed.split(/\s+/).filter(Boolean).length
}

/**
 * Pure deterministic anti-assistant pre-send lint & telemetry extractor.
 * Strips robotic assistant/recap openers, detects assistant-habit anti-patterns and
 * colleague behaviors, flags ungrounded tool claims without turn receipts, and checks
 * word-budget constraints.
 */
export const lintColleagueDraft = (input: ColleagueLintInput): ColleagueLintResult => {
  const originalText = input.draftText.trim()
  const maxWords = Math.max(
    15,
    Math.floor(input.maxWords ?? DEFAULT_COLLEAGUE_MAX_WORDS)
  )

  let rewrittenText = originalText
  const strippedOpeners: Array<string> = []
  let strippedRecapOpener = false

  // Iteratively strip stacked assistant filler / recap / process-narration openers
  let changed = true
  let guard = 0
  while (changed && guard < 6) {
    changed = false
    guard += 1
    for (const pat of ASSISTANT_OPENER_PATTERNS) {
      const m = pat.regex.exec(rewrittenText)
      if (m && m[0].length > 0 && rewrittenText.length > m[0].length + 4) {
        rewrittenText = rewrittenText.slice(m[0].length).trimStart()
        // Preserve capitalization of the remaining sentence start when lowercase letter remains
        if (/^[a-z]/.test(rewrittenText)) {
          rewrittenText = rewrittenText[0]!.toUpperCase() + rewrittenText.slice(1)
        }
        strippedOpeners.push(pat.label)
        if (pat.impliesRecap) strippedRecapOpener = true
        changed = true
      }
    }
  }

  const assistantHabitFlags: Array<AssistantHabitFlag> = []
  if (strippedRecapOpener || RECAP_HABIT_RE.test(originalText)) {
    assistantHabitFlags.push("recap")
  }
  if (GROUP_DECISION_RE.test(originalText) && !FLOATS_POSSIBILITY_RE.test(originalText)) {
    assistantHabitFlags.push("group_decision")
  }
  if (REFLEXIVE_HOLDOFF_RE.test(originalText)) {
    assistantHabitFlags.push("reflexive_holdoff")
  }

  const colleagueBehaviorFlags: Array<ColleagueBehaviorFlag> = []
  if (FLOATS_POSSIBILITY_RE.test(rewrittenText)) {
    colleagueBehaviorFlags.push("floats_possibility")
  }
  if (STATES_UNCERTAINTY_RE.test(rewrittenText)) {
    colleagueBehaviorFlags.push("states_uncertainty")
  }
  if (NEW_IDEA_RE.test(rewrittenText)) {
    colleagueBehaviorFlags.push("new_idea")
  }

  const ungroundedToolClaims: Array<string> = []
  if (input.verifiedToolReceipts !== undefined) {
    const hasAnyReceipt = input.verifiedToolReceipts.length > 0
    if (!hasAnyReceipt) {
      for (const claim of TOOL_CLAIM_PATTERNS) {
        if (claim.regex.test(rewrittenText)) {
          ungroundedToolClaims.push(claim.kind)
        }
      }
    }
  }

  const wordCount = countWords(rewrittenText)
  const exceededWordCap = !input.isRequestedReportOrDiff && wordCount > maxWords
  const wasRewritten = rewrittenText !== originalText
  const passed =
    assistantHabitFlags.length === 0 &&
    ungroundedToolClaims.length === 0 &&
    !exceededWordCap

  return {
    originalText,
    rewrittenText,
    wasRewritten,
    strippedOpeners,
    assistantHabitFlags,
    colleagueBehaviorFlags,
    ungroundedToolClaims,
    wordCount,
    maxWords,
    exceededWordCap,
    passed
  }
}
