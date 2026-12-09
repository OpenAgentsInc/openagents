/**
 * Google Gemini Decision 1 (`gemini-decision-1`) auto-memory distillation gate
 * and durable fact extraction/deduplication for OpenAgents Projects `MEMORY.md`.
 *
 * Evaluates a completed project thread turn in a single non-autoregressive prefill
 * pass (0 output tokens) to decide whether the turn revealed a durable project-wide
 * fact worth persisting into `MEMORY.md`, avoiding pollution from transient status
 * updates, stack traces, greetings, or already-recorded knowledge.
 *
 * Zero external runtime dependencies so this module can run identically in
 * Vercel serverless, Cloud Run sandboxes, Node scripts, and unit tests.
 *
 * Wire contract matches `google.decisions.v1beta`:
 *   POST https://generativelanguage.googleapis.com/v1beta/decisions
 *   Header: x-goog-api-key: <OA_GEMINI_DECISIONS_KEY | GEMINI_API_KEY>
 */
import {
  CALIBRATION_MIN_SAMPLES_FLOOR,
  applyCalibrationMap,
  fitBinnedCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason,
  type DecisionTraceRecordV1
} from "./decision-calibration.ts"
import {
  computeQuestionSetDigest,
  evaluateBoolThreshold,
  resolveDecisionThreshold,
  type DecisionBlock,
  type DecisionQuestionSpec
} from "./decision-settings.ts"
import {
  clampConfidenceGeneralizationScope,
  type MemoryApplicabilityPredicate,
  type MemoryGeneralizationScope
} from "./memory-ledger.ts"
import {
  fitReAnchor,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorMetric
} from "./reanchor.ts"

export const GEMINI_DECISIONS_URL =
  "https://generativelanguage.googleapis.com/v1beta/decisions"
export const GEMINI_DECISIONS_MODEL = "gemini-decision-1"
export const MEMORY_DISTILLATION_THRESHOLD = 0.65
export const DEFAULT_MEMORY_DISTILLATION_TIMEOUT_MS = 3_000
export const DEFAULT_MAX_MEMORY_DOC_CHARS = 32_000
export const MAX_MEMORY_BULLET_CHARS = 220
export const MEMORY_DEDUP_JACCARD_THRESHOLD = 0.75
export const LEARNED_FROM_THREADS_HEADING = "## Learned from Threads"

export type MemoryDistillationKind =
  | "architecture_decision"
  | "repo_convention"
  | "tooling_or_env"
  | "user_preference"
  | "ephemeral_status"

export type MemoryDistillationSource = "gemini-decision-1" | "fallback"

export interface MemoryDistillationInput {
  readonly projectName: string
  readonly existingMemoryDoc: string
  readonly threadTitle: string
  readonly userPrompt: string
  readonly assistantReply: string
  readonly apiKey?: string | undefined
  readonly url?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface MemoryDistillationDecision {
  readonly shouldRemember: boolean
  readonly shouldRememberProb: number
  readonly memoryKind: MemoryDistillationKind
  readonly confidence: number
  readonly source: MemoryDistillationSource
  readonly latencyMs: number
  readonly inputTokens: number
  readonly reason?: string | undefined
}

export interface MergeDistilledMemoryOptions {
  readonly maxChars?: number | undefined
}

export interface MergeDistilledMemoryResult {
  readonly nextDoc: string
  readonly addedBullets: ReadonlyArray<string>
}

const VALID_MEMORY_KINDS = new Set<MemoryDistillationKind>([
  "architecture_decision",
  "repo_convention",
  "tooling_or_env",
  "user_preference",
  "ephemeral_status"
])

export const resolveMemoryDistillationApiKey = (
  env: Record<string, string | undefined> = process.env
): string =>
  (env["OA_GEMINI_DECISIONS_KEY"] ?? env["GEMINI_API_KEY"] ?? "").trim()

export const resolveMemoryDistillationUrl = (
  env: Record<string, string | undefined> = process.env
): string =>
  (env["OA_GEMINI_DECISIONS_URL"] ?? GEMINI_DECISIONS_URL).trim() || GEMINI_DECISIONS_URL

const truncateText = (value: string, maxChars: number): string => {
  const trimmed = value.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars)}…`
}

const asUnitProbability = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null

const stripFencedCodeBlocks = (text: string): string => {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  const out: Array<string> = []
  let fenceChar: string | null = null
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (fenceChar === null) {
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        fenceChar = trimmed.slice(0, 3)
        continue
      }
      out.push(line)
    } else if (trimmed.startsWith(fenceChar)) {
      fenceChar = null
    }
  }
  return out.join("\n")
}

const stripFormattingOnly = (raw: string): string =>
  raw
    .trim()
    .replace(/^[-*•]+\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()

const ACK_LEADIN_RE =
  /^(?:(?:got it|understood|noted|sure|okay|ok|sounds good|acknowledged)\s*[—–\-:,!]\s*)+(?:(?:saved|recorded|noted|updated)\s+(?:your\s+)?(?:standing\s+)?(?:project\s+)?(?:preference|rule|convention|decision|requirement)\s*[:\-]\s*)?/i

const stripConversationalLeadIn = (raw: string): string => {
  const stripped = raw.replace(ACK_LEADIN_RE, "").trim()
  return stripped.length >= 18 ? stripped : raw
}

const cleanBulletText = (raw: string): string => {
  let s = stripFormattingOnly(raw)

  // Strip wrapper labels like "Remember that:" or "Got it — saved your standing preference:"
  s = s.replace(/^(?:remember(?:\s+that)?|note\s+for\s+future\s+threads)\s*[:,-]\s*/i, "").trim()
  s = stripConversationalLeadIn(s)

  if (s.length > MAX_MEMORY_BULLET_CHARS) {
    const slice = s.slice(0, MAX_MEMORY_BULLET_CHARS - 1)
    const lastBoundary = Math.max(
      slice.lastIndexOf(". "),
      slice.lastIndexOf("; "),
      slice.lastIndexOf(" ")
    )
    const cut = lastBoundary >= 80 ? slice.slice(0, lastBoundary).trimEnd() : slice.trimEnd()
    s = `${cut.replace(/[,;:\-]+$/, "")}…`
  }

  return s
}

const normalizeForCompare = (text: string): string =>
  text
    .toLowerCase()
    .replace(/^[-*•]+\s+/, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const tokenizeWords = (text: string): ReadonlySet<string> => {
  const norm = normalizeForCompare(text)
  if (norm.length === 0) return new Set<string>()
  const tokens = norm.split(" ").filter((t) => t.length > 0)
  return new Set(tokens)
}

export const tokenJaccardSimilarity = (a: string, b: string): number => {
  const setA = tokenizeWords(a)
  const setB = tokenizeWords(b)
  if (setA.size === 0 && setB.size === 0) return 1
  if (setA.size === 0 || setB.size === 0) return 0
  let intersection = 0
  for (const token of setA) {
    if (setB.has(token)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

const isDuplicateFact = (candidate: string, existingFacts: ReadonlyArray<string>): boolean => {
  const candNorm = normalizeForCompare(candidate)
  if (candNorm.length === 0) return true
  for (const existing of existingFacts) {
    const existNorm = normalizeForCompare(existing)
    if (existNorm.length === 0) continue
    if (candNorm === existNorm) return true
    if (tokenJaccardSimilarity(candNorm, existNorm) >= MEMORY_DEDUP_JACCARD_THRESHOLD) {
      return true
    }
  }
  return false
}

const EXPLICIT_DECLARATION_RE =
  /^(?:(?:architecture\s+)?decision|adr|convention|repo\s+convention|project\s+(?:convention|rule|decision)|rule|invariant|constraint|policy|tooling|requirement|remember(?:\s+that)?)\s*:\s*\S.{8,}$/i

const EXPLICIT_IMPERATIVE_RE =
  /^(?:always|never)\s+(?:use|run|keep|put|avoid|commit|push|deploy|build|test|import|write|store|enable|disable|require|edit|modify|create|pin|call|pass|wrap|place|serve)\s+\S.{5,}$/i

const STACK_TRACE_OR_NOISE_RE =
  /^(?:at\s+\S+\s*\(|error:|typeerror:|referenceerror:|syntaxerror:|traceback|https?:\/\/\S+$|\|.*\|$)/i

const TRANSIENT_STATUS_RE =
  /^(?:done|sure|ok|okay|thanks|thank you|got it|sounds good|looks good|happy to|let me know|here(?:'s| is) (?:what|the)|i(?:'ve| have)?\s+(?:fixed|updated|added|removed|created|opened|pushed|checked|run|ran|verified|implemented|completed)|working on|running\s+(?:tests|build|checks)|pr\s*#\d+\s+(?:is|was)\s+(?:opened|merged))/i

const DURABLE_SECTION_HEADING_RE =
  /^#{1,4}\s+(?:key\s+)?(?:decisions?|architecture(?:\s+decisions?)?|conventions?|rules?|invariants?|constraints?|requirements?|tooling|environment|takeaways?|memory|notes?)\b/i

const isNoisyCandidate = (text: string): boolean => {
  const t = text.trim()
  if (t.length < 14) return true
  if (t.endsWith("?")) return true
  if (STACK_TRACE_OR_NOISE_RE.test(t)) return true
  if (TRANSIENT_STATUS_RE.test(t)) return true
  return false
}

const matchesExplicitPattern = (cleanedLine: string): boolean => {
  if (cleanedLine.endsWith("?")) return false
  if (STACK_TRACE_OR_NOISE_RE.test(cleanedLine)) return false
  return EXPLICIT_DECLARATION_RE.test(cleanedLine) || EXPLICIT_IMPERATIVE_RE.test(cleanedLine)
}

const classifyHeuristicKind = (facts: ReadonlyArray<string>): MemoryDistillationKind => {
  const joined = facts.join(" ").toLowerCase()
  if (
    /\b(?:architecture|adr|boundary|schema|wire\s+contract|protocol|database|postgres|convex|sandbox|ssr|worker|control\s+plane|service)\b/.test(
      joined
    )
  ) {
    return "architecture_decision"
  }
  if (
    /\b(?:pnpm|npm|yarn|node|tsc|typescript|vitest|verify|build|env|variable|flag|docker|vercel|cli|binary|timeout|port|tsconfig|exactoptionalpropertytypes)\b/.test(
      joined
    )
  ) {
    return "tooling_or_env"
  }
  if (/\b(?:prefer|preference|user\s+preference|style|tone)\b/.test(joined)) {
    return "user_preference"
  }
  return "repo_convention"
}

const extractExistingFactsFromDoc = (doc: string): Array<string> => {
  const facts: Array<string> = []
  for (const rawLine of doc.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    facts.push(cleanBulletText(line))
  }
  return facts
}

export const buildMemoryDistillationRequest = (
  input: Pick<
    MemoryDistillationInput,
    "projectName" | "existingMemoryDoc" | "threadTitle" | "userPrompt" | "assistantReply"
  >
): Record<string, unknown> => {
  const payload = {
    project_name: truncateText(input.projectName, 160),
    thread_title: truncateText(input.threadTitle, 200),
    existing_memory_doc: truncateText(input.existingMemoryDoc, 6_000),
    user_prompt: truncateText(input.userPrompt, 2_000),
    assistant_reply: truncateText(input.assistantReply, 4_000)
  }

  return {
    model: GEMINI_DECISIONS_MODEL,
    input: [{ type: "text", text: JSON.stringify(payload) }],
    questions: {
      should_remember: {
        type: "noul",
        instructions:
          "Return true ONLY if this completed turn revealed a durable project-wide fact, architectural decision, convention, constraint, or tooling requirement that future threads should know. Return false for transient status updates, single-bug stack traces, greetings, small talk, one-off PR summaries, or facts already present in existing_memory_doc.",
        criteria: {
          true_description:
            "Yes — reveals a new, durable project-wide architectural decision, repository convention, tooling/environment requirement, or standing user preference not already in existing_memory_doc",
          false_description:
            "No — transient progress update, single-bug stack trace, greeting, one-off task recap, or fact already captured in existing_memory_doc"
        }
      },
      memory_kind: {
        type: "choice",
        instructions:
          "Classify the primary category of memory revealed by this completed turn. Choose ephemeral_status if nothing durable should be remembered.",
        criteria: {
          architecture_decision:
            "Durable architectural decision, system boundary, data model, wire contract, or design invariant affecting future work",
          repo_convention:
            "Repository coding standard, UI/component rule, git/worktree workflow, or naming convention",
          tooling_or_env:
            "Build/test/deploy command, Node/compiler/runtime flag (e.g. --experimental-strip-types, tsconfig), zero-dependency runtime constraint, package manager, environment variable, or toolchain requirement",
          user_preference:
            "Standing user preference or ongoing instruction for how work in this project should be done",
          ephemeral_status:
            "Transient status update, one-off bug/stack trace, greeting, conversational reply, or fact already recorded in existing_memory_doc"
        }
      }
    }
  }
}

export const parseMemoryDistillationResponse = (
  raw: unknown,
  latencyMs: number
): MemoryDistillationDecision | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const answers = rec["answers"]
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return null
  const ans = answers as Record<string, unknown>

  const srObj = ans["should_remember"] as Record<string, unknown> | undefined
  const kindObj = ans["memory_kind"] as Record<string, unknown> | undefined

  const shouldRememberProb = asUnitProbability(srObj?.["noul"])
  const rawKind = typeof kindObj?.["choice"] === "string" ? kindObj["choice"] : ""
  if (shouldRememberProb === null || !VALID_MEMORY_KINDS.has(rawKind as MemoryDistillationKind)) {
    return null
  }
  const memoryKind = rawKind as MemoryDistillationKind

  const srConf =
    asUnitProbability(srObj?.["confidence"]) ??
    Math.max(shouldRememberProb, 1 - shouldRememberProb)
  const kindConf = asUnitProbability(kindObj?.["confidence"]) ?? srConf

  const usage = rec["usage"] as Record<string, unknown> | undefined
  const inputTokens =
    typeof usage?.["total_input_tokens"] === "number" && Number.isFinite(usage["total_input_tokens"])
      ? usage["total_input_tokens"]
      : 0

  const shouldRemember =
    shouldRememberProb >= MEMORY_DISTILLATION_THRESHOLD && memoryKind !== "ephemeral_status"

  return {
    shouldRemember,
    shouldRememberProb,
    memoryKind,
    confidence: Math.min(srConf, kindConf),
    source: "gemini-decision-1",
    latencyMs,
    inputTokens
  }
}

/**
 * Extracts 1–2 concise, self-contained, non-noisy durable memory bullets (<= 220 chars each)
 * from explicit decision/convention declarations, durable summary sections, or factual prose.
 */
export const extractDurableMemoryBullets = (
  userPrompt: string,
  assistantReply: string,
  threadTitle: string
): ReadonlyArray<string> => {
  const cleanUser = stripFencedCodeBlocks(userPrompt)
  const cleanAssistant = stripFencedCodeBlocks(assistantReply)

  const tier1: Array<string> = []
  const tier2: Array<string> = []
  const tier3: Array<string> = []

  // Tier 1: Explicit convention/decision lines in assistant reply or user prompt
  for (const sourceText of [cleanAssistant, cleanUser]) {
    for (const rawLine of sourceText.split("\n")) {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue
      const formatted = stripFormattingOnly(trimmed)
      if (formatted.length < 14) continue
      if (matchesExplicitPattern(formatted)) {
        const cleaned = cleanBulletText(trimmed)
        if (cleaned.length >= 14) {
          tier1.push(cleaned)
        }
      }
    }
  }

  // Tier 2: Bullet items inside explicit decision/convention/architecture sections
  let inDurableSection = false
  for (const rawLine of cleanAssistant.split("\n")) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    if (/^#{1,6}\s+/.test(trimmed)) {
      inDurableSection = DURABLE_SECTION_HEADING_RE.test(trimmed)
      continue
    }
    if (inDurableSection && /^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) {
      const cleaned = cleanBulletText(trimmed)
      if (!isNoisyCandidate(cleaned)) {
        tier2.push(cleaned)
      }
    }
  }

  // Tier 3: Substantive non-transient sentences in assistantReply (or userPrompt fallback)
  // for when gemini-decision-1 approved a durable fact written in plain prose without an explicit label.
  if (tier1.length === 0 && tier2.length === 0) {
    for (const sourceText of [cleanAssistant, cleanUser]) {
      const proseLines = sourceText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("#") && !/^[-_=*]{3,}$/.test(l))
      for (const line of proseLines) {
        const cleanedLine = cleanBulletText(line)
        if (cleanedLine.length < 20) continue
        const sentences = cleanedLine
          .split(/(?<=[.!])\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 20)
        for (const sentence of sentences) {
          const cleaned = cleanBulletText(sentence)
          if (!isNoisyCandidate(cleaned)) {
            tier3.push(cleaned)
          }
        }
      }
      if (tier3.length > 0) break
    }
  }

  const chosen: Array<string> = []
  const orderedCandidates = [...tier1, ...tier2, ...tier3]
  for (const candidate of orderedCandidates) {
    if (chosen.length >= 2) break
    if (isDuplicateFact(candidate, chosen)) continue
    // Ignore candidates that merely echo the thread title verbatim without substance
    if (
      threadTitle.trim().length > 0 &&
      normalizeForCompare(candidate) === normalizeForCompare(threadTitle)
    ) {
      continue
    }
    chosen.push(candidate)
  }

  return chosen
}

const findExplicitFallbackFacts = (
  userPrompt: string,
  assistantReply: string
): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const sourceText of [stripFencedCodeBlocks(assistantReply), stripFencedCodeBlocks(userPrompt)]) {
    for (const rawLine of sourceText.split("\n")) {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue
      const formatted = stripFormattingOnly(trimmed)
      if (formatted.length < 14) continue
      if (matchesExplicitPattern(formatted)) {
        const cleaned = cleanBulletText(trimmed)
        if (cleaned.length >= 14 && !isDuplicateFact(cleaned, out)) {
          out.push(cleaned)
        }
      }
    }
  }
  return out
}

export const makeFallbackMemoryDistillationDecision = (
  input: Pick<MemoryDistillationInput, "existingMemoryDoc" | "userPrompt" | "assistantReply">,
  latencyMs: number,
  reason: string
): MemoryDistillationDecision => {
  const explicitFacts = findExplicitFallbackFacts(input.userPrompt, input.assistantReply)
  if (explicitFacts.length > 0) {
    const existingFacts = extractExistingFactsFromDoc(input.existingMemoryDoc)
    const novelFacts = explicitFacts.filter((f) => !isDuplicateFact(f, existingFacts))
    if (novelFacts.length > 0) {
      return {
        shouldRemember: true,
        shouldRememberProb: 0.75,
        memoryKind: classifyHeuristicKind(novelFacts),
        confidence: 0.75,
        source: "fallback",
        latencyMs,
        inputTokens: 0,
        reason
      }
    }
  }

  return {
    shouldRemember: false,
    shouldRememberProb: 0.05,
    memoryKind: "ephemeral_status",
    confidence: 0,
    source: "fallback",
    latencyMs,
    inputTokens: 0,
    reason
  }
}

export const decideMemoryDistillation = async (
  input: MemoryDistillationInput
): Promise<MemoryDistillationDecision> => {
  const startedAt = Date.now()
  if (input.userPrompt.trim().length === 0 && input.assistantReply.trim().length === 0) {
    return makeFallbackMemoryDistillationDecision(input, 0, "empty_turn")
  }

  const apiKey = (input.apiKey !== undefined ? input.apiKey : resolveMemoryDistillationApiKey()).trim()
  if (apiKey.length === 0) {
    return makeFallbackMemoryDistillationDecision(input, Date.now() - startedAt, "no_api_key")
  }

  const endpoint = (input.url ?? resolveMemoryDistillationUrl()).trim()
  const timeoutMs =
    typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? input.timeoutMs
      : DEFAULT_MEMORY_DISTILLATION_TIMEOUT_MS
  const fetchFn = input.fetchImpl ?? fetch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(buildMemoryDistillationRequest(input)),
      signal: controller.signal
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      return makeFallbackMemoryDistillationDecision(input, latencyMs, `http_${res.status}`)
    }
    const json = (await res.json()) as unknown
    const parsed = parseMemoryDistillationResponse(json, latencyMs)
    if (!parsed) {
      return makeFallbackMemoryDistillationDecision(input, latencyMs, "malformed_response")
    }
    return parsed
  } catch (err) {
    const latencyMs = Date.now() - startedAt
    const msg = err instanceof Error ? err.message : String(err)
    return makeFallbackMemoryDistillationDecision(input, latencyMs, msg.slice(0, 120))
  } finally {
    clearTimeout(timer)
  }
}

const capDocumentAtLineBoundary = (doc: string, maxChars: number): string => {
  if (doc.length <= maxChars) return doc
  const lines = doc.split("\n")
  const kept: Array<string> = []
  let total = 0
  for (const line of lines) {
    const addition = kept.length === 0 ? line.length : line.length + 1
    if (total + addition > maxChars) break
    kept.push(line)
    total += addition
  }
  return kept.join("\n").trimEnd()
}

/**
 * Merges distilled bullet facts into `MEMORY.md` under `## Learned from Threads`.
 * - Deduplicates case-insensitively and by >= 75% word Jaccard overlap against
 *   both existing lines and earlier bullets in the same batch.
 * - Caps cleanly at `maxChars` (default 32,000) without ever truncating mid-line.
 */
export const mergeDistilledMemory = (
  existingDoc: string,
  bullets: ReadonlyArray<string>,
  opts?: MergeDistilledMemoryOptions
): MergeDistilledMemoryResult => {
  const maxChars =
    typeof opts?.maxChars === "number" && Number.isFinite(opts.maxChars) && opts.maxChars > 0
      ? Math.floor(opts.maxChars)
      : DEFAULT_MAX_MEMORY_DOC_CHARS

  const normalizedExisting = existingDoc.replace(/\r\n/g, "\n").trimEnd()
  const baseDoc =
    normalizedExisting.length > maxChars
      ? capDocumentAtLineBoundary(normalizedExisting, maxChars)
      : normalizedExisting

  const knownFacts = extractExistingFactsFromDoc(baseDoc)
  const uniqueNewBullets: Array<string> = []
  for (const rawBullet of bullets) {
    const cleaned = cleanBulletText(rawBullet)
    if (cleaned.length === 0) continue
    if (isDuplicateFact(cleaned, knownFacts)) continue
    knownFacts.push(cleaned)
    uniqueNewBullets.push(cleaned)
  }

  if (uniqueNewBullets.length === 0) {
    return {
      nextDoc: baseDoc,
      addedBullets: []
    }
  }

  const lines = baseDoc.length > 0 ? baseDoc.split("\n") : []
  const headingIndex = lines.findIndex(
    (line) => line.trim().toLowerCase() === LEARNED_FROM_THREADS_HEADING.toLowerCase()
  )

  const renderWithAdded = (added: ReadonlyArray<string>): string => {
    const bulletLines = added.map((b) => `- ${b}`)
    if (headingIndex >= 0) {
      // Find end of the `## Learned from Threads` section (right before next `## ` heading)
      let insertAt = lines.length
      for (let i = headingIndex + 1; i < lines.length; i += 1) {
        if (/^##\s+/.test(lines[i]!.trim())) {
          insertAt = i
          break
        }
      }
      // Trim trailing blank lines immediately before insertion point inside the section
      let contentEnd = insertAt
      while (contentEnd > headingIndex + 1 && lines[contentEnd - 1]!.trim() === "") {
        contentEnd -= 1
      }
      const before = lines.slice(0, contentEnd)
      const after = lines.slice(insertAt)
      const mergedLines =
        after.length > 0
          ? [...before, ...bulletLines, "", ...after]
          : [...before, ...bulletLines]
      return mergedLines.join("\n").trimEnd()
    }

    if (baseDoc.length === 0) {
      return ["# Project Memory", "", LEARNED_FROM_THREADS_HEADING, ...bulletLines].join("\n")
    }
    return [baseDoc, "", LEARNED_FROM_THREADS_HEADING, ...bulletLines].join("\n")
  }

  const addedBullets: Array<string> = []
  let nextDoc = baseDoc
  for (const bullet of uniqueNewBullets) {
    const trialAdded = [...addedBullets, bullet]
    const candidateDoc = renderWithAdded(trialAdded)
    if (candidateDoc.length > maxChars) {
      continue
    }
    addedBullets.push(bullet)
    nextDoc = candidateDoc
  }

  return {
    nextDoc,
    addedBullets
  }
}

// ============================================================================
// Calibrated Memory Applicability Predicate Generalization Gate & ReAnchor (#14608 D4)
// ============================================================================

export const MEMORY_PREDICATE_GENERALIZE_SETTING_NAME = "memory.predicate.generalize" as const

export const MEMORY_PREDICATE_GENERALIZE_QUESTION: DecisionQuestionSpec = {
  id: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
  kind: "bool",
  instructions:
    "Return true ONLY if this learned memory applicability predicate has sufficient evidence to generalize beyond narrow/predicate scope into role_wide or team_wide scope."
}

export const MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST: string = computeQuestionSetDigest([
  MEMORY_PREDICATE_GENERALIZE_QUESTION
])

export interface MemoryPredicateCalibrationSpec {
  readonly map: BinnedCalibrationMapV1
  readonly modelIdentity: string
  readonly questionSetDigest?: string | undefined
  readonly minSamples?: number | undefined
}

export interface MemoryPredicateGeneralizationGateOptions {
  readonly decisionOverrides?: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly calibration?: MemoryPredicateCalibrationSpec | undefined
}

export interface MemoryPredicateGeneralizationGateResult {
  readonly allowGeneralization: boolean
  readonly predicate: MemoryApplicabilityPredicate
  readonly requestedScope: MemoryGeneralizationScope
  readonly effectiveScope: MemoryGeneralizationScope
  readonly narrowed: boolean
  readonly rawConfidence: number
  readonly calibratedConfidence: number | null
  readonly resolvedThreshold: number
  readonly calibrationApplied: boolean
  readonly calibrationRefusalReason: CalibrationRefusalReason | null
}

/**
 * Evaluates the `MemoryApplicabilityPredicate` scope-generalization gate through
 * `resolveDecisionThreshold("memory.predicate.generalize", overrides)` (default `0.70`)
 * + fail-closed `applyCalibrationMap` (#14608 D4).
 *
 * When confidence is below the resolved threshold OR a supplied calibration map fails
 * pinning validation (`identity_mismatch`, `digest_mismatch`, `insufficient_samples`,
 * `invalid_bins`, `invalid_probability`), fails closed and narrows `team_wide` / `role_wide`
 * back to `predicate_scoped` (when concrete axes exist) or `narrow_instance`.
 */
export const evaluateMemoryPredicateGeneralizationGate = (
  predicate: MemoryApplicabilityPredicate,
  options?: MemoryPredicateGeneralizationGateOptions
): MemoryPredicateGeneralizationGateResult => {
  const resolvedThreshold = resolveDecisionThreshold(
    MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
    options?.decisionOverrides
  )
  const rawConfidence = Number.isFinite(predicate.confidence)
    ? Math.max(0, Math.min(1, Math.round(predicate.confidence * 10_000) / 10_000))
    : 0

  let calibratedConfidence: number | null = null
  let calibrationApplied = false
  let calibrationRefusalReason: CalibrationRefusalReason | null = null
  let allowGeneralization = false

  if (options?.calibration) {
    const questionSetDigest =
      options.calibration.questionSetDigest ?? MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST
    const cal = applyCalibrationMap(options.calibration.map, {
      modelIdentity: options.calibration.modelIdentity,
      questionSetDigest,
      rawProbability: rawConfidence,
      ...(options.calibration.minSamples !== undefined
        ? { minSamples: options.calibration.minSamples }
        : {})
    })
    if (!cal.ok) {
      calibrationRefusalReason = cal.reason
      allowGeneralization = false
    } else {
      calibratedConfidence = cal.calibratedProbability
      calibrationApplied = true
      allowGeneralization = evaluateBoolThreshold(cal.calibratedProbability, resolvedThreshold)
    }
  } else {
    allowGeneralization = evaluateBoolThreshold(rawConfidence, resolvedThreshold)
  }

  const clamped = clampConfidenceGeneralizationScope(predicate, {
    ...(options?.decisionOverrides !== undefined
      ? { decisionOverrides: options.decisionOverrides }
      : {}),
    ...(options?.calibration !== undefined
      ? {
          calibration: {
            map: options.calibration.map,
            modelIdentity: options.calibration.modelIdentity,
            questionSetDigest:
              options.calibration.questionSetDigest ??
              MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
            ...(options.calibration.minSamples !== undefined
              ? { minSamples: options.calibration.minSamples }
              : {})
          }
        }
      : {})
  })

  return {
    allowGeneralization,
    predicate: clamped,
    requestedScope: predicate.generalizationScope,
    effectiveScope: clamped.generalizationScope,
    narrowed: clamped.generalizationScope !== predicate.generalizationScope,
    rawConfidence,
    calibratedConfidence,
    resolvedThreshold,
    calibrationApplied,
    calibrationRefusalReason
  }
}

export type MemoryGeneralizationFeedbackAction =
  | "narrow"
  | "broaden"
  | "forget"
  | "confirm_broad"

export interface MemoryGeneralizationFeedbackEvent {
  readonly id: string
  readonly groupId: string
  readonly taskId?: string | undefined
  readonly rawConfidence: number
  readonly action: MemoryGeneralizationFeedbackAction
  readonly requestedScope?: MemoryGeneralizationScope | undefined
  readonly timestampMs?: number | undefined
}

export interface CalibrateMemoryGeneralizationOptions {
  readonly modelIdentity?: string | undefined
  readonly datasetRev?: string | undefined
  readonly initialThreshold?: number | undefined
  readonly metric?: ReAnchorMetric | undefined
  /** Penalty for over-generalizing a fact that the user then Narrowed or Forgot. */
  readonly overGeneralizeFpCost?: number | undefined
  /** Penalty for over-narrowing a fact that the user then Broadened or Confirmed broad. */
  readonly underGeneralizeFnCost?: number | undefined
  readonly folds?: number | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
  readonly calibrationBins?: number | undefined
}

export interface CalibrateMemoryGeneralizationResult {
  readonly settingName: typeof MEMORY_PREDICATE_GENERALIZE_SETTING_NAME
  readonly initialThreshold: number
  readonly fittedThreshold: number
  readonly decisionOverrides: Readonly<Record<string, DecisionBlock>>
  readonly artifact: DecisionSettingsArtifactV1
  readonly calibrationMap: BinnedCalibrationMapV1 | null
  readonly counts: {
    readonly narrow: number
    readonly broaden: number
    readonly forget: number
    readonly confirmBroad: number
  }
}

/**
 * Offline ReAnchor 5-fold group-CV fitter for `memory.predicate.generalize` (#14608 D4).
 *
 * Fits the scope-generalization confidence gate on user feedback actions:
 * - `"narrow"` / `"forget"` -> negative (`"false"`, should stay fail-closed narrow)
 * - `"broaden"` / `"confirm_broad"` -> positive (`"true"`, safe to generalize)
 *
 * Also emits a pinned `BinnedCalibrationMapV1` whenever `events.length >= 20`.
 */
export const calibrateMemoryGeneralizationFromFeedback = (
  events: ReadonlyArray<MemoryGeneralizationFeedbackEvent>,
  options?: CalibrateMemoryGeneralizationOptions
): CalibrateMemoryGeneralizationResult => {
  const modelIdentity = options?.modelIdentity ?? GEMINI_DECISIONS_MODEL
  const datasetRev = options?.datasetRev ?? `memory-generalization-feedback-${events.length}`
  const initialThreshold =
    options?.initialThreshold ?? resolveDecisionThreshold(MEMORY_PREDICATE_GENERALIZE_SETTING_NAME)
  const metric: ReAnchorMetric = options?.metric ?? {
    metric: "expected_loss",
    fpCost: options?.overGeneralizeFpCost ?? 3.0,
    fnCost: options?.underGeneralizeFnCost ?? 1.0,
    positive: "true"
  }

  let narrow = 0
  let broaden = 0
  let forget = 0
  let confirmBroad = 0
  const examples: Array<ReAnchorExample<undefined>> = []
  const traces: Array<DecisionTraceRecordV1> = []

  for (const event of events) {
    const prob = Math.max(
      0,
      Math.min(1, Number.isFinite(event.rawConfidence) ? event.rawConfidence : 0)
    )
    if (event.action === "narrow") narrow += 1
    else if (event.action === "broaden") broaden += 1
    else if (event.action === "forget") forget += 1
    else confirmBroad += 1

    const positive = event.action === "broaden" || event.action === "confirm_broad"
    const label = positive ? "true" : "false"
    examples.push({
      id: event.id,
      group: event.groupId,
      task: event.taskId ?? event.groupId,
      answers: {
        [MEMORY_PREDICATE_GENERALIZE_SETTING_NAME]: {
          kind: "bool",
          probability: prob
        }
      },
      label
    })
    traces.push({
      id: event.id,
      settingName: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
      rawProbs: { true: prob, false: Math.max(0, Math.min(1, 1 - prob)) },
      threshold: initialThreshold,
      modelIdentity,
      questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
      outcome: label,
      groupId: event.groupId,
      taskId: event.taskId ?? event.groupId,
      ...(event.timestampMs !== undefined ? { timestampMs: event.timestampMs } : {})
    })
  }

  const fit = fitReAnchor({
    specs: [{ name: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME, spec: { kind: "threshold" } }],
    start: { [MEMORY_PREDICATE_GENERALIZE_SETTING_NAME]: { threshold: initialThreshold } },
    examples,
    metric,
    modelIdentity,
    questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
    datasetRev,
    ...(options?.folds !== undefined ? { folds: options.folds } : {}),
    ...(options?.bootstrapResamples !== undefined
      ? { bootstrapResamples: options.bootstrapResamples }
      : { bootstrapResamples: 200 }),
    ...(options?.bootstrapSeed !== undefined ? { bootstrapSeed: options.bootstrapSeed } : {})
  })

  const fittedThreshold =
    fit.after[MEMORY_PREDICATE_GENERALIZE_SETTING_NAME]?.threshold ?? initialThreshold

  const calibrationMap =
    traces.length >= CALIBRATION_MIN_SAMPLES_FLOOR
      ? fitBinnedCalibrationMap({
          traces,
          modelIdentity,
          questionSetDigest: MEMORY_PREDICATE_GENERALIZE_QUESTION_SET_DIGEST,
          ...(options?.calibrationBins !== undefined ? { numBins: options.calibrationBins } : {})
        })
      : null

  return {
    settingName: MEMORY_PREDICATE_GENERALIZE_SETTING_NAME,
    initialThreshold,
    fittedThreshold,
    decisionOverrides: {
      [MEMORY_PREDICATE_GENERALIZE_SETTING_NAME]: { threshold: fittedThreshold }
    },
    artifact: fit.artifact,
    calibrationMap,
    counts: { narrow, broaden, forget, confirmBroad }
  }
}
