/**
 * Google Gemini Decision 1 (`gemini-decision-1`) Coordinator Intelligence for OpenAgents Projects.
 *
 * Classifies an incoming Project Coordinator message TOGETHER WITH live project state
 * (active threads, open PRs, connected computers + spare capacity, recent coordinator turns)
 * in a SINGLE non-autoregressive prefill call (0 output tokens, ~$0.00005/msg, ~250-350ms):
 *
 *   1. `action` (`choice` across 8 mutually-exclusive Coordinator actions)
 *   2. `target_thread` (`choice`: `"none"` + up to 12 active non-resolved threads)
 *   3. `execution_target` (`choice`: `"cloud_sandbox"` | `"connected_device"`)
 *   4. `target_device` (`choice`: `"none"` + online granted connected computers)
 *   5. `needs_plan_first` (`noul`)
 *   6. `multi_task_fanout` (`noul`)
 *   7. `should_coalesce_existing` (`noul`)
 *
 * Zero external runtime dependencies so this module runs identically on:
 *   - Vercel serverless (`src/server/ProjectCoordinator.ts`)
 *   - Standalone Node 24 `--experimental-strip-types` evals (`scripts/eval-coordinator-routing.mjs`)
 *   - Vitest unit tests (`src/tests/CoordinatorDecision.test.ts`)
 *
 * Wire contract matches `openagents/coax/lib/systemone/google.coax` (`google.decisions.v1beta`):
 *   POST https://generativelanguage.googleapis.com/v1beta/decisions
 *   Header: x-goog-api-key: <OA_GEMINI_DECISIONS_KEY | GEMINI_API_KEY>
 */

import type { AgentRuntimeKind, AgentRuntimeRecord } from "./agent-runtimes.ts"
import {
  buildConnectedHostOptionBindings,
  DEFAULT_DECISION_TIMEOUT_MS,
  GEMINI_DECISIONS_MODEL,
  GEMINI_DECISIONS_URL,
  resolveGeminiDecisionsApiKey,
  resolveGeminiDecisionsUrl,
  type HostOptionBinding,
  type RoutingDesktopHostContext
} from "./sandbox-boot-decision.ts"
import type { ProviderHarness } from "./provider-adapter-core.ts"

export {
  buildConnectedHostOptionBindings,
  DEFAULT_DECISION_TIMEOUT_MS,
  GEMINI_DECISIONS_MODEL,
  GEMINI_DECISIONS_URL,
  resolveGeminiDecisionsApiKey,
  resolveGeminiDecisionsUrl,
  type HostOptionBinding,
  type RoutingDesktopHostContext
}

export type RoutingProviderKind = "anthropic" | "openai" | "google" | "openagents"

export type RoutingProviderAuthKind =
  | "oauth_subscription"
  | "api_key"
  | "setup_token"
  | "vertex_adc"
  | "local_cli_discovered"
  | "managed_credits"

export type RoutingProviderExecutionScope = "cloud_and_local" | "local_only" | "cloud_only"

export type RoutingProviderAccountStatus =
  | "connected"
  | "needs_reauth"
  | "rate_limited"
  | "error"
  | "disconnected"

export interface RoutingProviderModelContext {
  readonly id: string
  readonly label: string
}

export interface RoutingProviderAccountContext {
  readonly providerAccountId: string
  readonly provider: RoutingProviderKind
  readonly label: string
  readonly authKind: RoutingProviderAuthKind
  readonly executionScope: RoutingProviderExecutionScope
  readonly desktopHostId?: string | undefined
  readonly desktopHostLabel?: string | undefined
  readonly hostOnline?: boolean | undefined
  readonly status: RoutingProviderAccountStatus
  readonly availableModels: ReadonlyArray<RoutingProviderModelContext>
}

export interface ProviderAccountOptionBinding {
  readonly key: string
  readonly account: RoutingProviderAccountContext
}

export type CoordinatorAction =
  | "spawn_threads"
  | "route_followup"
  | "scope_first"
  | "update_memory"
  | "create_routine"
  | "merge_prs"
  | "update_preferences"
  | "direct_reply"

export interface CoordinatorDecisionThreadContext {
  readonly conversationId: string
  readonly title: string
  readonly branchName: string
  readonly triageState: string
  readonly triageSummary: string
  readonly blockedQuestion: string | null
  readonly openPrNumbers: ReadonlyArray<number>
}

export interface CoordinatorDecisionPrContext {
  readonly id: string
  readonly prNumber: number
  readonly repoSlug: string
  readonly title: string
  readonly status: string
  readonly ciFailed: number
}

export interface CoordinatorDecisionTurnContext {
  readonly role: string
  readonly text: string
}

export interface CoordinatorDecisionInput {
  readonly message: string
  readonly projectName: string
  readonly projectGoal?: string | undefined
  readonly projectInstructions?: string | undefined
  readonly projectRepos?: ReadonlyArray<string> | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly maxConcurrentThreads?: number | undefined
  readonly paused?: boolean | undefined
  readonly activeThreads: ReadonlyArray<CoordinatorDecisionThreadContext>
  readonly openPrs: ReadonlyArray<CoordinatorDecisionPrContext>
  readonly routinesCount?: number | undefined
  readonly connectedHosts?: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly connectedProviderAccounts?: ReadonlyArray<RoutingProviderAccountContext> | undefined
  readonly connectedRuntimes?: ReadonlyArray<AgentRuntimeRecord> | undefined
  readonly defaultExecutionTarget?: "auto" | "cloud" | "desktop" | undefined
  readonly recentCoordinatorTurns?: ReadonlyArray<CoordinatorDecisionTurnContext> | undefined
  readonly explicitExecutionTarget?: "cloud" | "desktop" | undefined
  readonly explicitDesktopHostId?: string | undefined
  readonly apiKey?: string | undefined
  readonly url?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface CoordinatorDecisionResult {
  readonly action: CoordinatorAction
  readonly targetThreadId: string | null
  readonly executionTarget: "cloud" | "desktop"
  readonly targetHostId: string | null
  readonly targetHostLabel: string | null
  readonly targetProviderAccountId?: string | null | undefined
  readonly multiProviderPlan?: boolean | undefined
  readonly needsPlanFirst: boolean
  readonly multiTaskFanout: boolean
  readonly shouldCoalesceExisting: boolean
  readonly confidence: number
  readonly source: "gemini-decision-1" | "fallback"
  readonly latencyMs: number
  readonly inputTokens: number
  readonly reason?: string | undefined
}

export interface ThreadOptionBinding {
  readonly key: string
  readonly thread: CoordinatorDecisionThreadContext
}

export interface ParseCoordinatorDecisionContext {
  readonly message?: string | undefined
  readonly activeThreads?: ReadonlyArray<CoordinatorDecisionThreadContext> | undefined
  readonly openPrs?: ReadonlyArray<CoordinatorDecisionPrContext> | undefined
  readonly projectRepos?: ReadonlyArray<string> | undefined
  readonly connectedHosts?: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly connectedProviderAccounts?: ReadonlyArray<RoutingProviderAccountContext> | undefined
  readonly defaultExecutionTarget?: "auto" | "cloud" | "desktop" | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly explicitExecutionTarget?: "cloud" | "desktop" | undefined
  readonly explicitDesktopHostId?: string | undefined
}

const VALID_ACTIONS = new Set<CoordinatorAction>([
  "spawn_threads",
  "route_followup",
  "scope_first",
  "update_memory",
  "create_routine",
  "merge_prs",
  "update_preferences",
  "direct_reply"
])

const MAX_ACTIVE_THREAD_OPTIONS = 12
const NOUL_THRESHOLD = 0.5

const truncateText = (value: string, maxChars: number): string => {
  const trimmed = value.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars)}…`
}

const trimOptionDescription = (value: string, maxBytes = 460): string => {
  const clean = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
  if (Buffer.byteLength(clean, "utf8") <= maxBytes) return clean
  let out = clean.slice(0, maxBytes)
  while (Buffer.byteLength(out, "utf8") > maxBytes - 3 && out.length > 0) {
    out = out.slice(0, -1)
  }
  return `${out}…`
}

const asUnitProbability = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null

const formatHostLabel = (host: RoutingDesktopHostContext): string =>
  host.label || host.hostname || host.id.slice(0, 12)

/**
 * Builds stable, API-safe `gemini-decision-1` option keys (`thread_0`, `thread_1`, ...)
 * for up to 12 most recent non-resolved active threads.
 */
export const buildActiveThreadOptionBindings = (
  activeThreads: ReadonlyArray<CoordinatorDecisionThreadContext> | undefined
): ReadonlyArray<ThreadOptionBinding> => {
  if (!activeThreads || activeThreads.length === 0) return []
  return activeThreads
    .filter((t) => t.triageState !== "resolved")
    .slice(0, MAX_ACTIVE_THREAD_OPTIONS)
    .map((thread, idx) => ({
      key: `thread_${idx}`,
      thread
    }))
}

const describeThreadForChoice = (thread: CoordinatorDecisionThreadContext): string => {
  const parts: Array<string> = [
    truncateText(thread.title || "Untitled thread", 80),
    `branch=${thread.branchName || "none"}`,
    `state=${thread.triageState}`
  ]
  if (thread.openPrNumbers.length > 0) {
    parts.push(`prs=${thread.openPrNumbers.slice(0, 4).map((n) => `#${n}`).join(",")}`)
  }
  if (thread.blockedQuestion && thread.blockedQuestion.trim().length > 0) {
    parts.push(`blocked_question="${truncateText(thread.blockedQuestion, 140)}"`)
  }
  if (thread.triageSummary && thread.triageSummary.trim().length > 0) {
    parts.push(`summary=${truncateText(thread.triageSummary, 100)}`)
  }
  return trimOptionDescription(parts.join(" | "))
}

const describeHostForChoice = (
  host: RoutingDesktopHostContext,
  projectRepos?: ReadonlyArray<string> | undefined
): string => {
  const name = formatHostLabel(host)
  const plat = [host.platform, host.arch].filter(Boolean).join("/") || "unknown"
  const wanted = new Set((projectRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))
  const matchedCount =
    wanted.size > 0
      ? host.localRepos.filter((r) => wanted.has(r.slug.toLowerCase())).length
      : 0
  const parts: Array<string> = [
    `${name} (${plat})`,
    `active=${host.activeRuns}/${host.maxRuns}`,
    `spare_slots=${host.spareCapacity}`
  ]
  if (wanted.size > 0) {
    parts.push(`has_project_repo=${matchedCount > 0 ? "yes" : "no"}`)
  }
  if (host.gpu) parts.push(`gpu=${host.gpu}`)
  if (host.cpus !== undefined) {
    const loadPart = host.load1m !== undefined ? ` load1m=${host.load1m.toFixed(1)}` : ""
    parts.push(`cpu=${host.cpus}c${loadPart}`)
  }
  if (host.memFreeGb !== undefined && host.memTotalGb !== undefined) {
    parts.push(`ram=${host.memFreeGb.toFixed(0)}/${host.memTotalGb.toFixed(0)}GB_free`)
  }
  if (host.tools && host.tools.length > 0) {
    parts.push(`tools=${host.tools.slice(0, 8).join(",")}`)
  }
  if (host.localRepos.length > 0) {
    parts.push(`repos=${host.localRepos.map((r) => r.slug).slice(0, 5).join(",")}`)
  } else if (host.workspaceRoots.length > 0) {
    parts.push(`roots=${host.workspaceRoots.slice(0, 3).join(",")}`)
  }
  return trimOptionDescription(parts.join(" | "))
}

const pickBestSpareHost = (
  hosts: ReadonlyArray<RoutingDesktopHostContext>,
  projectRepos: ReadonlyArray<string> | undefined
): RoutingDesktopHostContext | null => {
  const eligible = hosts.filter((h) => h.online && h.hasTerminalGrant && h.spareCapacity > 0)
  if (eligible.length === 0) return null
  const wanted = new Set((projectRepos ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))
  const score = (h: RoutingDesktopHostContext): number => {
    const repoMatches =
      wanted.size > 0
        ? h.localRepos.filter((r) => wanted.has(r.slug.toLowerCase())).length
        : h.localRepos.length > 0
          ? 1
          : 0
    const loadPenalty =
      h.cpus && h.cpus > 0 && h.load1m !== undefined ? Math.min(2, h.load1m / h.cpus) : 0
    return repoMatches * 10 + h.spareCapacity * 3 - h.activeRuns * 2 - loadPenalty
  }
  return [...eligible].sort((a, b) => score(b) - score(a))[0] ?? null
}

const buildConnectedProviderAccountBindings = (
  accounts: ReadonlyArray<RoutingProviderAccountContext> | undefined
): ReadonlyArray<ProviderAccountOptionBinding> => {
  if (!accounts || accounts.length === 0) return []
  return accounts
    .filter((a) => a.status === "connected")
    .slice(0, 10)
    .map((account, idx) => ({
      key: `acct_${idx}`,
      account
    }))
}

const describeProviderAccountForChoice = (account: RoutingProviderAccountContext): string => {
  const parts: Array<string> = [
    `${account.label} (${account.provider})`,
    `auth=${account.authKind}`,
    `scope=${account.executionScope}`
  ]
  if (account.desktopHostLabel) {
    parts.push(`host=${account.desktopHostLabel}${account.hostOnline === false ? " (offline)" : ""}`)
  }
  if (account.availableModels.length > 0) {
    parts.push(`models=${account.availableModels.slice(0, 4).map((m) => m.id).join(",")}`)
  }
  return trimOptionDescription(parts.join(" | "))
}

const buildCoordinatorQuestions = (
  threadBindings: ReadonlyArray<ThreadOptionBinding>,
  hostBindings: ReadonlyArray<HostOptionBinding>,
  projectRepos?: ReadonlyArray<string> | undefined,
  accountBindings?: ReadonlyArray<ProviderAccountOptionBinding> | undefined
): Record<string, unknown> => {
  const questions: Record<string, unknown> = {
    action: {
      type: "choice",
      instructions:
        "Classify the user's message to the Project Coordinator into the single best action given the project context, active_threads, open_prs, and recent_coordinator_turns. Rules: (1) If the user answers a waiting_on_user thread's blocked_question, references an active thread's PR/branch/title, or gives natural iterative feedback/steering ('less might be more here', 'try a simpler version', 'also handle dark mode') that clearly applies to an existing active thread, choose route_followup. (2) If the user asks to merge or ship open PR(s) now, choose merge_prs. (3) If the user changes thread/coordinator working preferences (concurrency limit, effort level, plan-before-start), choose update_preferences. (4) If the user asks to remember, note, save, or forget persistent project conventions/facts in MEMORY.md, choose update_memory. (5) If the user asks to create or schedule a recurring/periodic routine (daily, weekdays, hourly, weekly), choose create_routine. (6) If the user sends a broad, vague, open-ended, or ambiguous product/architecture/UX initiative that needs clarifying questions or a proposed breakdown BEFORE creating branches, choose scope_first. (7) If the user gives 1 or more concrete, actionable engineering/coding tasks ready to build right now, choose spawn_threads. (8) If the user asks a status question, summary, greeting, or general question, choose direct_reply.",
      criteria: {
        spawn_threads:
          "Concrete, actionable engineering task(s) (single feature/bugfix OR multi-item bullet/numbered task list) ready to execute immediately in 1+ isolated branch threads, NOT a follow-up to an existing active thread and NOT vague open-ended ideation",
        route_followup:
          "Follow-up, refinement, design critique, answer to a blocked_question on a waiting_on_user thread, or steering directed at ONE existing active_thread (by PR/branch/title OR implicitly by topic/context like 'less might be more here, try a simpler version')",
        scope_first:
          "Broad, ambiguous, open-ended, or underspecified product/design/architecture request (e.g. 'Let's rethink onboarding', 'Make the app feel faster and cleaner') where the coordinator should ask clarifying questions or propose a plan BEFORE spawning branches",
        update_memory:
          "Explicit instruction to remember, save, update, or forget persistent project conventions, rules, or facts in MEMORY.md (e.g. 'Remember we never use raw fetch in client code', 'Forget that we use Yarn')",
        create_routine:
          "Request to create or schedule a recurring/periodic automated task or cron routine (e.g. 'Every weekday morning audit failed CI runs', 'Daily at 9am check open PRs')",
        merge_prs:
          "Explicit command to merge or ship one or more open pull requests right now (e.g. 'Ship PR #42 now', 'Go ahead and merge all open PRs', 'Merge #12')",
        update_preferences:
          "Request to change project coordinator/thread settings such as max concurrent threads, thread/coordinator effort level, or plan-before-start behavior (e.g. 'Switch project threads to high effort and max 4 concurrent', 'Always plan before starting')",
        direct_reply:
          "Status inquiry, question about open PRs/threads/routines, summary request, greeting, or conversational question that should be answered directly without spawning threads, mutating settings/memory/routines, or merging PRs"
      }
    },
    execution_target: {
      type: "choice",
      instructions:
        "Choose where spawned/executed engineering work should run given connected_computers (with their spare_capacity, OS/GPU, tools, and matches_project_repos) and explicit_placement. IMPORTANT: When executing/spawning coding/build/test work AND at least one online connected computer has spare_capacity > 0 AND has a matching project repo locally (matches_project_repos=true) or matches required hardware/OS (macOS/Xcode/iOS or NVIDIA GPU/CUDA), PREFER connected_device! Choose cloud_sandbox when no online connected computer has spare_capacity > 0, when all connected computers are busy/offline, when NO connected computer has the project repo locally, when the user explicitly requests cloud/sandbox, or for non-execution coordinator actions (direct_reply, update_memory, merge_prs, update_preferences, scope_first).",
      criteria: {
        cloud_sandbox:
          "Run in an isolated cloud Linux sandbox container (choose when no connected computer has spare_capacity > 0, no connected computer has the project repo, user explicitly requests cloud, or action does not spawn compute)",
        connected_device:
          "Run on an online connected personal computer with spare_capacity > 0 that already has the project repo locally or matches required hardware/OS (macOS/Xcode/iOS or NVIDIA GPU/CUDA)"
      }
    },
    needs_plan_first: {
      type: "noul",
      instructions:
        "Should a plan or scoping breakdown be created before modifying files (true for scope_first, when project.plan_before_start is true on coding tasks, or when the user asks to plan first)?",
      criteria: {
        true_description:
          "Yes — scoping or planning should happen before modifying code",
        false_description:
          "No — straightforward concrete task, quick follow-up, status question, or project control operation"
      }
    },
    multi_task_fanout: {
      type: "noul",
      instructions:
        "Does the user message specify 2 or more distinct, independent engineering tasks that should be fanned out into multiple parallel threads (e.g. numbered list, bullets, or multiple independent work items)?",
      criteria: {
        true_description:
          "Yes — message contains 2+ distinct independent tasks to fan out across parallel threads",
        false_description:
          "No — single task, follow-up to one thread, broad scoping question, or control command"
      }
    },
    should_coalesce_existing: {
      type: "noul",
      instructions:
        "Does this message closely overlap with or refine an existing active_thread so it should be coalesced into that thread rather than spawning a duplicate branch?",
      criteria: {
        true_description:
          "Yes — overlaps, answers, or refines an existing active thread and should coalesce into it",
        false_description:
          "No — net-new work or non-thread coordinator action"
      }
    }
  }

  if (threadBindings.length > 0) {
    const threadCriteria: Record<string, string> = {
      none: "No existing active thread targeted (use unless action is route_followup for a specific matching thread)"
    }
    for (const binding of threadBindings) {
      threadCriteria[binding.key] = describeThreadForChoice(binding.thread)
    }
    questions["target_thread"] = {
      type: "choice",
      instructions:
        "Select WHICH active_thread the user's message targets when action is route_followup, or 'none' if no existing thread is targeted. Match by PR number, branch name, title/topic similarity, blocked_question being answered on a waiting_on_user thread, or recent_coordinator_turns context.",
      criteria: threadCriteria
    }
  }

  if (hostBindings.length > 0) {
    const deviceCriteria: Record<string, string> = {
      none: "No connected personal computer selected (use when execution_target is cloud_sandbox or all connected computers are saturated/unsuitable)"
    }
    for (const binding of hostBindings) {
      deviceCriteria[binding.key] = describeHostForChoice(binding.host, projectRepos)
    }
    questions["target_device"] = {
      type: "choice",
      instructions:
        "Select WHICH online connected computer should execute this work when execution_target is connected_device, or 'none' otherwise. Always prefer a computer with spare_slots > 0 (avoid computers with spare_slots=0), matching hardware/OS (macOS/Xcode for iOS/Mac; NVIDIA GPU/CUDA for GPU work), and has_project_repo=yes.",
      criteria: deviceCriteria
    }
  }

  if (accountBindings && accountBindings.length > 0) {
    const accountCriteria: Record<string, string> = {
      default:
        "Use the project's default provider account (or assign per-task providers when multiple providers are requested)"
    }
    for (const binding of accountBindings) {
      accountCriteria[binding.key] = describeProviderAccountForChoice(binding.account)
    }
    questions["target_provider_account"] = {
      type: "choice",
      instructions:
        "Select WHICH connected provider account the user explicitly requested for this message, or 'default' if none was named or multiple distinct providers are assigned across subtasks.",
      criteria: accountCriteria
    }
    questions["multi_provider_plan"] = {
      type: "noul",
      instructions:
        "Does the user assign different AI providers or models to distinct subtasks in this single request (e.g. 'have Codex refactor the backend, Gemini audit the UI, and Claude write the spec')?",
      criteria: {
        true_description: "Yes — multiple distinct providers/models assigned to separate subtasks",
        false_description: "No — single provider or default project model"
      }
    }
  }

  return questions
}

export const buildCoordinatorDecisionRequest = (
  input: Pick<
    CoordinatorDecisionInput,
    | "message"
    | "projectName"
    | "projectGoal"
    | "projectInstructions"
    | "projectRepos"
    | "planBeforeStart"
    | "maxConcurrentThreads"
    | "paused"
    | "activeThreads"
    | "openPrs"
    | "routinesCount"
    | "connectedHosts"
    | "connectedProviderAccounts"
    | "defaultExecutionTarget"
    | "recentCoordinatorTurns"
    | "explicitExecutionTarget"
    | "explicitDesktopHostId"
  >
): Record<string, unknown> => {
  const threadBindings = buildActiveThreadOptionBindings(input.activeThreads)
  const hostBindings = buildConnectedHostOptionBindings(input.connectedHosts)
  const accountBindings = buildConnectedProviderAccountBindings(input.connectedProviderAccounts)

  const projectRepos = (input.projectRepos ?? []).slice(0, 8)
  const payload: Record<string, unknown> = {
    message: truncateText(input.message, 4_000),
    project: {
      name: truncateText(input.projectName, 120),
      ...(input.projectGoal && input.projectGoal.trim().length > 0
        ? { goal: truncateText(input.projectGoal, 400) }
        : {}),
      ...(input.projectInstructions && input.projectInstructions.trim().length > 0
        ? { instructions: truncateText(input.projectInstructions, 400) }
        : {}),
      repos: projectRepos,
      plan_before_start: Boolean(input.planBeforeStart),
      max_concurrent_threads: input.maxConcurrentThreads ?? 5,
      ...(input.defaultExecutionTarget ? { default_execution_target: input.defaultExecutionTarget } : {}),
      ...(input.paused !== undefined ? { paused: input.paused } : {}),
      ...(input.routinesCount !== undefined ? { routines_count: input.routinesCount } : {})
    },
    active_threads: threadBindings.map((b) => ({
      option_key: b.key,
      conversation_id: b.thread.conversationId,
      title: truncateText(b.thread.title, 100),
      branch_name: b.thread.branchName,
      triage_state: b.thread.triageState,
      ...(b.thread.triageSummary.trim().length > 0
        ? { triage_summary: truncateText(b.thread.triageSummary, 160) }
        : {}),
      ...(b.thread.blockedQuestion && b.thread.blockedQuestion.trim().length > 0
        ? { blocked_question: truncateText(b.thread.blockedQuestion, 200) }
        : {}),
      open_pr_numbers: b.thread.openPrNumbers.slice(0, 6)
    })),
    open_prs: input.openPrs.slice(0, 12).map((pr) => ({
      pr_number: pr.prNumber,
      repo_slug: pr.repoSlug,
      title: truncateText(pr.title, 100),
      status: pr.status,
      ci_failed: pr.ciFailed
    }))
  }

  if (input.connectedHosts !== undefined) {
    const keyById = new Map(hostBindings.map((b) => [b.host.id, b.key]))
    const wantedRepos = new Set(projectRepos.map((s) => s.trim().toLowerCase()).filter(Boolean))
    payload["connected_computers"] = input.connectedHosts.slice(0, 16).map((h) => {
      const matched =
        wantedRepos.size > 0
          ? h.localRepos.filter((r) => wantedRepos.has(r.slug.toLowerCase()))
          : h.localRepos
      return {
        option_key: keyById.get(h.id) ?? "unavailable",
        label: formatHostLabel(h),
        platform: h.platform,
        arch: h.arch,
        online: h.online,
        has_terminal_grant: h.hasTerminalGrant,
        active_runs: h.activeRuns,
        max_runs: h.maxRuns,
        spare_capacity: h.spareCapacity,
        ...(wantedRepos.size > 0 ? { matches_project_repos: matched.length > 0 } : {}),
        ...(h.cpus !== undefined ? { cpus: h.cpus } : {}),
        ...(h.load1m !== undefined ? { load_1m: Number(h.load1m.toFixed(2)) } : {}),
        ...(h.memFreeGb !== undefined ? { mem_free_gb: Number(h.memFreeGb.toFixed(1)) } : {}),
        ...(h.memTotalGb !== undefined ? { mem_total_gb: Number(h.memTotalGb.toFixed(1)) } : {}),
        ...(h.gpu ? { gpu: h.gpu } : {}),
        ...(h.tools && h.tools.length > 0 ? { tools: h.tools.slice(0, 12) } : {}),
        workspace_roots: h.workspaceRoots.slice(0, 6),
        local_repos: h.localRepos.slice(0, 8).map((r) => ({ slug: r.slug, path: r.path }))
      }
    })
  }

  if (input.recentCoordinatorTurns && input.recentCoordinatorTurns.length > 0) {
    payload["recent_coordinator_turns"] = input.recentCoordinatorTurns.slice(-6).map((turn) => ({
      role: turn.role,
      text: truncateText(turn.text, 300)
    }))
  }

  if (input.connectedProviderAccounts && input.connectedProviderAccounts.length > 0) {
    const keyByAccountId = new Map(
      accountBindings.map((b) => [b.account.providerAccountId, b.key])
    )
    payload["connected_accounts"] = input.connectedProviderAccounts.slice(0, 12).map((a) => ({
      option_key: keyByAccountId.get(a.providerAccountId) ?? "unavailable",
      provider_account_id: a.providerAccountId,
      provider: a.provider,
      label: a.label,
      auth_kind: a.authKind,
      execution_scope: a.executionScope,
      status: a.status,
      ...(a.desktopHostId ? { desktop_host_id: a.desktopHostId } : {}),
      ...(a.desktopHostLabel ? { desktop_host_label: a.desktopHostLabel } : {}),
      ...(a.hostOnline !== undefined ? { host_online: a.hostOnline } : {}),
      models: a.availableModels.slice(0, 6).map((m) => m.id)
    }))
  }

  if (input.explicitExecutionTarget || input.explicitDesktopHostId) {
    payload["explicit_placement"] = {
      ...(input.explicitExecutionTarget ? { execution_target: input.explicitExecutionTarget } : {}),
      ...(input.explicitDesktopHostId ? { desktop_host_id: input.explicitDesktopHostId } : {})
    }
  }

  return {
    model: GEMINI_DECISIONS_MODEL,
    input: [{ type: "text", text: JSON.stringify(payload) }],
    questions: buildCoordinatorQuestions(
      threadBindings,
      hostBindings,
      projectRepos,
      accountBindings
    )
  }
}

// ---- Deterministic lexical helpers & heuristics (fallback + guardrails) ----

const TASK_VERB_RE =
  /^(?:fix|add|build|implement|create|update|refactor|write|investigate|audit|debug|remove|delete|migrate|port|upgrade|ship|polish|optimize|wire|connect|design|test|review|check|deploy|replace|rename|clean up|set up)\b/i

const QUESTION_RE =
  /^(?:what|where|why|how|who|which|status|summary|summarize|overview|explain|show me|tell me|list|can we|should we|do we|hi\b|hello\b|hey\b|thanks\b|thank you\b)/i

const PREFERENCES_RE =
  /\b(?:don'?t\s+run\s+more\s+than\s+\d|max(?:imum)?(?:\s+of)?\s+\d{1,2}\s+(?:concurrent(?:\s+threads?)?|threads?)|limit\s+to\s+\d{1,2}\s+(?:concurrent(?:\s+threads?)?|threads?)|cap\s+at\s+\d{1,2}\s+(?:concurrent(?:\s+threads?)?|threads?)|at\s+most\s+\d{1,2}\s+(?:concurrent(?:\s+threads?)?|threads?)|only\s+run\s+\d{1,2}\s+(?:concurrent(?:\s+threads?)?|threads?)|make\s+a\s+plan\s+before|plan\s+before\s+(?:writing|starting|coding)|always\s+plan\s+first|don'?t\s+plan\s+before|skip\s+planning|no\s+need\s+to\s+plan\s+first|(?:switch|set|change|use)\s+(?:project\s+|coordinator\s+|thread\s+|default\s+)?(?:threads?\s+to\s+|coordinator\s+to\s+|effort\s+to\s+)?(?:low|medium|high)\s+effort)\b/i

const MEMORY_RE =
  /^(?:remember\b|forget\b|update\s+memory\b|save\s+to\s+memory\b|add\s+to\s+memory\b|remove\s+from\s+memory\b|always\s+remember\b)/i

const ROUTINE_RE =
  /\b(?:every\s+(?:\d{1,2}\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours)|minute|morning|evening|night|day|weekday|weekdays|weekend|weekends|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hour|week|month)|hourly|daily(?:\s+at)?|weekly(?:\s+on)?|nightly(?:\s+at)?|monthly|set\s+up\s+a\s+routine|create\s+a\s+routine|schedule\s+a\s+routine)\b/i

const MERGE_PR_RE =
  /\b(?:merge\s+(?:them|all(?:\s+open)?\s+prs?|those\s+prs?|open\s+prs?|pr\s*#?\d+|#\d+)|go\s+ahead\s+and\s+merge|ship\s+(?:pr\s*#?\d+|#\d+|all(?:\s+open)?\s+prs?|those\s+prs?))\b/i

const SCOPE_FIRST_RE =
  /^(?:let'?s\s+(?:rethink|redesign|brainstorm|scope|explore|plan\s+out|think\s+through)\b|we\s+should\s+(?:rethink|redesign|overhaul)\b|help\s+me\s+(?:scope|plan|rethink|design)\b|make\s+the\s+(?:app|ui|product|experience)\s+(?:feel\s+)?(?:faster|cleaner|better|nicer|simpler)\b)/i

const looksLikeMultiTaskFanout = (
  rawText: string,
  connectedRuntimes?: ReadonlyArray<AgentRuntimeRecord>
): boolean => {
  const text = rawText.trim()
  if (text.length === 0) return false
  if (splitMultiRuntimeTaskClauses(text, connectedRuntimes).length >= 2) return true
  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const listItems = rawLines.filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))
  if (listItems.length >= 2) return true
  if (rawLines.length >= 2 && rawLines.every((l) => TASK_VERB_RE.test(l) || l.length > 18)) {
    const actionableLines = rawLines.filter((l) => !QUESTION_RE.test(l))
    if (actionableLines.length >= 2) return true
  }
  if (text.includes(";")) {
    const parts = text.split(";").map((s) => s.trim()).filter((s) => s.length > 6)
    if (parts.length >= 2 && parts.some((p) => TASK_VERB_RE.test(p))) return true
  }
  return false
}

const looksLikeActionableTask = (
  rawText: string,
  connectedRuntimes?: ReadonlyArray<AgentRuntimeRecord>
): boolean => {
  const text = rawText.trim()
  if (text.length === 0) return false
  if (looksLikeMultiTaskFanout(text, connectedRuntimes)) return true
  if (QUESTION_RE.test(text) || text.endsWith("?")) return false
  if (
    connectedRuntimes &&
    connectedRuntimes.length > 0 &&
    /^(?:have|ask|let|use|run|assign|send(?:\s+to)?)\s+/i.test(text) &&
    matchRuntimesInPrompt(text, connectedRuntimes).length > 0
  ) {
    return true
  }
  return (
    TASK_VERB_RE.test(text) ||
    /^(?:have|ask|let|use|run)\s+(?:codex|openai|gpt[\w.-]*|claude|anthropic|opus|sonnet|haiku|gemini|google|openagents)\b/i.test(
      text
    ) ||
    /\b(?:implement|fix|refactor|build|add|create|pr|bug|endpoint|component|migration|audit|spec)\b/i.test(
      text
    )
  )
}

const LEXICAL_STOP_WORDS_3 = new Set([
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "all",
  "any",
  "can",
  "had",
  "her",
  "was",
  "one",
  "our",
  "out",
  "has",
  "his",
  "how",
  "its",
  "let",
  "may",
  "new",
  "now",
  "old",
  "see",
  "two",
  "way",
  "who",
  "did",
  "get",
  "set",
  "add",
  "fix",
  "run",
  "use",
  "try",
  "off",
  "too"
])

/**
 * Deterministic lexical follow-up matcher across active (non-resolved) threads.
 * Matches explicit `#PR`, branch name, title keyword overlap, or a sole `waiting_on_user` thread.
 */
export const matchThreadLexically = (
  rawText: string,
  activeThreads: ReadonlyArray<CoordinatorDecisionThreadContext>
): CoordinatorDecisionThreadContext | null => {
  const active = activeThreads.filter((t) => t.triageState !== "resolved")
  if (active.length === 0) return null
  const text = rawText.trim()
  if (text.length === 0) return null
  const lower = text.toLowerCase()

  // 1. Explicit PR number mention: "on #42" or "PR #42"
  const prMatch = lower.match(/#(\d+)/)
  if (prMatch) {
    const prNum = Number(prMatch[1])
    const byPr = active.find((t) => t.openPrNumbers.includes(prNum))
    if (byPr) return byPr
  }

  // 2. Explicit branch mention
  const byBranch = active.find(
    (t) => t.branchName.length > 3 && lower.includes(t.branchName.toLowerCase())
  )
  if (byBranch) return byBranch

  // 3. Title / blocked question keyword overlap
  const explicitCue =
    /\b(?:on the|for the|in the|tell the|to the|that thread|this thread|actually|also make sure|go with|use option|yes,|no,)\b/i.test(
      text
    )
  const msgWords = new Set(
    lower
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  )
  let best: { readonly thread: CoordinatorDecisionThreadContext; readonly score: number } | null =
    null
  for (const t of active) {
    const titleWords = `${t.title} ${t.blockedQuestion ?? ""}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 || (w.length === 3 && !LEXICAL_STOP_WORDS_3.has(w)))
    const uniqueWords = Array.from(new Set(titleWords))
    const hits = uniqueWords.filter((w) =>
      w.length === 3 ? msgWords.has(w) : lower.includes(w)
    ).length
    const score = hits + (t.triageState === "waiting_on_user" && explicitCue ? 2 : 0)
    if (score >= 2 && (!best || score > best.score)) {
      best = { thread: t, score }
    }
  }
  if (best) return best.thread

  // 4. Single waiting_on_user thread + concise direct answer (never hijack questions, scope-first requests, or new tasks)
  const waiting = active.filter((t) => t.triageState === "waiting_on_user")
  if (
    waiting.length === 1 &&
    text.length <= 240 &&
    !TASK_VERB_RE.test(text) &&
    !looksLikeMultiTaskFanout(text) &&
    !QUESTION_RE.test(text) &&
    !text.endsWith("?") &&
    !SCOPE_FIRST_RE.test(text)
  ) {
    return waiting[0]!
  }

  return null
}

const resolvePlacementWithGuardrails = (opts: {
  readonly modelTarget: "cloud_sandbox" | "connected_device"
  readonly rawTargetHostKey: string
  readonly hostBindings: ReadonlyArray<HostOptionBinding>
  readonly ctx: ParseCoordinatorDecisionContext | undefined
}): {
  readonly executionTarget: "cloud" | "desktop"
  readonly targetHostId: string | null
  readonly targetHostLabel: string | null
  readonly reason?: string | undefined
} => {
  const knownHosts = opts.ctx?.connectedHosts
  const hasExplicitHostList = knownHosts !== undefined
  const explicitHostId = opts.ctx?.explicitDesktopHostId?.trim() || undefined
  const explicitTarget = opts.ctx?.explicitExecutionTarget
  const defaultTarget = opts.ctx?.defaultExecutionTarget

  // 1. Explicit user placement overrides ALWAYS take precedence
  if (explicitHostId) {
    const matched = knownHosts?.find((h) => h.id === explicitHostId)
    return {
      executionTarget: "desktop",
      targetHostId: explicitHostId,
      targetHostLabel: matched ? formatHostLabel(matched) : null
    }
  }
  if (explicitTarget === "cloud") {
    return {
      executionTarget: "cloud",
      targetHostId: null,
      targetHostLabel: null
    }
  }
  if (explicitTarget === "desktop") {
    const bindingByKey = new Map(opts.hostBindings.map((b) => [b.key, b.host]))
    const chosen =
      opts.rawTargetHostKey !== "none" ? bindingByKey.get(opts.rawTargetHostKey) ?? null : null
    if (chosen && chosen.online && chosen.hasTerminalGrant && chosen.spareCapacity > 0) {
      return {
        executionTarget: "desktop",
        targetHostId: chosen.id,
        targetHostLabel: formatHostLabel(chosen)
      }
    }
    if (hasExplicitHostList) {
      const spare = pickBestSpareHost(knownHosts, opts.ctx?.projectRepos)
      if (spare) {
        return {
          executionTarget: "desktop",
          targetHostId: spare.id,
          targetHostLabel: formatHostLabel(spare)
        }
      }
      const anyOnline = knownHosts.find((h) => h.online && h.hasTerminalGrant) ?? null
      return {
        executionTarget: "desktop",
        targetHostId: anyOnline ? anyOnline.id : null,
        targetHostLabel: anyOnline ? formatHostLabel(anyOnline) : null
      }
    }
    return {
      executionTarget: "desktop",
      targetHostId: null,
      targetHostLabel: null
    }
  }

  // 1b. Project default execution target ("cloud" or "desktop") when no explicit override was set
  if (defaultTarget === "cloud" && opts.modelTarget !== "connected_device") {
    return {
      executionTarget: "cloud",
      targetHostId: null,
      targetHostLabel: null
    }
  }

  const effectiveModelTarget: "cloud_sandbox" | "connected_device" =
    defaultTarget === "desktop" && opts.modelTarget === "cloud_sandbox"
      ? "connected_device"
      : opts.modelTarget

  // 2. Model-driven placement with capacity-spillover guardrail
  if (effectiveModelTarget === "connected_device") {
    if (!hasExplicitHostList) {
      return {
        executionTarget: "desktop",
        targetHostId: null,
        targetHostLabel: null
      }
    }
    const bindingByKey = new Map(opts.hostBindings.map((b) => [b.key, b.host]))
    const chosenBindingHost =
      opts.rawTargetHostKey !== "none" ? bindingByKey.get(opts.rawTargetHostKey) ?? null : null

    if (
      chosenBindingHost &&
      chosenBindingHost.online &&
      chosenBindingHost.hasTerminalGrant &&
      chosenBindingHost.spareCapacity > 0
    ) {
      return {
        executionTarget: "desktop",
        targetHostId: chosenBindingHost.id,
        targetHostLabel: formatHostLabel(chosenBindingHost)
      }
    }

    const fallbackHost = pickBestSpareHost(knownHosts, opts.ctx?.projectRepos)
    if (fallbackHost) {
      const reason =
        chosenBindingHost && chosenBindingHost.spareCapacity <= 0
          ? `spilled_from_busy_host:${formatHostLabel(chosenBindingHost)}`
          : undefined
      return {
        executionTarget: "desktop",
        targetHostId: fallbackHost.id,
        targetHostLabel: formatHostLabel(fallbackHost),
        ...(reason ? { reason } : {})
      }
    }

    // Deterministic safety guardrail: no online granted host has spareCapacity > 0 -> spill to cloud
    return {
      executionTarget: "cloud",
      targetHostId: null,
      targetHostLabel: null,
      reason: "no_connected_host_spare_capacity"
    }
  }

  return {
    executionTarget: "cloud",
    targetHostId: null,
    targetHostLabel: null
  }
}

export const parseCoordinatorDecisionResponse = (
  raw: unknown,
  latencyMs: number,
  ctx?: ParseCoordinatorDecisionContext
): CoordinatorDecisionResult | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const answers = rec["answers"]
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return null
  const ans = answers as Record<string, unknown>

  const usage = rec["usage"] as Record<string, unknown> | undefined
  const inputTokens =
    typeof usage?.["total_input_tokens"] === "number" &&
      Number.isFinite(usage["total_input_tokens"])
      ? usage["total_input_tokens"]
      : 0

  const actionObj = ans["action"] as Record<string, unknown> | undefined
  const rawAction = typeof actionObj?.["choice"] === "string" ? actionObj["choice"] : ""
  if (!VALID_ACTIONS.has(rawAction as CoordinatorAction)) {
    return null
  }
  let action: CoordinatorAction = rawAction as CoordinatorAction

  const targetThreadObj = ans["target_thread"] as Record<string, unknown> | undefined
  const execTargetObj = ans["execution_target"] as Record<string, unknown> | undefined
  const targetDeviceObj = ans["target_device"] as Record<string, unknown> | undefined
  const targetProviderAcctObj = ans["target_provider_account"] as
    | Record<string, unknown>
    | undefined
  const multiProviderObj = ans["multi_provider_plan"] as Record<string, unknown> | undefined
  const planObj = ans["needs_plan_first"] as Record<string, unknown> | undefined
  const fanoutObj = ans["multi_task_fanout"] as Record<string, unknown> | undefined
  const coalesceObj = ans["should_coalesce_existing"] as Record<string, unknown> | undefined

  const actionConf = asUnitProbability(actionObj?.["confidence"]) ?? 0.5
  const threadConf = asUnitProbability(targetThreadObj?.["confidence"]) ?? actionConf
  const deviceConf = asUnitProbability(targetDeviceObj?.["confidence"]) ?? actionConf

  const pPlan =
    asUnitProbability(planObj?.["noul"]) ??
    (action === "scope_first" || ctx?.planBeforeStart ? 0.85 : 0.1)
  const pFanout = asUnitProbability(fanoutObj?.["noul"]) ?? 0.1
  const pCoalesce =
    asUnitProbability(coalesceObj?.["noul"]) ?? (action === "route_followup" ? 0.85 : 0.1)

  const reasons: Array<string> = []

  // Guardrail 1: Resolve targetThreadId for route_followup (never return route_followup with null target)
  const threadBindings = buildActiveThreadOptionBindings(ctx?.activeThreads)
  const threadByKey = new Map(threadBindings.map((b) => [b.key, b.thread]))
  const rawThreadKey =
    typeof targetThreadObj?.["choice"] === "string" ? targetThreadObj["choice"] : "none"
  const chosenThread = rawThreadKey !== "none" ? threadByKey.get(rawThreadKey) ?? null : null

  let targetThreadId: string | null = null
  if (action === "route_followup") {
    if (chosenThread) {
      targetThreadId = chosenThread.conversationId
    } else {
      const lexical = matchThreadLexically(ctx?.message ?? "", ctx?.activeThreads ?? [])
      if (lexical) {
        targetThreadId = lexical.conversationId
        reasons.push("followup_lexical_fallback")
      } else if (looksLikeActionableTask(ctx?.message ?? "")) {
        action = "spawn_threads"
        reasons.push("followup_no_target_fallback_spawn")
      } else {
        action = "direct_reply"
        reasons.push("followup_no_target_fallback_reply")
      }
    }
  }

  // Guardrail 2: Placement & capacity spillover + explicit user overrides
  const rawExecChoice =
    typeof execTargetObj?.["choice"] === "string" ? execTargetObj["choice"] : "cloud_sandbox"
  const modelTarget: "cloud_sandbox" | "connected_device" =
    rawExecChoice === "connected_device" ? "connected_device" : "cloud_sandbox"
  const rawDeviceKey =
    typeof targetDeviceObj?.["choice"] === "string" ? targetDeviceObj["choice"] : "none"
  const hostBindings = buildConnectedHostOptionBindings(ctx?.connectedHosts)

  const placement = resolvePlacementWithGuardrails({
    modelTarget,
    rawTargetHostKey: rawDeviceKey,
    hostBindings,
    ctx
  })
  if (placement.reason) {
    reasons.push(placement.reason)
  }

  const accountBindings = buildConnectedProviderAccountBindings(ctx?.connectedProviderAccounts)
  const accountByKey = new Map(accountBindings.map((b) => [b.key, b.account]))
  const rawAccountKey =
    typeof targetProviderAcctObj?.["choice"] === "string"
      ? targetProviderAcctObj["choice"]
      : "default"
  const targetProviderAccountId =
    rawAccountKey !== "default"
      ? (accountByKey.get(rawAccountKey)?.providerAccountId ?? null)
      : null
  const pMultiProvider = asUnitProbability(multiProviderObj?.["noul"])
  const multiProviderPlan =
    pMultiProvider !== null
      ? pMultiProvider >= NOUL_THRESHOLD
      : splitMultiProviderTaskClauses(ctx?.message ?? "").length >= 2

  const needsPlanFirst = pPlan >= NOUL_THRESHOLD || action === "scope_first"
  const multiTaskFanout = pFanout >= NOUL_THRESHOLD || multiProviderPlan
  const shouldCoalesceExisting = pCoalesce >= NOUL_THRESHOLD

  const confidence =
    action === "route_followup"
      ? Math.min(actionConf, threadConf)
      : placement.executionTarget === "desktop" && targetDeviceObj !== undefined
        ? Math.min(actionConf, deviceConf)
        : actionConf

  const reason = reasons.length > 0 ? reasons.join(";") : undefined

  return {
    action,
    targetThreadId,
    executionTarget: placement.executionTarget,
    targetHostId: placement.targetHostId,
    targetHostLabel: placement.targetHostLabel,
    ...(targetProviderAccountId !== null ? { targetProviderAccountId } : {}),
    ...(multiProviderPlan ? { multiProviderPlan: true } : {}),
    needsPlanFirst,
    multiTaskFanout,
    shouldCoalesceExisting,
    confidence,
    source: "gemini-decision-1",
    latencyMs,
    inputTokens,
    ...(reason ? { reason } : {})
  }
}

/**
 * Deterministic offline/fallback coordinator classifier used when the Gemini Decisions
 * API key is absent, the request times out, or an upstream HTTP/JSON error occurs.
 */
export const makeFallbackCoordinatorDecision = (
  input: Pick<
    CoordinatorDecisionInput,
    | "message"
    | "activeThreads"
    | "openPrs"
    | "projectRepos"
    | "planBeforeStart"
    | "connectedHosts"
    | "connectedProviderAccounts"
    | "connectedRuntimes"
    | "defaultExecutionTarget"
    | "explicitExecutionTarget"
    | "explicitDesktopHostId"
  >,
  latencyMs: number,
  reason: string
): CoordinatorDecisionResult => {
  const text = input.message.trim()
  const hostBindings = buildConnectedHostOptionBindings(input.connectedHosts)
  const inferredModelTarget: "cloud_sandbox" | "connected_device" =
    input.defaultExecutionTarget === "desktop" ? "connected_device" : "cloud_sandbox"
  const placement = resolvePlacementWithGuardrails({
    modelTarget: inferredModelTarget,
    rawTargetHostKey: "none",
    hostBindings,
    ctx: {
      message: text,
      activeThreads: input.activeThreads,
      openPrs: input.openPrs,
      projectRepos: input.projectRepos,
      connectedHosts: input.connectedHosts,
      connectedProviderAccounts: input.connectedProviderAccounts,
      defaultExecutionTarget: input.defaultExecutionTarget,
      planBeforeStart: input.planBeforeStart,
      explicitExecutionTarget: input.explicitExecutionTarget,
      explicitDesktopHostId: input.explicitDesktopHostId
    }
  })

  const detectedMultiProvider =
    splitMultiRuntimeTaskClauses(text, input.connectedRuntimes).length >= 2

  const buildResult = (
    action: CoordinatorAction,
    opts?: {
      readonly targetThreadId?: string | null | undefined
      readonly needsPlanFirst?: boolean | undefined
      readonly multiTaskFanout?: boolean | undefined
      readonly shouldCoalesceExisting?: boolean | undefined
    }
  ): CoordinatorDecisionResult => ({
    action,
    targetThreadId: opts?.targetThreadId ?? null,
    executionTarget: placement.executionTarget,
    targetHostId: placement.targetHostId,
    targetHostLabel: placement.targetHostLabel,
    ...(detectedMultiProvider ? { multiProviderPlan: true } : {}),
    needsPlanFirst: opts?.needsPlanFirst ?? Boolean(input.planBeforeStart && action === "spawn_threads"),
    multiTaskFanout: opts?.multiTaskFanout ?? false,
    shouldCoalesceExisting: opts?.shouldCoalesceExisting ?? action === "route_followup",
    confidence: 0,
    source: "fallback",
    latencyMs,
    inputTokens: 0,
    reason
  })

  if (text.length === 0) {
    return buildResult("direct_reply")
  }

  // 1. Working preferences update
  if (PREFERENCES_RE.test(text)) {
    return buildResult("update_preferences")
  }

  // 2. Memory update
  if (MEMORY_RE.test(text)) {
    return buildResult("update_memory")
  }

  // 3. Routine creation
  if (ROUTINE_RE.test(text)) {
    return buildResult("create_routine")
  }

  // 4. PR merge
  if (MERGE_PR_RE.test(text)) {
    const prMatch = text.match(/#(\d+)/) ?? text.match(/\bpr\s+(\d+)\b/i)
    const open = input.openPrs.filter((p) => p.status !== "merged" && p.status !== "closed")
    const hasMatch = prMatch
      ? open.some((p) => p.prNumber === Number(prMatch[1]))
      : open.length > 0
    if (hasMatch) {
      return buildResult("merge_prs")
    }
  }

  // 5. Follow-up routing to an active thread
  const matchedThread = matchThreadLexically(text, input.activeThreads)
  if (matchedThread !== null) {
    return buildResult("route_followup", {
      targetThreadId: matchedThread.conversationId,
      shouldCoalesceExisting: true
    })
  }

  // 6. Broad open-ended scoping request
  if (SCOPE_FIRST_RE.test(text)) {
    return buildResult("scope_first", { needsPlanFirst: true })
  }

  // 6b. Conversational agent runtime setup / diagnostics / disconnect / list
  // Handled directly by the Coordinator via `openagents.runtimes.*` MCP tools
  // instead of spawning a coding branch thread.
  if (detectRuntimeSetupIntent(text) !== null) {
    return buildResult("direct_reply")
  }

  // 7. Actionable single or multi-task spawn
  if (looksLikeActionableTask(text, input.connectedRuntimes)) {
    return buildResult("spawn_threads", {
      multiTaskFanout: looksLikeMultiTaskFanout(text, input.connectedRuntimes),
      needsPlanFirst: Boolean(input.planBeforeStart)
    })
  }

  // 8. Default direct reply
  return buildResult("direct_reply")
}

export const decideCoordinatorAction = async (
  input: CoordinatorDecisionInput
): Promise<CoordinatorDecisionResult> => {
  const startedAt = Date.now()
  const message = input.message.trim()
  if (message.length === 0) {
    return makeFallbackCoordinatorDecision(input, 0, "empty_message")
  }

  const apiKey = (input.apiKey ?? resolveGeminiDecisionsApiKey()).trim()
  if (apiKey.length === 0) {
    return makeFallbackCoordinatorDecision(input, Date.now() - startedAt, "no_api_key")
  }

  const endpoint = (input.url ?? resolveGeminiDecisionsUrl()).trim()
  const timeoutMs =
    typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? input.timeoutMs
      : DEFAULT_DECISION_TIMEOUT_MS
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
      body: JSON.stringify(buildCoordinatorDecisionRequest(input)),
      signal: controller.signal
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      return makeFallbackCoordinatorDecision(input, latencyMs, `http_${res.status}`)
    }
    const json = (await res.json()) as unknown
    const parsed = parseCoordinatorDecisionResponse(json, latencyMs, {
      message,
      activeThreads: input.activeThreads,
      openPrs: input.openPrs,
      projectRepos: input.projectRepos,
      connectedHosts: input.connectedHosts,
      connectedProviderAccounts: input.connectedProviderAccounts,
      defaultExecutionTarget: input.defaultExecutionTarget,
      planBeforeStart: input.planBeforeStart,
      explicitExecutionTarget: input.explicitExecutionTarget,
      explicitDesktopHostId: input.explicitDesktopHostId
    })
    if (!parsed) {
      return makeFallbackCoordinatorDecision(input, latencyMs, "malformed_response")
    }
    return parsed
  } catch (err) {
    const latencyMs = Date.now() - startedAt
    const msg = err instanceof Error ? err.message : String(err)
    return makeFallbackCoordinatorDecision(input, latencyMs, msg.slice(0, 120))
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// Multi-Provider Natural-Language Clause Splitting & Per-Task Resolution (#29)
// ---------------------------------------------------------------------------

const PROVIDER_DIRECTIVE_START_RE =
  /^(?:(?:please\s+|can you\s+|could you\s+)?(?:have|ask|let|get|use|run|assign|send(?:\s+to)?)\s+)?(?:codex|openai|gpt[- ]?6(?:\.\d+)?(?:[- ](?:sol|astra|luna))?|claude(?:\s+(?:code|cli|opus|sonnet|haiku|fable))?|anthropic|opus|sonnet|haiku|gemini(?:\s+(?:cli|4|3\.8|neon|carbon|argon|flash))?|google|openagents(?:\s+managed)?)\b/i

const PROVIDER_MENTION_PATTERNS: ReadonlyArray<{
  readonly provider: RoutingProviderKind
  readonly pattern: RegExp
}> = [
  {
    provider: "openai",
    pattern: /\b(?:codex|openai|gpt[- ]?6(?:\.\d+)?(?:[- ](?:sol|astra|luna))?)\b/i
  },
  {
    provider: "anthropic",
    pattern: /\b(?:claude(?:\s+(?:code|cli|opus|sonnet|haiku|fable))?|anthropic|opus[- ]?5(?:\.\d+)?|sonnet[- ]?5(?:\.\d+)?|haiku[- ]?5(?:\.\d+)?|fable[- ]?5(?:\.\d+)?)\b/i
  },
  {
    provider: "google",
    pattern: /\b(?:gemini(?:\s+(?:cli|acp|4|3\.8|neon|carbon|argon|flash))?|google(?:\s+ai)?)\b/i
  },
  {
    provider: "openagents",
    pattern: /\b(?:openagents\s+managed|managed\s+credits?|oa-worker)\b/i
  }
]

const MANAGED_ACCOUNT_ID = "managed_openagents_default"

const DEFAULT_MANAGED_MODEL_BY_PROVIDER: Readonly<Record<RoutingProviderKind, string>> = {
  openagents: "google/gemini-4-neon",
  google: "google/gemini-4-neon",
  openai: "openai/gpt-6.1-sol",
  anthropic: "anthropic/claude-opus-5-5"
}

const DEFAULT_BYO_MODEL_BY_PROVIDER: Readonly<Record<RoutingProviderKind, string>> = {
  openagents: "google/gemini-4-neon",
  google: "gemini-4-neon",
  openai: "gpt-6.1-sol",
  anthropic: "claude-opus-5-5"
}

const DEFAULT_HARNESS_BY_PROVIDER: Readonly<Record<RoutingProviderKind, ProviderHarness>> = {
  openagents: "oa-worker",
  anthropic: "claude-code",
  openai: "codex-app-server",
  google: "gemini-acp"
}

const detectRequestedProviderFromText = (text: string): RoutingProviderKind | null => {
  for (const rule of PROVIDER_MENTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      return rule.provider
    }
  }
  return null
}

const detectRequestedModelHint = (text: string): string | null => {
  const lower = text.toLowerCase()
  if (/\bgpt[- ]?6\.1[- ]?sol\b|\bsol\b/.test(lower)) return "gpt-6.1-sol"
  if (/\bgpt[- ]?6[- ]?astra\b|\bastra\b/.test(lower)) return "gpt-6-astra"
  if (/\bgpt[- ]?6[- ]?luna\b|\bluna\b/.test(lower)) return "gpt-6-luna"
  if (/\bclaude[- ]?opus|\bopus\b/.test(lower)) return "claude-opus-5-5"
  if (/\bclaude[- ]?sonnet|\bsonnet\b/.test(lower)) return "claude-sonnet-5-5"
  if (/\bclaude[- ]?haiku|\bhaiku\b/.test(lower)) return "claude-haiku-5-5"
  if (/\bclaude[- ]?fable|\bfable\b/.test(lower)) return "claude-fable-5-2"
  if (/\bgemini[- ]?4[- ]?carbon\b|\bcarbon\b/.test(lower)) return "gemini-4-carbon"
  if (/\bgemini[- ]?4[- ]?argon\b|\bargon\b/.test(lower)) return "gemini-4-argon"
  if (/\bgemini[- ]?3\.8[- ]?flash\b|\bflash\b/.test(lower)) return "gemini-3.8-flash"
  if (/\bgemini[- ]?4[- ]?neon\b|\bneon\b/.test(lower)) return "gemini-4-neon"
  return null
}

const detectRequestedHarnessHint = (text: string): ProviderHarness | null => {
  const lower = text.toLowerCase()
  if (/\bantigravity(?:[- ]acp)?\b/.test(lower)) return "antigravity-acp"
  if (/\bclaude[- ]?code\b/.test(lower)) return "claude-code"
  if (/\bcodex[- ]?app[- ]?server\b/.test(lower)) return "codex-app-server"
  if (/\bgemini[- ]?acp\b/.test(lower)) return "gemini-acp"
  if (/\boa[- ]?worker\b/.test(lower)) return "oa-worker"
  return null
}

const detectRequestedEffortHint = (text: string): "low" | "medium" | "high" | "max" | null => {
  const m = text.match(/\b(low|medium|high|max)\s+effort\b/i)
  if (!m) return null
  const val = m[1]!.toLowerCase()
  if (val === "low" || val === "medium" || val === "high" || val === "max") return val
  return null
}

const EXPLICIT_LOCAL_CLAUSE_RE =
  /\b(?:locally|local\s+(?:machine|preview|desktop|mac|laptop|workstation|cli)|on\s+(?:my\s+)?(?:mac(?:book|\s+studio)?|laptop|desktop|computer|workstation|machine)|xcode|ios\s+simulator|simulator|rtx(?:\s*\d+)?|cuda|nvidia)\b/i

const EXPLICIT_CLOUD_CLAUSE_RE =
  /\b(?:in\s+the\s+cloud|on\s+(?:the\s+)?cloud|cloud\s+sandbox|in\s+a\s+cloud\s+sandbox|cloud\s+only)\b/i

const matchExplicitHostInText = (
  text: string,
  hosts: ReadonlyArray<RoutingDesktopHostContext> | undefined
): RoutingDesktopHostContext | null => {
  if (!hosts || hosts.length === 0) return null
  const lower = text.toLowerCase()

  // 1. Direct match on host label or hostname
  for (const h of hosts) {
    const label = (h.label || "").trim().toLowerCase()
    const hostname = (h.hostname || "").trim().toLowerCase()
    if (label.length >= 3 && lower.includes(label)) return h
    if (hostname.length >= 3 && lower.includes(hostname)) return h
  }

  // 2. Hardware / OS cue matching
  if (/\b(?:my\s+mac|macbook|mac\s+studio|macos|xcode|ios\s+simulator|darwin)\b/i.test(lower)) {
    const mac =
      hosts.find(
        (h) =>
          h.online &&
          h.hasTerminalGrant &&
          (h.platform.toLowerCase() === "darwin" ||
            (h.label || "").toLowerCase().includes("mac") ||
            (h.hostname || "").toLowerCase().includes("mac"))
      ) ??
      hosts.find(
        (h) =>
          h.platform.toLowerCase() === "darwin" ||
          (h.label || "").toLowerCase().includes("mac") ||
          (h.hostname || "").toLowerCase().includes("mac")
      )
    if (mac) return mac
  }

  if (/\b(?:rtx(?:\s*\d+)?|cuda|nvidia|gpu|linux\s+box|workstation)\b/i.test(lower)) {
    const gpuHost =
      hosts.find(
        (h) =>
          h.online &&
          h.hasTerminalGrant &&
          (Boolean(h.gpu) ||
            (h.label || "").toLowerCase().includes("rtx") ||
            (h.label || "").toLowerCase().includes("gpu") ||
            h.platform.toLowerCase() === "linux")
      ) ??
      hosts.find(
        (h) =>
          Boolean(h.gpu) ||
          (h.label || "").toLowerCase().includes("rtx") ||
          (h.label || "").toLowerCase().includes("gpu")
      )
    if (gpuHost) return gpuHost
  }

  return null
}

/**
 * Splits a natural-language multi-provider delegation instruction such as:
 *   "have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec"
 * into clean per-provider clauses. Returns `[]` unless 2+ distinct provider-directed
 * clauses are detected so normal single-task sentences are never spuriously split.
 */
export const splitMultiProviderTaskClauses = (rawText: string): ReadonlyArray<string> => {
  const text = rawText.trim()
  if (text.length === 0) return []

  // First try explicit comma / ", and " / " and " boundaries before provider directives
  const segments = text
    .split(/(?:,\s*(?:and\s+)?|\s+and\s+(?=(?:have|ask|let|use|run|codex|openai|gpt[- ]?6|claude|anthropic|gemini|google|openagents)\b))/i)
    .map((s) => s.trim().replace(/^[.;:]+|[.;:]+$/g, "").trim())
    .filter((s) => s.length >= 6)

  if (segments.length < 2) return []

  const providerTagged = segments.filter(
    (seg) => PROVIDER_DIRECTIVE_START_RE.test(seg) || detectRequestedProviderFromText(seg) !== null
  )
  const distinctProviders = new Set(
    providerTagged
      .map((seg) => detectRequestedProviderFromText(seg))
      .filter((p): p is RoutingProviderKind => p !== null)
  )

  if (providerTagged.length >= 2 && (distinctProviders.size >= 2 || providerTagged.length === segments.length)) {
    return segments
  }
  return []
}

export interface ResolveTaskProviderInput {
  readonly title: string
  readonly prompt: string
  readonly connectedProviderAccounts?: ReadonlyArray<RoutingProviderAccountContext> | undefined
  readonly connectedHosts?: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly projectRepos?: ReadonlyArray<string> | undefined
  readonly defaultProviderAccountId?: string | null | undefined
  readonly defaultModel?: string | null | undefined
  readonly defaultEffort?: "low" | "medium" | "high" | "max" | undefined
  readonly defaultHarness?: "auto" | ProviderHarness | undefined
  readonly defaultExecutionTarget?: "auto" | "cloud" | "desktop" | undefined
  readonly fallbackExecutionTarget?: "cloud" | "desktop" | undefined
  readonly fallbackDesktopHostId?: string | null | undefined
  readonly explicitExecutionTarget?: "cloud" | "desktop" | undefined
  readonly explicitDesktopHostId?: string | undefined
}

export interface ResolvedTaskProviderPlacement {
  readonly providerAccountId: string
  readonly providerAccountLabel: string
  readonly provider: RoutingProviderKind
  readonly model: string
  readonly effort: "low" | "medium" | "high" | "max"
  readonly harness: ProviderHarness
  readonly executionTarget: "cloud" | "desktop"
  readonly desktopHostId: string | null
  readonly desktopHostLabel: string | null
  readonly executionScope: RoutingProviderExecutionScope
  readonly localOnlyBlocked: boolean
  readonly executionWarning: string | null
}

const pickModelForAccount = (
  account: RoutingProviderAccountContext | null,
  provider: RoutingProviderKind,
  modelHint: string | null,
  fallbackModel: string | null | undefined
): string => {
  if (account && Array.isArray(account.availableModels) && account.availableModels.length > 0) {
    if (modelHint) {
      const exact = account.availableModels.find(
        (m) =>
          m.id.toLowerCase() === modelHint.toLowerCase() ||
          m.id.toLowerCase().endsWith(`/${modelHint.toLowerCase()}`) ||
          m.label.toLowerCase().includes(modelHint.toLowerCase())
      )
      if (exact) return exact.id
    }
    if (fallbackModel) {
      const matchFallback = account.availableModels.find(
        (m) =>
          m.id.toLowerCase() === fallbackModel.toLowerCase() ||
          m.id.toLowerCase().endsWith(`/${fallbackModel.toLowerCase()}`)
      )
      if (matchFallback) return matchFallback.id
    }
    if (account.provider === "openagents" && provider !== "openagents") {
      const byProviderPrefix = account.availableModels.find((m) =>
        m.id.toLowerCase().startsWith(`${provider}/`)
      )
      if (byProviderPrefix) return byProviderPrefix.id
    }
    return account.availableModels[0]!.id
  }

  if (modelHint) {
    if (account?.provider === "openagents" || !account) {
      if (provider !== "openagents" && !modelHint.includes("/")) {
        return `${provider}/${modelHint}`
      }
    }
    return modelHint
  }

  if (fallbackModel && fallbackModel.trim().length > 0) {
    return fallbackModel.trim()
  }

  return account && account.provider !== "openagents"
    ? DEFAULT_BYO_MODEL_BY_PROVIDER[provider]
    : DEFAULT_MANAGED_MODEL_BY_PROVIDER[provider]
}

const pickOnlineHostForAccountOrTask = (opts: {
  readonly preferredHostId?: string | null | undefined
  readonly matchedHost?: RoutingDesktopHostContext | null | undefined
  readonly fallbackHostId?: string | null | undefined
  readonly hosts: ReadonlyArray<RoutingDesktopHostContext> | undefined
  readonly projectRepos: ReadonlyArray<string> | undefined
}): RoutingDesktopHostContext | null => {
  const hosts = opts.hosts ?? []
  if (hosts.length === 0) return null

  const tryById = (id: string | null | undefined): RoutingDesktopHostContext | null => {
    if (!id) return null
    const found = hosts.find((h) => h.id === id && h.online && h.hasTerminalGrant)
    return found ?? null
  }

  if (opts.preferredHostId) {
    const bound = tryById(opts.preferredHostId)
    if (bound) return bound
  }
  if (opts.matchedHost && opts.matchedHost.online && opts.matchedHost.hasTerminalGrant) {
    return opts.matchedHost
  }
  if (opts.fallbackHostId) {
    const fb = tryById(opts.fallbackHostId)
    if (fb) return fb
  }
  const bestSpare = pickBestSpareHost(hosts, opts.projectRepos)
  if (bestSpare) return bestSpare
  return hosts.find((h) => h.online && h.hasTerminalGrant) ?? null
}

/**
 * Resolves exact per-task `(providerAccountId, model, effort, harness, executionTarget, desktopHostId)`
 * against the user's connected provider accounts, connected desktop hosts, and Project defaults,
 * strictly enforcing `executionScope` (`local_only` auto-routes to an online connected workstation
 * or produces an explicit `localOnlyBlocked` warning if no workstation is online).
 */
export const resolveTaskProviderAndPlacement = (
  input: ResolveTaskProviderInput
): ResolvedTaskProviderPlacement => {
  const combined = `${input.title} ${input.prompt}`.trim()
  const accounts = input.connectedProviderAccounts ?? []
  const connected = accounts.filter((a) => a.status === "connected")
  const hosts = input.connectedHosts
  const hostOnlineById = new Map((hosts ?? []).map((h) => [h.id, h.online && h.hasTerminalGrant]))

  const requestedProvider = detectRequestedProviderFromText(combined)
  const modelHint = detectRequestedModelHint(combined)
  const harnessHint = detectRequestedHarnessHint(combined)
  const effortHint = detectRequestedEffortHint(combined)

  const explicitCloudCue = EXPLICIT_CLOUD_CLAUSE_RE.test(combined)
  const explicitLocalCue = EXPLICIT_LOCAL_CLAUSE_RE.test(combined)
  const matchedHost = matchExplicitHostInText(combined, hosts)
  const taskRequestedTarget: "cloud" | "desktop" | null =
    explicitCloudCue && !explicitLocalCue
      ? "cloud"
      : explicitLocalCue || matchedHost !== null
        ? "desktop"
        : null

  const desiredTargetBeforeScope: "cloud" | "desktop" =
    taskRequestedTarget ??
    input.explicitExecutionTarget ??
    (input.defaultExecutionTarget === "cloud"
      ? "cloud"
      : input.defaultExecutionTarget === "desktop"
        ? "desktop"
        : input.fallbackExecutionTarget ?? "cloud")

  const managedAccount =
    connected.find((a) => a.providerAccountId === MANAGED_ACCOUNT_ID || a.provider === "openagents") ??
    null

  let chosenAccount: RoutingProviderAccountContext | null = null
  let effectiveProvider: RoutingProviderKind = requestedProvider ?? "openagents"

  if (requestedProvider !== null && requestedProvider !== "openagents") {
    const providerMatches = connected.filter((a) => a.provider === requestedProvider)
    if (providerMatches.length > 0) {
      const cloudCapable = providerMatches.filter((a) => a.executionScope !== "local_only")
      const localOnly = providerMatches.filter((a) => a.executionScope === "local_only")
      const onlineLocal = localOnly.filter(
        (a) =>
          (a.desktopHostId ? hostOnlineById.get(a.desktopHostId) !== false : true) &&
          a.hostOnline !== false
      )

      if (desiredTargetBeforeScope === "cloud") {
        // Explicit cloud request: prefer cloud-capable BYO account; if only local_only exists,
        // still prefer local_only ONLY when user did not explicitly demand cloud, otherwise fall back
        // to cloud-capable Managed if available, else keep local_only so scope guardrail can warn clearly.
        if (cloudCapable.length > 0) {
          chosenAccount = cloudCapable[0]!
        } else if (explicitCloudCue && managedAccount !== null) {
          chosenAccount = managedAccount
        } else {
          chosenAccount = onlineLocal[0] ?? localOnly[0] ?? null
        }
      } else {
        // Desktop / local preference: match account pinned to matchedHost, else online local_only, else cloud_and_local
        const hostBound =
          matchedHost !== null
            ? providerMatches.find((a) => a.desktopHostId === matchedHost.id)
            : undefined
        chosenAccount = hostBound ?? onlineLocal[0] ?? cloudCapable[0] ?? localOnly[0] ?? null
      }
    } else {
      // No connected BYO account for requested provider -> gracefully fall back to OpenAgents Managed
      chosenAccount = managedAccount
    }
  } else if (requestedProvider === "openagents") {
    chosenAccount = managedAccount
    effectiveProvider = "openagents"
  } else {
    // No provider mentioned in clause -> honor Project default thread account, else Managed
    const defaultAcctId = input.defaultProviderAccountId?.trim() || null
    if (defaultAcctId) {
      chosenAccount = connected.find((a) => a.providerAccountId === defaultAcctId) ?? null
    }
    if (!chosenAccount) {
      chosenAccount = managedAccount
    }
    effectiveProvider = chosenAccount?.provider ?? "openagents"
  }

  const providerAccountId = chosenAccount?.providerAccountId ?? MANAGED_ACCOUNT_ID
  const providerAccountLabel = chosenAccount?.label ?? "OpenAgents Managed"
  const executionScope: RoutingProviderExecutionScope =
    chosenAccount?.executionScope ?? "cloud_and_local"
  const resolvedProvider: RoutingProviderKind = chosenAccount?.provider ?? effectiveProvider

  const model = pickModelForAccount(
    chosenAccount,
    requestedProvider ?? resolvedProvider,
    modelHint,
    requestedProvider === null ? input.defaultModel : null
  )

  const effort: "low" | "medium" | "high" | "max" =
    effortHint ?? input.defaultEffort ?? "medium"

  const harness: ProviderHarness =
    harnessHint ??
    (requestedProvider === null && input.defaultHarness && input.defaultHarness !== "auto"
      ? input.defaultHarness
      : DEFAULT_HARNESS_BY_PROVIDER[resolvedProvider])

  // Enforce executionScope & placement truthfully
  let executionTarget: "cloud" | "desktop" = desiredTargetBeforeScope
  let desktopHostId: string | null = null
  let desktopHostLabel: string | null = null
  let localOnlyBlocked = false
  let executionWarning: string | null = null

  if (executionScope === "local_only") {
    executionTarget = "desktop"
    const host = pickOnlineHostForAccountOrTask({
      preferredHostId: chosenAccount?.desktopHostId ?? input.explicitDesktopHostId,
      matchedHost,
      fallbackHostId: input.fallbackDesktopHostId,
      hosts,
      projectRepos: input.projectRepos
    })
    if (host) {
      desktopHostId = host.id
      desktopHostLabel = formatHostLabel(host)
      if (explicitCloudCue) {
        executionWarning = `"${providerAccountLabel}" is local-only, so this thread is routed to ${desktopHostLabel}.`
      }
    } else {
      desktopHostId = chosenAccount?.desktopHostId ?? null
      desktopHostLabel = chosenAccount?.desktopHostLabel ?? null
      localOnlyBlocked = true
      executionWarning = `"${providerAccountLabel}" is local-only and no connected workstation is currently online. Bring your desktop online or switch this thread to a cloud-capable account.`
    }
  } else if (executionScope === "cloud_only") {
    executionTarget = "cloud"
    desktopHostId = null
    desktopHostLabel = null
    if (explicitLocalCue) {
      executionWarning = `"${providerAccountLabel}" is cloud-only, so this thread will run in a Cloud sandbox.`
    }
  } else if (executionTarget === "desktop") {
    const host = pickOnlineHostForAccountOrTask({
      preferredHostId: input.explicitDesktopHostId,
      matchedHost,
      fallbackHostId: input.fallbackDesktopHostId,
      hosts,
      projectRepos: input.projectRepos
    })
    if (host) {
      desktopHostId = host.id
      desktopHostLabel = formatHostLabel(host)
    } else if (hosts !== undefined && hosts.length >= 0 && !explicitLocalCue && !matchedHost) {
      // Auto-routed desktop with no online host -> spill cleanly to Cloud
      executionTarget = "cloud"
      desktopHostId = null
      desktopHostLabel = null
    } else if (hosts !== undefined) {
      desktopHostId = matchedHost?.id ?? input.explicitDesktopHostId ?? null
      desktopHostLabel = matchedHost ? formatHostLabel(matchedHost) : null
      executionWarning = desktopHostLabel
        ? `${desktopHostLabel} is currently offline. Bring it online or switch this thread to Cloud.`
        : "No connected workstation is currently online. Bring one online or switch this thread to Cloud."
    }
  }

  return {
    providerAccountId,
    providerAccountLabel,
    provider: resolvedProvider,
    model,
    effort,
    harness,
    executionTarget,
    desktopHostId,
    desktopHostLabel,
    executionScope,
    localOnlyBlocked,
    executionWarning
  }
}

// ---------------------------------------------------------------------------
// Conversational Agent Runtime Setup Intent Detection (#45 / ACP-4)
// ---------------------------------------------------------------------------

export type RuntimeSetupAction = "connect" | "diagnose" | "disconnect" | "list"

export type RuntimeSetupHostHint = "desktop" | "cloud" | "remote" | null

export interface RuntimeSetupIntent {
  readonly action: RuntimeSetupAction
  readonly mentionedRuntimes: ReadonlyArray<string>
  readonly hostHint: RuntimeSetupHostHint
  readonly profileHint: string | null
  readonly suggestedTools: ReadonlyArray<string>
}

interface RuntimeAliasRule {
  readonly id: string
  readonly pattern: RegExp
  readonly defaultHostHint?: Exclude<RuntimeSetupHostHint, null> | undefined
}

const RUNTIME_ALIAS_RULES: ReadonlyArray<RuntimeAliasRule> = [
  { id: "grok-build", pattern: /\bgrok(?:[\s-]+build)?\b/i },
  { id: "muse-code", pattern: /\bmuse(?:[\s-]+code)?\b/i },
  { id: "devin-cloud", pattern: /\bdevin[\s-]+(?:cloud|api)\b/i, defaultHostHint: "remote" },
  { id: "devin", pattern: /\bdevin\b/i },
  { id: "hermes-http", pattern: /\bhermes[\s-]+(?:http|remote|sse)\b/i, defaultHostHint: "remote" },
  { id: "hermes", pattern: /\bhermes\b/i },
  { id: "openclaw-gateway", pattern: /\bopenclaw[\s-]+gateway\b/i, defaultHostHint: "remote" },
  { id: "openclaw", pattern: /\bopenclaw\b/i },
  { id: "opencode", pattern: /\bopen[\s-]?code\b/i },
  { id: "cursor", pattern: /\bcursor(?:\s+acp|\s+agent|\s+runtime)?\b/i },
  { id: "goose", pattern: /\bgoose(?:\s+acp|\s+agent|\s+runtime)?\b/i },
  { id: "kiro", pattern: /\bkiro(?:\s+acp|\s+agent|\s+runtime)?\b/i },
  { id: "claude-acp", pattern: /\bclaude(?:[\s-]+code)?[\s-]+acp\b/i },
  { id: "codex-acp", pattern: /\bcodex[\s-]+acp\b/i },
  { id: "gemini", pattern: /\bgemini[\s-]+(?:acp|cli)\b/i },
  { id: "a2a", pattern: /\ba2a(?:\s+(?:agent|runtime|endpoint))?\b/i, defaultHostHint: "remote" }
]

const RUNTIME_GENERIC_NOUN_RE =
  /\b(?:agent\s+runtimes?|acp\s+(?:registry|agents?|runtimes?|cli)|connected\s+runtimes?|custom\s+runtimes?|remote\s+runtimes?|runtimes?)\b/i

const RUNTIME_CONNECT_VERB_RE =
  /\b(?:connect|set\s*up|setup|hook\s+up|install|register|configure|link|add|enable|pair|wire\s+up|attach|onboard)\b/i

const RUNTIME_DIAGNOSE_RE =
  /\b(?:re-?auth(?:enticate)?|isn'?t\s+responding|not\s+responding|stopped\s+responding|unresponsive|broken|failing|failed|health[\s-]?check|diagnose|troubleshoot|why\s+.+\s+(?:isn'?t|not|failing|offline|down|broken)|check\s+(?:why|status|health|if)|test\s+connection|debug\s+(?:connection|auth|runtime))\b/i

const RUNTIME_DISCONNECT_RE =
  /\b(?:disconnect|unlink|remove|uninstall|revoke|delete|disable)\b/i

const RUNTIME_LIST_RE =
  /\b(?:list|show|what|which|status\s+of|view|see)\b/i

const RUNTIME_DESKTOP_HOST_RE =
  /\b(?:macbook|mac\s+studio|mac\s+mini|my\s+mac|macos|laptop|desktop|workstation|local(?:ly)?|this\s+machine)\b/i

const RUNTIME_REMOTE_HOST_RE =
  /\b(?:gateway|remote|endpoint|wss?:\/\/|https?:\/\/|hosted|a2a|devin[\s-]+(?:cloud|api)|hermes[\s-]+(?:http|remote|sse))\b/i

const RUNTIME_CLOUD_HOST_RE =
  /\b(?:cloud(?:\s+sandbox)?|sandbox|vercel|fly|modal)\b/i

const PROFILE_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "our",
  "your",
  "this",
  "that",
  "on",
  "in",
  "for",
  "with",
  "to",
  "from",
  "and",
  "or",
  "is",
  "are",
  "new",
  "acp",
  "agent",
  "runtime",
  "hermes",
  "openclaw",
  "devin",
  "muse",
  "grok",
  "opencode",
  "goose",
  "cursor",
  "kiro",
  "cloud",
  "local",
  "desktop",
  "remote"
])

const extractProfileHint = (text: string): string | null => {
  const flagMatch = text.match(/(?:^|\s)(?:-p|--profile)\s+["'`]?([a-zA-Z0-9._-]{1,48})["'`]?/i)
  if (flagMatch && flagMatch[1] && !PROFILE_STOPWORDS.has(flagMatch[1].toLowerCase())) {
    return flagMatch[1]
  }

  const beforeProfileMatch = text.match(
    /\b(?:hermes|openclaw|devin|muse(?:\s+code)?|grok(?:\s+build)?|opencode|goose|cursor|kiro)\s+([a-zA-Z0-9._-]{2,32})\s+profile\b/i
  )
  if (
    beforeProfileMatch &&
    beforeProfileMatch[1] &&
    !PROFILE_STOPWORDS.has(beforeProfileMatch[1].toLowerCase())
  ) {
    return beforeProfileMatch[1]
  }

  const afterProfileMatch = text.match(
    /\bprofile\s*(?:=|:|\bnamed\b|\bcalled\b)?\s*["'`]?([a-zA-Z0-9._-]{2,48})["'`]?/i
  )
  if (
    afterProfileMatch &&
    afterProfileMatch[1] &&
    !PROFILE_STOPWORDS.has(afterProfileMatch[1].toLowerCase())
  ) {
    return afterProfileMatch[1]
  }

  const possessiveProfileMatch = text.match(/\bmy\s+([a-zA-Z0-9._-]{2,32})\s+profile\b/i)
  if (
    possessiveProfileMatch &&
    possessiveProfileMatch[1] &&
    !PROFILE_STOPWORDS.has(possessiveProfileMatch[1].toLowerCase())
  ) {
    return possessiveProfileMatch[1]
  }

  return null
}

/**
 * Pure, deterministic conversational intent detector for ACP & remote agent runtime
 * setup, diagnostics, disconnection, and listing (#45 / ACP-4).
 *
 * Returns structured metadata + suggested `openagents.runtimes.*` MCP tools when the
 * user asks to connect, set up, install, diagnose, re-authenticate, list, or disconnect
 * agent runtimes in natural language; returns `null` for normal engineering tasks so
 * standard Coordinator routing stays completely unaffected.
 */
export const detectRuntimeSetupIntent = (prompt: string): RuntimeSetupIntent | null => {
  const text = prompt.trim()
  if (text.length === 0) return null

  // Collect mentioned known runtimes (suppressing generic base id when a more specific
  // compound preset like `openclaw-gateway`, `devin-cloud`, or `hermes-http` already matched).
  const mentioned: Array<string> = []
  let implicitHostHint: RuntimeSetupHostHint = null
  for (const rule of RUNTIME_ALIAS_RULES) {
    if (!rule.pattern.test(text)) continue
    if (rule.id === "openclaw" && mentioned.includes("openclaw-gateway")) continue
    if (rule.id === "devin" && mentioned.includes("devin-cloud")) continue
    if (rule.id === "hermes" && mentioned.includes("hermes-http")) continue
    if (!mentioned.includes(rule.id)) {
      mentioned.push(rule.id)
    }
    if (implicitHostHint === null && rule.defaultHostHint !== undefined) {
      implicitHostHint = rule.defaultHostHint
    }
  }

  const hasGenericRuntimeNoun = RUNTIME_GENERIC_NOUN_RE.test(text)
  if (mentioned.length === 0 && !hasGenericRuntimeNoun) {
    return null
  }

  // Determine intent action (strictly require a setup/diagnose/disconnect/list cue so
  // coding tasks that happen to mention a tool name are never hijacked).
  const isDiagnose = RUNTIME_DIAGNOSE_RE.test(text)
  const isDisconnect = RUNTIME_DISCONNECT_RE.test(text)
  const isConnect = RUNTIME_CONNECT_VERB_RE.test(text)
  const isList = RUNTIME_LIST_RE.test(text)

  let action: RuntimeSetupAction | null = null
  if (isDiagnose && !isDisconnect) {
    action = "diagnose"
  } else if (isDisconnect && !isConnect) {
    action = "disconnect"
  } else if (isConnect) {
    action = "connect"
  } else if (isList && (hasGenericRuntimeNoun || /\b(?:connected|installed|available|acp)\b/i.test(text))) {
    action = "list"
  }

  if (action === null) {
    return null
  }

  // Guard against normal coding prompts like "Add a runtime check to App.ts" or
  // "Install package X in package.json" when no known runtime and no explicit ACP/agent cue exists.
  if (
    mentioned.length === 0 &&
    !/\b(?:agent\s+runtimes?|acp\b|connected\s+runtimes?|connect\s+(?:a|an|my)\s+runtime|remote\s+runtime|custom\s+runtime|my\s+runtimes?)\b/i.test(
      text
    )
  ) {
    return null
  }

  // Host placement hint
  let hostHint: RuntimeSetupHostHint = null
  if (RUNTIME_DESKTOP_HOST_RE.test(text)) {
    hostHint = "desktop"
  } else if (RUNTIME_REMOTE_HOST_RE.test(text)) {
    hostHint = "remote"
  } else if (RUNTIME_CLOUD_HOST_RE.test(text)) {
    hostHint = "cloud"
  } else if (implicitHostHint !== null) {
    hostHint = implicitHostHint
  }

  const profileHint = extractProfileHint(text)

  const wantsRegistryInstall = /\b(?:install|acp\s+registry|from\s+(?:the\s+)?registry)\b/i.test(text)
  let suggestedTools: ReadonlyArray<string>
  switch (action) {
    case "connect":
      suggestedTools = wantsRegistryInstall
        ? [
            "openagents.runtimes.search_registry",
            "openagents.runtimes.probe_host",
            "openagents.runtimes.install",
            "openagents.runtimes.authenticate",
            "openagents.runtimes.health_check"
          ]
        : [
            "openagents.runtimes.search_registry",
            "openagents.runtimes.probe_host",
            "openagents.runtimes.register",
            "openagents.runtimes.authenticate",
            "openagents.runtimes.health_check"
          ]
      break
    case "diagnose":
      suggestedTools = [
        "openagents.runtimes.list",
        "openagents.runtimes.health_check",
        "openagents.runtimes.authenticate"
      ]
      break
    case "disconnect":
      suggestedTools = ["openagents.runtimes.list", "openagents.runtimes.disconnect"]
      break
    case "list":
      suggestedTools = ["openagents.runtimes.list", "openagents.runtimes.search_registry"]
      break
  }

  return {
    action,
    mentionedRuntimes: mentioned,
    hostHint,
    profileHint,
    suggestedTools
  }
}

// ---------------------------------------------------------------------------
// Dynamic Multi-Runtime Prompt Matching & Plan Task Assignment (#47 / ACP-6)
// ---------------------------------------------------------------------------

export interface MatchedRuntimeMention {
  readonly runtime: AgentRuntimeRecord
  readonly runtimeId: string
  readonly runtimeDisplayName: string
  readonly runtimeKind: AgentRuntimeKind
  readonly matchedAlias: string
  readonly matchIndex: number
  readonly matchLength: number
}

const DYNAMIC_RUNTIME_ALIAS_STOPWORDS = new Set([
  "agent",
  "agents",
  "api",
  "app",
  "bot",
  "build",
  "cli",
  "cloud",
  "code",
  "compat",
  "custom",
  "default",
  "desktop",
  "endpoint",
  "gateway",
  "http",
  "https",
  "local",
  "managed",
  "model",
  "native",
  "openagents",
  "profile",
  "remote",
  "runtime",
  "runtimes",
  "sandbox",
  "server",
  "stdio",
  "worker",
  "workspace"
])

const escapeRegexLiteral = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const collectDynamicRuntimeAliases = (runtime: AgentRuntimeRecord): ReadonlyArray<string> => {
  const aliases = new Set<string>()
  const addAlias = (raw: string | undefined) => {
    if (!raw) return
    const cleaned = raw.trim().replace(/\s+/g, " ")
    if (cleaned.length < 3) return
    const lower = cleaned.toLowerCase()
    if (DYNAMIC_RUNTIME_ALIAS_STOPWORDS.has(lower)) return
    aliases.add(cleaned)
  }

  const displayName = runtime.displayName.trim()
  addAlias(displayName)
  // Strip parenthetical suffixes like "Hermes (Local ACP)" -> "Hermes"
  const withoutParens = displayName.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim()
  addAlias(withoutParens)

  const runtimeId = runtime.runtimeId.trim()
  if (!runtimeId.startsWith("native:")) {
    addAlias(runtimeId)
    addAlias(runtimeId.replace(/[-_]+/g, " "))
  }

  if (runtime.registryAgentId) {
    addAlias(runtime.registryAgentId)
    addAlias(runtime.registryAgentId.replace(/[-_]+/g, " "))
  }

  if (runtime.transportConfig.kind === "acp_stdio") {
    addAlias(runtime.transportConfig.command)
  } else if (runtime.transportConfig.kind === "acp_registry" && runtime.transportConfig.profile) {
    addAlias(`${runtime.transportConfig.registryAgentId} ${runtime.transportConfig.profile}`)
    addAlias(`${runtime.transportConfig.registryAgentId}-${runtime.transportConfig.profile}`)
  } else if (
    (runtime.transportConfig.kind === "remote_api" ||
      runtime.transportConfig.kind === "remote_ws" ||
      runtime.transportConfig.kind === "openai_compat" ||
      runtime.transportConfig.kind === "a2a") &&
    runtime.transportConfig.profile
  ) {
    addAlias(`${withoutParens} ${runtime.transportConfig.profile}`)
  }

  // Add distinctive primary brand token (e.g. "Grok Build" -> "Grok", "Devin Cloud" -> "Devin", "Hermes Research" -> "Hermes")
  const tokens = withoutParens
    .split(/[^a-zA-Z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 4)
  if (tokens.length > 0) {
    const primary = tokens[0]!
    if (!DYNAMIC_RUNTIME_ALIAS_STOPWORDS.has(primary.toLowerCase())) {
      addAlias(primary)
    }
  }
  const idTokens = runtimeId
    .replace(/^rt_/, "")
    .split(/[^a-zA-Z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 4)
  if (!runtimeId.startsWith("native:") && idTokens.length > 0) {
    const primary = idTokens[0]!
    if (!DYNAMIC_RUNTIME_ALIAS_STOPWORDS.has(primary.toLowerCase())) {
      addAlias(primary)
    }
  }

  return Array.from(aliases).sort((a, b) => b.length - a.length)
}

/**
 * Dynamically matches natural-language runtime mentions in `prompt` against the
 * caller's live connected `AgentRuntimeRecord` catalog (no hardcoded 3-provider cap).
 *
 * Returns matches ordered by appearance in the prompt, prioritizing longer/more
 * specific aliases and non-projected runtimes over generic fallbacks.
 */
export const matchRuntimesInPrompt = (
  prompt: string,
  runtimes: ReadonlyArray<AgentRuntimeRecord> | undefined
): ReadonlyArray<MatchedRuntimeMention> => {
  const text = prompt.trim()
  if (text.length === 0 || !runtimes || runtimes.length === 0) return []

  const eligible = runtimes.filter((rt) => rt.status !== "disabled")
  if (eligible.length === 0) return []

  interface CandidateMatch {
    readonly runtime: AgentRuntimeRecord
    readonly alias: string
    readonly start: number
    readonly end: number
    readonly specificity: number
  }

  const candidates: Array<CandidateMatch> = []
  for (const runtime of eligible) {
    const aliases = collectDynamicRuntimeAliases(runtime)
    const statusBonus = runtime.status === "connected" ? 20 : 0
    const nonNativeBonus = runtime.kind !== "native" ? 30 : 0
    for (const alias of aliases) {
      const pattern = new RegExp(
        `(?<![a-zA-Z0-9-])${escapeRegexLiteral(alias).replace(/\s+/g, "[\\s-]+")}(?![a-zA-Z0-9-])`,
        "gi"
      )
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        const matchedStr = match[0]!
        const isExactNameOrId =
          alias.toLowerCase() === runtime.displayName.trim().toLowerCase() ||
          alias.toLowerCase() === runtime.runtimeId.trim().toLowerCase() ||
          (runtime.registryAgentId !== undefined &&
            alias.toLowerCase() === runtime.registryAgentId.trim().toLowerCase())
        candidates.push({
          runtime,
          alias: matchedStr,
          start: match.index,
          end: match.index + matchedStr.length,
          specificity:
            matchedStr.length * 10 + (isExactNameOrId ? 25 : 0) + nonNativeBonus + statusBonus
        })
      }
    }
  }

  if (candidates.length === 0) return []

  // Select highest-specificity non-overlapping spans, then order by appearance index
  const bySpecificity = [...candidates].sort((a, b) => {
    if (b.specificity !== a.specificity) return b.specificity - a.specificity
    return a.start - b.start
  })

  const accepted: Array<CandidateMatch> = []
  const seenRuntimeIds = new Set<string>()
  const overlapsExisting = (c: CandidateMatch): boolean =>
    accepted.some((a) => c.start < a.end && c.end > a.start)

  for (const cand of bySpecificity) {
    if (seenRuntimeIds.has(cand.runtime.runtimeId)) continue
    if (overlapsExisting(cand)) continue
    accepted.push(cand)
    seenRuntimeIds.add(cand.runtime.runtimeId)
  }

  return accepted
    .sort((a, b) => a.start - b.start)
    .map((m) => ({
      runtime: m.runtime,
      runtimeId: m.runtime.runtimeId,
      runtimeDisplayName: m.runtime.displayName,
      runtimeKind: m.runtime.kind,
      matchedAlias: m.alias,
      matchIndex: m.start,
      matchLength: m.end - m.start
    }))
}

/**
 * Splits a natural-language multi-runtime delegation prompt such as:
 *   "Have Hermes research the RFC, Devin open the PR, and Grok audit the tests"
 * into per-runtime clauses using both connected `AgentRuntimeRecord` aliases and
 * legacy static provider directives. Returns `[]` unless 2+ distinct agent/provider
 * clauses are present.
 */
export const splitMultiRuntimeTaskClauses = (
  rawText: string,
  runtimes?: ReadonlyArray<AgentRuntimeRecord>
): ReadonlyArray<string> => {
  if (!runtimes || runtimes.length === 0) {
    return splitMultiProviderTaskClauses(rawText)
  }
  const text = rawText.trim()
  if (text.length === 0) return []

  const dynamicAliases = Array.from(
    new Set(
      runtimes
        .filter((rt) => rt.status !== "disabled")
        .flatMap((rt) => collectDynamicRuntimeAliases(rt))
        .map((a) => escapeRegexLiteral(a).replace(/\s+/g, "[\\s-]+"))
    )
  ).sort((a, b) => b.length - a.length)

  const directiveLookahead = [
    "have",
    "ask",
    "let",
    "use",
    "run",
    "codex",
    "openai",
    "gpt[- ]?6",
    "claude",
    "anthropic",
    "gemini",
    "google",
    "openagents",
    ...dynamicAliases
  ].join("|")

  const splitRe = new RegExp(
    `(?:,\\s*(?:and\\s+)?|\\s+and\\s+(?=(?:${directiveLookahead})(?![a-zA-Z0-9-])))`,
    "i"
  )

  const segments = text
    .split(splitRe)
    .map((s) => s.trim().replace(/^[.;:]+|[.;:]+$/g, "").trim())
    .filter((s) => s.length >= 6)

  if (segments.length < 2) {
    return splitMultiProviderTaskClauses(rawText)
  }

  const taggedIds = new Set<string>()
  let taggedCount = 0
  for (const seg of segments) {
    const rtMatches = matchRuntimesInPrompt(seg, runtimes)
    if (rtMatches.length > 0) {
      taggedCount += 1
      taggedIds.add(`rt:${rtMatches[0]!.runtimeId}`)
      continue
    }
    const prov = detectRequestedProviderFromText(seg)
    if (prov !== null || PROVIDER_DIRECTIVE_START_RE.test(seg)) {
      taggedCount += 1
      taggedIds.add(`prov:${prov ?? "directive"}`)
    }
  }

  if (taggedCount >= 2 && (taggedIds.size >= 2 || taggedCount === segments.length)) {
    return segments
  }
  return splitMultiProviderTaskClauses(rawText)
}

export interface PlanTaskRuntimeInput {
  readonly title: string
  readonly prompt: string
  readonly branchName?: string | undefined
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | null | undefined
  readonly providerAccountId?: string | null | undefined
  readonly model?: string | null | undefined
  readonly harness?: ProviderHarness | undefined
  readonly runtimeId?: string | null | undefined
  readonly runtimeLabel?: string | null | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
}

export type AssignedRuntimePlanTask<T extends PlanTaskRuntimeInput> = T & {
  readonly runtimeId?: string | null | undefined
  readonly runtimeLabel?: string | null | undefined
  readonly runtimeDisplayName?: string | null | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | null | undefined
  readonly harness?: ProviderHarness | undefined
  readonly model?: string | null | undefined
}

const inferHarnessForAgentRuntime = (runtime: AgentRuntimeRecord): ProviderHarness | undefined => {
  switch (runtime.kind) {
    case "acp_registry":
    case "acp_local":
    case "acp_remote":
      return "acp"
    case "native":
      if (runtime.transportConfig.kind === "native" && runtime.transportConfig.harness) {
        const h = runtime.transportConfig.harness
        if (
          h === "oa-worker" ||
          h === "claude-code" ||
          h === "codex-app-server" ||
          h === "gemini-acp" ||
          h === "antigravity-acp" ||
          h === "acp"
        ) {
          return h
        }
      }
      return "oa-worker"
    default:
      return undefined
  }
}

const inferModelForAgentRuntime = (runtime: AgentRuntimeRecord): string | undefined => {
  const cfg = runtime.transportConfig
  if (
    (cfg.kind === "remote_api" ||
      cfg.kind === "remote_ws" ||
      cfg.kind === "openai_compat" ||
      cfg.kind === "a2a") &&
    cfg.model &&
    cfg.model.trim().length > 0
  ) {
    return cfg.model.trim()
  }
  return undefined
}

/**
 * Dynamically resolves each plan task to a matching connected `AgentRuntimeRecord`
 * (when mentioned in the task's title/prompt). Preserves existing task assignments
 * unchanged when `runtimes` is omitted/empty or when a task does not name a runtime.
 */
export const assignRuntimesToPlanTasks = <T extends PlanTaskRuntimeInput>(
  tasks: ReadonlyArray<T>,
  runtimes: ReadonlyArray<AgentRuntimeRecord> | undefined
): ReadonlyArray<AssignedRuntimePlanTask<T>> => {
  if (!runtimes || runtimes.length === 0) {
    return tasks.map((task) => ({ ...task }))
  }

  return tasks.map((task): AssignedRuntimePlanTask<T> => {
    if (task.runtimeId) {
      const existing = runtimes.find((r) => r.runtimeId === task.runtimeId)
      return {
        ...task,
        runtimeId: task.runtimeId,
        runtimeLabel: task.runtimeLabel ?? existing?.displayName ?? task.runtimeId,
        runtimeDisplayName: task.runtimeLabel ?? existing?.displayName ?? task.runtimeId,
        ...(task.runtimeKind ?? existing?.kind
          ? { runtimeKind: task.runtimeKind ?? existing?.kind }
          : {})
      }
    }

    const matches = matchRuntimesInPrompt(`${task.title} ${task.prompt}`, runtimes)
    const primary = matches[0]
    if (!primary) {
      return { ...task }
    }

    const rt = primary.runtime
    const inferredTarget: "cloud" | "desktop" =
      rt.hostScope === "desktop" ? "desktop" : "cloud"
    const inferredHarness = inferHarnessForAgentRuntime(rt)
    const inferredModel = inferModelForAgentRuntime(rt)

    return {
      ...task,
      runtimeId: rt.runtimeId,
      runtimeLabel: rt.displayName,
      runtimeDisplayName: rt.displayName,
      runtimeKind: rt.kind,
      executionTarget: inferredTarget,
      ...(inferredTarget === "desktop" && rt.desktopHostId
        ? { desktopHostId: rt.desktopHostId }
        : task.desktopHostId !== undefined
          ? { desktopHostId: task.desktopHostId }
          : {}),
      ...(inferredHarness !== undefined ? { harness: inferredHarness } : {}),
      ...(inferredModel !== undefined ? { model: inferredModel } : {})
    }
  })
}
