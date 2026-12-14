import { Data, Context, Duration, Effect, Layer } from "effect"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import type { ProposedPlanTask } from "@openagentsinc/shared/coordinator-planning.ts"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"
import {
  normalizeGoalSpec,
  parseGoalCommand,
  resolveAutonomousGoalSpec,
  type GoalSpec,
  type GoalSpecInput,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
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
import type {
  CoordinatorMessageRequest,
  CoordinatorMessageResponse,
  ProjectThreadSummary,
  ProjectWorkspaceBundle,
  SpawnProjectThreadRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { defaultImagePrompt } from "@openagentsinc/shared/wire.ts"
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
  handleProjectWorkerEvent,
  type ProjectWorkerEventOutcome
} from "./ProjectLifecycle.ts"
import {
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
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class ProjectCoordinatorError extends Data.TaggedError("ProjectCoordinatorError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface ProjectCoordinatorDecisionOptions {
  readonly apiKey?: string | undefined
  readonly url?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

/**
 * Builds the pinned system context attached to every project chat turn.
 * Passed strictly via `extraPinnedContext` — NEVER concatenated onto user message text.
 */
export const buildCoordinatorContextPreamble = (bundle: ProjectWorkspaceBundle): string => {
  const { project, threads, pullRequests, libraryItems, routines, connectors } = bundle
  const liveConnectors = filterLiveMountedConnectors(connectors)
  const hasRepos = project.repos.length > 0 || project.githubRepo.trim().length > 0
  const lines: Array<string> = [
    `[OpenAgents Project Coordinator — ${project.name}]`,
    project.goal && project.goal.trim().length > 0 ? `Goal: ${project.goal.trim()}` : "",
    project.repos.length > 0
      ? `Repositories: ${project.repos.map((r) => r.slug).join(", ")}`
      : "",
    `Project Threads (${threads.length}): ${
      threads.length === 0
        ? "none yet"
        : threads
          .slice(0, 15)
          .map((t) => {
            const detail = t.blockedQuestion?.trim() || t.triageSummary?.trim() || ""
            const branchPart = t.branchName && hasRepos ? ` (${t.branchName})` : ""
            return `[${t.triageState}] "${t.title}" (id=${t.conversationId}${branchPart})${detail ? ` — ${detail.slice(0, 140)}` : ""}`
          })
          .join("; ")
    }`,
    pullRequests.length > 0
      ? `Pull Requests (${pullRequests.length}): ${pullRequests
          .slice(0, 10)
          .map((p) => `#${p.prNumber} ${p.repoSlug} [${p.status}] ${p.title}`)
          .join("; ")}`
      : "",
    libraryItems.length > 0
      ? `Library Items (${libraryItems.length}): ${libraryItems
          .slice(0, 10)
          .map((i) => `${i.folder}/${i.title}`)
          .join(", ")}`
      : "",
    routines.length > 0
      ? `Scheduled (${routines.length}): ${routines
          .map((r) => `${r.name} (${r.scheduleLabel}, ${r.enabled ? "on" : "off"})`)
          .join("; ")}`
      : "",
    `Live MCP Connectors: ${
      liveConnectors.length > 0
        ? liveConnectors.map((c) => c.name).join(", ")
        : "none (no external connector tools mounted)"
    }`,
    hasRepos
      ? `Direct Repo & GitHub Access: Inspect ${project.repos.map((r) => r.slug).join(", ") || project.githubRepo} directly via git/Bash (run \`oa-workspace boot\` if not yet cloned locally) and query GitHub issues/PRs directly via \`gh\` CLI — no external MCP connector is needed for git or GitHub. Never tell the user you are in lightweight mode or ask them to resend a prompt to boot the workspace.`
      : "",
    "Project Chat Behavior: Answer the user directly and thoughtfully in this chat. Use your connected tools (Google Drive, Team Docs, project threads, etc.) to inspect real files and thread history before replying. When you reference a project thread or spin up a sub-thread, link it inline as `[Thread Title](/chat/<conversationId>)` so the user can click straight in, and summarize what you found or started right here."
  ].filter((l) => l.length > 0)
  return lines.join("\n")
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

interface ProviderAccountLookup {
  readonly providerAccountId: string
  readonly provider: "anthropic" | "openai" | "google" | "openagents"
  readonly label: string
  readonly executionScope: "cloud_and_local" | "local_only" | "cloud_only"
  readonly desktopHostId?: string | undefined
  readonly availableModels: ReadonlyArray<{ readonly id: string; readonly label: string }>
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
          if (t.triageState === "working" && t.executionTarget === "desktop" && t.desktopHostId) {
            activeByHost.set(t.desktopHostId, (activeByHost.get(t.desktopHostId) ?? 0) + 1)
          }
        }
        return listed.map((h) => {
          const tel = parseDesktopHostTelemetry(h.capabilities)
          const hasTerminalGrant = h.activeGrants.some(
            (g) => g.revokedAtMs === null && g.expiresAtMs > nowMs && g.rights.includes("terminal")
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

    const loadProviderAccounts = (
      accountId: string,
      teamId: string | null
    ): Effect.Effect<ReadonlyArray<ProviderAccountLookup>> =>
      Effect.gen(function*() {
        if (!providerAccountService) return []
        const listed = yield* providerAccountService
          .listAccounts(accountId, teamId ? { teamId } : undefined)
          .pipe(
            Effect.timeoutOption(Duration.millis(1500)),
            Effect.map((opt) => (opt._tag === "Some" ? opt.value : [])),
            Effect.orElseSucceed(() => [])
          )
        return listed.map((acct) => ({
          providerAccountId: acct.providerAccountId,
          provider: acct.provider,
          label: acct.label,
          executionScope: acct.executionScope,
          ...(acct.desktopHostId ? { desktopHostId: acct.desktopHostId } : {}),
          availableModels: acct.availableModels.map((m) => ({ id: m.id, label: m.label }))
        }))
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

    const spawnAndStartThreadImpl = (
      accountId: string,
      projectId: string,
      req: SpawnProjectThreadRequest,
      ctx?: SessionContext | undefined,
      sourceDevice: string = "web"
    ): Effect.Effect<ProjectThreadSummary, ProjectCoordinatorError> =>
      Effect.gen(function*() {
        const bundle = yield* workspaceStore
          .getWorkspace(accountId, projectId)
          .pipe(Effect.mapError(mapErr))
        if (!bundle) {
          return yield* Effect.fail(new ProjectCoordinatorError("Project not found.", 404))
        }
        const project = bundle.project
        const hasRepos = project.repos.length > 0 || project.githubRepo.trim().length > 0
        const workingCount = bundle.threads.filter((t) => t.triageState === "working").length
        const maxConcurrent = project.maxConcurrentThreads ?? 5
        const shouldQueue = req.autoStart === false || workingCount >= maxConcurrent

        const [routingHosts, connectedAccounts, connectedRuntimes] = yield* Effect.all([
          loadRoutingHosts(accountId, bundle),
          loadProviderAccounts(accountId, project.teamId),
          loadConnectedRuntimes(accountId, project.teamId)
        ])

        const requestedRuntimeId = req.runtimeId?.trim() || undefined
        const matchedRuntime = requestedRuntimeId
          ? connectedRuntimes.find((r) => r.runtimeId === requestedRuntimeId)
          : undefined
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
        const resolvedProviderAccountId = requestedAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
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

        if (matchedAccount?.executionScope === "local_only") {
          executionTarget = "desktop"
          const hosts = routingHosts ?? []
          const preferredHost =
            (desktopHostId
              ? hosts.find((h) => h.id === desktopHostId && h.online && h.hasTerminalGrant)
              : undefined) ??
            (matchedAccount.desktopHostId
              ? hosts.find(
                  (h) => h.id === matchedAccount.desktopHostId && h.online && h.hasTerminalGrant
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

        const providerTag = resolvedRuntimeLabel
          ? `${resolvedRuntimeLabel} · `
          : matchedAccount && matchedAccount.provider !== "openagents"
            ? `${providerDisplayName(matchedAccount.provider)} · `
            : ""
        const hostLabel = desktopHostId
          ? routingHosts?.find((h) => h.id === desktopHostId)?.label
          : undefined

        // Never fabricate git branch slugs on non-repository projects.
        const resolvedBranchName =
          req.branchName !== undefined
            ? req.branchName.trim()
            : hasRepos
              ? `oa/${slugifyBranch(req.title)}`
              : ""

        const spawned = yield* workspaceStore
          .spawnThread(accountId, projectId, {
            title: req.title,
            branchName: resolvedBranchName,
            executionTarget,
            ...(desktopHostId ? { desktopHostId } : {}),
            triageState: shouldQueue ? "idle" : "working",
            triageSummary: shouldQueue
              ? `Queued (${workingCount}/${maxConcurrent} active)`
              : executionTarget === "desktop"
                ? `${providerTag}Working on ${hostLabel ?? "connected workstation"}`
                : `${providerTag}Working`,
            threadModel,
            threadEffort,
            providerAccountId: resolvedProviderAccountId,
            ...(requestedRuntimeId !== undefined ? { runtimeId: requestedRuntimeId } : {}),
            ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
            ...(resolvedRuntimeLabel !== undefined ? { runtimeLabel: resolvedRuntimeLabel } : {}),
            harness: resolvedHarness,
            providerCapabilities: resolvedCapabilities
          })
          .pipe(Effect.mapError(mapErr))

        const coordId = yield* workspaceStore
          .ensureCoordinator(accountId, projectId)
          .pipe(Effect.orElseSucceed(() => bundle.coordinatorConversationId))

        yield* eventStore
          .ensureConversation(accountId, spawned.conversationId, {
            title: spawned.title,
            sourceDevice,
            projectId: project.id,
            ...(coordId ? { parentSessionId: coordId } : {}),
            ...(project.teamId ? { teamId: project.teamId } : {}),
            executionTarget,
            ...(desktopHostId ? { desktopHostId } : {}),
            ...(resolvedBranchName ? { branchName: resolvedBranchName } : {})
          })
          .pipe(Effect.ignore)

        if (!shouldQueue) {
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
          // Hard invariant: NEVER prepend bracketed metadata onto user prompt text.
          const extraPinnedContext =
            project.planBeforeStart === true
              ? "Plan first before modifying files."
              : undefined
          yield* hub
            .startTurn(
              spawned.conversationId,
              {
                task: req.prompt,
                ...(extraPinnedContext ? { extraPinnedContext } : {}),
                projectId: project.id,
                ...(project.defaultEnvironmentId
                  ? { environmentId: project.defaultEnvironmentId }
                  : {}),
                ...(threadModel ? { model: threadModel } : {}),
                effort: threadEffort,
                providerAccountId: resolvedProviderAccountId,
                ...(requestedRuntimeId !== undefined ? { runtimeId: requestedRuntimeId } : {}),
                ...(resolvedRuntimeKind !== undefined ? { runtimeKind: resolvedRuntimeKind } : {}),
                ...(resolvedRuntimeLabel !== undefined ? { runtimeLabel: resolvedRuntimeLabel } : {}),
                harness: resolvedHarness,
                executionTarget,
                ...(desktopHostId ? { desktopHostId } : {}),
                ...(spawned.branchName ? { branchName: spawned.branchName } : {}),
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
                        event: { kind: "user_message", text: req.prompt },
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
          const approved = tasks.filter(
            (t) => t.title.trim().length > 0 && t.prompt.trim().length > 0
          )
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
                ...(item.branchName ? { branchName: item.branchName } : {}),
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
            const stateLabel = t.triageState === "idle" ? "Queued" : "Working"
            return `- [${t.title}](/chat/${encodeURIComponent(t.conversationId)})${modelSuffix} — ${stateLabel}`
          })
          const reply = `Started **${spawnedThreads.length} thread${spawnedThreads.length === 1 ? "" : "s"}**:\n${lines.join("\n")}`
          yield* appendCoordinatorExchange(
            accountId,
            project.id,
            project.teamId,
            coordId,
            `Started ${spawnedThreads.length} thread${spawnedThreads.length === 1 ? "" : "s"}`,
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
              triageSummary: cleanAnswer.slice(0, 120),
              blockedQuestion: null,
              unread: false
            })
            .pipe(Effect.mapError(mapErr))

          // Hard invariant: send clean user text with zero injected `[...]` prefix.
          yield* hub
            .steer(threadId, { steer: cleanAnswer }, ctx)
            .pipe(
              Effect.catch(() =>
                hub.startTurn(threadId, { task: cleanAnswer, projectId: bundle.project.id }, ctx)
              ),
              Effect.ignore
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
          // Archive prior non-working runs of this same routine so recurring schedules
          // never flood the user's conversation list with dozens of duplicate threads.
          const priorRoutineThreads = bundle.threads.filter(
            (t) =>
              t.title === routine.name &&
              t.triageState !== "working" &&
              t.conversationId !== routine.lastSpawnedConversationId
          )
          const archiveNowMs = Date.now()
          for (const prior of priorRoutineThreads) {
            yield* eventStore
              .updateConversationMeta(accountId, prior.conversationId, {
                archived: true,
                archivedAtMs: archiveNowMs
              })
              .pipe(Effect.ignore)
          }
          const thread = yield* spawnAndStartThreadImpl(
            accountId,
            projectId,
            {
              title: routine.name,
              prompt: routine.prompt,
              autoStart: !bundle.project.paused,
              goalSpec: routineGoalSpec
            },
            ctx,
            "routine"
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
              ...(authorThread?.desktopHostId ? { desktopHostId: authorThread.desktopHostId } : {}),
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
          const consecutiveMainBreaks =
            yield* effectiveOrchestrator.getPostDeployConsecutiveFailures(bundle.project.id)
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

      /**
       * Always runs a real Agent Q turn directly in the project's conversation.
       * Zero pre-routing classifier hijacking, zero silent `route_followup` stubs,
       * zero bracketed prefixes concatenated into user text.
       */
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
            if (/^(?:resume|unpause)(?:\s+(?:this\s+)?project|\s+threads|\s+now)?[.!]?$/i.test(text)) {
              yield* teamProjectStore
                .patchProject(accountId, project.id, { paused: false })
                .pipe(Effect.mapError((e) => new ProjectCoordinatorError(e.message, e.status)))
              const reply = `Resumed **${project.name}**.`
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
              "This project is currently paused. Unpause it in Project Settings to continue."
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

          const connectedAccounts = yield* loadProviderAccounts(accountId, project.teamId)
          const resolvedCoordProviderAccountId =
            req.providerAccountId?.trim() ||
            project.coordinatorProviderAccountId?.trim() ||
            MANAGED_PROVIDER_ACCOUNT_ID
          const resolvedCoordAccount = connectedAccounts.find(
            (a) => a.providerAccountId === resolvedCoordProviderAccountId
          )
          const resolvedCoordHarness: ProviderHarness =
            req.harness ??
            (project.coordinatorHarness !== undefined && project.coordinatorHarness !== "auto"
              ? project.coordinatorHarness
              : resolvedCoordAccount !== undefined
                ? defaultHarnessForProvider(resolvedCoordAccount.provider)
                : "oa-worker")
          const coordModel =
            requestedModel ?? project.coordinatorModel ?? project.defaultModel ?? undefined
          const coordEffort = req.effort ?? project.coordinatorEffort ?? "low"
          const extraPinnedContext = buildCoordinatorContextPreamble(bundle)

          const dispatched = yield* hub
            .startTurn(
              coordId,
              {
                task: text,
                ...(reqAttachments.length > 0 ? { attachments: [...reqAttachments] } : {}),
                extraPinnedContext,
                projectId: project.id,
                ...(project.defaultEnvironmentId
                  ? { environmentId: project.defaultEnvironmentId }
                  : {}),
                ...(coordModel ? { model: coordModel } : {}),
                effort: coordEffort,
                providerAccountId: resolvedCoordProviderAccountId,
                harness: resolvedCoordHarness,
                ...(req.gated !== undefined ? { gated: req.gated } : {}),
                ...(req.mode !== undefined ? { mode: req.mode } : {})
              },
              ctx
            )
            .pipe(Effect.result)

          if (dispatched._tag === "Failure") {
            const err = dispatched.failure
            yield* Effect.logError(
              `[project-coordinator] direct_reply startTurn failed project=${project.id} coord=${coordId} status=${err.status}: ${err.message}`
            )
            return yield* Effect.fail(new ProjectCoordinatorError(err.message, err.status))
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
