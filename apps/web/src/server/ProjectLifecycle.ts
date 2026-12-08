import { createHash } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildGoalReopenPrompt,
  encodeGoalVerificationReceiptForTurnEvent,
  parseGoalCommand,
  resolveAutonomousGoalSpec,
  type GoalSpec,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  decideMemoryDistillation,
  extractDurableMemoryBullets,
  mergeDistilledMemory
} from "@openagentsinc/shared/memory-distillation.ts"
import type { PathScopePolicy } from "@openagentsinc/shared/path-scope-policy.ts"
import type {
  ProjectRecord,
  ProjectThreadSummary,
  ProjectWorkspaceBundle,
  ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import {
  GitHubPrService,
  isValidCommitSha,
  type GitHubCommitStatusState,
  type GitHubPrServiceApi,
  type PublishedCommitStatus
} from "./GitHubPrService.ts"
import { GoalVerifier, type GoalVerifierApi } from "./GoalVerifier.ts"
import {
  ProjectWorkspaceStore,
  type ProjectWorkspaceStoreApi
} from "./ProjectWorkspaceStore.ts"
import {
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "./SessionEventStore.ts"

export const MIN_DELIVERABLE_ARTIFACT_CHARS = 900
export const MIN_DELIVERABLE_PROSE_CHARS = 300
export const MIN_DELIVERABLE_PROSE_RATIO = 0.35
export const DEFAULT_MAX_CONCURRENT_THREADS = 4
export const MAX_COORDINATOR_ROLLUP_DEDUP_KEYS = 1024
export const DEFAULT_AUTO_CONTINUE_DELAY_MS = 60_000
export const MIN_AUTO_CONTINUE_DELAY_MS = 30_000
export const MAX_AUTO_CONTINUE_DELAY_MS = 900_000
export const DEFAULT_VERIFIER_STATUS_CONTEXT = "openagents/verify"
export const DEFAULT_CONTROL_PLANE_BASE_URL = "https://openagents.com"
export const AUTO_CONTINUE_TRIAGE_SUMMARY =
  "Paused for usage limit reset — scheduled to auto-continue"

const GITHUB_PR_URL_RE =
  /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/g

const QUEUED_SUMMARY_RE = /\bqueued\b|waiting\s+for\s+slot|waiting\s+in\s+queue/i
const NON_QUEUED_IDLE_SUMMARY_RE =
  /\b(?:paused|cancelled|canceled|stopped|aborted|skipped|manual|archived|resolved)\b/i
const CONVERSATIONAL_LEADIN_RE =
  /^(?:here(?:'s| is| are)|below (?:is|are)|i(?:'ve| have)?\s+(?:written|created|drafted|prepared)|sure[,!]|certainly[,!]|of course[,!]).*:$/i

const RATE_LIMIT_OR_QUOTA_TEXT_RE =
  /\b(?:rate[\s_-]*limit(?:ed|ing|s)?|too\s+many\s+requests|resource[\s_-]*exhausted|usage[\s_-]*limit(?:s|ed)?|out\s+of\s+quota|insufficient[\s_-]+quota|quota[\s_-]*(?:exceeded|exhausted|limit|reached|depleted|hit|error)|(?:exceeded|exhausted|daily|monthly|hourly|api|token|rate|usage|billing|model|provider)[\s_-]+(?:your\s+(?:current\s+)?)?quota|no[\s_-]*capacity|(?:at|out\s+of)\s+capacity|capacity\s+(?:exceeded|exhausted|limit)|(?:overloaded_error|(?:temporarily|server|model|service)\s+overloaded)|(?:tokens|requests)\s+per\s+(?:minute|second|hour|day)|(?:tpm|rpm|rpd|tpd)\s+limit|(?:spending|credit|token|hourly|daily|weekly|5-?hour)\s+limit|limit\s+reset|throttl(?:ed|ing))\b/i

const HTTP_429_POSITIVE_RE = /(?:^|[\s([{"'=:,-])429(?=$|[\s)\]}"',:;.-])/
const HTTP_429_FALSE_POSITIVE_RE =
  /(?:(?:\.[a-z0-9]{1,6}):429\b|\b(?:line|col|column|port|pid|exit(?:\s+code)?|expected|actual|received|offset|index|row|id|pr)\s*[:=#-]?\s*429\b|#429\b)/gi

export interface DetectedGitHubPrUrl {
  readonly repoSlug: string
  readonly prNumber: number
  readonly url: string
}

export interface DetectedPrEvent extends DetectedGitHubPrUrl {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
}

export interface ExtractedDeliverableArtifact {
  readonly itemId: string
  readonly title: string
  readonly folder: string
  readonly content: string
  readonly summary: string
}

export interface AutoContinueScheduleEvent {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly threadTitle: string
  readonly branchName: string
  readonly delayMs: number
  readonly reason: string
}

export interface PostCoordinatorRollupParams {
  readonly accountId: string
  readonly projectId: string
  readonly teamId?: string | null | undefined
  readonly coordinatorConversationId: string
  readonly dedupKey: string
  readonly markdown: string
}

export type WebhookCoordinatorRollupKind = "pr_merged" | "ci_failed" | "review_requested"

export interface PostWebhookCoordinatorRollupParams {
  readonly accountId: string
  readonly projectId: string
  readonly kind: WebhookCoordinatorRollupKind
  readonly repoSlug: string
  readonly prNumber: number
  readonly summary?: string | undefined
  readonly conversationId?: string | null | undefined
}

export interface GoalReopenEvent {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId: string
  readonly branchName: string
  readonly spec: GoalSpec
  readonly report: GoalVerificationReport
  readonly reopenPrompt: string
}

export interface PublishGoalVerificationCommitStatusParams {
  readonly accountId: string
  readonly projectId: string
  readonly conversationId?: string | undefined
  readonly report: GoalVerificationReport
  readonly repoSlug?: string | undefined
  readonly sha?: string | undefined
  readonly prNumber?: number | undefined
  readonly token?: string | undefined
  readonly context?: string | undefined
  readonly baseUrl?: string | undefined
  readonly workspace?: ProjectWorkspaceBundle | null | undefined
}

export type ProjectLifecycleHookError = Error | { readonly _tag: string }
export interface ProjectLifecycleDeps {
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore?: SessionEventStoreApi | undefined
  readonly goalVerifier?: GoalVerifierApi | undefined
  readonly gitHubPrService?: GitHubPrServiceApi | undefined
  readonly controlPlaneBaseUrl?: string | undefined
  readonly onDrainThread?:
    | ((thread: ProjectThreadSummary, context: { readonly accountId: string; readonly projectId: string }) => Effect.Effect<void, ProjectLifecycleHookError> | Promise<void> | void)
    | undefined
  readonly onPrUrlDetected?:
    | ((detected: DetectedPrEvent) => Effect.Effect<void, ProjectLifecycleHookError> | Promise<void> | void)
    | undefined
  readonly onScheduleAutoContinue?:
    | ((params: AutoContinueScheduleEvent) => Effect.Effect<void, ProjectLifecycleHookError> | Promise<void> | void)
    | undefined
  readonly onGoalReopen?:
    | ((params: GoalReopenEvent) => Effect.Effect<void, ProjectLifecycleHookError> | Promise<void> | void)
    | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly apiKey?: string | undefined
  readonly decisionsUrl?: string | undefined
  readonly decisionTimeoutMs?: number | undefined
}

export interface ProjectWorkerEventParams {
  readonly accountId: string
  readonly projectId: string | null | undefined
  readonly conversationId: string
  readonly event: WorkerEvent
  readonly snapshot?: Pick<SessionSnapshot, "title" | "messages"> | undefined
  readonly threadTitle?: string | undefined
  readonly userPrompt?: string | undefined
  readonly assistantReply?: string | undefined
  readonly goalSpec?: GoalSpec | undefined
  readonly verificationReport?: GoalVerificationReport | undefined
  readonly commitSha?: string | undefined
  readonly repoSlug?: string | undefined
  readonly githubToken?: string | undefined
  readonly verifyStatusContext?: string | undefined
  readonly cwd?: string | undefined
  readonly turnId?: string | undefined
  readonly iteration?: number | undefined
  readonly turnEvents?: ReadonlyArray<unknown> | undefined
  readonly requireStageB?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface ProjectWorkerEventOutcome {
  readonly handled: boolean
  readonly triageState?: ThreadTriageState | undefined
  readonly triageSummary?: string | undefined
  readonly detectedPrs: ReadonlyArray<DetectedGitHubPrUrl>
  readonly upsertedArtifactId?: string | undefined
  readonly distilledMemoryBullets: ReadonlyArray<string>
  readonly drainedThreads: ReadonlyArray<ProjectThreadSummary>
  readonly autoContinueScheduled?: boolean | undefined
  readonly postedRollups?: ReadonlyArray<string> | undefined
  readonly verificationReport?: GoalVerificationReport | undefined
  readonly publishedCommitStatus?: PublishedCommitStatus | undefined
  readonly goalReopened?: boolean | undefined
  readonly routineStatusUpdated?: string | undefined
}

/**
 * Deterministic RFC 4122 UUIDv5 artifact ID per conversation so follow-up edits
 * to a deliverable in the same thread cleanly update the existing Library item instead
 * of creating duplicates while keeping all user-facing URLs strictly UUID-formatted.
 */
export const makeArtifactItemId = (conversationId: string): string => {
  const digest = createHash("sha256")
    .update(`openagents:artifact:${conversationId.trim()}`)
    .digest()
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Extracts unique GitHub pull request URLs (`https://github.com/:owner/:repo/pull/:n`)
 * in order of appearance.
 */
export const extractGitHubPrUrls = (text: string): ReadonlyArray<DetectedGitHubPrUrl> => {
  if (text.trim().length === 0) return []
  const seen = new Set<string>()
  const out: Array<DetectedGitHubPrUrl> = []
  for (const match of text.matchAll(GITHUB_PR_URL_RE)) {
    const repoSlug = match[1]
    const prNumber = Number(match[2])
    if (!repoSlug || !Number.isFinite(prNumber) || prNumber <= 0) continue
    const key = `${repoSlug.toLowerCase()}#${prNumber}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      repoSlug,
      prNumber,
      url: `https://github.com/${repoSlug}/pull/${prNumber}`
    })
  }
  return out
}

const stripMarkdownInline = (text: string): string =>
  text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()

const truncateConcise = (text: string, maxChars: number): string => {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  const slice = trimmed.slice(0, maxChars - 1)
  const lastSpace = slice.lastIndexOf(" ")
  const cut = lastSpace >= Math.floor(maxChars * 0.5) ? slice.slice(0, lastSpace) : slice
  return `${cut.replace(/[,;:\-]+$/, "")}…`
}

/**
 * Extracts a concise single-line triage summary from an assistant's final reply,
 * preferring real summary prose over generic "Turn finished" placeholders.
 */
export const extractTriageSummaryFromReply = (
  reply: string,
  opts?: { readonly fallback?: string | undefined; readonly maxChars?: number | undefined }
): string => {
  const fallback = opts?.fallback ?? "Turn finished — ready for review"
  const maxChars = opts?.maxChars ?? 140
  const lines = reply.replace(/\r\n/g, "\n").split("\n")

  let fenceChar: string | null = null
  let headingCandidate = ""
  let leadinCandidate = ""
  const proseCandidates: Array<string> = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (fenceChar === null) {
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        fenceChar = trimmed.slice(0, 3)
        continue
      }
    } else {
      if (trimmed.startsWith(fenceChar)) {
        fenceChar = null
      }
      continue
    }

    if (trimmed.length === 0) continue
    if (/^[-_=*]{3,}$/.test(trimmed)) continue
    if (/^\|.*\|$/.test(trimmed)) continue

    if (/^#{1,6}\s+/.test(trimmed)) {
      if (headingCandidate.length === 0) {
        headingCandidate = stripMarkdownInline(trimmed.replace(/^#{1,6}\s+/, "").replace(/\s*#+\s*$/, ""))
      }
      continue
    }

    const cleaned = stripMarkdownInline(
      trimmed.replace(/^[-*•]+\s+/, "").replace(/^\d+[.)]\s+/, "")
    )
    if (cleaned.length < 4) continue
    if (/^https?:\/\/\S+$/i.test(cleaned)) continue
    if (CONVERSATIONAL_LEADIN_RE.test(cleaned)) {
      if (leadinCandidate.length === 0) leadinCandidate = cleaned
      continue
    }
    proseCandidates.push(cleaned)
    if (proseCandidates.length >= 3) break
  }

  const primary = proseCandidates[0] ?? (headingCandidate || leadinCandidate)
  if (primary.length === 0) return fallback

  // Extract first 1-2 sentences cleanly without exceeding maxChars
  const sentences = primary
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (sentences.length >= 2 && sentences[0]!.length + sentences[1]!.length + 1 <= maxChars) {
    return `${sentences[0]!} ${sentences[1]!}`
  }
  return truncateConcise(sentences[0] ?? primary, maxChars)
}

const formatFailureTriageSummary = (text: string, ending: string): string => {
  const clean = text.replace(/\s+/g, " ").trim()
  const detail = clean.length > 0 ? clean : ending
  return `Turn failed: ${truncateConcise(detail, 120)}`
}

interface MarkdownStructureAnalysis {
  readonly firstH1LineIndex: number
  readonly firstH1Title: string
  readonly h2Count: number
  readonly proseChars: number
  readonly totalNonEmptyChars: number
  readonly firstProseParagraph: string
}

const analyzeMarkdownStructure = (content: string): MarkdownStructureAnalysis => {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  let fenceChar: string | null = null
  let firstH1LineIndex = -1
  let firstH1Title = ""
  let h2Count = 0
  let proseChars = 0
  let totalNonEmptyChars = 0
  let firstProseParagraph = ""

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    totalNonEmptyChars += trimmed.length

    if (fenceChar === null) {
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        fenceChar = trimmed.slice(0, 3)
        continue
      }
    } else {
      if (trimmed.startsWith(fenceChar)) {
        fenceChar = null
      }
      continue
    }

    proseChars += trimmed.length

    const h1Match = trimmed.match(/^#\s+(.+)$/)
    if (h1Match && firstH1LineIndex === -1) {
      firstH1LineIndex = i
      firstH1Title = stripMarkdownInline(h1Match[1]!.replace(/\s*#+\s*$/, ""))
      continue
    }

    if (/^##\s+\S+/.test(trimmed)) {
      h2Count += 1
      continue
    }

    if (
      firstProseParagraph.length === 0 &&
      !/^#{1,6}\s+/.test(trimmed) &&
      !/^[-_=*]{3,}$/.test(trimmed) &&
      !/^\|.*\|$/.test(trimmed)
    ) {
      const candidate = stripMarkdownInline(
        trimmed.replace(/^[-*•]+\s+/, "").replace(/^\d+[.)]\s+/, "")
      )
      if (candidate.length >= 16) {
        firstProseParagraph = candidate
      }
    }
  }

  return {
    firstH1LineIndex,
    firstH1Title,
    h2Count,
    proseChars,
    totalNonEmptyChars,
    firstProseParagraph
  }
}

/**
 * Detects when a completed thread produced a substantial standalone markdown deliverable
 * (>= 900 chars, top-level `# ` heading + >= 2 `## ` sections, genuine prose rather than
 * a code-only dump or short chat reply) so it can be auto-indexed into the Shared Project
 * Library under `folder: "Artifacts"` with a deterministic `itemId`.
 */
export const extractDeliverableArtifact = (params: {
  readonly threadTitle: string
  readonly assistantReply: string
  readonly conversationId: string
}): ExtractedDeliverableArtifact | null => {
  const raw = params.assistantReply.replace(/\r\n/g, "\n").trim()
  if (raw.length < MIN_DELIVERABLE_ARTIFACT_CHARS) return null

  const initial = analyzeMarkdownStructure(raw)
  if (initial.firstH1LineIndex === -1 || initial.h2Count < 2) return null

  // Slice from the first top-level `# ` heading so conversational preambles aren't included
  const lines = raw.split("\n")
  const content = lines.slice(initial.firstH1LineIndex).join("\n").trim()
  if (content.length < MIN_DELIVERABLE_ARTIFACT_CHARS) return null

  const doc = analyzeMarkdownStructure(content)
  if (doc.h2Count < 2) return null

  const proseRatio =
    doc.totalNonEmptyChars > 0 ? doc.proseChars / doc.totalNonEmptyChars : 0
  if (doc.proseChars < MIN_DELIVERABLE_PROSE_CHARS || proseRatio < MIN_DELIVERABLE_PROSE_RATIO) {
    return null
  }

  const title = truncateConcise(
    doc.firstH1Title || params.threadTitle.trim() || "Project Artifact",
    120
  )
  const summary = truncateConcise(doc.firstProseParagraph || title, 180)

  return {
    itemId: makeArtifactItemId(params.conversationId),
    title,
    folder: "Artifacts",
    content,
    summary
  }
}

/**
 * Identifies whether a project thread is waiting in the concurrency queue to be started.
 */
export const isQueuedThread = (thread: ProjectThreadSummary): boolean => {
  if (thread.triageState !== "idle") return false
  const summary = thread.triageSummary.trim()
  if (QUEUED_SUMMARY_RE.test(summary)) return true
  if (NON_QUEUED_IDLE_SUMMARY_RE.test(summary)) return false
  return thread.progressTotal === 0 && !thread.unread && thread.prs.length === 0
}

/**
 * Selects queued project threads to auto-drain when a concurrency slot opens up.
 * - Returns `[]` when the project is paused or archived.
 * - Counts active `working` threads excluding `opts.finishedConversationId`.
 * - Picks up to `maxConcurrent - workingCount` oldest queued threads (FIFO by `createdAtMs`).
 */
export const selectQueuedThreadsToDrain = (
  workspace: ProjectWorkspaceBundle,
  opts?: { readonly finishedConversationId?: string | undefined }
): ReadonlyArray<ProjectThreadSummary> => {
  if (workspace.project.paused === true || workspace.project.archived === true) {
    return []
  }

  const finishedId = opts?.finishedConversationId
  const workingCount = workspace.threads.filter(
    (t) => t.triageState === "working" && t.conversationId !== finishedId
  ).length
  const maxConcurrent = Math.max(
    1,
    Math.floor(workspace.project.maxConcurrentThreads ?? DEFAULT_MAX_CONCURRENT_THREADS)
  )
  const availableSlots = Math.max(0, maxConcurrent - workingCount)
  if (availableSlots === 0) return []

  return workspace.threads
    .filter((t) => t.conversationId !== finishedId && isQueuedThread(t))
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.conversationId.localeCompare(b.conversationId))
    .slice(0, availableSlots)
}

const runOptionalCallback = <E>(
  fn: () => Effect.Effect<void, E> | Promise<void> | void
): Effect.Effect<void> =>
  Effect.suspend(() => {
    try {
      const result = fn()
      if (Effect.isEffect(result)) {
        return result.pipe(Effect.ignore)
      }
      if (
        result !== undefined &&
        result !== null &&
        typeof (result as Promise<void>).then === "function"
      ) {
        return Effect.tryPromise(() => result as Promise<void>).pipe(Effect.ignore)
      }
      return Effect.void
    } catch {
      return Effect.void
    }
  })

const resolveLatestUserPrompt = (params: ProjectWorkerEventParams): string => {
  if (params.userPrompt !== undefined) return params.userPrompt
  const messages = params.snapshot?.messages ?? []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.role === "user" && msg.text.trim().length > 0) {
      return msg.text
    }
  }
  return ""
}

const resolveLatestAssistantReply = (
  params: ProjectWorkerEventParams,
  fallbackText: string
): string => {
  if (params.assistantReply !== undefined) return params.assistantReply
  const messages = params.snapshot?.messages ?? []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.text.trim().length > 0) {
      return msg.text
    }
  }
  return fallbackText
}

const syncDetectedPrs = (
  deps: ProjectLifecycleDeps,
  opts: {
    readonly accountId: string
    readonly projectId: string
    readonly conversationId: string
    readonly threadTitle: string
    readonly prs: ReadonlyArray<DetectedGitHubPrUrl>
  }
): Effect.Effect<void> =>
  Effect.gen(function*() {
    for (const pr of opts.prs) {
      yield* deps.workspaceStore
        .upsertPullRequest(opts.accountId, opts.projectId, {
          conversationId: opts.conversationId,
          repoSlug: pr.repoSlug,
          prNumber: pr.prNumber,
          title: opts.threadTitle || `PR #${pr.prNumber}`,
          url: pr.url,
          status: "open"
        })
        .pipe(Effect.ignore)

      if (deps.onPrUrlDetected) {
        const callback = deps.onPrUrlDetected
        yield* runOptionalCallback(() =>
          callback({
            accountId: opts.accountId,
            projectId: opts.projectId,
            conversationId: opts.conversationId,
            repoSlug: pr.repoSlug,
            prNumber: pr.prNumber,
            url: pr.url
          })
        )
      }
    }
  })

const coordinatorRollupDedupByStore = new WeakMap<SessionEventStoreApi, Set<string>>()

const getCoordinatorRollupDedupSet = (eventStore: SessionEventStoreApi): Set<string> => {
  let set = coordinatorRollupDedupByStore.get(eventStore)
  if (!set) {
    set = new Set<string>()
    coordinatorRollupDedupByStore.set(eventStore, set)
  }
  return set
}

const tryReserveRollupDedupKey = (
  dedupSet: Set<string>,
  projectId: string,
  dedupKey: string
): string | null => {
  const cleanKey = dedupKey.trim()
  if (cleanKey.length === 0) return ""
  const fullKey = `${projectId}:${cleanKey}`
  if (dedupSet.has(fullKey)) return null
  while (dedupSet.size >= MAX_COORDINATOR_ROLLUP_DEDUP_KEYS) {
    const oldest = dedupSet.values().next().value
    if (oldest === undefined) break
    dedupSet.delete(oldest)
  }
  dedupSet.add(fullKey)
  return fullKey
}

const resolveCoordinatorConversationId = (
  projectId: string,
  workspace: ProjectWorkspaceBundle | null
): string => {
  const fromBundle = workspace?.coordinatorConversationId?.trim()
  if (fromBundle && fromBundle.length > 0) return fromBundle
  const fromProject = workspace?.project.coordinatorConversationId?.trim()
  if (fromProject && fromProject.length > 0) return fromProject
  return `coord_${projectId}`
}

const hasHttp429Signal = (text: string): boolean => {
  if (!text.includes("429")) return false
  const stripped = text.replace(HTTP_429_FALSE_POSITIVE_RE, "")
  return HTTP_429_POSITIVE_RE.test(stripped)
}

/**
 * Returns `true` when an `ended` worker event indicates a provider rate limit,
 * usage quota exhaustion, or temporary capacity limit (rather than an ordinary
 * compiler, test, or runtime failure).
 */
export const isRateLimitOrCapacityEnding = (ending: string, text: string): boolean => {
  const normEnding = ending.trim().toLowerCase()
  if (normEnding === "no_capacity" || normEnding === "usage_limit") return true
  if (normEnding !== "failed") return false
  const cleanText = text.trim()
  if (cleanText.length === 0) return false
  return RATE_LIMIT_OR_QUOTA_TEXT_RE.test(cleanText) || hasHttp429Signal(cleanText)
}

const clampAutoContinueDelayMs = (ms: number): number =>
  Math.min(MAX_AUTO_CONTINUE_DELAY_MS, Math.max(MIN_AUTO_CONTINUE_DELAY_MS, Math.round(ms)))

/**
 * Parses an optional retry/reset delay hint from provider error text, falling back
 * to `DEFAULT_AUTO_CONTINUE_DELAY_MS` (60s) and clamping into `30_000..900_000` ms.
 */
export const parseAutoContinueRetryDelayMs = (
  text: string,
  nowMs: number = Date.now()
): number => {
  const clean = text.trim()
  if (clean.length === 0) return DEFAULT_AUTO_CONTINUE_DELAY_MS

  const compoundMatch = clean.match(
    /(?:retry[\s_-]*after|retry[\s_-]*delay|retry\s+in|try\s+again\s+in|resets?\s+in|wait(?:\s+for)?|available\s+in)"?\s*[:=]?\s*"?(\d+)\s*(?:m|min|mins|minute|minutes)\s*(?:and\s+)?(\d+)\s*(?:s|sec|secs|second|seconds)\b/i
  )
  if (compoundMatch) {
    const mins = Number(compoundMatch[1])
    const secs = Number(compoundMatch[2])
    const totalMs = (mins * 60 + secs) * 1000
    if (Number.isFinite(totalMs) && totalMs > 0) {
      return clampAutoContinueDelayMs(totalMs)
    }
  }

  const unitMatch = clean.match(
    /(?:retry[\s_-]*after|retry[\s_-]*delay|retry\s+in|try\s+again\s+in|resets?\s+in|wait(?:\s+for)?|available\s+in)"?\s*[:=]?\s*"?(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\b/i
  )
  if (unitMatch) {
    const value = Number(unitMatch[1])
    const unit = unitMatch[2]!.toLowerCase()
    if (Number.isFinite(value) && value > 0) {
      let ms = value * 1000
      if (unit === "ms" || unit.startsWith("millisecond")) {
        ms = value
      } else if (unit === "m" || unit.startsWith("min")) {
        ms = value * 60_000
      } else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) {
        ms = value * 3_600_000
      }
      return clampAutoContinueDelayMs(ms)
    }
  }

  const bareRetryAfterMatch = clean.match(
    /\bretry[\s_-]*after"?\s*[:=]\s*"?(\d+)(?!\s*(?:ms|s|m|h|[a-z]))/i
  )
  if (bareRetryAfterMatch) {
    const secs = Number(bareRetryAfterMatch[1])
    if (Number.isFinite(secs) && secs > 0) {
      return clampAutoContinueDelayMs(secs * 1000)
    }
  }

  const isoMatch = clean.match(
    /(?:resets?\s+at|retry[\s_-]*after|until)"?\s*[:=]?\s*"?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i
  )
  if (isoMatch) {
    const targetMs = Date.parse(isoMatch[1]!)
    if (Number.isFinite(targetMs) && targetMs > nowMs) {
      return clampAutoContinueDelayMs(targetMs - nowMs)
    }
  }

  return DEFAULT_AUTO_CONTINUE_DELAY_MS
}

/**
 * Posts a concise, deduplicated milestone rollup message into a project's Coordinator
 * timeline (`completed` assistant event with `model: "coordinator-rollup"` and
 * `stopReason: "rollup"`). Returns `true` when posted, `false` when deduplicated
 * or when `deps.eventStore` is unavailable.
 */
export const postCoordinatorRollup = (
  deps: Pick<ProjectLifecycleDeps, "eventStore">,
  params: PostCoordinatorRollupParams
): Effect.Effect<boolean> =>
  Effect.gen(function*() {
    const eventStore = deps.eventStore
    if (!eventStore) return false

    const accountId = params.accountId.trim()
    const projectId = params.projectId.trim()
    const coordinatorConversationId = params.coordinatorConversationId.trim()
    const markdown = params.markdown.trim()
    if (
      accountId.length === 0 ||
      projectId.length === 0 ||
      coordinatorConversationId.length === 0 ||
      markdown.length === 0
    ) {
      return false
    }

    const dedupSet = getCoordinatorRollupDedupSet(eventStore)
    const reservedKey = tryReserveRollupDedupKey(dedupSet, projectId, params.dedupKey)
    if (reservedKey === null) return false

    const teamId = params.teamId?.trim() ?? ""
    yield* eventStore
      .ensureConversation(accountId, coordinatorConversationId, {
        sourceDevice: "web",
        projectId,
        ...(teamId.length > 0 ? { teamId } : {})
      })
      .pipe(Effect.ignore)

    const appendRes = yield* eventStore
      .appendEvent(accountId, {
        conversation: coordinatorConversationId,
        turn: makeTurnId(),
        event: {
          kind: "completed",
          text: markdown,
          stopReason: "rollup"
        },
        compute: "sandbox",
        model: "coordinator-rollup",
        costMsat: 0,
        sourceDevice: "web",
        workspace: ""
      })
      .pipe(Effect.result)

    if (appendRes._tag === "Failure") {
      if (reservedKey.length > 0) {
        dedupSet.delete(reservedKey)
      }
      return false
    }

    return true
  })

/**
 * Resolves a project's Coordinator conversation via `workspaceStore.getWorkspace`
 * and posts a deduplicated GitHub webhook rollup (`pr_merged`, `ci_failed`, or
 * `review_requested`) to the Coordinator feed.
 */
export const postWebhookCoordinatorRollup = (
  deps: Pick<ProjectLifecycleDeps, "workspaceStore" | "eventStore">,
  params: PostWebhookCoordinatorRollupParams
): Effect.Effect<boolean> =>
  Effect.gen(function*() {
    if (!deps.eventStore) return false

    const accountId = params.accountId.trim()
    const projectId = params.projectId.trim()
    const repoSlug = params.repoSlug.trim()
    if (
      accountId.length === 0 ||
      projectId.length === 0 ||
      repoSlug.length === 0 ||
      !Number.isFinite(params.prNumber) ||
      params.prNumber <= 0
    ) {
      return false
    }

    const workspace = yield* deps.workspaceStore
      .getWorkspace(accountId, projectId)
      .pipe(Effect.orElseSucceed(() => null))
    if (workspace === null) return false

    const coordinatorConversationId = resolveCoordinatorConversationId(projectId, workspace)
    const teamId = workspace.project.teamId
    const convId = params.conversationId?.trim() ?? ""
    const thread =
      convId.length > 0
        ? workspace.threads.find((t) => t.conversationId === convId)
        : undefined
    const threadTitle = thread?.title?.trim() ?? ""
    const threadSuffix = threadTitle.length > 0 ? ` (from **${threadTitle}**)` : ""
    const cleanSummary = params.summary?.replace(/\s+/g, " ").trim() ?? ""
    const summarySuffix =
      cleanSummary.length > 0 ? `: ${truncateConcise(cleanSummary, 160)}` : ""
    const prRef = `${repoSlug} #${params.prNumber}`
    const prUrl = `https://github.com/${repoSlug}/pull/${params.prNumber}`

    const summaryDigest = createHash("sha256")
      .update(cleanSummary.toLowerCase())
      .digest("hex")
      .slice(0, 8)

    let dedupKey: string
    let markdown: string
    switch (params.kind) {
      case "pr_merged":
        dedupKey = `webhook:pr_merged:${repoSlug}#${params.prNumber}`
        markdown = `PR merged — **${prRef}**${threadSuffix}${summarySuffix} (${prUrl})`
        break
      case "ci_failed":
        dedupKey = `webhook:ci_failed:${repoSlug}#${params.prNumber}:${summaryDigest}`
        markdown = `CI failed — **${prRef}**${threadSuffix}${summarySuffix} (${prUrl})`
        break
      case "review_requested":
        dedupKey = `webhook:review_requested:${repoSlug}#${params.prNumber}:${summaryDigest}`
        markdown = `Review requested — **${prRef}**${threadSuffix}${summarySuffix} (${prUrl})`
        break
    }

    return yield* postCoordinatorRollup(deps, {
      accountId,
      projectId,
      teamId,
      coordinatorConversationId,
      dedupKey,
      markdown
    })
  })

/**
 * Extracts optional project-level path-scope guardrails (`allowedPathGlobs` /
 * `forbiddenPathGlobs`) in the exact shape expected by `GitHubPrService.mergePullRequest`
 * and `GitHubPrService.checkPullRequestPathPolicy`.
 */
export const extractProjectPathPolicy = (
  project: Pick<ProjectRecord, "allowedPathGlobs" | "forbiddenPathGlobs"> | null | undefined
): PathScopePolicy => ({
  ...(project?.allowedPathGlobs !== undefined ? { allowedPathGlobs: project.allowedPathGlobs } : {}),
  ...(project?.forbiddenPathGlobs !== undefined
    ? { forbiddenPathGlobs: project.forbiddenPathGlobs }
    : {})
})

const extractShaFromVerificationReport = (report: GoalVerificationReport): string | null => {
  let fallbackHeadSha: string | null = null
  for (const check of report.stageA.checks) {
    if (check.remoteSha && isValidCommitSha(check.remoteSha)) {
      return check.remoteSha.trim()
    }
    if (fallbackHeadSha === null && check.headSha && isValidCommitSha(check.headSha)) {
      fallbackHeadSha = check.headSha.trim()
    }
  }
  return fallbackHeadSha
}

const buildVerificationStatusDescription = (report: GoalVerificationReport): string => {
  if (report.status === "complete") {
    const total = report.stageA.checks.length
    const passed = report.stageA.checks.filter((c) => c.passed).length
    if (total > 0) {
      const stageBNote = report.stageB ? ", Stage B approved" : ""
      return `Verification passed (${passed}/${total} checks${stageBNote})`
    }
    if (report.stageB?.summary && report.stageB.summary.trim().length > 0) {
      return `Verification passed: ${report.stageB.summary.trim()}`
    }
    return `OpenAgents verification passed (iteration ${report.iteration}/${report.maxIterations})`
  }

  const detail =
    report.failureChecklist[0] ??
    report.stageB?.summary ??
    "Independent verification failed"
  return `Verification ${report.status} (${report.iteration}/${report.maxIterations}): ${detail}`
}

/**
 * Publishes an OpenAgents Verifier GitHub Commit Status (`context: "openagents/verify"`,
 * `state: "success" | "failure"`) for a goal verification run without requiring GitHub Actions.
 *
 * Resolves the commit SHA from (1) explicit `params.sha`, (2) Stage A git_state check receipts,
 * or (3) the tracked PR's live head SHA via `gitHubPrService.syncPullRequest`.
 * Returns `null` safely if GitHub credentials, repo slug, or commit SHA are unavailable.
 */
export const publishGoalVerificationCommitStatus = (
  deps: Pick<ProjectLifecycleDeps, "gitHubPrService" | "workspaceStore" | "controlPlaneBaseUrl">,
  params: PublishGoalVerificationCommitStatusParams
): Effect.Effect<PublishedCommitStatus | null> =>
  Effect.gen(function*() {
    const ghPr = deps.gitHubPrService
    if (!ghPr) return null

    const accountId = params.accountId.trim()
    const projectId = params.projectId.trim()
    if (accountId.length === 0 || projectId.length === 0) return null

    const workspace =
      params.workspace !== undefined
        ? params.workspace
        : yield* deps.workspaceStore
            .getWorkspace(accountId, projectId)
            .pipe(Effect.orElseSucceed(() => null))

    const convId = params.conversationId?.trim() ?? ""
    const existingThread =
      convId.length > 0
        ? workspace?.threads.find((t) => t.conversationId === convId)
        : undefined
    const trackedPr =
      existingThread?.prs[0] ??
      (convId.length > 0
        ? workspace?.pullRequests.find((p) => p.conversationId === convId)
        : undefined)

    const repoSlug =
      params.repoSlug?.trim() ||
      trackedPr?.repoSlug?.trim() ||
      workspace?.project.githubRepo?.trim() ||
      workspace?.project.repos[0]?.slug?.trim() ||
      ""
    if (repoSlug.length === 0) return null

    const token =
      params.token?.trim() ||
      ((yield* ghPr.resolveToken(accountId)) ?? "").trim()
    if (token.length === 0) return null

    let sha =
      params.sha !== undefined && isValidCommitSha(params.sha)
        ? params.sha.trim()
        : (extractShaFromVerificationReport(params.report) ?? "")

    if (sha.length === 0) {
      const prNumber = params.prNumber ?? trackedPr?.prNumber
      if (prNumber !== undefined && Number.isSafeInteger(prNumber) && prNumber >= 1) {
        const synced = yield* ghPr
          .syncPullRequest(token, { repoSlug, prNumber })
          .pipe(Effect.orElseSucceed(() => null))
        if (synced && isValidCommitSha(synced.headSha)) {
          sha = synced.headSha.trim()
        }
      }
    }

    if (sha.length === 0) return null

    const state: GitHubCommitStatusState =
      params.report.status === "complete"
        ? "success"
        : params.report.status === "auditing"
          ? "pending"
          : "failure"
    const context = params.context?.trim() || DEFAULT_VERIFIER_STATUS_CONTEXT
    const description = buildVerificationStatusDescription(params.report)
    const baseUrl = (
      params.baseUrl ??
      deps.controlPlaneBaseUrl ??
      DEFAULT_CONTROL_PLANE_BASE_URL
    ).replace(/\/+$/, "")
    const targetUrl = `${baseUrl}/projects/${encodeURIComponent(projectId)}`

    return yield* ghPr
      .publishCommitStatus(token, {
        repoSlug,
        sha,
        state,
        context,
        description,
        targetUrl
      })
      .pipe(Effect.orElseSucceed(() => null))
  })

/**
 * Handles a worker event for a project thread, orchestrating:
 * - `permit` -> `waiting_on_user` + `blockedQuestion` + `unread: true` + Coordinator rollup
 * - `todos` -> `progressDone` / `progressTotal`
 * - `command` & `ended` -> GitHub PR URL extraction + upsert + `onPrUrlDetected` + Coordinator rollup
 * - `ended` -> accurate triage state & reply-derived summary, `autoContinueOnLimitReset`
 *   circuit breaker for rate-limit/capacity failures, deliverable artifact indexing +
 *   Coordinator rollup, `gemini-decision-1` auto-memory distillation into `MEMORY.md`,
 *   and FIFO auto-queue draining via `onDrainThread`.
 */
export const handleProjectWorkerEvent = (
  deps: ProjectLifecycleDeps,
  params: ProjectWorkerEventParams
): Effect.Effect<ProjectWorkerEventOutcome> =>
  Effect.gen(function*() {
    const projectId = params.projectId?.trim() ?? ""
    if (projectId.length === 0 || params.conversationId.startsWith("coord_")) {
      return {
        handled: false,
        detectedPrs: [],
        distilledMemoryBullets: [],
        drainedThreads: [],
        postedRollups: []
      }
    }

    const initialWorkspace = yield* deps.workspaceStore
      .getWorkspace(params.accountId, projectId)
      .pipe(Effect.orElseSucceed(() => null))
    if (
      initialWorkspace !== null &&
      (params.conversationId === initialWorkspace.coordinatorConversationId ||
        params.conversationId === initialWorkspace.project.coordinatorConversationId)
    ) {
      return {
        handled: false,
        detectedPrs: [],
        distilledMemoryBullets: [],
        drainedThreads: [],
        postedRollups: []
      }
    }

    const { accountId, conversationId, event } = params
    const threadTitle = params.threadTitle?.trim() || params.snapshot?.title?.trim() || ""
    const postedRollups: Array<string> = []

    const tryPostRollup = (
      workspace: ProjectWorkspaceBundle | null,
      dedupKey: string,
      markdown: string
    ): Effect.Effect<void> =>
      Effect.gen(function*() {
        if (!deps.eventStore) return
        const posted = yield* postCoordinatorRollup(deps, {
          accountId,
          projectId,
          teamId: workspace?.project.teamId ?? null,
          coordinatorConversationId: resolveCoordinatorConversationId(projectId, workspace),
          dedupKey,
          markdown
        })
        if (posted) {
          postedRollups.push(dedupKey)
        }
      })

    if (event.kind === "permit") {
      const triageSummary = event.title.trim() || "Waiting for approval or answer"
      const blockedQuestion =
        (event.question ? event.title || event.command : event.command || event.title).trim() ||
        "Approval required"
      yield* deps.workspaceStore
        .updateThreadState(accountId, projectId, conversationId, {
          triageState: "waiting_on_user",
          triageSummary,
          blockedQuestion,
          unread: true
        })
        .pipe(Effect.ignore)

      if (deps.eventStore) {
        const workspace = yield* deps.workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(Effect.orElseSucceed(() => null))
        const existingThread = workspace?.threads.find(
          (t) => t.conversationId === conversationId
        )
        const resolvedTitle = threadTitle || existingThread?.title?.trim() || conversationId
        const resolvedBranch = existingThread?.branchName?.trim() || ""
        const branchSegment = resolvedBranch.length > 0 ? ` (\`${resolvedBranch}\`)` : ""
        yield* tryPostRollup(
          workspace,
          `permit:${conversationId}:${event.ticket}`,
          `Waiting on you — **${resolvedTitle}**${branchSegment}: ${blockedQuestion}`
        )
      }

      return {
        handled: true,
        triageState: "waiting_on_user",
        triageSummary,
        detectedPrs: [],
        distilledMemoryBullets: [],
        drainedThreads: [],
        postedRollups
      }
    }

    if (event.kind === "todos") {
      const done = event.todos.filter((t) => t.status === "completed").length
      yield* deps.workspaceStore
        .updateThreadState(accountId, projectId, conversationId, {
          progressDone: done,
          progressTotal: event.todos.length
        })
        .pipe(Effect.ignore)

      return {
        handled: true,
        detectedPrs: [],
        distilledMemoryBullets: [],
        drainedThreads: [],
        postedRollups
      }
    }

    if (event.kind === "command") {
      const detectedPrs = extractGitHubPrUrls(event.output)
      if (detectedPrs.length > 0) {
        yield* syncDetectedPrs(deps, {
          accountId,
          projectId,
          conversationId,
          threadTitle,
          prs: detectedPrs
        })

        if (deps.eventStore) {
          const workspace = yield* deps.workspaceStore
            .getWorkspace(accountId, projectId)
            .pipe(Effect.orElseSucceed(() => null))
          const existingThread = workspace?.threads.find(
            (t) => t.conversationId === conversationId
          )
          const resolvedTitle = threadTitle || existingThread?.title?.trim() || conversationId
          for (const pr of detectedPrs) {
            yield* tryPostRollup(
              workspace,
              `pr_opened:${pr.repoSlug}#${pr.prNumber}`,
              `PR opened — **${pr.repoSlug} #${pr.prNumber}** from **${resolvedTitle}** (${pr.url})`
            )
          }
        }
      }

      return {
        handled: detectedPrs.length > 0,
        detectedPrs,
        distilledMemoryBullets: [],
        drainedThreads: [],
        postedRollups
      }
    }

    if (event.kind === "ended") {
      const nowMs = params.nowMs ?? Date.now()
      const userPrompt = resolveLatestUserPrompt(params)
      const assistantReply = resolveLatestAssistantReply(params, event.text)
      const textToScan = [
        event.text,
        assistantReply,
        ...(params.snapshot?.messages.slice(-2).map((m) => m.text) ?? [])
      ]
        .filter((s) => s.length > 0)
        .join("\n")

      // Load workspace snapshot up front for circuit breaker, rollups, memory distillation, and queue draining
      const workspace = yield* deps.workspaceStore
        .getWorkspace(accountId, projectId)
        .pipe(Effect.orElseSucceed(() => null))
      const existingThread = workspace?.threads.find((t) => t.conversationId === conversationId)
      const resolvedTitle = threadTitle || existingThread?.title?.trim() || conversationId
      const resolvedBranch = existingThread?.branchName?.trim() || ""

      const detectedPrs = extractGitHubPrUrls(textToScan)
      if (detectedPrs.length > 0) {
        yield* syncDetectedPrs(deps, {
          accountId,
          projectId,
          conversationId,
          threadTitle: threadTitle || existingThread?.title?.trim() || "",
          prs: detectedPrs
        })
        if (deps.eventStore) {
          for (const pr of detectedPrs) {
            yield* tryPostRollup(
              workspace,
              `pr_opened:${pr.repoSlug}#${pr.prNumber}`,
              `PR opened — **${pr.repoSlug} #${pr.prNumber}** from **${resolvedTitle}** (${pr.url})`
            )
          }
        }
      }

      const isFailed =
        event.ending === "failed" ||
        event.ending === "bad_replies" ||
        event.ending === "no_capacity" ||
        event.ending === "usage_limit"
      const isRateLimited = isRateLimitOrCapacityEnding(event.ending, event.text)
      const autoContinueScheduled =
        isRateLimited &&
        workspace !== null &&
        workspace.project.autoContinueOnLimitReset === true &&
        workspace.project.paused !== true

      const linkedRoutine = workspace?.routines.find(
        (r) => r.lastSpawnedConversationId === conversationId
      )

      // Two-stage independent verification gate for `/goal`, Routines, and autonomous Project threads (#14)
      let verificationReport: GoalVerificationReport | undefined = params.verificationReport
      let effectiveGoalSpec: GoalSpec | undefined = params.goalSpec
      if (verificationReport === undefined && !isFailed && deps.goalVerifier !== undefined) {
        const parsedUserGoal = parseGoalCommand(userPrompt, {
          source: linkedRoutine ? "routine" : "project_thread",
          projectId,
          ...(linkedRoutine ? { routineId: linkedRoutine.id } : {}),
          ...(params.cwd ? { cwd: params.cwd } : {})
        })
        const shouldGate =
          effectiveGoalSpec !== undefined ||
          (parsedUserGoal !== null && parsedUserGoal.kind === "start") ||
          linkedRoutine !== undefined

        if (shouldGate) {
          effectiveGoalSpec =
            effectiveGoalSpec ??
            (parsedUserGoal !== null && parsedUserGoal.kind === "start"
              ? parsedUserGoal.spec
              : resolveAutonomousGoalSpec({
                  prompt: linkedRoutine?.prompt || userPrompt || resolvedTitle,
                  source: linkedRoutine ? "routine" : "project_thread",
                  projectId,
                  ...(linkedRoutine ? { routineId: linkedRoutine.id } : {}),
                  ...(params.cwd ? { cwd: params.cwd } : {})
                }))

          const turnEvents: ReadonlyArray<unknown> =
            params.turnEvents !== undefined
              ? params.turnEvents
              : deps.eventStore
                ? yield* loadAllConversationEvents(
                    deps.eventStore,
                    accountId,
                    conversationId
                  ).pipe(Effect.orElseSucceed(() => []))
                : []

          const latestTurnId =
            params.turnId ??
            (deps.eventStore
              ? (yield* deps.eventStore
                  .getLatestTurn(accountId, conversationId)
                  .pipe(Effect.orElseSucceed(() => null)))?.id
              : undefined)

          verificationReport = yield* deps.goalVerifier.verify({
            spec: effectiveGoalSpec,
            iteration: params.iteration ?? 1,
            cwd: params.cwd ?? effectiveGoalSpec.cwd,
            turnId: latestTurnId,
            assistantReply: assistantReply || event.text,
            turnEvents,
            ...(params.requireStageB !== undefined ? { requireStageB: params.requireStageB } : {}),
            nowMs
          })

          if (deps.eventStore) {
            yield* deps.eventStore
              .appendEvent(accountId, {
                conversation: conversationId,
                turn: latestTurnId ?? makeTurnId(),
                event: encodeGoalVerificationReceiptForTurnEvent(verificationReport),
                compute: "sandbox",
                model: existingThread?.model ?? "",
                costMsat: 0,
                sourceDevice: "control_plane",
                workspace: params.cwd ?? effectiveGoalSpec.cwd ?? ""
              })
              .pipe(Effect.ignore)
          }
        }
      }

      let publishedCommitStatus: PublishedCommitStatus | undefined
      if (verificationReport !== undefined && deps.gitHubPrService !== undefined) {
        const primaryDetectedPr = detectedPrs[0]
        const published = yield* publishGoalVerificationCommitStatus(deps, {
          accountId,
          projectId,
          conversationId,
          report: verificationReport,
          workspace,
          ...(params.repoSlug !== undefined
            ? { repoSlug: params.repoSlug }
            : primaryDetectedPr !== undefined
              ? { repoSlug: primaryDetectedPr.repoSlug }
              : {}),
          ...(params.commitSha !== undefined ? { sha: params.commitSha } : {}),
          ...(primaryDetectedPr !== undefined ? { prNumber: primaryDetectedPr.prNumber } : {}),
          ...(params.githubToken !== undefined ? { token: params.githubToken } : {}),
          ...(params.verifyStatusContext !== undefined
            ? { context: params.verifyStatusContext }
            : {})
        })
        if (published !== null) {
          publishedCommitStatus = published
        }
      }

      if (verificationReport !== undefined && verificationReport.status !== "complete") {
        const primaryFailure =
          verificationReport.failureChecklist[0] ??
          verificationReport.stageB?.summary ??
          "Independent verification rejected completion."

        if (verificationReport.status === "active") {
          const reopenSummary = `Verification failed (${verificationReport.iteration}/${verificationReport.maxIterations}) — re-opening: ${truncateConcise(primaryFailure, 96)}`
          yield* deps.workspaceStore
            .updateThreadState(accountId, projectId, conversationId, {
              triageState: "working",
              triageSummary: reopenSummary,
              blockedQuestion: null,
              unread: false
            })
            .pipe(Effect.ignore)

          let routineStatusUpdated: string | undefined
          if (linkedRoutine) {
            yield* deps.workspaceStore
              .recordRoutineRun(accountId, projectId, linkedRoutine.id, {
                status: "auditing",
                spawnedConversationId: conversationId
              })
              .pipe(Effect.ignore)
            routineStatusUpdated = "auditing"
          }

          if (deps.onGoalReopen && effectiveGoalSpec) {
            const onReopen = deps.onGoalReopen
            const reopenPrompt = buildGoalReopenPrompt(effectiveGoalSpec, verificationReport)
            yield* runOptionalCallback(() =>
              onReopen({
                accountId,
                projectId,
                conversationId,
                branchName: resolvedBranch,
                spec: effectiveGoalSpec!,
                report: verificationReport!,
                reopenPrompt
              })
            )
          }

          return {
            handled: true,
            triageState: "working",
            triageSummary: reopenSummary,
            detectedPrs,
            distilledMemoryBullets: [],
            drainedThreads: [],
            autoContinueScheduled: false,
            postedRollups,
            verificationReport,
            ...(publishedCommitStatus !== undefined ? { publishedCommitStatus } : {}),
            goalReopened: true,
            ...(routineStatusUpdated !== undefined ? { routineStatusUpdated } : {})
          }
        }

        const blockedDetail =
          verificationReport.failureChecklist.join("; ") || primaryFailure
        const blockedSummary = `Verification ${verificationReport.status} (${verificationReport.iteration}/${verificationReport.maxIterations}): ${truncateConcise(blockedDetail, 110)}`
        yield* deps.workspaceStore
          .updateThreadState(accountId, projectId, conversationId, {
            triageState: "waiting_on_user",
            triageSummary: blockedSummary,
            blockedQuestion: truncateConcise(blockedDetail, 240),
            unread: true
          })
          .pipe(Effect.ignore)

        let routineStatusUpdated: string | undefined
        if (linkedRoutine) {
          yield* deps.workspaceStore
            .recordRoutineRun(accountId, projectId, linkedRoutine.id, {
              status: verificationReport.status,
              spawnedConversationId: conversationId
            })
            .pipe(Effect.ignore)
          routineStatusUpdated = verificationReport.status
        }

        if (deps.eventStore) {
          const branchSegment = resolvedBranch.length > 0 ? ` (\`${resolvedBranch}\`)` : ""
          yield* tryPostRollup(
            workspace,
            `verification_blocked:${conversationId}:${verificationReport.iteration}:${verificationReport.status}`,
            `Verification ${verificationReport.status} — **${resolvedTitle}**${branchSegment}: ${truncateConcise(blockedDetail, 180)}`
          )
        }

        return {
          handled: true,
          triageState: "waiting_on_user",
          triageSummary: blockedSummary,
          detectedPrs,
          distilledMemoryBullets: [],
          drainedThreads: [],
          autoContinueScheduled: false,
          postedRollups,
          verificationReport,
          ...(publishedCommitStatus !== undefined ? { publishedCommitStatus } : {}),
          goalReopened: false,
          ...(routineStatusUpdated !== undefined ? { routineStatusUpdated } : {})
        }
      }

      let routineStatusUpdated: string | undefined
      if (linkedRoutine) {
        if (!isFailed) {
          yield* deps.workspaceStore
            .recordRoutineRun(accountId, projectId, linkedRoutine.id, {
              status: "completed",
              spawnedConversationId: conversationId
            })
            .pipe(Effect.ignore)
          routineStatusUpdated = "completed"
        } else if (!autoContinueScheduled) {
          yield* deps.workspaceStore
            .recordRoutineRun(accountId, projectId, linkedRoutine.id, {
              status: "failed",
              spawnedConversationId: conversationId
            })
            .pipe(Effect.ignore)
          routineStatusUpdated = "failed"
        }
      }

      const triageState: ThreadTriageState = autoContinueScheduled
        ? "idle"
        : isFailed
          ? "waiting_on_user"
          : "ready_for_review"
      const triageSummary = autoContinueScheduled
        ? AUTO_CONTINUE_TRIAGE_SUMMARY
        : isFailed
          ? formatFailureTriageSummary(event.text, event.ending)
          : extractTriageSummaryFromReply(assistantReply || event.text, {
              fallback:
                detectedPrs.length > 0
                  ? `Opened PR #${detectedPrs[0]!.prNumber} — ready for review`
                  : "Turn finished — ready for review"
            })
      const unread = !autoContinueScheduled

      yield* deps.workspaceStore
        .updateThreadState(accountId, projectId, conversationId, {
          triageState,
          triageSummary,
          blockedQuestion: null,
          unread
        })
        .pipe(Effect.ignore)

      const explicitResetAtMs = event.usageLimit?.resetAtMs ?? event.resetAtMs
      const retryDelayMs = autoContinueScheduled
        ? explicitResetAtMs !== undefined && Number.isFinite(explicitResetAtMs) && explicitResetAtMs > nowMs
          ? clampAutoContinueDelayMs(explicitResetAtMs - nowMs)
          : parseAutoContinueRetryDelayMs(event.text, nowMs)
        : DEFAULT_AUTO_CONTINUE_DELAY_MS

      if (autoContinueScheduled && deps.onScheduleAutoContinue) {
        const scheduleCb = deps.onScheduleAutoContinue
        const cleanReason =
          event.text.replace(/\s+/g, " ").trim() ||
          (event.ending === "no_capacity"
            ? "Provider capacity temporarily exhausted"
            : "Rate limit exceeded")
        yield* runOptionalCallback(() =>
          scheduleCb({
            accountId,
            projectId,
            conversationId,
            threadTitle: resolvedTitle,
            branchName: resolvedBranch,
            delayMs: retryDelayMs,
            reason: truncateConcise(cleanReason, 240)
          })
        )
      }

      if (isFailed && deps.eventStore) {
        const branchSegment = resolvedBranch.length > 0 ? ` (\`${resolvedBranch}\`)` : ""
        const detail = truncateConcise(
          event.text.replace(/\s+/g, " ").trim() || event.ending,
          120
        )
        let failRollup: string
        if (autoContinueScheduled) {
          const delaySec = Math.max(1, Math.round(retryDelayMs / 1000))
          failRollup = `Usage limit hit — **${resolvedTitle}**${branchSegment}: ${detail}. Auto-continue is armed (retrying in ~${delaySec}s).`
        } else if (isRateLimited && workspace?.project.paused === true) {
          failRollup = `Usage limit hit — **${resolvedTitle}**${branchSegment}: ${detail}. Auto-continue is paused while project is paused.`
        } else if (isRateLimited) {
          failRollup = `Usage limit hit — **${resolvedTitle}**${branchSegment}: ${detail}. Auto-continue is off — waiting on you.`
        } else {
          failRollup = `Turn failed — **${resolvedTitle}**${branchSegment}: ${detail}. Auto-continue not armed — waiting on you.`
        }
        yield* tryPostRollup(
          workspace,
          `ended_fail:${conversationId}:${event.ending}:${Math.floor(nowMs / 60000)}`,
          failRollup
        )
      }

      // 1. Auto-index substantial standalone markdown deliverables into the Shared Library
      let upsertedArtifactId: string | undefined
      if (!isFailed) {
        const artifact = extractDeliverableArtifact({
          threadTitle: threadTitle || existingThread?.title?.trim() || "Project Artifact",
          assistantReply,
          conversationId
        })
        if (artifact !== null) {
          const saved = yield* deps.workspaceStore
            .upsertLibraryItem(accountId, projectId, {
              id: artifact.itemId,
              kind: "artifact",
              folder: artifact.folder,
              title: artifact.title,
              mimeType: "text/markdown",
              content: artifact.content,
              summary: artifact.summary,
              sourceConversationId: conversationId
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (saved !== null) {
            upsertedArtifactId = saved.id
            yield* tryPostRollup(
              workspace,
              `artifact:${artifact.itemId}:${assistantReply.length}`,
              `Artifact saved to Library — **${artifact.title}** (from **${resolvedTitle}**)`
            )
          }
        }
      }

      // 2. Auto-distill durable project facts into MEMORY.md gated by gemini-decision-1
      let distilledMemoryBullets: ReadonlyArray<string> = []
      if (
        !isFailed &&
        workspace !== null &&
        (userPrompt.trim().length > 0 || assistantReply.trim().length > 0)
      ) {
        const memoryTitle = threadTitle || existingThread?.title?.trim() || ""
        const existingMemoryDoc = workspace.project.memoryDoc ?? ""
        const decision = yield* Effect.tryPromise(() =>
          decideMemoryDistillation({
            projectName: workspace.project.name,
            existingMemoryDoc,
            threadTitle: memoryTitle,
            userPrompt,
            assistantReply,
            ...(deps.apiKey !== undefined ? { apiKey: deps.apiKey } : {}),
            ...(deps.decisionsUrl !== undefined ? { url: deps.decisionsUrl } : {}),
            ...(deps.decisionTimeoutMs !== undefined
              ? { timeoutMs: deps.decisionTimeoutMs }
              : {}),
            ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {})
          })
        ).pipe(Effect.orElseSucceed(() => null))

        if (decision !== null && decision.shouldRemember) {
          const candidateBullets = extractDurableMemoryBullets(
            userPrompt,
            assistantReply,
            memoryTitle
          )
          if (candidateBullets.length > 0) {
            const merged = mergeDistilledMemory(existingMemoryDoc, candidateBullets)
            if (merged.addedBullets.length > 0) {
              yield* deps.workspaceStore
                .updateMemory(accountId, projectId, merged.nextDoc)
                .pipe(Effect.ignore)
              distilledMemoryBullets = merged.addedBullets
            }
          }
        }
      }

      // 3. Auto-drain oldest queued threads for freed concurrency slots
      //    (circuit breaker suppresses draining new queued threads during a limit reset)
      const drainedThreads =
        !autoContinueScheduled && workspace !== null
          ? selectQueuedThreadsToDrain(workspace, { finishedConversationId: conversationId })
          : []
      if (deps.onDrainThread && drainedThreads.length > 0) {
        const onDrain = deps.onDrainThread
        for (const queuedThread of drainedThreads) {
          yield* runOptionalCallback(() => onDrain(queuedThread, { accountId, projectId }))
        }
      }

      return {
        handled: true,
        triageState,
        triageSummary,
        detectedPrs,
        ...(upsertedArtifactId !== undefined ? { upsertedArtifactId } : {}),
        distilledMemoryBullets,
        drainedThreads,
        autoContinueScheduled,
        postedRollups,
        ...(verificationReport !== undefined ? { verificationReport } : {}),
        ...(publishedCommitStatus !== undefined ? { publishedCommitStatus } : {}),
        ...(routineStatusUpdated !== undefined ? { routineStatusUpdated } : {})
      }
    }

    return {
      handled: false,
      detectedPrs: [],
      distilledMemoryBullets: [],
      drainedThreads: [],
      postedRollups
    }
  })

export interface ProjectLifecycleApi {
  readonly handleWorkerEvent: (
    params: ProjectWorkerEventParams
  ) => Effect.Effect<ProjectWorkerEventOutcome>
  readonly postCoordinatorRollup: (
    params: PostCoordinatorRollupParams
  ) => Effect.Effect<boolean>
  readonly postWebhookCoordinatorRollup: (
    params: PostWebhookCoordinatorRollupParams
  ) => Effect.Effect<boolean>
  readonly publishGoalVerificationCommitStatus: (
    params: PublishGoalVerificationCommitStatusParams
  ) => Effect.Effect<PublishedCommitStatus | null>
}

export class ProjectLifecycle extends Context.Service<
  ProjectLifecycle,
  ProjectLifecycleApi
>()("openagents/ProjectLifecycle") {
  static readonly make = (deps: ProjectLifecycleDeps): ProjectLifecycleApi =>
    ProjectLifecycle.of({
      handleWorkerEvent: (params) => handleProjectWorkerEvent(deps, params),
      postCoordinatorRollup: (params) => postCoordinatorRollup(deps, params),
      postWebhookCoordinatorRollup: (params) => postWebhookCoordinatorRollup(deps, params),
      publishGoalVerificationCommitStatus: (params) =>
        publishGoalVerificationCommitStatus(deps, params)
    })

  static readonly layer = (
    opts?: Omit<ProjectLifecycleDeps, "workspaceStore">
  ): Layer.Layer<ProjectLifecycle, never, ProjectWorkspaceStore> =>
    Layer.effect(
      ProjectLifecycle,
      Effect.gen(function*() {
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStoreOpt = yield* Effect.serviceOption(SessionEventStore)
        const goalVerifierOpt = yield* Effect.serviceOption(GoalVerifier)
        const gitHubPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
        const resolvedEventStore =
          opts?.eventStore ?? (eventStoreOpt._tag === "Some" ? eventStoreOpt.value : undefined)
        const resolvedGoalVerifier =
          opts?.goalVerifier ?? (goalVerifierOpt._tag === "Some" ? goalVerifierOpt.value : undefined)
        const resolvedGitHubPrService =
          opts?.gitHubPrService ??
          (gitHubPrServiceOpt._tag === "Some" ? gitHubPrServiceOpt.value : undefined)
        return ProjectLifecycle.make({
          ...opts,
          workspaceStore,
          ...(resolvedEventStore !== undefined ? { eventStore: resolvedEventStore } : {}),
          ...(resolvedGoalVerifier !== undefined ? { goalVerifier: resolvedGoalVerifier } : {}),
          ...(resolvedGitHubPrService !== undefined
            ? { gitHubPrService: resolvedGitHubPrService }
            : {})
        })
      })
    )
}
