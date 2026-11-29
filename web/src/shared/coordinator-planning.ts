import { Schema } from "effect"
import { AgentRuntimeKind, type AgentRuntimeKind as AgentRuntimeKindType } from "./agent-runtimes.ts"
import { ProviderHarnessSchema, type ProviderHarness } from "./provider-adapter.ts"

// ---------------------------------------------------------------------------
// Effect Schemas — shared by ProjectCoordinator, teams-projects & UI
// ---------------------------------------------------------------------------

export const PlanTaskEffort = Schema.Literals(["low", "medium", "high", "max"])
export type PlanTaskEffort = typeof PlanTaskEffort.Type

export const ProposedPlanTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  prompt: Schema.String,
  branchName: Schema.String,
  executionTarget: Schema.Literals(["cloud", "desktop"]),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  effort: Schema.optional(PlanTaskEffort),
  harness: Schema.optional(ProviderHarnessSchema),
  executionWarning: Schema.optional(Schema.NullOr(Schema.String)),
  coalescedFromCount: Schema.optional(Schema.Number),
  deferred: Schema.optional(Schema.Boolean),
  selected: Schema.optional(Schema.Boolean)
})
export type ProposedPlanTask = typeof ProposedPlanTask.Type

export const CoordinatorClarifyingOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String),
  promptReply: Schema.String
})
export type CoordinatorClarifyingOption = typeof CoordinatorClarifyingOption.Type

export const CoordinatorClarifyingQuestion = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  options: Schema.Array(CoordinatorClarifyingOption)
})
export type CoordinatorClarifyingQuestion = typeof CoordinatorClarifyingQuestion.Type

export const ProposedProjectPlan = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  rawIntentCount: Schema.Number,
  coalescedTaskCount: Schema.Number,
  tasks: Schema.Array(ProposedPlanTask),
  clarifyingQuestions: Schema.Array(CoordinatorClarifyingQuestion),
  createdAtMs: Schema.Number
})
export type ProposedProjectPlan = typeof ProposedProjectPlan.Type

// ---------------------------------------------------------------------------
// Input / Output Types for Coalescing & Plan Building
// ---------------------------------------------------------------------------

export interface RawTaskIntent {
  readonly title: string
  readonly prompt: string
  readonly branchName: string
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | null | undefined
  readonly providerAccountId?: string | null | undefined
  readonly runtimeId?: string | null | undefined
  readonly runtimeLabel?: string | null | undefined
  readonly runtimeKind?: AgentRuntimeKindType | undefined
  readonly model?: string | null | undefined
  readonly effort?: PlanTaskEffort | undefined
  readonly harness?: ProviderHarness | undefined
  readonly executionWarning?: string | null | undefined
}

export interface CoalesceTaskIntentsOptions {
  readonly defaultExecutionTarget?: "cloud" | "desktop" | undefined
  readonly defaultDesktopHostId?: string | null | undefined
  readonly defaultProviderAccountId?: string | null | undefined
  readonly defaultRuntimeId?: string | null | undefined
  readonly defaultRuntimeLabel?: string | null | undefined
  readonly defaultRuntimeKind?: AgentRuntimeKindType | undefined
  readonly defaultModel?: string | null | undefined
  readonly defaultEffort?: PlanTaskEffort | undefined
  readonly defaultHarness?: ProviderHarness | undefined
  readonly maxTasks?: number | undefined
}

export interface CoalesceTaskIntentsResult {
  readonly tasks: ReadonlyArray<ProposedPlanTask>
  readonly deferredNotes: ReadonlyArray<string>
  readonly rawIntentCount: number
}

export interface BuildProposedProjectPlanParams {
  readonly message: string
  readonly parsedIntents: ReadonlyArray<RawTaskIntent>
  readonly projectName: string
  readonly defaultExecutionTarget?: "cloud" | "desktop" | undefined
  readonly defaultDesktopHostId?: string | null | undefined
  readonly defaultProviderAccountId?: string | null | undefined
  readonly defaultModel?: string | null | undefined
  readonly defaultEffort?: PlanTaskEffort | undefined
  readonly defaultHarness?: ProviderHarness | undefined
  readonly extraClarifyingQuestions?: ReadonlyArray<CoordinatorClarifyingQuestion> | undefined
  readonly isScopeFirst?: boolean | undefined
  readonly maxTasks?: number | undefined
  readonly nowMs?: number | undefined
  readonly planId?: string | undefined
}

// ---------------------------------------------------------------------------
// Deterministic Normalization, Tagging & Overlap Helpers
// ---------------------------------------------------------------------------

const KEYWORD_OVERLAP_THRESHOLD = 0.45

const SHORT_DOMAIN_TOKENS = new Set([
  "ci",
  "ui",
  "ux",
  "pr",
  "db",
  "ai",
  "os",
  "qa",
  "ip",
  "js",
  "ts",
  "go",
  "ml"
])

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "not",
  "for",
  "nor",
  "yet",
  "so",
  "of",
  "in",
  "on",
  "at",
  "to",
  "by",
  "up",
  "as",
  "is",
  "be",
  "are",
  "was",
  "were",
  "been",
  "has",
  "have",
  "had",
  "do",
  "does",
  "did",
  "it",
  "its",
  "our",
  "your",
  "my",
  "we",
  "you",
  "they",
  "them",
  "this",
  "that",
  "these",
  "those",
  "from",
  "into",
  "with",
  "about",
  "after",
  "before",
  "once",
  "when",
  "while",
  "until",
  "also",
  "just",
  "only",
  "more",
  "less",
  "all",
  "any",
  "some",
  "each",
  "new",
  "old",
  "now",
  "then",
  "here",
  "there",
  "very",
  "can",
  "could",
  "should",
  "would",
  "will",
  "need",
  "needs",
  "make",
  "please",
  // Generic engineering verbs/nouns that should not spuriously merge unrelated domains
  "fix",
  "add",
  "build",
  "implement",
  "create",
  "update",
  "refactor",
  "write",
  "investigate",
  "audit",
  "debug",
  "remove",
  "delete",
  "migrate",
  "port",
  "upgrade",
  "ship",
  "polish",
  "optimize",
  "wire",
  "connect",
  "design",
  "test",
  "review",
  "check",
  "deploy",
  "replace",
  "rename",
  "clean",
  "set",
  "improve",
  "ensure",
  "handle",
  "support",
  "verify",
  "change",
  "task",
  "tasks",
  "issue",
  "issues",
  "bug",
  "bugs",
  "code",
  "work",
  "item",
  "items",
  "page",
  "file",
  "files",
  "flow",
  "using",
  "used"
])

const SUBSYSTEM_TAG_RULES: ReadonlyArray<{
  readonly tag: string
  readonly pattern: RegExp
}> = [
  {
    tag: "stripe_checkout",
    pattern:
      /\b(?:stripe|checkout|billing|payment|payments|invoice|invoices|subscription|subscriptions|refund|refunds|cart)\b/i
  },
  {
    tag: "auth_login",
    pattern:
      /\b(?:auth|authentication|authorize|authorization|login|log\s*in|signin|sign\s*in|signup|sign\s*up|logout|oauth|oidc|sso|jwt|workos|passkey|password\s+reset|mfa|2fa)\b/i
  },
  {
    tag: "pricing_cta",
    pattern:
      /\b(?:pricing|cta|call\s+to\s+action|hero\s+cta|upgrade\s+banner|plan\s+tier|plans\s+page)\b/i
  },
  {
    tag: "ci_workflow",
    pattern:
      /\b(?:ci|github\s+actions|workflow|workflows|pipeline|pipelines|buildkite|circleci)\b/i
  },
  {
    tag: "mobile_ios",
    pattern:
      /\b(?:mobile|ios|iphone|ipad|xcode|swift|swiftui|testflight|cocoapods|simulator|android|expo)\b/i
  }
]

const DEFERRED_SUBJECT =
  "(?:(?:(?:all(?:\\s+the)?|those|these|the)\\s+)?(?:prs?|pull\\s+requests?|branches?|threads?|changes?|tasks?|work)|everything|all|those|these|they|it)"

const DEFERRED_TERMINAL =
  "(?:merge|merges|merged|land|lands|landed|done|finish|finishes|finished|complete|completes|completed|ready)"

const DEFERRED_TEMPORAL_RE = new RegExp(
  `\\b(?:(?:once|after|when)\\s+(?:${DEFERRED_SUBJECT}\\s+)?(?:(?:is|are|get|gets|have|has)\\s+)?${DEFERRED_TERMINAL}|after\\s+merging\\b|until\\s+${DEFERRED_SUBJECT}\\s+(?:(?:is|are|have|has)\\s+)?${DEFERRED_TERMINAL}|post[- ]merge)\\b`,
  "i"
)

const DEFERRED_SYNTHESIS_RE =
  /\b(?:finally|lastly|at\s+the\s+end|when\s+done)\b[\s\S]{0,60}\b(?:changelog|release\s+notes?|summary|summarize|recap|announce|announcement|rollup|digest)\b/i

const LOCAL_DESKTOP_CUE_RE =
  /\b(?:xcode|ios\s+simulator|simulator|my\s+mac|macbook|mac\s+studio|local\s+preview|localhost|rtx(?:\s*\d+)?|cuda|nvidia|my\s+computer|my\s+laptop|my\s+machine|on\s+desktop|desktop\s+app|local\s+desktop|desktop)\b/i

const EXPLICIT_CLOUD_CUE_RE = /\b(?:cloud\s+sandbox|in\s+the\s+cloud|on\s+cloud)\b/i

const stemToken = (token: string): string => {
  if (token.length >= 5 && token.endsWith("ies")) {
    return `${token.slice(0, -3)}y`
  }
  if (token.length >= 5 && token.endsWith("ing")) {
    return token.slice(0, -3)
  }
  if (token.length >= 5 && token.endsWith("es") && /(?:sh|ch|x|z|s)es$/.test(token)) {
    return token.slice(0, -2)
  }
  if (token.length >= 4 && token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) {
    return token.slice(0, -1)
  }
  return token
}

const extractDomainKeywords = (text: string): ReadonlySet<string> => {
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)

  const out = new Set<string>()
  for (const raw of rawTokens) {
    if (STOP_WORDS.has(raw)) continue
    if (raw.length < 3 && !SHORT_DOMAIN_TOKENS.has(raw)) continue
    const stemmed = stemToken(raw)
    if (STOP_WORDS.has(stemmed)) continue
    if (stemmed.length >= 3 || SHORT_DOMAIN_TOKENS.has(stemmed)) {
      out.add(stemmed)
    }
  }
  return out
}

const extractSubsystemTags = (text: string): ReadonlySet<string> => {
  const tags = new Set<string>()
  for (const rule of SUBSYSTEM_TAG_RULES) {
    if (rule.pattern.test(text)) {
      tags.add(rule.tag)
    }
  }
  return tags
}

const computeKeywordOverlap = (
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): number => {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const token of a) {
    if (b.has(token)) intersection += 1
  }
  if (intersection === 0) return 0
  const union = a.size + b.size - intersection
  return union > 0 ? intersection / union : 0
}

const sharesAnyTag = (
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): boolean => {
  for (const tag of a) {
    if (b.has(tag)) return true
  }
  return false
}

const isDeferredIntent = (intent: RawTaskIntent): boolean => {
  const combined = `${intent.title} ${intent.prompt}`
  return DEFERRED_TEMPORAL_RE.test(combined) || DEFERRED_SYNTHESIS_RE.test(combined)
}

const detectExecutionTarget = (
  intents: ReadonlyArray<RawTaskIntent>,
  defaultTarget: "cloud" | "desktop"
): "cloud" | "desktop" => {
  const combined = intents.map((i) => `${i.title} ${i.prompt}`).join(" ")
  if (LOCAL_DESKTOP_CUE_RE.test(combined)) {
    return "desktop"
  }
  if (EXPLICIT_CLOUD_CUE_RE.test(combined)) {
    return "cloud"
  }
  return defaultTarget
}

const normalizeBranchName = (raw: string, fallbackTitle: string): string => {
  const trimmed = raw.trim()
  if (trimmed.length > 0) return trimmed
  const slug = fallbackTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  return `oa/${slug.length > 0 ? slug : "task"}`
}

const buildMergedTitle = (group: ReadonlyArray<RawTaskIntent>): string => {
  const first = group[0]!
  if (group.length === 1) return first.title
  if (group.length === 2) {
    const second = group[1]!
    const secondClean = second.title.replace(
      /^(?:fix|add|update|implement|verify|handle|build|create)\s+/i,
      ""
    )
    const combined = `${first.title} & ${secondClean}`
    if (combined.length <= 78) {
      return combined
    }
  }
  return `${first.title} (+${group.length - 1} related)`
}

const buildMergedPrompt = (group: ReadonlyArray<RawTaskIntent>): string => {
  if (group.length === 1) return group[0]!.prompt
  return `Merged tasks:\n${group.map((item) => `- ${item.prompt}`).join("\n")}`
}

const hashShort = (value: string): string => {
  let hash = 2166136261
  for (let idx = 0; idx < value.length; idx += 1) {
    hash ^= value.charCodeAt(idx)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

const slugifyKeyPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "item"

interface IntentCluster {
  readonly items: Array<RawTaskIntent>
  readonly tags: Set<string>
  readonly keywords: Set<string>
}

const intentsHaveConflictingProviderOrTarget = (
  cluster: IntentCluster,
  intent: RawTaskIntent
): boolean => {
  const first = cluster.items[0]
  if (!first) return false
  if (
    first.providerAccountId &&
    intent.providerAccountId &&
    first.providerAccountId !== intent.providerAccountId
  ) {
    return true
  }
  if (
    first.runtimeId &&
    intent.runtimeId &&
    first.runtimeId !== intent.runtimeId
  ) {
    return true
  }
  if (
    (first.runtimeId && !intent.runtimeId) ||
    (!first.runtimeId && intent.runtimeId)
  ) {
    return true
  }
  if (first.model && intent.model && first.model !== intent.model) {
    return true
  }
  if (first.harness && intent.harness && first.harness !== intent.harness) {
    return true
  }
  if (
    first.executionTarget &&
    intent.executionTarget &&
    first.executionTarget !== intent.executionTarget
  ) {
    return true
  }
  return false
}

const clusterIntents = (
  intents: ReadonlyArray<RawTaskIntent>
): ReadonlyArray<IntentCluster> => {
  const clusters: Array<IntentCluster> = []

  for (const intent of intents) {
    const combined = `${intent.title} ${intent.prompt}`
    const tags = extractSubsystemTags(combined)
    const keywords = extractDomainKeywords(combined)

    let targetCluster: IntentCluster | null = null
    let bestScore = 0

    for (const cluster of clusters) {
      if (intentsHaveConflictingProviderOrTarget(cluster, intent)) continue
      const tagMatch = sharesAnyTag(cluster.tags, tags)
      const overlap = computeKeywordOverlap(cluster.keywords, keywords)
      if (tagMatch || overlap >= KEYWORD_OVERLAP_THRESHOLD) {
        const score = (tagMatch ? 1 : 0) + overlap
        if (score > bestScore) {
          bestScore = score
          targetCluster = cluster
        }
      }
    }

    if (targetCluster !== null) {
      targetCluster.items.push(intent)
      for (const tag of tags) targetCluster.tags.add(tag)
      for (const kw of keywords) targetCluster.keywords.add(kw)
    } else {
      clusters.push({
        items: [intent],
        tags: new Set(tags),
        keywords: new Set(keywords)
      })
    }
  }

  return clusters
}

// ---------------------------------------------------------------------------
// Public Coalescing & Planning Functions
// ---------------------------------------------------------------------------

/**
 * Untangles rapid-fire user task lists into clean parallel threads:
 *   1. Separates downstream post-merge synthesis tasks (`deferred: true`, `selected: false`)
 *      so they stay out of parallel fan-out until upstream PRs land.
 *   2. Coalesces strongly overlapping tasks (domain keyword overlap >= 0.45 OR shared
 *      explicit subsystem tag) into a single unified thread with `coalescedFromCount`.
 *   3. Detects local-tool cues (`xcode`, `simulator`, `my mac`, `local preview`, `rtx`,
 *      `cuda`, `my computer`, `desktop`) to recommend `executionTarget: "desktop"`.
 */
export const coalesceTaskIntents = (
  rawIntents: ReadonlyArray<RawTaskIntent>,
  opts?: CoalesceTaskIntentsOptions
): CoalesceTaskIntentsResult => {
  const cleaned: Array<RawTaskIntent> = []
  for (const intent of rawIntents) {
    const title = intent.title.trim()
    const prompt = intent.prompt.trim()
    if (title.length === 0 && prompt.length === 0) continue
    const effectiveTitle = title.length > 0 ? title : prompt.slice(0, 64)
    const effectivePrompt = prompt.length > 0 ? prompt : effectiveTitle
    cleaned.push({
      title: effectiveTitle,
      prompt: effectivePrompt,
      branchName: normalizeBranchName(intent.branchName, effectiveTitle),
      ...(intent.executionTarget !== undefined ? { executionTarget: intent.executionTarget } : {}),
      ...(intent.desktopHostId !== undefined ? { desktopHostId: intent.desktopHostId } : {}),
      ...(intent.providerAccountId !== undefined
        ? { providerAccountId: intent.providerAccountId }
        : {}),
      ...(intent.runtimeId !== undefined ? { runtimeId: intent.runtimeId } : {}),
      ...(intent.runtimeLabel !== undefined ? { runtimeLabel: intent.runtimeLabel } : {}),
      ...(intent.runtimeKind !== undefined ? { runtimeKind: intent.runtimeKind } : {}),
      ...(intent.model !== undefined ? { model: intent.model } : {}),
      ...(intent.effort !== undefined ? { effort: intent.effort } : {}),
      ...(intent.harness !== undefined ? { harness: intent.harness } : {}),
      ...(intent.executionWarning !== undefined
        ? { executionWarning: intent.executionWarning }
        : {})
    })
  }

  if (cleaned.length === 0) {
    return { tasks: [], deferredNotes: [], rawIntentCount: 0 }
  }

  const defaultTarget = opts?.defaultExecutionTarget ?? "cloud"
  const defaultDesktopHostId = opts?.defaultDesktopHostId
  const defaultProviderAccountId = opts?.defaultProviderAccountId
  const defaultModel = opts?.defaultModel
  const defaultEffort = opts?.defaultEffort
  const defaultHarness = opts?.defaultHarness
  const maxTasks =
    opts?.maxTasks !== undefined && Number.isFinite(opts.maxTasks) && opts.maxTasks > 0
      ? Math.floor(opts.maxTasks)
      : undefined

  const activeRaw: Array<RawTaskIntent> = []
  const deferredRaw: Array<RawTaskIntent> = []

  for (const intent of cleaned) {
    if (isDeferredIntent(intent)) {
      deferredRaw.push(intent)
    } else {
      activeRaw.push(intent)
    }
  }

  const activeClusters = clusterIntents(activeRaw)
  const deferredClusters = clusterIntents(deferredRaw)

  const tasks: Array<ProposedPlanTask> = []
  const deferredNotes: Array<string> = []
  let seq = 0

  const pushCluster = (cluster: IntentCluster, deferred: boolean): void => {
    seq += 1
    const first = cluster.items[0]!
    const title = buildMergedTitle(cluster.items)
    const prompt = buildMergedPrompt(cluster.items)
    const branchName = first.branchName
    const explicitTarget = cluster.items.find((i) => i.executionTarget !== undefined)?.executionTarget
    const executionTarget = explicitTarget ?? detectExecutionTarget(cluster.items, defaultTarget)
    const desktopHostId =
      cluster.items.find((i) => i.desktopHostId !== undefined)?.desktopHostId ??
      (executionTarget === "desktop" ? defaultDesktopHostId : undefined)
    const providerAccountId =
      cluster.items.find((i) => i.providerAccountId !== undefined)?.providerAccountId ??
      defaultProviderAccountId
    const runtimeId =
      cluster.items.find((i) => i.runtimeId !== undefined)?.runtimeId ??
      opts?.defaultRuntimeId
    const runtimeLabel =
      cluster.items.find((i) => i.runtimeLabel !== undefined)?.runtimeLabel ??
      opts?.defaultRuntimeLabel
    const runtimeKind =
      cluster.items.find((i) => i.runtimeKind !== undefined)?.runtimeKind ??
      opts?.defaultRuntimeKind
    const model =
      cluster.items.find((i) => i.model !== undefined)?.model ?? defaultModel
    const effort =
      cluster.items.find((i) => i.effort !== undefined)?.effort ?? defaultEffort
    const harness =
      cluster.items.find((i) => i.harness !== undefined)?.harness ?? defaultHarness
    const executionWarning = cluster.items.find((i) => i.executionWarning)?.executionWarning
    const coalescedFromCount = cluster.items.length

    const task: ProposedPlanTask = {
      id: `plan_task_${seq}`,
      title,
      prompt,
      branchName,
      executionTarget,
      ...(executionTarget === "desktop" && desktopHostId !== undefined
        ? { desktopHostId }
        : {}),
      ...(providerAccountId !== undefined ? { providerAccountId } : {}),
      ...(runtimeId !== undefined ? { runtimeId } : {}),
      ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
      ...(runtimeKind !== undefined ? { runtimeKind } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(harness !== undefined ? { harness } : {}),
      ...(executionWarning !== undefined ? { executionWarning } : {}),
      ...(coalescedFromCount > 1 ? { coalescedFromCount } : {}),
      ...(deferred ? { deferred: true } : {}),
      selected: !deferred
    }
    tasks.push(task)
  }

  for (let idx = 0; idx < activeClusters.length; idx += 1) {
    const cluster = activeClusters[idx]!
    if (maxTasks !== undefined && idx >= maxTasks) {
      const title = buildMergedTitle(cluster.items)
      pushCluster(cluster, true)
      deferredNotes.push(`Queued after max ${maxTasks} parallel threads: ${title}`)
    } else {
      pushCluster(cluster, false)
    }
  }

  for (const cluster of deferredClusters) {
    const title = buildMergedTitle(cluster.items)
    pushCluster(cluster, true)
    deferredNotes.push(`Deferred until upstream work lands: ${title}`)
  }

  return {
    tasks,
    deferredNotes,
    rawIntentCount: cleaned.length
  }
}

const buildScopeFirstQuestions = (
  message: string,
  projectName: string,
  defaultExecutionTarget: "cloud" | "desktop"
): ReadonlyArray<CoordinatorClarifyingQuestion> => {
  const topic = message.trim().replace(/\s+/g, " ").slice(0, 140) || `work in ${projectName}`
  const lower = topic.toLowerCase()
  const isDesignOrUx = /\b(?:rethink|redesign|onboarding|ui|ux|layout|flow|cleaner|simpler)\b/i.test(
    lower
  )

  const scopeQuestion: CoordinatorClarifyingQuestion = {
    id: "scope_approach",
    question: isDesignOrUx
      ? "Which direction should we take first?"
      : "How should we scope this pass?",
    options: [
      {
        id: "minimal",
        label: "Minimal focused change",
        description: "Smallest targeted PR touching only the core path",
        promptReply: `Start with a minimal focused change for: ${topic}. Keep it to one small, targeted PR.`
      },
      {
        id: "full_refactor",
        label: "Full refactor with tests",
        description: "End-to-end cleanup with automated test coverage",
        promptReply: `Do a thorough refactor with automated tests for: ${topic}.`
      },
      {
        id: "design_options",
        label: "Compare 2 options first",
        description: "Draft a brief trade-off note before changing code",
        promptReply: `Before modifying code, draft 2 concrete options and trade-offs for: ${topic}.`
      }
    ]
  }

  const targetQuestion: CoordinatorClarifyingQuestion = {
    id: "execution_target",
    question: "Where should this thread run?",
    options: [
      {
        id: "cloud",
        label: defaultExecutionTarget === "cloud" ? "Cloud sandbox (default)" : "Cloud sandbox",
        description: "Isolated Linux sandbox with automated branch & PR flow",
        promptReply: `Run in a cloud sandbox for ${projectName}: ${topic}`
      },
      {
        id: "desktop",
        label:
          defaultExecutionTarget === "desktop" ? "Connected desktop (default)" : "Connected desktop",
        description: "Use your local tools, simulator, or local preview",
        promptReply: `Run on my connected desktop for ${projectName}: ${topic}`
      }
    ]
  }

  return [scopeQuestion, targetQuestion]
}

/**
 * Builds a structured `ProposedProjectPlan` ready for rendering in `CoordinatorPlanCard`.
 * Supports both multi-task `planBeforeStart` coalesced fan-out and open-ended `scope_first`
 * interactive clarifying questions.
 */
export const buildProposedProjectPlan = (
  params: BuildProposedProjectPlanParams
): ProposedProjectPlan => {
  const createdAtMs = params.nowMs ?? Date.now()
  const defaultTarget = params.defaultExecutionTarget ?? "cloud"
  const coalesced = coalesceTaskIntents(params.parsedIntents, {
    defaultExecutionTarget: defaultTarget,
    defaultDesktopHostId: params.defaultDesktopHostId,
    defaultProviderAccountId: params.defaultProviderAccountId,
    defaultModel: params.defaultModel,
    defaultEffort: params.defaultEffort,
    defaultHarness: params.defaultHarness,
    maxTasks: params.maxTasks
  })

  const activeTaskCount = coalesced.tasks.filter((task) => !task.deferred).length
  const deferredCount = coalesced.tasks.filter((task) => Boolean(task.deferred)).length

  const isScopeFirstMode =
    params.isScopeFirst === true && params.parsedIntents.length <= 1
  const clarifyingQuestions = [
    ...(isScopeFirstMode
      ? buildScopeFirstQuestions(params.message, params.projectName, defaultTarget)
      : []),
    ...(params.extraClarifyingQuestions ?? [])
  ]

  let summary: string
  if (isScopeFirstMode) {
    summary =
      activeTaskCount === 1
        ? `Pick a scope or approve the starting thread for ${params.projectName}.`
        : `Let's clarify scope before launching threads in ${params.projectName}.`
  } else if (coalesced.rawIntentCount > activeTaskCount && deferredCount > 0) {
    summary = `Coalesced ${coalesced.rawIntentCount} items into ${activeTaskCount} active ${activeTaskCount === 1 ? "thread" : "threads"} (${deferredCount} deferred until upstream PRs land).`
  } else if (coalesced.rawIntentCount > activeTaskCount) {
    summary = `Coalesced ${coalesced.rawIntentCount} items into ${activeTaskCount} ${activeTaskCount === 1 ? "thread" : "threads"} for ${params.projectName}.`
  } else if (activeTaskCount > 0) {
    summary = `Ready to launch ${activeTaskCount} ${activeTaskCount === 1 ? "thread" : "threads"} in ${params.projectName}.`
  } else if (deferredCount > 0) {
    summary = `${deferredCount} downstream ${deferredCount === 1 ? "task" : "tasks"} held until upstream work lands.`
  } else {
    summary = `No executable threads proposed for ${params.projectName}.`
  }

  const id =
    params.planId ??
    `plan_${slugifyKeyPart(params.projectName)}_${hashShort(`${params.message}:${createdAtMs}`)}`

  return {
    id,
    summary,
    rawIntentCount: coalesced.rawIntentCount,
    coalescedTaskCount: activeTaskCount,
    tasks: [...coalesced.tasks],
    clarifyingQuestions: [...clarifyingQuestions],
    createdAtMs
  }
}

// ---------------------------------------------------------------------------
// Coordinator Chronological Rollup Formatter (Deduplicatable)
// ---------------------------------------------------------------------------

export type CoordinatorRollupEvent =
  | {
      readonly kind: "pr_opened"
      readonly repoSlug: string
      readonly prNumber: number
      readonly title: string
      readonly url?: string | undefined
      readonly branchName?: string | undefined
      readonly threadTitle?: string | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "pr_merged"
      readonly repoSlug: string
      readonly prNumber: number
      readonly title: string
      readonly url?: string | undefined
      readonly branchName?: string | undefined
      readonly threadTitle?: string | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "waiting_on_user"
      readonly conversationId: string
      readonly threadTitle: string
      readonly question: string
      readonly branchName?: string | undefined
    }
  | {
      readonly kind: "artifact_created"
      readonly itemId: string
      readonly title: string
      readonly folder?: string | undefined
      readonly summary?: string | undefined
      readonly threadTitle?: string | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "ci_failed"
      readonly repoSlug: string
      readonly prNumber: number
      readonly title?: string | undefined
      readonly failedCount?: number | undefined
      readonly checkName?: string | undefined
      readonly url?: string | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "review_requested"
      readonly conversationId: string
      readonly threadTitle: string
      readonly repoSlug?: string | undefined
      readonly prNumber?: number | undefined
      readonly summary?: string | undefined
      readonly url?: string | undefined
    }
  | {
      readonly kind: "routine_alert"
      readonly routineId: string
      readonly routineName: string
      readonly status: string
      readonly summary: string
      readonly runKey?: string | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "thread_ready"
      readonly conversationId: string
      readonly threadTitle: string
      readonly branchName?: string | undefined
      readonly summary?: string | undefined
    }

export interface FormattedCoordinatorRollup {
  readonly key: string
  readonly markdown: string
}

const formatPrRef = (prNumber: number, url: string | undefined): string =>
  url && url.trim().length > 0 ? `[#${prNumber}](${url.trim()})` : `#${prNumber}`

const cleanInline = (value: string): string => value.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim()

/**
 * Formats a Project lifecycle event into a crisp, deduplicatable Coordinator timeline
 * rollup entry with a deterministic `key` (e.g. `pr_opened:OpenAgentsInc/openagents#42`).
 */
export const formatCoordinatorRollupMessage = (
  ev: CoordinatorRollupEvent
): FormattedCoordinatorRollup => {
  switch (ev.kind) {
    case "pr_opened": {
      const repo = ev.repoSlug.trim()
      const ref = formatPrRef(ev.prNumber, ev.url)
      const title = cleanInline(ev.title)
      const branchSuffix = ev.branchName?.trim() ? ` from \`${ev.branchName.trim()}\`` : ""
      return {
        key: `pr_opened:${repo}#${ev.prNumber}`,
        markdown: `Opened PR ${ref} (**${title}**) on \`${repo}\`${branchSuffix}.`
      }
    }

    case "pr_merged": {
      const repo = ev.repoSlug.trim()
      const ref = formatPrRef(ev.prNumber, ev.url)
      const title = cleanInline(ev.title)
      return {
        key: `pr_merged:${repo}#${ev.prNumber}`,
        markdown: `Merged PR ${ref} (**${title}**) into \`${repo}\`.`
      }
    }

    case "waiting_on_user": {
      const title = cleanInline(ev.threadTitle)
      const question = cleanInline(ev.question)
      const branchSuffix = ev.branchName?.trim() ? ` (\`${ev.branchName.trim()}\`)` : ""
      return {
        key: `waiting_on_user:${ev.conversationId.trim()}:${hashShort(question.toLowerCase())}`,
        markdown: `**${title}**${branchSuffix} is waiting on your input: "${question}"`
      }
    }

    case "artifact_created": {
      const title = cleanInline(ev.title)
      const folderPart = ev.folder?.trim() ? ` in \`${ev.folder.trim()}\`` : ""
      const fromThread = ev.threadTitle?.trim() ? ` from **${cleanInline(ev.threadTitle)}**` : ""
      const summaryPart = ev.summary?.trim() ? ` — ${cleanInline(ev.summary)}` : ""
      return {
        key: `artifact_created:${ev.itemId.trim()}`,
        markdown: `Saved artifact **${title}**${folderPart}${fromThread}${summaryPart}.`
      }
    }

    case "ci_failed": {
      const repo = ev.repoSlug.trim()
      const ref = formatPrRef(ev.prNumber, ev.url)
      const checkSuffix = ev.checkName?.trim()
        ? ` (\`${cleanInline(ev.checkName)}\`)`
        : ev.failedCount !== undefined && ev.failedCount > 0
          ? ` (${ev.failedCount} failing ${ev.failedCount === 1 ? "check" : "checks"})`
          : ""
      const titlePart = ev.title?.trim() ? ` — **${cleanInline(ev.title)}**` : ""
      const keyDiscriminator = ev.checkName?.trim()
        ? slugifyKeyPart(ev.checkName)
        : String(ev.failedCount ?? 1)
      return {
        key: `ci_failed:${repo}#${ev.prNumber}:${keyDiscriminator}`,
        markdown: `CI failed on PR ${ref} on \`${repo}\`${checkSuffix}${titlePart}.`
      }
    }

    case "review_requested": {
      const title = cleanInline(ev.threadTitle)
      const hasPr = Boolean(ev.repoSlug?.trim()) && ev.prNumber !== undefined
      const key = hasPr
        ? `review_requested:${ev.repoSlug!.trim()}#${ev.prNumber!}`
        : `review_requested:${ev.conversationId.trim()}`
      const prPart = hasPr
        ? ` (PR ${formatPrRef(ev.prNumber!, ev.url)} on \`${ev.repoSlug!.trim()}\`)`
        : ""
      const summaryPart = ev.summary?.trim() ? `: ${cleanInline(ev.summary)}` : "."
      return {
        key,
        markdown: `**${title}** is ready for review${prPart}${summaryPart}`
      }
    }

    case "routine_alert": {
      const name = cleanInline(ev.routineName)
      const status = cleanInline(ev.status)
      const summary = cleanInline(ev.summary)
      const runPart = ev.runKey?.trim()
        ? slugifyKeyPart(ev.runKey)
        : hashShort(`${status.toLowerCase()}:${summary.toLowerCase()}`)
      return {
        key: `routine_alert:${ev.routineId.trim()}:${runPart}`,
        markdown: `Routine **${name}** (${status}): ${summary}`
      }
    }

    case "thread_ready": {
      const title = cleanInline(ev.threadTitle)
      const branchPart = ev.branchName?.trim() ? ` (\`${ev.branchName.trim()}\`)` : ""
      const summaryPart = ev.summary?.trim() ? ` — ${cleanInline(ev.summary)}` : "."
      return {
        key: `thread_ready:${ev.conversationId.trim()}`,
        markdown: `**${title}**${branchPart} finished and is ready${summaryPart}`
      }
    }
  }
}
