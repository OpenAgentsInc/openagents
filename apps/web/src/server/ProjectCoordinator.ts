import { Context, Duration, Effect, Layer } from "effect"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  assignRuntimesToPlanTasks,
  decideCoordinatorAction,
  detectRuntimeSetupIntent,
  matchRuntimesInPrompt,
  resolveTaskProviderAndPlacement,
  splitMultiRuntimeTaskClauses,
  type CoordinatorDecisionThreadContext,
  type CoordinatorDecisionTurnContext,
  type RoutingProviderAccountContext,
  type RuntimeSetupIntent
} from "@openagentsinc/shared/coordinator-decision.ts"
import {
  buildProposedProjectPlan,
  coalesceTaskIntents,
  type CoordinatorClarifyingQuestion,
  type ProposedPlanTask,
  type RawTaskIntent
} from "@openagentsinc/shared/coordinator-planning.ts"
import { inferCronFromScheduleLabel } from "@openagentsinc/shared/cron-schedule.ts"
import {
  normalizeGoalSpec,
  parseGoalCommand,
  resolveAutonomousGoalSpec,
  type GoalSpec,
  type GoalSpecInput,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"
import { filterLiveMountedConnectors } from "@openagentsinc/shared/project-connectors.ts"
import {
  defaultHarnessForProvider,
  formatShortModelName,
  MANAGED_PROVIDER_ACCOUNT_ID,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  getProviderCapabilities,
  type ProviderHarness
} from "@openagentsinc/shared/provider-adapter.ts"
import type { RoutingDesktopHostContext } from "@openagentsinc/shared/sandbox-boot-decision.ts"
import { defaultImagePrompt } from "@openagentsinc/shared/wire.ts"
import type {
  CoordinatorMessageRequest,
  CoordinatorMessageResponse,
  EffortLevel,
  ProjectThreadSummary,
  ProjectWorkspaceBundle,
  SpawnProjectThreadRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { AgentRuntimeStore, type AgentRuntimeStoreApi } from "./AgentRuntimeStore.ts"
import {
  AutonomousOrchestrator,
  type AutonomousOrchestratorApi,
  type MergeQueuePrItem,
  type PostDeploySmokeGateResult,
  type ProcessMergeQueueResult,
  type SpawnIndependentVerifierResult
} from "./AutonomousOrchestrator.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import { GitHubPrService, type GitHubPrServiceApi } from "./GitHubPrService.ts"
import { GoalVerifier, type GoalVerifierApi } from "./GoalVerifier.ts"
import {
  extractProjectPathPolicy,
  handleProjectWorkerEvent,
  type ProjectWorkerEventOutcome
} from "./ProjectLifecycle.ts"
import {
  applyMemoryInstruction,
  ProjectWorkspaceStore,
  type ProjectWorkspaceStoreApi,
  ProjectWorkspaceStoreError,
  slugifyBranch
} from "./ProjectWorkspaceStore.ts"
import {
  ProviderAccountService,
  type ProviderAccountServiceApi
} from "./ProviderAccountService.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { type SessionContext, SessionHub } from "./SessionHub.ts"
import { executeWithSideEffectOutbox } from "./SideEffectOutbox.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class ProjectCoordinatorError {
  readonly _tag = "ProjectCoordinatorError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface ParsedTaskIntent {
  readonly title: string
  readonly prompt: string
  readonly branchName: string
}

const makeConciseTitle = (raw: string): string => {
  const cleaned = raw
    .replace(/^[-*•\d.)]+\s*/, "")
    .replace(/^(?:please\s+|can you\s+|could you\s+|let'?s\s+)/i, "")
    .replace(/\s+/g, " ")
    .trim()
  if (cleaned.length <= 64) {
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
  }
  const cut = cleaned.slice(0, 61)
  const lastSpace = cut.lastIndexOf(" ")
  const prefix = lastSpace > 24 ? cut.slice(0, lastSpace) : cut
  return `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)}…`
}

const TASK_VERB_RE =
  /^(?:fix|add|build|implement|create|update|refactor|write|investigate|audit|debug|remove|delete|migrate|port|upgrade|ship|polish|optimize|wire|connect|design|test|review|check|deploy|replace|rename|clean up|set up)\b/i

const QUESTION_RE =
  /^(?:what|where|why|how|who|which|status|summary|summarize|overview|explain|show me|tell me|list|can we|should we|do we)\b/i

/**
 * Splits a Coordinator message into 1..N actionable engineering task intents when the
 * user sends rapid-fire bullets, numbered items, or concrete implementation requests.
 * Returns empty array for conversational questions/status checks so the Coordinator
 * answers directly.
 */
export const parseCoordinatorTaskIntents = (
  rawText: string,
  connectedRuntimes?: ReadonlyArray<AgentRuntimeRecord>
): ReadonlyArray<ParsedTaskIntent> => {
  const text = rawText.trim()
  if (text.length === 0) return []

  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const listItems = rawLines.filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))
  if (listItems.length >= 2) {
    return listItems.slice(0, 8).map((line) => {
      const prompt = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim()
      const title = makeConciseTitle(prompt)
      return { title, prompt, branchName: `oa/${slugifyBranch(title)}` }
    })
  }

  // Multi-sentence or semicolon-separated distinct imperative tasks
  if (rawLines.length >= 2 && rawLines.every((l) => TASK_VERB_RE.test(l) || l.length > 18)) {
    const actionableLines = rawLines.filter((l) => !QUESTION_RE.test(l))
    if (actionableLines.length >= 2) {
      return actionableLines.slice(0, 8).map((prompt) => {
        const title = makeConciseTitle(prompt)
        return { title, prompt, branchName: `oa/${slugifyBranch(title)}` }
      })
    }
  }

  if (text.includes(";")) {
    const parts = text
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 6)
    if (parts.length >= 2 && parts.some((p) => TASK_VERB_RE.test(p))) {
      return parts.slice(0, 8).map((prompt) => {
        const title = makeConciseTitle(prompt)
        return { title, prompt, branchName: `oa/${slugifyBranch(title)}` }
      })
    }
  }

  // Multi-provider / multi-runtime natural-language delegation clauses:
  // e.g. "Have Hermes research the RFC, Devin open the PR, and Grok audit the tests"
  const multiRuntimeClauses = splitMultiRuntimeTaskClauses(text, connectedRuntimes)
  if (multiRuntimeClauses.length >= 2) {
    return multiRuntimeClauses.slice(0, 8).map((prompt) => {
      const title = makeConciseTitle(prompt)
      return { title, prompt, branchName: `oa/${slugifyBranch(title)}` }
    })
  }

  if (QUESTION_RE.test(text) || text.endsWith("?")) {
    return []
  }

  const matchedRuntimeMention =
    connectedRuntimes !== undefined &&
    connectedRuntimes.length > 0 &&
    matchRuntimesInPrompt(text, connectedRuntimes).length > 0

  // Single imperative or provider/runtime-directed build/fix request
  if (
    TASK_VERB_RE.test(text) ||
    matchedRuntimeMention ||
    /^(?:have|ask|let|use|run)\s+(?:codex|openai|gpt[\w.-]*|claude|anthropic|opus|sonnet|haiku|gemini|google|openagents)\b/i.test(
      text
    ) ||
    /\b(?:implement|fix|refactor|build|add|create|pr|bug|endpoint|component|migration|audit|spec)\b/i.test(
      text
    )
  ) {
    const title = makeConciseTitle(text)
    return [{ title, prompt: text, branchName: `oa/${slugifyBranch(title)}` }]
  }

  return []
}

interface ParsedRoutineIntent {
  readonly name: string
  readonly scheduleLabel: string
  readonly cronExpression: string
  readonly prompt: string
}

const ROUTINE_INTENT_RE =
  /\b(?:every\s+(?:\d{1,2}\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours)|minute|morning|evening|night|day|weekday|weekdays|weekend|weekends|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hour|week|month)|hourly|daily(?:\s+at)?|weekly(?:\s+on)?|nightly(?:\s+at)?|monthly|set up a routine|create a routine|schedule a routine)\b/i

export const parseRoutineIntent = (rawText: string): ParsedRoutineIntent | null => {
  const text = rawText.trim()
  if (!ROUTINE_INTENT_RE.test(text)) return null

  const inferred = inferCronFromScheduleLabel(text)
  const prompt = text
    .replace(
      /^(?:set up|create|schedule|add)\s+(?:a\s+)?(?:daily|weekly|hourly|nightly|monthly|scheduled\s+)?routine\s*(?:to|that|:)?\s*/i,
      ""
    )
    .trim()
  const cleanedNameSource =
    prompt
      .replace(
        /^(?:every\s+(?:\d{1,2}\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours)|minute|morning|evening|night|day|weekday|weekdays|weekend|weekends|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hour|week|month)|hourly|daily|weekly|nightly|monthly)(?:\s+(?:at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|morning|evening|night))?[,:\s]+/i,
        ""
      )
      .trim() || prompt
  const name = makeConciseTitle(cleanedNameSource)
  return {
    name: name.length > 0 ? name : "Scheduled check",
    scheduleLabel: inferred.scheduleLabel,
    cronExpression: inferred.cronExpression,
    prompt: prompt.length > 0 ? prompt : text
  }
}

const findFollowUpTarget = (
  text: string,
  threads: ReadonlyArray<ProjectThreadSummary>
): ProjectThreadSummary | null => {
  const active = threads.filter((t) => t.triageState !== "resolved")
  if (active.length === 0) return null
  const lower = text.toLowerCase()

  // Explicit PR number mention: "on #42" or "PR #42"
  const prMatch = lower.match(/#(\d+)/)
  if (prMatch) {
    const prNum = Number(prMatch[1])
    const byPr = active.find((t) => t.prs.some((p) => p.prNumber === prNum))
    if (byPr) return byPr
  }

  // Explicit branch mention
  const byBranch = active.find(
    (t) => t.branchName.length > 3 && lower.includes(t.branchName.toLowerCase())
  )
  if (byBranch) return byBranch

  // Explicit thread reference phrasing ("on the X thread", "for the X task", "tell X to ...")
  const explicitCue =
    /\b(?:on the|for the|in the|tell the|to the|that thread|this thread|actually|also make sure|go with|use option|yes,|no,)\b/i.test(
      text
    )

  let best: { readonly thread: ProjectThreadSummary; readonly score: number } | null = null
  for (const t of active) {
    const words = t.title
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4)
    const hits = words.filter((w) => lower.includes(w)).length
    const score = hits + (t.triageState === "waiting_on_user" && explicitCue ? 2 : 0)
    if (score >= 2 && (!best || score > best.score)) {
      best = { thread: t, score }
    }
  }
  if (best) return best.thread

  // Single waiting_on_user thread + short direct answer
  const waiting = active.filter((t) => t.triageState === "waiting_on_user")
  if (waiting.length === 1 && text.length <= 240 && !TASK_VERB_RE.test(text)) {
    return waiting[0]!
  }

  return null
}

export const buildRuntimeSetupCoordinatorContext = (intent: RuntimeSetupIntent): string => {
  const targets =
    intent.mentionedRuntimes.length > 0 ? intent.mentionedRuntimes.join(", ") : "agent runtime"
  const lines = [
    "[Coordinator Mode: Conversational Agent Runtime Setup]",
    `Detected runtime request: action=${intent.action}, targets=${targets}${intent.hostHint ? `, host=${intent.hostHint}` : ""}${intent.profileHint ? `, profile=${intent.profileHint}` : ""}.`,
    `Recommended MCP tools: ${intent.suggestedTools.join(", ")}.`,
    "Handle this setup directly in conversation using the openagents.runtimes.* MCP tools — NEVER send the user to hunt through Settings menus.",
    "Safety rules: (1) Always get explicit user confirmation (confirmed=true) before installing packages/binaries or registering local ACP commands; (2) NEVER ask users to paste raw API keys or tokens into chat — call runtimes_authenticate to present a SecretRequestCard (RAM-only), OAuth URL card, Terminal Auth drawer command, or 1Password op:// reference."
  ]
  return lines.join("\n")
}

export const buildCoordinatorContextPreamble = (bundle: ProjectWorkspaceBundle): string => {
  const { project, threads, pullRequests, libraryItems, routines, connectors } = bundle
  const liveConnectors = filterLiveMountedConnectors(connectors)
  const lines: Array<string> = [
    `[OpenAgents Project Coordinator — ${project.name}]`,
    project.goal && project.goal.trim().length > 0 ? `Goal: ${project.goal.trim()}` : "",
    project.repos.length > 0
      ? `Repositories: ${project.repos.map((r) => r.slug).join(", ")}`
      : "",
    `Working Preferences: maxConcurrentThreads=${project.maxConcurrentThreads ?? 5}, planBeforeStart=${project.planBeforeStart === true ? "yes" : "no"}, coordinatorEffort=${project.coordinatorEffort ?? "low"}, threadEffort=${project.threadEffort ?? "medium"}`,
    `Active Threads (${threads.length}): ${
      threads.length === 0
        ? "none yet"
        : threads
          .slice(0, 10)
          .map((t) => `[${t.triageState}] "${t.title}" (${t.branchName})`)
          .join("; ")
    }`,
    `Pull Requests (${pullRequests.length}): ${
      pullRequests.length === 0
        ? "none"
        : pullRequests
          .slice(0, 10)
          .map((p) => `#${p.prNumber} ${p.repoSlug} [${p.status}] ${p.title}`)
          .join("; ")
    }`,
    `Library Items (${libraryItems.length}): ${
      libraryItems.length === 0
        ? "none"
        : libraryItems
          .slice(0, 10)
          .map((i) => `${i.folder}/${i.title}`)
          .join(", ")
    }`,
    `Routines (${routines.length}): ${
      routines.length === 0
        ? "none"
        : routines.map((r) => `${r.name} (${r.scheduleLabel}, ${r.enabled ? "on" : "off"})`).join("; ")
    }`,
    `Live MCP Connectors: ${
      liveConnectors.length > 0
        ? liveConnectors.map((c) => c.name).join(", ")
        : "none (no external connector tools mounted)"
    }`,
    project.repos.length > 0
      ? `Direct Repo & GitHub Access: Inspect ${project.repos.map((r) => r.slug).join(", ")} directly via git/Bash (run \`oa-workspace boot\` if not yet cloned locally) and query GitHub issues/PRs directly via \`gh\` CLI — no external MCP connector is needed for git or GitHub. Never tell the user you are in lightweight mode or ask them to resend a prompt to boot the workspace.`
      : ""
  ].filter((l) => l.length > 0)
  return lines.join("\n")
}

interface ParsedPreferencesUpdate {
  readonly patch: Record<string, unknown>
  readonly updates: ReadonlyArray<string>
}

const parseWorkingPreferencesUpdate = (text: string): ParsedPreferencesUpdate | null => {
  const updates: Array<string> = []
  const patch: Record<string, unknown> = {}

  const maxMatch = text.match(
    /\b(?:don'?t\s+run\s+more\s+than|max(?:imum)?(?:\s+of)?|limit\s+to|cap\s+at|at\s+most|only\s+run)\s+(\d{1,2})\s+(?:concurrent(?:\s+threads?)?|threads?)\b/i
  )
  if (maxMatch) {
    const n = Math.max(1, Math.min(16, Number(maxMatch[1])))
    patch["maxConcurrentThreads"] = n
    updates.push(`max concurrent threads set to **${n}**`)
  }

  const planEnableMatch =
    /\b(?:make\s+a\s+plan\s+before|plan\s+before\s+(?:writing|starting|coding)|always\s+plan\s+first)\b/i.test(
      text
    )
  const planDisableMatch =
    /\b(?:don'?t\s+plan\s+before|skip\s+planning|no\s+need\s+to\s+plan\s+first)\b/i.test(text)
  if (planEnableMatch) {
    patch["planBeforeStart"] = true
    updates.push("**Plan before starting** enabled")
  } else if (planDisableMatch) {
    patch["planBeforeStart"] = false
    updates.push("**Plan before starting** disabled")
  }

  const coordEffortMatch =
    text.match(/\bcoordinator(?:\s+effort)?\s+(?:to\s+)?(low|medium|high|max)(?:\s+effort)?\b/i) ??
    text.match(/\b(low|medium|high|max)\s+coordinator\s+effort\b/i)
  if (coordEffortMatch) {
    const level = coordEffortMatch[1]!.toLowerCase() as EffortLevel
    patch["coordinatorEffort"] = level
    updates.push(`coordinator effort set to **${level}**`)
  }

  const threadEffortMatch =
    text.match(
      /\b(?:project\s+)?threads?(?:\s+effort)?\s+(?:to\s+)?(low|medium|high|max)(?:\s+effort)?\b/i
    ) ??
    text.match(
      /\b(?:set|switch|change|use)\s+(?:thread\s+|default\s+)?effort\s+(?:to\s+)?(low|medium|high|max)\b/i
    ) ??
    (!coordEffortMatch ? text.match(/\b(low|medium|high|max)\s+effort\b/i) : null)
  if (threadEffortMatch) {
    const level = threadEffortMatch[1]!.toLowerCase() as EffortLevel
    patch["threadEffort"] = level
    updates.push(`thread effort set to **${level}**`)
  }

  if (/\b(?:default\s+(?:target|placement)\s+(?:to\s+)?cloud|always\s+run\s+(?:threads\s+)?in\s+(?:the\s+)?cloud)\b/i.test(text)) {
    patch["defaultExecutionTarget"] = "cloud"
    updates.push("default execution target set to **cloud**")
  } else if (
    /\b(?:default\s+(?:target|placement)\s+(?:to\s+)?(?:desktop|local)|always\s+run\s+(?:threads\s+)?(?:locally|on\s+(?:my\s+)?desktop))\b/i.test(
      text
    )
  ) {
    patch["defaultExecutionTarget"] = "desktop"
    updates.push("default execution target set to **desktop**")
  } else if (/\b(?:default\s+(?:target|placement)\s+(?:to\s+)?auto|use\s+auto\s+placement)\b/i.test(text)) {
    patch["defaultExecutionTarget"] = "auto"
    updates.push("default execution target set to **auto**")
  }

  if (updates.length === 0) return null
  return { patch, updates }
}

const buildFallbackRoutineIntent = (rawText: string): ParsedRoutineIntent => {
  const inferred = inferCronFromScheduleLabel(rawText)
  const prompt = rawText
    .trim()
    .replace(
      /^(?:set up|create|schedule|add)\s+(?:a\s+)?(?:daily|weekly|hourly|nightly|monthly|scheduled\s+)?routine\s*(?:to|that|:)?\s*/i,
      ""
    )
    .trim()
  const name = makeConciseTitle(prompt || rawText)
  return {
    name: name.length > 0 ? name : "Scheduled check",
    scheduleLabel: inferred.scheduleLabel,
    cronExpression: inferred.cronExpression,
    prompt: prompt.length > 0 ? prompt : rawText.trim()
  }
}

const extractRequestedPrNumbers = (text: string): ReadonlyArray<number> => {
  const nums = new Set<number>()
  for (const m of text.matchAll(/(?:#|\bpr\s+#?)(\d+)\b/gi)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) nums.add(n)
  }
  return Array.from(nums)
}

export interface ProjectCoordinatorDecisionOptions {
  readonly apiKey?: string | undefined
  readonly url?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface ProjectCoordinatorApi {
  readonly handleMessage: (
    accountId: string,
    projectId: string,
    req: CoordinatorMessageRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<CoordinatorMessageResponse, ProjectCoordinatorError>
  readonly spawnAndStartThread: (
    accountId: string,
    projectId: string,
    req: SpawnProjectThreadRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<ProjectThreadSummary, ProjectCoordinatorError>
  readonly runRoutineNow: (
    accountId: string,
    projectId: string,
    routineId: string,
    ctx?: (SessionContext & { readonly nextRunMs?: number | undefined }) | undefined
  ) => Effect.Effect<{ readonly thread: ProjectThreadSummary }, ProjectCoordinatorError>
  readonly launchProposedPlan: (
    accountId: string,
    projectId: string,
    tasks: ReadonlyArray<ProposedPlanTask>,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<CoordinatorMessageResponse, ProjectCoordinatorError>
  readonly answerThreadQuick: (
    accountId: string,
    projectId: string,
    threadId: string,
    answer: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<{ readonly thread: ProjectThreadSummary }, ProjectCoordinatorError>
  readonly verifyAndFinalizeThread: (
    accountId: string,
    projectId: string,
    conversationId: string,
    opts?: {
      readonly goalSpec?: GoalSpecInput | undefined
      readonly assistantReply?: string | undefined
      readonly cwd?: string | undefined
      readonly iteration?: number | undefined
      readonly turnId?: string | undefined
      readonly requireStageB?: boolean | undefined
      readonly turnEvents?: ReadonlyArray<unknown> | undefined
      readonly ctx?: SessionContext | undefined
    }
  ) => Effect.Effect<
    {
      readonly outcome: ProjectWorkerEventOutcome
      readonly report: GoalVerificationReport
      readonly thread: ProjectThreadSummary | null
      readonly verifierRun?: SpawnIndependentVerifierResult | undefined
    },
    ProjectCoordinatorError
  >
  readonly spawnIndependentVerifierForPr: (
    accountId: string,
    projectId: string,
    prId: string,
    opts?: {
      readonly headSha?: string | undefined
      readonly verificationCommands?: ReadonlyArray<string> | undefined
    }
  ) => Effect.Effect<SpawnIndependentVerifierResult, ProjectCoordinatorError>
  readonly processProjectMergeQueue: (
    accountId: string,
    projectId: string,
    opts?: {
      readonly verifyAfterRebase?: boolean | undefined
      readonly postDeployBaseUrl?: string | undefined
    }
  ) => Effect.Effect<
    {
      readonly queue: ProcessMergeQueueResult
      readonly postDeployHealth?: PostDeploySmokeGateResult | undefined
    },
    ProjectCoordinatorError
  >
  readonly runPostDeployHealthCheck: (
    accountId: string,
    projectId: string,
    opts: {
      readonly baseUrl: string
      readonly conversationId?: string | null | undefined
      readonly prNumber?: number | undefined
      readonly repoSlug?: string | undefined
      readonly mergeSha?: string | null | undefined
      readonly timeoutMs?: number | undefined
      readonly pauseThreshold?: number | undefined
    }
  ) => Effect.Effect<PostDeploySmokeGateResult, ProjectCoordinatorError>
}

export class ProjectCoordinator extends Context.Service<
  ProjectCoordinator,
  ProjectCoordinatorApi
>()("openagents/ProjectCoordinator") {
  static readonly make = (deps: {
    readonly workspaceStore: ProjectWorkspaceStoreApi
    readonly teamProjectStore: TeamProjectStoreApi
    readonly eventStore: SessionEventStoreApi
    readonly hub: Context.Service.Shape<typeof SessionHub>
    readonly desktopHostHub?: DesktopHostHubApi | undefined
    readonly providerAccountService?: ProviderAccountServiceApi | undefined
    readonly agentRuntimeStore?: AgentRuntimeStoreApi | undefined
    readonly gitHubPrService?: GitHubPrServiceApi | undefined
    readonly goalVerifier?: GoalVerifierApi | undefined
    readonly autonomousOrchestrator?: AutonomousOrchestratorApi | undefined
    readonly decisionOptions?: ProjectCoordinatorDecisionOptions | undefined
  }): ProjectCoordinatorApi => {
    const {
      agentRuntimeStore,
      autonomousOrchestrator,
      decisionOptions,
      desktopHostHub,
      eventStore,
      gitHubPrService,
      goalVerifier,
      hub,
      providerAccountService,
      teamProjectStore,
      workspaceStore
    } = deps
    const effectiveGoalVerifier = goalVerifier ?? GoalVerifier.makeFromEnv()
    const effectiveOrchestrator =
      autonomousOrchestrator ??
      AutonomousOrchestrator.makeLive({
        workspaceStore,
        teamProjectStore,
        eventStore,
        hub,
        ...(gitHubPrService ? { gitHubPrService } : {})
      })

      const mapErr = (err: unknown): ProjectCoordinatorError => {
        if (err instanceof ProjectCoordinatorError) return err
        if (err instanceof ProjectWorkspaceStoreError) {
          return new ProjectCoordinatorError(err.message, err.status)
        }
        return new ProjectCoordinatorError(String(err), 500)
      }

      const loadRoutingHosts = (
        accountId: string,
        bundle: ProjectWorkspaceBundle
      ): Effect.Effect<ReadonlyArray<RoutingDesktopHostContext> | undefined> =>
        Effect.gen(function*() {
          if (!desktopHostHub) return undefined
          const nowMs = Date.now()
          const repoSlugs =
            bundle.project.repos.length > 0
              ? bundle.project.repos.map((r) => r.slug).filter((s) => s.trim().length > 0)
              : bundle.project.githubRepo.trim().length > 0
                ? [bundle.project.githubRepo.trim()]
                : []
          const listed = yield* desktopHostHub
            .listHosts(accountId)
            .pipe(
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.map((opt) => (opt._tag === "Some" ? opt.value.hosts : null)),
              Effect.orElseSucceed(() => null)
            )
          if (listed === null) return undefined
          const activeByHost = new Map<string, number>()
          for (const t of bundle.threads) {
            if (
              t.triageState === "working" &&
              t.executionTarget === "desktop" &&
              t.desktopHostId
            ) {
              activeByHost.set(t.desktopHostId, (activeByHost.get(t.desktopHostId) ?? 0) + 1)
            }
          }
          return listed.map((h) => {
            const tel = parseDesktopHostTelemetry(h.capabilities)
            const hasTerminalGrant = h.activeGrants.some(
              (g) =>
                g.revokedAtMs === null &&
                g.expiresAtMs > nowMs &&
                g.rights.includes("terminal")
            )
            const combinedActive = Math.max(tel.activeRuns, activeByHost.get(h.id) ?? 0)
            const spareCapacity =
              h.online && hasTerminalGrant ? Math.max(0, tel.maxRuns - combinedActive) : 0
            return {
              id: h.id,
              label: h.label || h.hostname || h.id.slice(0, 12),
              hostname: h.hostname,
              platform: h.platform,
              arch: h.arch,
              online: h.online,
              hasTerminalGrant,
              workspaceRoots: h.workspaceRoots,
              localRepos: matchHostLocalRepos(tel, h.workspaceRoots, repoSlugs),
              activeRuns: combinedActive,
              maxRuns: tel.maxRuns,
              spareCapacity,
              cpus: tel.cpus,
              load1m: tel.load1m,
              memFreeGb: tel.memFreeGb,
              memTotalGb: tel.memTotalGb,
              gpu: formatDesktopGpuSummary(tel.gpu),
              tools: tel.tools
            }
          })
        })

      const loadRoutingProviderAccounts = (
        accountId: string,
        teamId: string | null,
        routingHosts: ReadonlyArray<RoutingDesktopHostContext> | undefined
      ): Effect.Effect<ReadonlyArray<RoutingProviderAccountContext>> =>
        Effect.gen(function*() {
          if (!providerAccountService) return []
          const listed = yield* providerAccountService
            .listAccounts(accountId, teamId ? { teamId } : undefined)
            .pipe(
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.map((opt) => (opt._tag === "Some" ? opt.value : [])),
              Effect.orElseSucceed(() => [])
            )
          const hostById = new Map((routingHosts ?? []).map((h) => [h.id, h]))
          return listed.map((acct): RoutingProviderAccountContext => {
            const matchedHost = acct.desktopHostId ? hostById.get(acct.desktopHostId) : undefined
            const hostOnline =
              matchedHost !== undefined
                ? matchedHost.online && matchedHost.hasTerminalGrant
                : acct.hostOnline
            return {
              providerAccountId: acct.providerAccountId,
              provider: acct.provider,
              label: acct.label,
              authKind: acct.authKind,
              executionScope: acct.executionScope,
              ...(acct.desktopHostId ? { desktopHostId: acct.desktopHostId } : {}),
              ...(matchedHost?.label
                ? { desktopHostLabel: matchedHost.label }
                : acct.desktopHostLabel
                  ? { desktopHostLabel: acct.desktopHostLabel }
                  : {}),
              ...(hostOnline !== undefined ? { hostOnline } : {}),
              status: acct.status,
              availableModels: acct.availableModels.map((m) => ({
                id: m.id,
                label: m.label
              }))
            }
          })
        })

      const loadRecentCoordinatorTurns = (
        accountId: string,
        coordId: string
      ): Effect.Effect<ReadonlyArray<CoordinatorDecisionTurnContext>> =>
        eventStore
          .listEvents(accountId, coordId, undefined, 24)
          .pipe(
            Effect.timeoutOption(Duration.millis(800)),
            Effect.map((opt) => {
              if (opt._tag !== "Some") return []
              const turns: Array<CoordinatorDecisionTurnContext> = []
              for (const ev of opt.value) {
                if (ev.kind === "user_message" && ev.text.trim().length > 0) {
                  turns.push({ role: "user", text: ev.text.trim() })
                } else if (ev.kind === "completed" && ev.text.trim().length > 0) {
                  turns.push({ role: "assistant", text: ev.text.trim() })
                }
              }
              return turns.slice(-6)
            }),
            Effect.orElseSucceed(() => [] as ReadonlyArray<CoordinatorDecisionTurnContext>)
          )

      const appendCoordinatorExchange = (
        accountId: string,
        projectId: string,
        teamId: string | null,
        coordinatorConversationId: string,
        userText: string,
        assistantReply: string
      ) =>
        Effect.gen(function*() {
          const turnId = makeTurnId()
          yield* eventStore
            .ensureConversation(accountId, coordinatorConversationId, {
              sourceDevice: "web",
              projectId,
              ...(teamId ? { teamId } : {})
            })
            .pipe(Effect.ignore)
          yield* eventStore
            .appendEvent(accountId, {
              conversation: coordinatorConversationId,
              turn: turnId,
              event: { kind: "user_message", text: userText },
              compute: "sandbox",
              model: "coordinator",
              costMsat: 0,
              sourceDevice: "web",
              workspace: ""
            })
            .pipe(Effect.ignore)
          yield* eventStore
            .appendEvent(accountId, {
              conversation: coordinatorConversationId,
              turn: turnId,
              event: { kind: "completed", text: assistantReply, stopReason: "finished" },
              compute: "sandbox",
              model: "coordinator",
              costMsat: 0,
              sourceDevice: "web",
              workspace: ""
            })
            .pipe(Effect.ignore)
        })

      const loadConnectedRuntimes = (
        accountId: string,
        teamId: string | null
      ): Effect.Effect<ReadonlyArray<AgentRuntimeRecord>> =>
        Effect.gen(function*() {
          if (!agentRuntimeStore) return []
          const listed = yield* agentRuntimeStore
            .listRuntimes(accountId, {
              ...(teamId ? { teamId } : {}),
              includeProjectedNative: true
            })
            .pipe(
              Effect.timeoutOption(Duration.millis(1500)),
              Effect.map((opt) => (opt._tag === "Some" ? opt.value : [])),
              Effect.orElseSucceed(() => [])
            )
          return listed.filter((r) => r.status !== "disabled")
        })

      const spawnAndStartThreadImpl = (
        accountId: string,
        projectId: string,
        req: SpawnProjectThreadRequest,
        ctx?: SessionContext | undefined
      ): Effect.Effect<ProjectThreadSummary, ProjectCoordinatorError> =>
        Effect.gen(function*() {
          const bundle = yield* workspaceStore
            .getWorkspace(accountId, projectId)
            .pipe(Effect.mapError(mapErr))
          if (!bundle) {
            return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
          }
          const project = bundle.project
          const workingCount = bundle.threads.filter((t) => t.triageState === "working").length
          const maxConcurrent = project.maxConcurrentThreads ?? 5
          const shouldQueue = req.autoStart === false || workingCount >= maxConcurrent
          const routingHosts = yield* loadRoutingHosts(accountId, bundle)
          const connectedAccounts = yield* loadRoutingProviderAccounts(
            accountId,
            project.teamId,
            routingHosts
          )
          const connectedRuntimes = yield* loadConnectedRuntimes(accountId, project.teamId)
          const requestedRuntimeId = req.runtimeId?.trim() || undefined
          const matchedRuntime = requestedRuntimeId
            ? connectedRuntimes.find((r) => r.runtimeId === requestedRuntimeId)
            : undefined
          const resolvedRuntimeId = requestedRuntimeId
          const resolvedRuntimeKind = req.runtimeKind ?? matchedRuntime?.kind
          const resolvedRuntimeLabel = req.runtimeLabel?.trim() || matchedRuntime?.displayName

          const requestedAccountId =
            req.providerAccountId?.trim() ||
            matchedRuntime?.providerAccountId?.trim() ||
            project.threadProviderAccountId?.trim() ||
            undefined
          const matchedAccount = requestedAccountId
            ? connectedAccounts.find((a) => a.providerAccountId === requestedAccountId)
            : undefined

          const runtimeTransportModel =
            matchedRuntime &&
            (matchedRuntime.transportConfig.kind === "remote_api" ||
              matchedRuntime.transportConfig.kind === "remote_ws" ||
              matchedRuntime.transportConfig.kind === "openai_compat" ||
              matchedRuntime.transportConfig.kind === "a2a")
              ? matchedRuntime.transportConfig.model
              : undefined
          const threadModel =
            req.model?.trim() ||
            runtimeTransportModel ||
            matchedRuntime?.registryAgentId ||
            matchedAccount?.availableModels[0]?.id ||
            project.threadModel ||
            project.defaultModel ||
            undefined
          const threadEffort = req.effort ?? project.threadEffort ?? "medium"
          const resolvedProviderAccountId =
            requestedAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
          const isAcpRuntimeKind =
            resolvedRuntimeKind === "acp_registry" ||
            resolvedRuntimeKind === "acp_local" ||
            resolvedRuntimeKind === "acp_remote"
          const resolvedHarness: ProviderHarness =
            req.harness ??
            (isAcpRuntimeKind
              ? "acp"
              : project.threadHarness !== undefined && project.threadHarness !== "auto"
                ? project.threadHarness
                : matchedAccount !== undefined
                  ? defaultHarnessForProvider(matchedAccount.provider)
                  : "oa-worker")
          const resolvedCapabilities = getProviderCapabilities(resolvedHarness)

          let executionTarget: "cloud" | "desktop" =
            req.executionTarget ??
            (matchedRuntime?.hostScope === "desktop"
              ? "desktop"
              : project.defaultExecutionTarget === "desktop"
                ? "desktop"
                : "cloud")
          let desktopHostId: string | undefined =
            req.desktopHostId?.trim() || matchedRuntime?.desktopHostId?.trim() || undefined

          // Enforce local_only executionScope truthfully before spawning/starting
          if (matchedAccount?.executionScope === "local_only") {
            executionTarget = "desktop"
            const hosts = routingHosts ?? []
            const preferredHost =
              (desktopHostId
                ? hosts.find((h) => h.id === desktopHostId && h.online && h.hasTerminalGrant)
                : undefined) ??
              (matchedAccount.desktopHostId
                ? hosts.find(
                    (h) =>
                      h.id === matchedAccount.desktopHostId && h.online && h.hasTerminalGrant
                  )
                : undefined) ??
              hosts.find((h) => h.online && h.hasTerminalGrant && h.spareCapacity > 0) ??
              hosts.find((h) => h.online && h.hasTerminalGrant)
            if (preferredHost) {
              desktopHostId = preferredHost.id
            } else if (routingHosts !== undefined) {
              return yield* Effect.fail(
                new ProjectCoordinatorError(
                  `"${matchedAccount.label}" is local-only and requires an online connected workstation. Bring your desktop online or choose a cloud-capable account.`,
                  409
                )
              )
            }
          }

          const providerTag =
            resolvedRuntimeLabel
              ? `${resolvedRuntimeLabel} · `
              : matchedAccount && matchedAccount.provider !== "openagents"
                ? `${providerDisplayName(matchedAccount.provider)} · `
                : ""
          const hostLabel = desktopHostId
            ? routingHosts?.find((h) => h.id === desktopHostId)?.label
            : undefined

          const spawned = yield* workspaceStore
            .spawnThread(accountId, projectId, {
              title: req.title,
              branchName: req.branchName,
              executionTarget,
              ...(desktopHostId ? { desktopHostId } : {}),
              triageState: shouldQueue ? "idle" : "working",
              triageSummary: shouldQueue
                ? `Queued (${workingCount}/${maxConcurrent} threads active)`
                : executionTarget === "desktop"
                  ? `${providerTag}Running on ${hostLabel ?? "connected device"}`
                  : `${providerTag}Running in sandbox`,
              threadModel,
              threadEffort,
              providerAccountId: resolvedProviderAccountId,
              ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
              ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
              ...(resolvedRuntimeLabel !== undefined ? { runtimeLabel: resolvedRuntimeLabel } : {}),
              harness: resolvedHarness,
              providerCapabilities: resolvedCapabilities
            })
            .pipe(Effect.mapError(mapErr))

          yield* eventStore
            .ensureConversation(accountId, spawned.conversationId, {
              title: spawned.title,
              sourceDevice: "web",
              projectId: project.id,
              ...(project.teamId ? { teamId: project.teamId } : {}),
              executionTarget,
              ...(desktopHostId ? { desktopHostId } : {}),
              branchName: spawned.branchName
            })
            .pipe(Effect.ignore)

          if (!shouldQueue) {
            const taskText = project.planBeforeStart
              ? `[Plan first before modifying files]\n${req.prompt}`
              : req.prompt
            const parsedPromptGoal =
              req.goalSpec === undefined
                ? parseGoalCommand(req.prompt, {
                    source: "project_thread",
                    projectId: project.id
                  })
                : null
            const resolvedGoalSpec: GoalSpec | undefined =
              req.goalSpec !== undefined
                ? normalizeGoalSpec(req.goalSpec, {
                    source: "project_thread",
                    projectId: project.id,
                    ...(req.goalSpec.requirePushed === true && spawned.branchName
                      ? { expectedBranch: spawned.branchName }
                      : {})
                  })
                : parsedPromptGoal && parsedPromptGoal.kind === "start"
                  ? parsedPromptGoal.spec
                  : undefined
            const turnCtx: SessionContext = {
              ...(ctx ?? {}),
              accountId: ctx?.accountId ?? accountId,
              accountKind: ctx?.accountKind ?? "person"
            }
            yield* hub
              .startTurn(
                spawned.conversationId,
                {
                  task: taskText,
                  projectId: project.id,
                  ...(project.defaultEnvironmentId
                    ? { environmentId: project.defaultEnvironmentId }
                    : {}),
                  ...(threadModel ? { model: threadModel } : {}),
                  effort: threadEffort,
                  providerAccountId: resolvedProviderAccountId,
                  ...(resolvedRuntimeId !== undefined ? { runtimeId: resolvedRuntimeId } : {}),
                  ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
                  ...(resolvedRuntimeLabel !== undefined ? { runtimeLabel: resolvedRuntimeLabel } : {}),
                  harness: resolvedHarness,
                  executionTarget,
                  ...(desktopHostId ? { desktopHostId } : {}),
                  branchName: spawned.branchName,
                  ...(resolvedGoalSpec !== undefined ? { goalSpec: resolvedGoalSpec } : {})
                },
                turnCtx
              )
              .pipe(
                Effect.catch((err) =>
                  Effect.logWarning(
                    `project.coordinator.start_thread_deferred thread=${spawned.conversationId} msg=${err.message}`
                  ).pipe(
                    Effect.andThen(
                      eventStore
                        .appendEvent(accountId, {
                          conversation: spawned.conversationId,
                          turn: makeTurnId(),
                          event: { kind: "user_message", text: taskText },
                          compute: executionTarget === "desktop" ? "local" : "sandbox",
                          model: threadModel ?? "",
                          costMsat: 0,
                          sourceDevice: "web",
                          workspace: ""
                        })
                        .pipe(Effect.ignore)
                    )
                  )
                )
              )
          } else {
            yield* eventStore
              .appendEvent(accountId, {
                conversation: spawned.conversationId,
                turn: makeTurnId(),
                event: { kind: "user_message", text: req.prompt },
                compute: executionTarget === "desktop" ? "local" : "sandbox",
                model: threadModel ?? "",
                costMsat: 0,
                sourceDevice: "web",
                workspace: ""
              })
              .pipe(Effect.ignore)
          }

          return spawned
        })

      return ProjectCoordinator.of({
        spawnAndStartThread: spawnAndStartThreadImpl,

        launchProposedPlan: (accountId, projectId, tasks, ctx) =>
          Effect.gen(function*() {
            const approved = tasks.filter((t) => t.title.trim().length > 0 && t.prompt.trim().length > 0)
            if (approved.length === 0) {
              return yield* Effect.fail(
                new ProjectCoordinatorError("Select at least one task to launch.", 400)
              )
            }
            const coordId = yield* workspaceStore
              .ensureCoordinator(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const project = bundle.project
            if (project.paused === true) {
              return yield* Effect.fail(
                new ProjectCoordinatorError("Project is paused. Resume it before launching threads.", 409)
              )
            }

            const spawnedThreads: Array<ProjectThreadSummary> = []
            for (const item of approved.slice(0, 8)) {
              const thread = yield* spawnAndStartThreadImpl(
                accountId,
                project.id,
                {
                  title: item.title,
                  prompt: item.prompt,
                  branchName: item.branchName,
                  executionTarget: item.executionTarget,
                  ...(item.desktopHostId ? { desktopHostId: item.desktopHostId } : {}),
                  ...(item.providerAccountId ? { providerAccountId: item.providerAccountId } : {}),
                  ...(item.runtimeId ? { runtimeId: item.runtimeId } : {}),
                  ...(item.runtimeKind ? { runtimeKind: item.runtimeKind } : {}),
                  ...(item.runtimeLabel ? { runtimeLabel: item.runtimeLabel } : {}),
                  ...(item.model ? { model: item.model } : {}),
                  ...(item.effort ? { effort: item.effort } : {}),
                  ...(item.harness ? { harness: item.harness } : {})
                },
                ctx
              )
              spawnedThreads.push(thread)
            }

            const lines = spawnedThreads.map((t) => {
              const modelSuffix = t.model ? ` · ${formatShortModelName(t.model)}` : ""
              const stateLabel =
                t.triageState === "idle"
                  ? "Queued"
                  : t.executionTarget === "desktop"
                    ? "Working on desktop"
                    : "Working in cloud"
              return `- **${t.title}** (\`${t.branchName}\`${modelSuffix}) — ${stateLabel}`
            })
            const reply = `Approved plan — spun up **${spawnedThreads.length} thread${spawnedThreads.length === 1 ? "" : "s"}**:\n${lines.join("\n")}`
            yield* appendCoordinatorExchange(
              accountId,
              project.id,
              project.teamId,
              coordId,
              `Approved plan (${spawnedThreads.length} task${spawnedThreads.length === 1 ? "" : "s"})`,
              reply
            )
            return {
              action: "spawned_threads",
              coordinatorConversationId: coordId,
              summary: reply,
              spawnedThreadIds: spawnedThreads.map((t) => t.conversationId),
              routedThreadId: null,
              routineId: null,
              mergedPrIds: [],
              proposedPlan: null
            }
          }),

        answerThreadQuick: (accountId, projectId, threadId, answer, ctx) =>
          Effect.gen(function*() {
            const cleanAnswer = answer.trim()
            if (cleanAnswer.length === 0) {
              return yield* Effect.fail(new ProjectCoordinatorError("Answer cannot be empty.", 400))
            }
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const target = bundle.threads.find((t) => t.conversationId === threadId)
            if (!target) {
              return yield* Effect.fail(new ProjectCoordinatorError("Thread not found.", 404))
            }
            const updated = yield* workspaceStore
              .updateThreadState(accountId, projectId, threadId, {
                triageState: "working",
                triageSummary: `Answered: ${cleanAnswer.slice(0, 120)}`,
                blockedQuestion: null,
                unread: false
              })
              .pipe(Effect.mapError(mapErr))

            const forwardedText = `[Answer from project overview]\n${cleanAnswer}`
            yield* hub
              .steer(threadId, { steer: forwardedText }, ctx)
              .pipe(
                Effect.catch(() =>
                  hub.startTurn(threadId, { task: forwardedText, projectId: bundle.project.id }, ctx)
                ),
                Effect.ignore
              )

            const coordId = yield* workspaceStore
              .ensureCoordinator(accountId, projectId)
              .pipe(Effect.orElseSucceed(() => bundle.coordinatorConversationId))
            yield* appendCoordinatorExchange(
              accountId,
              bundle.project.id,
              bundle.project.teamId,
              coordId,
              cleanAnswer,
              `↳ Sent answer to **${target.title}** (\`${target.branchName}\`).`
            )

            return { thread: updated ?? target }
          }),

        runRoutineNow: (accountId, projectId, routineId, ctx) =>
          Effect.gen(function*() {
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const routine = bundle.routines.find((r) => r.id === routineId)
            if (!routine) {
              return yield* Effect.fail(new ProjectCoordinatorError("Routine not found.", 404))
            }
            const routineGoalSpec = resolveAutonomousGoalSpec({
              prompt: routine.prompt,
              source: "routine",
              projectId,
              routineId: routine.id
            })
            const thread = yield* spawnAndStartThreadImpl(
              accountId,
              projectId,
              {
                title: `${routine.name} (Routine)`,
                prompt: routine.prompt,
                autoStart: !bundle.project.paused,
                goalSpec: routineGoalSpec
              },
              ctx
            )
            yield* workspaceStore
              .recordRoutineRun(accountId, projectId, routineId, {
                status: "running",
                spawnedConversationId: thread.conversationId,
                ...(ctx?.nextRunMs !== undefined ? { nextRunMs: ctx.nextRunMs } : {})
              })
              .pipe(Effect.ignore)
            return { thread }
          }),

        verifyAndFinalizeThread: (accountId, projectId, conversationId, opts) =>
          Effect.gen(function*() {
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const thread = bundle.threads.find((t) => t.conversationId === conversationId)
            if (!thread) {
              return yield* Effect.fail(new ProjectCoordinatorError("Thread not found.", 404))
            }
            const linkedRoutine = bundle.routines.find(
              (r) => r.lastSpawnedConversationId === conversationId
            )
            const effectiveSpec: GoalSpec = resolveAutonomousGoalSpec({
              prompt: linkedRoutine?.prompt || thread.title,
              explicitSpec: opts?.goalSpec,
              source: linkedRoutine ? "routine" : "project_thread",
              projectId,
              ...(linkedRoutine ? { routineId: linkedRoutine.id } : {}),
              ...(opts?.goalSpec?.requirePushed === true && thread.branchName
                ? { expectedBranch: thread.branchName }
                : {}),
              ...(opts?.cwd ? { cwd: opts.cwd } : {})
            })
            const replyText = opts?.assistantReply ?? ""
            const outcome = yield* handleProjectWorkerEvent(
              {
                workspaceStore,
                eventStore,
                goalVerifier: effectiveGoalVerifier,
                ...(gitHubPrService ? { gitHubPrService } : {}),
                onGoalReopen: (reopen) =>
                  hub
                    .startTurn(
                      reopen.conversationId,
                      {
                        task: reopen.reopenPrompt,
                        projectId,
                        ...(reopen.branchName ? { branchName: reopen.branchName } : {}),
                        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
                        goalSpec: reopen.spec
                      },
                      opts?.ctx ?? { accountId, accountKind: "dev" }
                    )
                    .pipe(Effect.ignore)
              },
              {
                accountId,
                projectId,
                conversationId,
                event: { kind: "ended", ending: "finished", text: replyText },
                threadTitle: thread.title,
                userPrompt: linkedRoutine?.prompt || thread.title,
                assistantReply: replyText,
                goalSpec: effectiveSpec,
                cwd: opts?.cwd ?? effectiveSpec.cwd,
                turnId: opts?.turnId,
                iteration: opts?.iteration ?? 1,
                turnEvents: opts?.turnEvents,
                requireStageB: opts?.requireStageB
              }
            )
            if (!outcome.verificationReport) {
              return yield* Effect.fail(
                new ProjectCoordinatorError("Goal verification did not produce a report.", 500)
              )
            }
            const refreshed = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.orElseSucceed(() => null))
            const updatedThread =
              refreshed?.threads.find((t) => t.conversationId === conversationId) ?? null

            let verifierRun: SpawnIndependentVerifierResult | undefined
            if (
              outcome.verificationReport.status === "complete" &&
              refreshed !== null &&
              refreshed.project.paused !== true
            ) {
              const candidatePr =
                refreshed.pullRequests.find(
                  (p) =>
                    p.conversationId === conversationId &&
                    p.status !== "draft" &&
                    p.status !== "merged" &&
                    p.status !== "closed"
                ) ??
                (outcome.detectedPrs.length > 0
                  ? refreshed.pullRequests.find(
                      (p) =>
                        p.repoSlug.toLowerCase() === outcome.detectedPrs[0]!.repoSlug.toLowerCase() &&
                        p.prNumber === outcome.detectedPrs[0]!.prNumber &&
                        p.status !== "draft" &&
                        p.status !== "merged" &&
                        p.status !== "closed"
                    )
                  : undefined)
              if (candidatePr !== undefined) {
                const spawned = yield* effectiveOrchestrator
                  .spawnIndependentVerifier({
                    accountId,
                    projectId: refreshed.project.id,
                    projectName: refreshed.project.name,
                    repoSlug: candidatePr.repoSlug,
                    prId: candidatePr.id,
                    prNumber: candidatePr.prNumber,
                    prTitle: candidatePr.title,
                    branchName: candidatePr.branchName || thread.branchName,
                    authorConversationId: conversationId,
                    ...(refreshed.project.allowedPathGlobs !== undefined
                      ? { allowedPathGlobs: refreshed.project.allowedPathGlobs }
                      : {}),
                    ...(refreshed.project.forbiddenPathGlobs !== undefined
                      ? { forbiddenPathGlobs: refreshed.project.forbiddenPathGlobs }
                      : {}),
                    executionTarget: thread.executionTarget,
                    ...(thread.desktopHostId ? { desktopHostId: thread.desktopHostId } : {}),
                    ...(refreshed.project.threadModel || refreshed.project.defaultModel
                      ? {
                          model:
                            (refreshed.project.threadModel ?? refreshed.project.defaultModel) ||
                            undefined
                        }
                      : {}),
                    ...(refreshed.project.threadEffort
                      ? { effort: refreshed.project.threadEffort }
                      : {})
                  })
                  .pipe(Effect.orElseSucceed(() => undefined))
                if (spawned !== undefined) {
                  verifierRun = spawned
                }
              }
            }

            return {
              outcome,
              report: outcome.verificationReport,
              thread: updatedThread,
              ...(verifierRun !== undefined ? { verifierRun } : {})
            }
          }),

        spawnIndependentVerifierForPr: (accountId, projectId, prId, opts) =>
          Effect.gen(function*() {
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const pr = bundle.pullRequests.find((p) => p.id === prId)
            if (!pr) {
              return yield* Effect.fail(new ProjectCoordinatorError("Pull request not found.", 404))
            }
            const authorThread = bundle.threads.find((t) => t.conversationId === pr.conversationId)
            return yield* effectiveOrchestrator
              .spawnIndependentVerifier({
                accountId,
                projectId: bundle.project.id,
                projectName: bundle.project.name,
                repoSlug: pr.repoSlug,
                prId: pr.id,
                prNumber: pr.prNumber,
                prTitle: pr.title,
                branchName: pr.branchName || authorThread?.branchName || "main",
                ...(opts?.headSha ? { headSha: opts.headSha } : {}),
                ...(pr.conversationId ? { authorConversationId: pr.conversationId } : {}),
                ...(opts?.verificationCommands !== undefined
                  ? { verificationCommands: opts.verificationCommands }
                  : {}),
                ...(bundle.project.allowedPathGlobs !== undefined
                  ? { allowedPathGlobs: bundle.project.allowedPathGlobs }
                  : {}),
                ...(bundle.project.forbiddenPathGlobs !== undefined
                  ? { forbiddenPathGlobs: bundle.project.forbiddenPathGlobs }
                  : {}),
                ...(authorThread ? { executionTarget: authorThread.executionTarget } : {}),
                ...(authorThread?.desktopHostId
                  ? { desktopHostId: authorThread.desktopHostId }
                  : {}),
                ...(bundle.project.threadModel || bundle.project.defaultModel
                  ? {
                      model:
                        (bundle.project.threadModel ?? bundle.project.defaultModel) || undefined
                    }
                  : {}),
                ...(bundle.project.threadEffort ? { effort: bundle.project.threadEffort } : {})
              })
              .pipe(Effect.mapError((err) => new ProjectCoordinatorError(err.message, err.status)))
          }),

        processProjectMergeQueue: (accountId, projectId, opts) =>
          Effect.gen(function*() {
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            if (bundle.project.paused === true || bundle.project.archived === true) {
              return {
                queue: {
                  status: "idle" as const,
                  plan: null,
                  mergedPr: null,
                  mergeSha: null,
                  notifiedSiblings: [],
                  escalatedPrs: [],
                  policyViolations: [],
                  budgetDecision: null,
                  reason: "Project is paused or archived."
                }
              }
            }
            const candidates: ReadonlyArray<MergeQueuePrItem> = bundle.pullRequests.map((p) => ({
              prId: p.id,
              prNumber: p.prNumber,
              repoSlug: p.repoSlug,
              branchName: p.branchName,
              status: p.status,
              ciPassed: p.ciPassed,
              ciFailed: p.ciFailed,
              ciInProgress: p.ciInProgress,
              autoMerge: p.autoMerge,
              updatedAtMs: p.updatedAtMs,
              projectId: p.projectId,
              accountId,
              conversationId: p.conversationId,
              title: p.title,
              url: p.url
            }))
            const consecutiveMainBreaks = yield* effectiveOrchestrator.getPostDeployConsecutiveFailures(
              bundle.project.id
            )
            const queue = yield* effectiveOrchestrator
              .processMergeQueue({
                accountId,
                projectId: bundle.project.id,
                candidates,
                budgetState: {
                  consecutiveMainBreaks,
                  ...(bundle.project.dailyBudgetUsd !== undefined
                    ? { dailyBudgetUsd: bundle.project.dailyBudgetUsd }
                    : {})
                },
                ...(opts?.verifyAfterRebase !== undefined
                  ? { verifyAfterRebase: opts.verifyAfterRebase }
                  : {})
              })
              .pipe(Effect.mapError((err) => new ProjectCoordinatorError(err.message, err.status)))

            let postDeployHealth: PostDeploySmokeGateResult | undefined
            const healthBaseUrl = (
              opts?.postDeployBaseUrl ??
              process.env["OA_POST_DEPLOY_HEALTH_URL"] ??
              ""
            ).trim()
            if (queue.status === "merged" && queue.mergedPr !== null && healthBaseUrl.length > 0) {
              postDeployHealth = yield* effectiveOrchestrator.runPostDeploySmokeGate({
                accountId,
                projectId: bundle.project.id,
                baseUrl: healthBaseUrl,
                conversationId: queue.mergedPr.conversationId,
                prNumber: queue.mergedPr.prNumber,
                repoSlug: queue.mergedPr.repoSlug,
                mergeSha: queue.mergeSha
              })
            }

            return {
              queue,
              ...(postDeployHealth !== undefined ? { postDeployHealth } : {})
            }
          }),

        runPostDeployHealthCheck: (accountId, projectId, opts) =>
          effectiveOrchestrator.runPostDeploySmokeGate({
            accountId,
            projectId,
            baseUrl: opts.baseUrl,
            ...(opts.conversationId !== undefined ? { conversationId: opts.conversationId } : {}),
            ...(opts.prNumber !== undefined ? { prNumber: opts.prNumber } : {}),
            ...(opts.repoSlug !== undefined ? { repoSlug: opts.repoSlug } : {}),
            ...(opts.mergeSha !== undefined ? { mergeSha: opts.mergeSha } : {}),
            ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
            ...(opts.pauseThreshold !== undefined ? { pauseThreshold: opts.pauseThreshold } : {})
          }),

        handleMessage: (accountId, projectId, req, ctx) =>
          Effect.gen(function*() {
            const rawText = req.text.trim()
            const reqAttachments = req.attachments ?? []
            if (rawText.length === 0 && reqAttachments.length === 0) {
              return yield* Effect.fail(
                new ProjectCoordinatorError("Message text cannot be empty.", 400)
              )
            }
            const text =
              rawText.length > 0 ? rawText : defaultImagePrompt(reqAttachments.length)
            const requestedModel =
              req.model !== undefined && req.model.trim().length > 0 && req.model.trim() !== "local"
                ? req.model.trim()
                : undefined
            const requestedEffort = req.effort
            const requestedGated = req.gated
            const requestedMode = req.mode
            const coordId = yield* workspaceStore
              .ensureCoordinator(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            const bundle = yield* workspaceStore
              .getWorkspace(accountId, projectId)
              .pipe(Effect.mapError(mapErr))
            if (!bundle) {
              return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
            }
            const project = bundle.project

            // 1. Fast & deterministic explicit pause / resume handling
            if (project.paused === true) {
              if (/^(?:resume|unpause)(?:\s+(?:this\s+)?project|\s+threads|\s+now)?[.!]?$/i.test(text)) {
                yield* teamProjectStore
                  .patchProject(accountId, project.id, { paused: false })
                  .pipe(Effect.mapError((e) => new ProjectCoordinatorError(e.message, e.status)))
                const reply = `Resumed **${project.name}**. Ready to spawn and steer threads again.`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  reply
                )
                return {
                  action: "updated_preferences",
                  coordinatorConversationId: coordId,
                  summary: reply,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: []
                }
              }
              const reply =
                "This project is currently **paused**. Unpause it in **Project Settings → General** when you want me to spawn or steer threads again."
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                reply
              )
              return {
                action: "paused",
                coordinatorConversationId: coordId,
                summary: reply,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            if (/^pause\s+(?:this\s+)?project\b|^pause(?:\s+all)?\s+threads\b/i.test(text)) {
              yield* teamProjectStore
                .patchProject(accountId, project.id, { paused: true })
                .pipe(Effect.mapError((e) => new ProjectCoordinatorError(e.message, e.status)))
              const reply = `Paused **${project.name}**. Say **Resume project** or unpause in **Project Settings → General** when ready.`
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                reply
              )
              return {
                action: "paused",
                coordinatorConversationId: coordId,
                summary: reply,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            // 2. Gather live project context + connected computers + connected provider accounts + connected runtimes
            const [routingHosts, recentCoordinatorTurns, connectedRuntimes] = yield* Effect.all([
              loadRoutingHosts(accountId, bundle),
              loadRecentCoordinatorTurns(accountId, coordId),
              loadConnectedRuntimes(accountId, project.teamId)
            ])
            const routingProviderAccounts = yield* loadRoutingProviderAccounts(
              accountId,
              project.teamId,
              routingHosts
            )

            const projectRepoSlugs =
              project.repos.length > 0
                ? project.repos.map((r) => r.slug).filter((s) => s.trim().length > 0)
                : project.githubRepo.trim().length > 0
                  ? [project.githubRepo.trim()]
                  : []

            const activeThreadContexts: ReadonlyArray<CoordinatorDecisionThreadContext> =
              bundle.threads
                .filter((t) => t.triageState !== "resolved")
                .map((t) => ({
                  conversationId: t.conversationId,
                  title: t.title,
                  branchName: t.branchName,
                  triageState: t.triageState,
                  triageSummary: t.triageSummary,
                  blockedQuestion: t.blockedQuestion,
                  openPrNumbers: t.prs
                    .filter((p) => p.status !== "merged" && p.status !== "closed")
                    .map((p) => p.prNumber)
                }))

            const openPrContexts = bundle.pullRequests
              .filter((p) => p.status !== "merged" && p.status !== "closed")
              .map((p) => ({
                id: p.id,
                prNumber: p.prNumber,
                repoSlug: p.repoSlug,
                title: p.title,
                status: p.status,
                ciFailed: p.ciFailed
              }))

            const decision = yield* Effect.promise(() =>
              decideCoordinatorAction({
                message: text,
                projectName: project.name,
                projectGoal: project.goal,
                projectInstructions: project.instructions,
                projectRepos: projectRepoSlugs,
                planBeforeStart: project.planBeforeStart,
                maxConcurrentThreads: project.maxConcurrentThreads,
                paused: project.paused,
                activeThreads: activeThreadContexts,
                openPrs: openPrContexts,
                routinesCount: bundle.routines.length,
                connectedHosts: routingHosts,
                connectedProviderAccounts: routingProviderAccounts,
                connectedRuntimes,
                defaultExecutionTarget: project.defaultExecutionTarget ?? "auto",
                recentCoordinatorTurns,
                explicitExecutionTarget: req.executionTarget,
                explicitDesktopHostId: req.desktopHostId,
                ...(decisionOptions?.apiKey !== undefined ? { apiKey: decisionOptions.apiKey } : {}),
                ...(decisionOptions?.url !== undefined ? { url: decisionOptions.url } : {}),
                ...(decisionOptions?.timeoutMs !== undefined
                  ? { timeoutMs: decisionOptions.timeoutMs }
                  : {}),
                ...(decisionOptions?.fetchImpl !== undefined
                  ? { fetchImpl: decisionOptions.fetchImpl }
                  : {})
              })
            )

            const resolvedCoordProviderAccountId =
              req.providerAccountId?.trim() ||
              project.coordinatorProviderAccountId?.trim() ||
              MANAGED_PROVIDER_ACCOUNT_ID
            const resolvedCoordAccount = routingProviderAccounts.find(
              (a) => a.providerAccountId === resolvedCoordProviderAccountId
            )
            const resolvedCoordHarness: ProviderHarness =
              req.harness ??
              (project.coordinatorHarness !== undefined && project.coordinatorHarness !== "auto"
                ? project.coordinatorHarness
                : resolvedCoordAccount !== undefined
                  ? defaultHarnessForProvider(resolvedCoordAccount.provider)
                  : "oa-worker")

            // 3. Working Preferences update
            if (decision.action === "update_preferences") {
              const parsed = parseWorkingPreferencesUpdate(text)
              if (parsed !== null) {
                yield* teamProjectStore
                  .patchProject(accountId, project.id, parsed.patch)
                  .pipe(Effect.mapError((e) => new ProjectCoordinatorError(e.message, e.status)))
                const reply = `Updated working preferences for **${project.name}**: ${parsed.updates.join("; ")}.`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  reply
                )
                return {
                  action: "updated_preferences",
                  coordinatorConversationId: coordId,
                  summary: reply,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: []
                }
              }
            }

            // 4. Conversational Memory updates (`MEMORY.md`)
            if (decision.action === "update_memory") {
              const nextMemory = applyMemoryInstruction(project.memoryDoc ?? "", text)
              yield* workspaceStore
                .updateMemory(accountId, project.id, nextMemory)
                .pipe(Effect.mapError(mapErr))
              const reply = `Updated **MEMORY.md** for **${project.name}**. Future threads will inherit this context automatically.`
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                reply
              )
              return {
                action: "updated_memory",
                coordinatorConversationId: coordId,
                summary: reply,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            // 5. Conversational Routine creation
            if (decision.action === "create_routine") {
              const routineIntent = parseRoutineIntent(text) ?? buildFallbackRoutineIntent(text)
              const created = yield* workspaceStore
                .upsertRoutine(accountId, project.id, {
                  name: routineIntent.name,
                  scheduleLabel: routineIntent.scheduleLabel,
                  cronExpression: routineIntent.cronExpression,
                  prompt: routineIntent.prompt,
                  enabled: true
                })
                .pipe(Effect.mapError(mapErr))
              const reply = `Created routine **${created.name}** (${created.scheduleLabel}). You can toggle or run it anytime in **Overview → Routines**.`
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                reply
              )
              return {
                action: "created_routine",
                coordinatorConversationId: coordId,
                summary: reply,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: created.id,
                mergedPrIds: []
              }
            }

            // 6. Conversational PR merge (single or batch)
            if (decision.action === "merge_prs") {
              const requestedPrNumbers = extractRequestedPrNumbers(text)
              const targetPrs = bundle.pullRequests.filter((p) => {
                if (p.status === "merged" || p.status === "closed") return false
                if (requestedPrNumbers.length > 0) {
                  return requestedPrNumbers.includes(p.prNumber)
                }
                return true
              })
              if (targetPrs.length > 0) {
                const ghToken = gitHubPrService
                  ? yield* gitHubPrService.resolveToken(accountId, ctx)
                  : null
                const mergedIds: Array<string> = []
                const mergedLines: Array<string> = []
                const failedLines: Array<string> = []
                for (const pr of targetPrs) {
                  if (gitHubPrService && ghToken !== null && pr.repoSlug.includes("/")) {
                    const mergeArgs = {
                      repoSlug: pr.repoSlug,
                      prNumber: pr.prNumber,
                      ...extractProjectPathPolicy(project)
                    }
                    const latestPrTurn = pr.conversationId
                      ? yield* eventStore
                          .getLatestTurn(accountId, pr.conversationId)
                          .pipe(Effect.orElseSucceed(() => null))
                      : null
                    const mergeRes = yield* (latestPrTurn
                      ? executeWithSideEffectOutbox(eventStore, {
                          ctx: {
                            accountId,
                            conversationId: pr.conversationId,
                            turnId: latestPrTurn.id,
                            sourceDevice: "coordinator"
                          },
                          target: "github",
                          toolName: "github.merge_pull_request",
                          args: mergeArgs,
                          summary: `Merge ${pr.repoSlug}#${pr.prNumber}`,
                          execute: (idempotencyKey) =>
                            gitHubPrService.mergePullRequest(ghToken, {
                              ...mergeArgs,
                              idempotencyKey
                            }),
                          extractReceipt: (m) => ({
                            status: "committed",
                            externalId: `${pr.repoSlug}#${pr.prNumber}`,
                            ...(m.sha ? { commitSha: m.sha } : {}),
                            httpStatus: 200
                          })
                        })
                      : gitHubPrService.mergePullRequest(ghToken, mergeArgs)
                    ).pipe(Effect.result)
                    if (mergeRes._tag === "Failure") {
                      failedLines.push(
                        `- **${pr.repoSlug} #${pr.prNumber}** — ${pr.title}: *${mergeRes.failure.message}*`
                      )
                      continue
                    }
                  }
                  yield* workspaceStore
                    .updatePullRequest(accountId, project.id, pr.id, { status: "merged" })
                    .pipe(Effect.ignore)
                  mergedIds.push(pr.id)
                  mergedLines.push(
                    `- **${pr.repoSlug} #${pr.prNumber}** — ${pr.title} *(Merged)*`
                  )
                }
                if (mergedIds.length > 0) {
                  const replyParts: Array<string> = [
                    `Merged ${mergedIds.length} pull request${mergedIds.length === 1 ? "" : "s"}:\n${mergedLines.join("\n")}`
                  ]
                  if (failedLines.length > 0) {
                    replyParts.push(
                      `Could not merge ${failedLines.length} pull request${failedLines.length === 1 ? "" : "s"} on GitHub:\n${failedLines.join("\n")}`
                    )
                  }
                  const reply = replyParts.join("\n\n")
                  yield* appendCoordinatorExchange(
                    accountId,
                    project.id,
                    project.teamId,
                    coordId,
                    text,
                    reply
                  )
                  return {
                    action: "merged_prs",
                    coordinatorConversationId: coordId,
                    summary: reply,
                    spawnedThreadIds: [],
                    routedThreadId: null,
                    routineId: null,
                    mergedPrIds: mergedIds
                  }
                }
                const blockedReply = `GitHub blocked merging:\n${failedLines.join("\n")}`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  blockedReply
                )
                return {
                  action: "replied_coordinator",
                  coordinatorConversationId: coordId,
                  summary: blockedReply,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: []
                }
              }
              const noPrReply =
                requestedPrNumbers.length > 0
                  ? `No open pull request matching ${requestedPrNumbers.map((n) => `#${n}`).join(", ")} was found in **${project.name}**.`
                  : `There are currently no open pull requests to merge in **${project.name}**.`
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                noPrReply
              )
              return {
                action: "replied_coordinator",
                coordinatorConversationId: coordId,
                summary: noPrReply,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            // 7. Semantic or implicit follow-up routing to an active thread
            if (decision.action === "route_followup") {
              const followUpTarget =
                (decision.targetThreadId
                  ? bundle.threads.find((t) => t.conversationId === decision.targetThreadId) ?? null
                  : null) ?? findFollowUpTarget(text, bundle.threads)
              if (followUpTarget !== null) {
                const routedNote = `↳ Sent to thread **${followUpTarget.title}** (\`${followUpTarget.branchName}\`).`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  routedNote
                )
                const forwardedText = `[Message received from coordinator]\n${text}`
                yield* workspaceStore
                  .updateThreadState(accountId, project.id, followUpTarget.conversationId, {
                    triageState: "working",
                    triageSummary: "Received follow-up from coordinator",
                    blockedQuestion: null,
                    unread: false
                  })
                  .pipe(Effect.ignore)
                if (
                  followUpTarget.triageState === "working" ||
                  followUpTarget.triageState === "waiting_on_user"
                ) {
                  yield* hub
                    .steer(followUpTarget.conversationId, { steer: forwardedText }, ctx)
                    .pipe(
                      Effect.catch(() =>
                        hub.startTurn(
                          followUpTarget.conversationId,
                          { task: forwardedText, projectId: project.id },
                          ctx
                        )
                      ),
                      Effect.ignore
                    )
                } else {
                  yield* hub
                    .startTurn(
                      followUpTarget.conversationId,
                      { task: forwardedText, projectId: project.id },
                      ctx
                    )
                    .pipe(Effect.ignore)
                }
                return {
                  action: "routed_followup",
                  coordinatorConversationId: coordId,
                  summary: routedNote,
                  spawnedThreadIds: [],
                  routedThreadId: followUpTarget.conversationId,
                  routineId: null,
                  mergedPrIds: []
                }
              }
            }

            // 7b. Conversational Agent Runtime Setup / Diagnostics / Disconnect (#45 / ACP-4)
            // Guides the user directly in conversation via `openagents.runtimes.*` MCP tools
            // instead of spawning coding branches or sending them to Settings menus.
            const runtimeSetupIntent = detectRuntimeSetupIntent(text)
            if (
              runtimeSetupIntent !== null &&
              (decision.action === "direct_reply" ||
                decision.action === "spawn_threads" ||
                decision.action === "scope_first")
            ) {
              const preamble = buildCoordinatorContextPreamble(bundle)
              const runtimeContext = `${preamble}\n\n${buildRuntimeSetupCoordinatorContext(runtimeSetupIntent)}`
              const coordModel =
                requestedModel ?? project.coordinatorModel ?? project.defaultModel ?? undefined
              const coordEffort = requestedEffort ?? project.coordinatorEffort ?? "low"
              const dispatched = yield* hub
                .startTurn(
                  coordId,
                  {
                    task: text,
                    ...(reqAttachments.length > 0 ? { attachments: [...reqAttachments] } : {}),
                    extraPinnedContext: runtimeContext,
                    projectId: project.id,
                    ...(project.defaultEnvironmentId
                      ? { environmentId: project.defaultEnvironmentId }
                      : {}),
                    ...(coordModel ? { model: coordModel } : {}),
                    effort: coordEffort,
                    providerAccountId: resolvedCoordProviderAccountId,
                    harness: resolvedCoordHarness,
                    ...(requestedGated !== undefined ? { gated: requestedGated } : {}),
                    ...(requestedMode !== undefined ? { mode: requestedMode } : {})
                  },
                  ctx
                )
                .pipe(Effect.result)

              if (dispatched._tag === "Failure") {
                const targetList =
                  runtimeSetupIntent.mentionedRuntimes.length > 0
                    ? runtimeSetupIntent.mentionedRuntimes.map((r) => `**${r}**`).join(", ")
                    : "your agent runtime"
                const placementNote =
                  runtimeSetupIntent.hostHint === "desktop"
                    ? " on your paired desktop host"
                    : runtimeSetupIntent.hostHint === "remote"
                      ? " as a remote endpoint"
                      : runtimeSetupIntent.hostHint === "cloud"
                        ? " in a Cloud Sandbox"
                        : ""
                const profileNote = runtimeSetupIntent.profileHint
                  ? ` (profile \`${runtimeSetupIntent.profileHint}\`)`
                  : ""
                const toolList = runtimeSetupIntent.suggestedTools
                  .map((t) => `\`${t}\``)
                  .join(" → ")
                const fallbackSummary =
                  runtimeSetupIntent.action === "diagnose"
                    ? `I can diagnose and re-authenticate ${targetList}${placementNote} right here in chat using ${toolList} — no Settings hunting needed.`
                    : runtimeSetupIntent.action === "disconnect"
                      ? `I can disconnect ${targetList} cleanly right here via ${toolList}.`
                      : runtimeSetupIntent.action === "list"
                        ? `I can inspect all connected runtimes and policy constraints right here via ${toolList}.`
                        : `I can connect ${targetList}${profileNote}${placementNote} right here in chat via ${toolList}. I will ask for confirmation before installing anything and collect any credentials safely through an ephemeral SecretRequestCard.`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  fallbackSummary
                )
                return {
                  action: "replied_coordinator",
                  coordinatorConversationId: coordId,
                  summary: fallbackSummary,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: []
                }
              }

              return {
                action: "replied_coordinator",
                coordinatorConversationId: coordId,
                summary: "",
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            // 8. Scope-first read-only clarifying/planning turn in Coordinator before branching
            if (decision.action === "scope_first") {
              const parsedScopeIntents = parseCoordinatorTaskIntents(text, connectedRuntimes)
              const proposedPlan = buildProposedProjectPlan({
                message: text,
                parsedIntents: parsedScopeIntents,
                projectName: project.name,
                defaultExecutionTarget: decision.executionTarget,
                defaultDesktopHostId: decision.targetHostId,
                isScopeFirst: true
              })
              const preamble = buildCoordinatorContextPreamble(bundle)
              const coordModel =
                requestedModel ?? project.coordinatorModel ?? project.defaultModel ?? undefined
              const coordEffort = requestedEffort ?? project.coordinatorEffort ?? "low"
              const scopeContext = [
                preamble,
                "",
                "[Coordinator Mode: Scope First (Read-Only)]",
                "This request is broad or underspecified. Do NOT spawn threads or modify files yet.",
                "Reply directly with:",
                "1. 2-3 crisp clarifying questions to nail down requirements and constraints, and",
                "2. A concise proposed thread breakdown to execute once confirmed."
              ].join("\n")

              const dispatched = yield* hub
                .startTurn(
                  coordId,
                  {
                    task: text,
                    ...(reqAttachments.length > 0 ? { attachments: [...reqAttachments] } : {}),
                    extraPinnedContext: scopeContext,
                    projectId: project.id,
                    ...(project.defaultEnvironmentId
                      ? { environmentId: project.defaultEnvironmentId }
                      : {}),
                    ...(coordModel ? { model: coordModel } : {}),
                    effort: coordEffort,
                    providerAccountId: resolvedCoordProviderAccountId,
                    harness: resolvedCoordHarness,
                    ...(requestedGated !== undefined ? { gated: requestedGated } : {}),
                    ...(requestedMode !== undefined ? { mode: requestedMode } : {})
                  },
                  ctx
                )
                .pipe(Effect.result)

              if (dispatched._tag === "Failure") {
                const repoLabel =
                  projectRepoSlugs.length > 0 ? projectRepoSlugs.join(", ") : project.name
                const fallbackScope =
                  `Let's scope **${makeConciseTitle(text)}** before spawning threads in **${project.name}**:\n` +
                  `1. What is the primary user outcome and scope you want to prioritize first?\n` +
                  `2. Which repositories (${repoLabel}) should change, and are there any hard constraints or acceptance criteria?\n` +
                  `Pick an option below or approve the proposed breakdown when ready.`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  fallbackScope
                )
                return {
                  action: "replied_coordinator",
                  coordinatorConversationId: coordId,
                  summary: fallbackScope,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: [],
                  proposedPlan
                }
              }

              return {
                action: "replied_coordinator",
                coordinatorConversationId: coordId,
                summary: "Scoping request with clarifying questions before spawning threads.",
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: [],
                proposedPlan
              }
            }

            // 9. Single or multi-intent task spawning into parallel threads with multi-provider resolution,
            // coalescing, executionScope guardrails, and capacity-aware placement
            if (decision.action === "spawn_threads") {
              const parsedIntents = parseCoordinatorTaskIntents(text, connectedRuntimes)
              const baseIntents: ReadonlyArray<ParsedTaskIntent> =
                parsedIntents.length > 0
                  ? parsedIntents
                  : [
                    {
                      title: makeConciseTitle(text),
                      prompt: text,
                      branchName: `oa/${slugifyBranch(makeConciseTitle(text))}`
                    }
                  ]

              const defaultThreadAccountId =
                decision.targetProviderAccountId ??
                project.threadProviderAccountId ??
                MANAGED_PROVIDER_ACCOUNT_ID
              const defaultThreadModel =
                project.threadModel ?? project.defaultModel ?? undefined
              const defaultThreadEffort = project.threadEffort ?? "medium"
              const defaultThreadHarness = project.threadHarness ?? "auto"
              const projectDefaultTarget = project.defaultExecutionTarget ?? "auto"

              const resolvedPlacements = baseIntents.map((intent) => ({
                intent,
                resolved: resolveTaskProviderAndPlacement({
                  title: intent.title,
                  prompt: intent.prompt,
                  connectedProviderAccounts: routingProviderAccounts,
                  connectedHosts: routingHosts,
                  projectRepos: projectRepoSlugs,
                  defaultProviderAccountId: defaultThreadAccountId,
                  defaultModel: defaultThreadModel,
                  defaultEffort: defaultThreadEffort,
                  defaultHarness: defaultThreadHarness,
                  defaultExecutionTarget: projectDefaultTarget,
                  fallbackExecutionTarget: decision.executionTarget,
                  fallbackDesktopHostId: decision.targetHostId,
                  explicitExecutionTarget: req.executionTarget,
                  explicitDesktopHostId: req.desktopHostId
                })
              }))

              const runtimeAssignments =
                connectedRuntimes.length > 0
                  ? assignRuntimesToPlanTasks(baseIntents, connectedRuntimes)
                  : []
              const runtimeById = new Map(connectedRuntimes.map((r) => [r.runtimeId, r]))

              const enrichedIntents: ReadonlyArray<RawTaskIntent> = resolvedPlacements.map(
                ({ intent, resolved }, idx) => {
                  const assigned = runtimeAssignments[idx]
                  const assignedRuntimeId =
                    typeof assigned?.runtimeId === "string" && assigned.runtimeId.length > 0
                      ? assigned.runtimeId
                      : undefined
                  const matchedRt =
                    assignedRuntimeId !== undefined
                      ? runtimeById.get(assignedRuntimeId)
                      : undefined
                  const rtIsAcp =
                    matchedRt?.kind === "acp_registry" ||
                    matchedRt?.kind === "acp_local" ||
                    matchedRt?.kind === "acp_remote"
                  const effectiveTarget: "cloud" | "desktop" =
                    req.executionTarget ??
                    (matchedRt?.hostScope === "desktop" ? "desktop" : resolved.executionTarget)
                  const effectiveDesktopHostId =
                    effectiveTarget === "desktop"
                      ? (req.desktopHostId ?? matchedRt?.desktopHostId ?? resolved.desktopHostId)
                      : undefined
                  return {
                    title: intent.title,
                    prompt: intent.prompt,
                    branchName: intent.branchName,
                    executionTarget: effectiveTarget,
                    ...(effectiveDesktopHostId ? { desktopHostId: effectiveDesktopHostId } : {}),
                    providerAccountId:
                      matchedRt?.providerAccountId ?? resolved.providerAccountId,
                    ...(assignedRuntimeId !== undefined ? { runtimeId: assignedRuntimeId } : {}),
                    ...(assigned?.runtimeDisplayName
                      ? { runtimeLabel: assigned.runtimeDisplayName }
                      : {}),
                    ...(assigned?.runtimeKind
                      ? { runtimeKind: assigned.runtimeKind }
                      : {}),
                    model: resolved.model,
                    effort: resolved.effort,
                    harness: rtIsAcp ? "acp" : resolved.harness,
                    ...(resolved.executionWarning
                      ? { executionWarning: resolved.executionWarning }
                      : {})
                  }
                }
              )

              const blockedLocalOnlyTasks = resolvedPlacements.filter(
                (item) => item.resolved.localOnlyBlocked
              )
              const localOnlyClarifyingQuestions: ReadonlyArray<CoordinatorClarifyingQuestion> =
                blockedLocalOnlyTasks.length > 0
                  ? [
                    {
                      id: "local_only_offline",
                      question: `${blockedLocalOnlyTasks.map((b) => `"${b.resolved.providerAccountLabel}"`).join(", ")} is local-only and no connected workstation is online.`,
                      options: [
                        {
                          id: "use_managed_cloud",
                          label: "Use OpenAgents Managed in Cloud instead",
                          description: "Run these tasks immediately in Cloud sandboxes",
                          promptReply: `Run in the cloud with OpenAgents Managed instead: ${text}`
                        }
                      ]
                    }
                  ]
                  : []

              const coalesced = coalesceTaskIntents(enrichedIntents, {
                defaultExecutionTarget: decision.executionTarget,
                defaultDesktopHostId: decision.targetHostId,
                defaultProviderAccountId: defaultThreadAccountId,
                defaultModel: defaultThreadModel,
                defaultEffort: defaultThreadEffort
              })

              // When project.planBeforeStart, Plan mode, OR a local_only account has no online host,
              // return a structured launchable plan card with inline per-task Model/Account & Cloud/Local pickers.
              if (
                ((project.planBeforeStart === true || requestedMode === "plan") &&
                  req.skipPlan !== true) ||
                blockedLocalOnlyTasks.length > 0
              ) {
                const proposedPlan = buildProposedProjectPlan({
                  message: text,
                  parsedIntents: enrichedIntents,
                  projectName: project.name,
                  defaultExecutionTarget: decision.executionTarget,
                  defaultDesktopHostId: decision.targetHostId,
                  defaultProviderAccountId: defaultThreadAccountId,
                  defaultModel: defaultThreadModel,
                  defaultEffort: defaultThreadEffort,
                  extraClarifyingQuestions: localOnlyClarifyingQuestions,
                  isScopeFirst: false
                })
                const planLines = proposedPlan.tasks.map((t) => {
                  const modelPart = t.model ? ` · ${formatShortModelName(t.model)}` : ""
                  const wherePart =
                    t.executionTarget === "desktop"
                      ? ` · ${routingHosts?.find((h) => h.id === t.desktopHostId)?.label ?? "Desktop"}`
                      : " · Cloud"
                  const warningPart = t.executionWarning ? ` — *${t.executionWarning}*` : ""
                  return `- ${t.deferred ? "*(Deferred)* " : ""}**${t.title}** (\`${t.branchName}\`${modelPart}${wherePart})${t.coalescedFromCount && t.coalescedFromCount > 1 ? ` · coalesced ×${t.coalescedFromCount}` : ""}${warningPart}`
                })
                const blockedBanner =
                  blockedLocalOnlyTasks.length > 0
                    ? `\n\n${blockedLocalOnlyTasks[0]!.resolved.executionWarning}`
                    : ""
                const planReply = `${proposedPlan.summary}\n${planLines.join("\n")}${blockedBanner}\n\nReview per-thread model & placement below, then click **Approve & launch** when ready.`
                yield* appendCoordinatorExchange(
                  accountId,
                  project.id,
                  project.teamId,
                  coordId,
                  text,
                  planReply
                )
                return {
                  action: "replied_coordinator",
                  coordinatorConversationId: coordId,
                  summary: planReply,
                  spawnedThreadIds: [],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: [],
                  proposedPlan
                }
              }

              const activePlanTasks = coalesced.tasks.filter((t) => t.deferred !== true)
              const intentsToSpawn =
                activePlanTasks.length > 0 ? activePlanTasks : coalesced.tasks

              // Track spare slots across multi-task fanout so we don't overload a single device
              // while NEVER spilling a local_only account task to Cloud.
              const remainingSlots = new Map<string, number>()
              for (const h of routingHosts ?? []) {
                if (h.online && h.hasTerminalGrant) {
                  remainingSlots.set(h.id, h.spareCapacity)
                }
              }

              const spawnedThreads: Array<ProjectThreadSummary> = []
              for (const intent of intentsToSpawn) {
                const taskAcct = intent.providerAccountId
                  ? routingProviderAccounts.find(
                      (a) => a.providerAccountId === intent.providerAccountId
                    )
                  : undefined
                const isLocalOnlyAcct = taskAcct?.executionScope === "local_only"
                let executionTarget: "cloud" | "desktop" = isLocalOnlyAcct
                  ? "desktop"
                  : (req.executionTarget ?? intent.executionTarget ?? decision.executionTarget)
                let desktopHostId: string | undefined =
                  executionTarget === "desktop"
                    ? (req.desktopHostId ??
                      intent.desktopHostId ??
                      taskAcct?.desktopHostId ??
                      decision.targetHostId ??
                      undefined)
                    : undefined

                if (
                  executionTarget === "desktop" &&
                  !req.executionTarget &&
                  !req.desktopHostId &&
                  routingHosts !== undefined
                ) {
                  const preferredSlots = desktopHostId ? (remainingSlots.get(desktopHostId) ?? 0) : 0
                  if (desktopHostId && preferredSlots > 0) {
                    remainingSlots.set(desktopHostId, preferredSlots - 1)
                  } else if (!isLocalOnlyAcct) {
                    const nextSpare = routingHosts.find(
                      (h) => h.online && h.hasTerminalGrant && (remainingSlots.get(h.id) ?? 0) > 0
                    )
                    if (nextSpare) {
                      desktopHostId = nextSpare.id
                      remainingSlots.set(nextSpare.id, (remainingSlots.get(nextSpare.id) ?? 1) - 1)
                    } else if (!intent.desktopHostId) {
                      executionTarget = "cloud"
                      desktopHostId = undefined
                    }
                  }
                }

                const thread = yield* spawnAndStartThreadImpl(
                  accountId,
                  project.id,
                  {
                    title: intent.title,
                    prompt: intent.prompt,
                    branchName: intent.branchName,
                    executionTarget,
                    ...(desktopHostId ? { desktopHostId } : {}),
                    ...(intent.providerAccountId
                      ? { providerAccountId: intent.providerAccountId }
                      : {}),
                    ...(intent.runtimeId ? { runtimeId: intent.runtimeId } : {}),
                    ...(intent.runtimeKind ? { runtimeKind: intent.runtimeKind } : {}),
                    ...(intent.runtimeLabel ? { runtimeLabel: intent.runtimeLabel } : {}),
                    ...(intent.model ? { model: intent.model } : {}),
                    ...(intent.effort ? { effort: intent.effort } : {}),
                    ...(intent.harness ? { harness: intent.harness } : {})
                  },
                  ctx
                )
                spawnedThreads.push(thread)
              }

              const summaryLines = spawnedThreads.map((t) => {
                const matchedHostLabel = t.desktopHostId
                  ? routingHosts?.find((h) => h.id === t.desktopHostId)?.label
                  : undefined
                const targetSuffix =
                  t.executionTarget === "desktop" && (matchedHostLabel || decision.targetHostLabel)
                    ? ` on ${matchedHostLabel ?? decision.targetHostLabel}`
                    : t.executionTarget === "desktop"
                      ? " on desktop"
                      : ""
                const modelPart = t.model ? ` · ${formatShortModelName(t.model)}` : ""
                return `- **${t.title}** (\`${t.branchName}\`${modelPart}) — ${t.triageState === "idle" ? "Queued" : `Working${targetSuffix}`}`
              })
              const deferredNotice =
                coalesced.deferredNotes.length > 0
                  ? `\n\nDeferred until upstream threads finish: ${coalesced.deferredNotes.join("; ")}`
                  : ""
              const reply =
                (spawnedThreads.length === 1
                  ? `Started a thread to handle this:\n${summaryLines[0]}`
                  : `Spun up **${spawnedThreads.length} parallel threads**:\n${summaryLines.join("\n")}`) +
                deferredNotice
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                reply
              )
              return {
                action: "spawned_threads",
                coordinatorConversationId: coordId,
                summary: reply,
                spawnedThreadIds: spawnedThreads.map((t) => t.conversationId),
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            // 10. Direct Coordinator reply (uses coordinatorProviderAccountId + coordinatorModel + coordinatorEffort, default "low")
            const preamble = buildCoordinatorContextPreamble(bundle)
            const coordModel =
              requestedModel ?? project.coordinatorModel ?? project.defaultModel ?? undefined
            const coordEffort = requestedEffort ?? project.coordinatorEffort ?? "low"
            const dispatched = yield* hub
              .startTurn(
                coordId,
                {
                  task: text,
                  ...(reqAttachments.length > 0 ? { attachments: [...reqAttachments] } : {}),
                  extraPinnedContext: preamble,
                  projectId: project.id,
                  ...(project.defaultEnvironmentId
                    ? { environmentId: project.defaultEnvironmentId }
                    : {}),
                  ...(coordModel ? { model: coordModel } : {}),
                  effort: coordEffort,
                  providerAccountId: resolvedCoordProviderAccountId,
                  harness: resolvedCoordHarness,
                  ...(requestedGated !== undefined ? { gated: requestedGated } : {}),
                  ...(requestedMode !== undefined ? { mode: requestedMode } : {})
                },
                ctx
              )
              .pipe(Effect.result)

            if (dispatched._tag === "Failure") {
              const fallbackSummary =
                `**${project.name}** status: ${bundle.usage.workingThreads} working, ` +
                `${bundle.usage.waitingThreads} waiting on you, ${bundle.usage.reviewThreads} ready for review, ` +
                `${bundle.usage.openPrs} open PRs, ${bundle.usage.artifactCount} artifacts, ` +
                `${bundle.usage.activeRoutines} active routines.`
              yield* appendCoordinatorExchange(
                accountId,
                project.id,
                project.teamId,
                coordId,
                text,
                fallbackSummary
              )
              return {
                action: "replied_coordinator",
                coordinatorConversationId: coordId,
                summary: fallbackSummary,
                spawnedThreadIds: [],
                routedThreadId: null,
                routineId: null,
                mergedPrIds: []
              }
            }

            return {
              action: "replied_coordinator",
              coordinatorConversationId: coordId,
              summary: "",
              spawnedThreadIds: [],
              routedThreadId: null,
              routineId: null,
              mergedPrIds: []
            }
          })
      })
  }

  static readonly layer = Layer.effect(
    ProjectCoordinator,
    Effect.gen(function*() {
      const workspaceStore = yield* ProjectWorkspaceStore
      const teamProjectStore = yield* TeamProjectStore
      const eventStore = yield* SessionEventStore
      const hub = yield* SessionHub
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const providerAccountServiceOpt = yield* Effect.serviceOption(ProviderAccountService)
      const agentRuntimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const gitHubPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
      const goalVerifierOpt = yield* Effect.serviceOption(GoalVerifier)
      const autonomousOrchestratorOpt = yield* Effect.serviceOption(AutonomousOrchestrator)
      return ProjectCoordinator.make({
        workspaceStore,
        teamProjectStore,
        eventStore,
        hub,
        ...(desktopHostHubOpt._tag === "Some" ? { desktopHostHub: desktopHostHubOpt.value } : {}),
        ...(providerAccountServiceOpt._tag === "Some"
          ? { providerAccountService: providerAccountServiceOpt.value }
          : {}),
        ...(agentRuntimeStoreOpt._tag === "Some"
          ? { agentRuntimeStore: agentRuntimeStoreOpt.value }
          : {}),
        ...(gitHubPrServiceOpt._tag === "Some" ? { gitHubPrService: gitHubPrServiceOpt.value } : {}),
        ...(goalVerifierOpt._tag === "Some" ? { goalVerifier: goalVerifierOpt.value } : {}),
        ...(autonomousOrchestratorOpt._tag === "Some"
          ? { autonomousOrchestrator: autonomousOrchestratorOpt.value }
          : {})
      })
    })
  )
}
