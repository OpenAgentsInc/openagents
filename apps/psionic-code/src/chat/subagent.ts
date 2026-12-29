/**
 * Native subagent delegation tool (`agent`) & `SubagentRegistry` routed through
 * `PsionicEngine`'s `SubagentService` (`TC-03` / `#14956`).
 */
import {
  FORK_CHILD_LINEAGE_TAG,
  FORK_PLACEHOLDER_TOOL_RESULT,
  isForkChildSession
} from "@openagentsinc/agent/harness/subagentArchetypes.ts"
import type { EnginePermissionMode } from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  wrapToolsForVerifyArchetype,
  type SubagentServiceShape
} from "@openagentsinc/agent/psionic-engine/SubagentService.ts"
import {
  AGENT_TOOL_NAME,
  AgentToolArgsJson,
  AgentToolArgsSchema,
  BUILTIN_SUBAGENT_TYPES,
  MAX_SUBAGENT_RESULT_CHARS,
  SubagentRegistry,
  bindSubagentRuntime,
  buildPsionicForkContext,
  buildSubagentSystemPrompt,
  clampMaxTurns,
  condensePurposeSummary,
  createChildAbortController,
  formatSubagentSummary,
  formatToolCount,
  isBuiltInSubagentType,
  resolveSubagentReasoningEffort,
  sanitizeSubagentProgressLine,
  streamIntoSubagentRecord,
  type ForkContextMode,
  type PsionicParentForkSnapshot,
  type SubagentRecord,
  type SubagentRuntimeHooks,
  type SubagentSessionFactoryInput,
  type SubagentSessionLike,
  type SubagentType
} from "@openagentsinc/agent/psionic-engine/subagent/index.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Match from "effect/Match"
import { isBackgroundSubagentAdmissionPaused } from "../runtime/hostMemoryGuard.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import {
  filterToolsByPolicy,
  isCustomAgentProfileReadOnly,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import { makeAgentId, type AgentId } from "../contracts/ids.ts"
import { assembleToolPool } from "../contracts/tool.ts"
import { McpManager, type SubagentMcpProxySession } from "../mcp/client.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import { discoverAllSkills, type DiscoveredSkillEntry } from "../skills/discovery.ts"
import { partitionToolSurface, type ToolSurfaceMode } from "../systemone/toolSurface.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import {
  toWireToolDefinitions,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import { createUiEffectRunner } from "../tui/uiEffectRunner.ts"
import {
  enforcePermissionFloor,
  toLegacyToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "./permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  isLocalPsionicMetalEndpoint,
  psionicCodeProviderRuntime,
  supportsMaxNewTokensZeroPrefixSeed,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode
} from "./provider.ts"
import {
  computeRoundCacheHitPct,
  createSubagentSidechainTranscript,
  resolveSessionsDir,
  type SessionTranscriptWriter,
  type SubagentSidechainTranscript
} from "./transcript.ts"
import {
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  type IsolatedWorktreeFinalizeResult,
  type IsolatedWorktreeHandle
} from "./worktreeIsolation.ts"

export * from "@openagentsinc/agent/psionic-engine/subagent/index.ts"
export { FORK_CHILD_LINEAGE_TAG, FORK_PLACEHOLDER_TOOL_RESULT }

const boundSubagentRuntime = bindSubagentRuntime(psionicCodeProviderRuntime)
export const {
  resolveSubagentEndpoint,
  selectSubagentSummaryEndpoint,
  coalesceAndSeedSubagentPrefix
} = boundSubagentRuntime

let subagentSequence = 0

export interface SubagentToolDeps {
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
  readonly getDefaultSubagentModel?: (() => string | undefined) | undefined
  readonly getParentReasoningEffort?: (() => ReasoningEffortProfile) | undefined
  readonly getDefaultSubagentEffort?: (() => ReasoningEffortProfile | undefined) | undefined
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getDynamicTools?: (() => ReadonlyArray<WorkspaceTool>) | undefined
  readonly getSkills?: (() => ReadonlyArray<DiscoveredSkillEntry>) | undefined
  readonly getCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
  readonly getPermissionMode?: (() => AgentPermissionMode) | undefined
  readonly getParentTranscript?: (() => SessionTranscriptWriter | undefined) | undefined
  readonly getParentForkSnapshot?: (() => PsionicParentForkSnapshot) | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getSessionId?: (() => string) | undefined
  readonly getTurnNumber?: (() => number | undefined) | undefined
  readonly getCwd: () => string
  readonly getDepth: () => number
  readonly getEvidenceBriefing?: (() => string | undefined) | undefined
  readonly registry?: SubagentRegistry | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly delegationHost?: SessionDelegationHost | undefined
  readonly getMcpManager?: (() => McpManager | undefined) | undefined
  readonly getAskUserQuestionHandler?: (() => AskUserQuestionHandler | undefined) | undefined
  readonly getSubagentServiceEffect?: (() => Effect.Effect<SubagentServiceShape>) | undefined
  readonly forkBackgroundEffect?:
    | (<A, E>(label: string, effect: Effect.Effect<A, E>) => void)
    | undefined
  readonly onSubagentStart?:
    | ((info: {
        readonly subagentId: AgentId
        readonly subagentType: SubagentType
        readonly description: string
        readonly model: string
        readonly permissionMode: AgentPermissionMode
        readonly cwd?: string | undefined
        readonly sidechainPath?: string | undefined
      }) => Effect.Effect<void>)
    | undefined
  readonly onSubagentStop?:
    | ((info: {
        readonly subagentId: AgentId
        readonly subagentType: SubagentType
        readonly status: string
        readonly ok: boolean
        readonly durationMs: number
        readonly toolCount: number
        readonly tokenCount: number
        readonly cwd?: string | undefined
        readonly sidechainPath?: string | undefined
        readonly error?: string | undefined
      }) => Effect.Effect<void>)
    | undefined
  readonly wrapApprovalHandler?:
    | ((info: {
        readonly workerId: AgentId
        readonly workerName: string
        readonly leaderHandler?: StructuredToolApprovalHandler | undefined
        readonly signal?: AbortSignal | undefined
      }) => StructuredToolApprovalHandler | undefined)
    | undefined
  readonly createChildSession: (input: SubagentSessionFactoryInput) => SubagentSessionLike
}

export interface SubagentWorkspaceTool extends WorkspaceTool {
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: SubagentRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function selectSubagentTools(
  allTools: ReadonlyArray<WorkspaceTool>,
  subagentType: SubagentType,
  dynamicTools: ReadonlyArray<WorkspaceTool> = [],
  options: {
    readonly customProfile?: CustomAgentProfile | undefined
    readonly allowedToolsOverride?: ReadonlyArray<string> | undefined
  } = {}
): ReadonlyArray<WorkspaceTool> {
  const seen = new Set<string>()
  const combined: Array<WorkspaceTool> = []
  for (const tool of [...allTools, ...dynamicTools]) {
    if (tool.name === AGENT_TOOL_NAME || seen.has(tool.name)) continue
    seen.add(tool.name)
    combined.push(tool)
  }
  let filtered: ReadonlyArray<WorkspaceTool>
  if (options.customProfile) {
    filtered = filterToolsByPolicy(combined, {
      allowedTools: options.customProfile.allowedTools,
      disallowedTools: options.customProfile.disallowedTools,
      mcpServers: options.customProfile.mcpServers
    })
  } else if (isBuiltInSubagentType(subagentType)) {
    filtered = Match.value(subagentType).pipe(
      Match.when("general", () => combined),
      Match.when("fork", () => combined),
      Match.when("verify", () => wrapToolsForVerifyArchetype(combined)),
      Match.when("explore", () => combined.filter((tool) => tool.readOnly)),
      Match.when("plan", () => combined.filter((tool) => tool.readOnly)),
      Match.when("past_chat", () => combined.filter((tool) => tool.readOnly)),
      Match.exhaustive
    )
  } else {
    filtered = combined
  }
  if (options.allowedToolsOverride && options.allowedToolsOverride.length > 0) {
    filtered = filterToolsByPolicy(filtered, { allowedTools: options.allowedToolsOverride })
  }
  return assembleToolPool(filtered)
}

export function createSubagentTool(deps: SubagentToolDeps): SubagentWorkspaceTool {
  let fallbackStopRunner: ReturnType<typeof createUiEffectRunner> | undefined
  const dispatchBackgroundStop = <A, E>(label: string, effect: Effect.Effect<A, E>): void => {
    if (deps.forkBackgroundEffect) {
      deps.forkBackgroundEffect(label, effect)
      return
    }
    if (!fallbackStopRunner) {
      fallbackStopRunner = createUiEffectRunner()
    }
    fallbackStopRunner.runFireAndForget(label, effect)
  }

  const executeWithHooks = (
    rawArgs: string,
    _context: WorkspaceToolContext,
    hooks: SubagentRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (deps.getDepth() >= 1) {
        return {
          ok: false,
          preview: "nested delegation blocked",
          content:
            "Subagent recursion blocked: child subagents cannot spawn nested subagents (max depth = 1). Complete the task directly with your workspace tools."
        }
      }
      const parsed = Schema.decodeOption(AgentToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(parsed)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type` ('explore' | 'plan' | 'general' | 'fork' | 'verify' | 'past_chat'), `model` (string), `max_turns` (optional positive number; omit for unlimited), `isolation` ('worktree')."
        }
      }
      const args = parsed.value
      const requestedType = (args.subagent_type ?? "general").trim()
      const customProfiles = deps.getCustomAgentProfiles?.() ?? []
      const customProfile = customProfiles.find(
        (p) => p.name.toLowerCase() === requestedType.toLowerCase()
      )
      if (!customProfile && !isBuiltInSubagentType(requestedType)) {
        const available = [...BUILTIN_SUBAGENT_TYPES, ...customProfiles.map((p) => p.name)].join(
          ", "
        )
        return {
          ok: false,
          preview: "unknown subagent_type",
          content: `Unknown subagent_type '${requestedType}'. Available profiles: ${available}.`
        }
      }
      const subagentType: SubagentType = customProfile ? customProfile.name : requestedType
      const maxTurns = clampMaxTurns(args.max_turns)
      const parentEndpoint = deps.getEndpoint()
      const parentForkSnapshot: PsionicParentForkSnapshot | undefined =
        hooks.parentForkSnapshot ?? deps.getParentForkSnapshot?.()
      if (
        subagentType === "fork" &&
        parentForkSnapshot &&
        isForkChildSession(parentForkSnapshot.messages)
      ) {
        return {
          ok: false,
          preview: "fork recursion blocked",
          content: `Subagent fork recursion blocked: current session already carries ${FORK_CHILD_LINEAGE_TAG}. Complete the task directly without spawning another forked subagent.`
        }
      }
      if (args.run_in_background === true && isBackgroundSubagentAdmissionPaused()) {
        return {
          ok: false,
          preview: "paused (CRITICAL memory pressure)",
          content:
            "Background subagent admission is temporarily paused because host unified-memory pressure is CRITICAL. Wait for active background tasks to finish or run the task in the foreground."
        }
      }
      const delegationHost = delegatesCapabilities.delegatesEnabled
        ? deps.delegationHost
        : undefined
      const fallbackResolvedEndpoint = resolveSubagentEndpoint(
        args.model ?? customProfile?.model,
        parentEndpoint,
        deps.getCatalog(),
        {
          defaultSubagentModel: deps.getDefaultSubagentModel?.(),
          cloudAuth: deps.getCloudAuth?.(),
          mode: deps.getMode()
        }
      )
      if (!delegationHost && !fallbackResolvedEndpoint.ok) {
        return {
          ok: false,
          preview: "model unavailable",
          content: fallbackResolvedEndpoint.error
        }
      }
      const initialEndpoint: ChatEndpoint = fallbackResolvedEndpoint.ok
        ? fallbackResolvedEndpoint.endpoint
        : parentEndpoint
      subagentSequence += 1
      const dispatchSequence = subagentSequence
      const startedAt = Date.now()
      const parentTurnNumber =
        deps.getTurnNumber?.() ??
        (deps.taskRuntime && deps.taskRuntime.getCurrentTurnNumber() > 0
          ? deps.taskRuntime.getCurrentTurnNumber()
          : undefined)
      const subagentId = makeAgentId(`subagent-${dispatchSequence}`)
      const parentCwd = deps.getCwd()
      const mode = deps.getMode()
      const parentPermissionMode = deps.getPermissionMode?.() ?? "auto"
      const childPermissionMode = enforcePermissionFloor(
        parentPermissionMode,
        customProfile?.permissionMode
      )
      const effectiveEffort = resolveSubagentReasoningEffort(
        args.reasoning_effort ?? customProfile?.effort,
        deps.getParentReasoningEffort?.() ?? DEFAULT_REASONING_EFFORT,
        deps.getDefaultSubagentEffort?.()
      )
      const wrappedApprovalForChild = (
        signal?: AbortSignal
      ): StructuredToolApprovalHandler | undefined =>
        deps.wrapApprovalHandler
          ? deps.wrapApprovalHandler({
              workerId: subagentId,
              workerName: args.description,
              leaderHandler: hooks.onApprovalRequest,
              signal
            })
          : hooks.onApprovalRequest

      let worktreeHandle: IsolatedWorktreeHandle | undefined
      let worktreeGateNote: string | undefined
      if (args.isolation === "worktree") {
        const created = createIsolatedWorktree({ parentCwd, subagentId })
        if (!created.ok) {
          return { ok: false, preview: "worktree unavailable", content: created.error }
        }
        worktreeHandle = created.worktree
        if (worktreeHandle.setupScriptGate.decision === "ask_approval") {
          const setupApprovalHandler = wrappedApprovalForChild(hooks.signal)
          if (setupApprovalHandler && worktreeHandle.setupScriptCommand) {
            const decision = yield* Effect.promise(() =>
              setupApprovalHandler({
                toolName: "worktree_setup",
                summary: `Approve .coder/worktree.json setup script (${worktreeHandle!.setupScriptGate.scriptSha256?.slice(0, 12) ?? "unverified"})`,
                rawArgs: JSON.stringify({
                  repoRoot: worktreeHandle!.repoRoot,
                  scriptCommand: worktreeHandle!.setupScriptCommand,
                  scriptSha256: worktreeHandle!.setupScriptGate.scriptSha256
                }),
                workerId: subagentId,
                workerName: args.description
              })
            )
            if (toLegacyToolApprovalDecision(decision) === "deny") {
              worktreeGateNote =
                "Repository .coder/worktree.json setup script was denied by user and skipped."
            }
          } else {
            worktreeGateNote =
              "Repository .coder/worktree.json setup script requires approval and was not auto-executed."
          }
        }
      }

      const effectiveCwd = worktreeHandle?.childCwd ?? parentCwd
      const dynamicTools = deps.getDynamicTools?.() ?? []
      const childTools = selectSubagentTools(deps.getBaseTools(), subagentType, dynamicTools, {
        customProfile,
        allowedToolsOverride: hooks.allowedToolsOverride
      })
      const inheritedSkills =
        deps.getSkills?.() ?? discoverAllSkills(effectiveCwd, { homeDir: deps.getHomeDir?.() })
      const sessionsDir = resolveSessionsDir(deps.getHomeDir?.())
      const parentMcpManager = deps.getMcpManager?.()
      const parentAskHandler = deps.getAskUserQuestionHandler?.()
      let localChildProxySession: SubagentMcpProxySession | undefined
      let localChildMcpManager: McpManager | undefined
      if (
        parentMcpManager &&
        parentMcpManager.hasProxyableHttpServers(customProfile?.mcpServers)
      ) {
        localChildProxySession = yield* Effect.promise(() =>
          parentMcpManager.mintSubagentMcpProxySession({
            sessionId: deps.getSessionId?.(),
            subagentId,
            allowedServerNames: customProfile?.mcpServers
          })
        )
      }

      const buildChildSessionForEndpoint = (
        targetEndpoint: ChatEndpoint,
        targetEffort: ReasoningEffortProfile
      ): {
        readonly session: SubagentSessionLike
        readonly forkMode: ForkContextMode | undefined
        readonly childPrompt: string
        readonly sidechain: SubagentSidechainTranscript | undefined
        readonly systemPrompt: string
      } => {
        let sp: string
        let ih: ReadonlyArray<ChatMessage> | undefined
        let cp = args.prompt
        let fm: ForkContextMode | undefined
        if (subagentType === "fork" && !customProfile && parentForkSnapshot) {
          const builtFork = buildPsionicForkContext({
            parentSnapshot: parentForkSnapshot,
            childEndpoint: targetEndpoint,
            childDirectivePrompt: args.prompt,
            forkTurns: args.fork_turns,
            worktreeNotice: worktreeHandle?.worktreeNotice
          })
          fm = builtFork.mode
          ih = builtFork.initialHistory
          cp = builtFork.childPrompt
          sp =
            builtFork.mode === "same_model_cache_exact" && builtFork.systemPrompt !== undefined
              ? builtFork.systemPrompt
              : buildSubagentSystemPrompt({
                  subagentType,
                  customProfile,
                  description: args.description,
                  cwd: effectiveCwd,
                  endpoint: targetEndpoint,
                  mode,
                  reasoningEffort: targetEffort,
                  tools: childTools,
                  evidenceBriefing: deps.getEvidenceBriefing?.(),
                  sessionsDir,
                  worktreeNotice: worktreeHandle?.worktreeNotice,
                  includeAssignedTask: false
                })
        } else {
          sp = buildSubagentSystemPrompt({
            subagentType,
            customProfile,
            description: args.description,
            cwd: effectiveCwd,
            endpoint: targetEndpoint,
            mode,
            reasoningEffort: targetEffort,
            tools: childTools,
            evidenceBriefing: deps.getEvidenceBriefing?.(),
            sessionsDir,
            worktreeNotice: worktreeHandle?.worktreeNotice,
            includeAssignedTask: false
          })
        }
        const parentTranscript = deps.getParentTranscript?.()
        const sc: SubagentSidechainTranscript | undefined = parentTranscript
          ? createSubagentSidechainTranscript({
              parentTranscriptFilePath: parentTranscript.filePath,
              parentSessionId: parentTranscript.sessionId,
              subagentId,
              subagentType,
              description: args.description,
              cwd: effectiveCwd,
              endpoint: targetEndpoint,
              reasoningEffort: targetEffort,
              permissionMode: childPermissionMode,
              forkMode: fm,
              worktreePath: worktreeHandle?.worktreePath
            })
          : undefined
        const combinedAllowedPolicy =
          hooks.allowedToolsOverride && hooks.allowedToolsOverride.length > 0
            ? hooks.allowedToolsOverride
            : customProfile?.allowedTools
        const session = deps.createChildSession({
          endpoint: targetEndpoint,
          systemPrompt: sp,
          catalog: deps.getCatalog(),
          mode,
          reasoningEffort: targetEffort,
          permissionMode: childPermissionMode,
          tools: childTools,
          skills: inheritedSkills,
          initialHistory: ih,
          transcript: sc?.writer,
          worktreeRoot: worktreeHandle?.worktreePath,
          subagentType,
          ...(combinedAllowedPolicy !== undefined
            ? { allowedToolsPolicy: combinedAllowedPolicy }
            : {}),
          ...(customProfile?.disallowedTools !== undefined
            ? { disallowedToolsPolicy: customProfile.disallowedTools }
            : {}),
          ...(customProfile?.memoryScope !== undefined
            ? { memoryScope: customProfile.memoryScope }
            : {}),
          cwd: effectiveCwd,
          maxToolRounds: maxTurns,
          depth: deps.getDepth() + 1
        })
        if (localChildProxySession && localChildProxySession.childEphemeralServers.length > 0) {
          localChildMcpManager = new McpManager({
            cwd: effectiveCwd,
            homeDir: deps.getHomeDir?.(),
            env: localChildProxySession.sanitizeChildEnv(process.env),
            ephemeralServers: localChildProxySession.childEphemeralServers,
            strictMcpConfig: true
          })
          ;(session as { attachMcpManager?: (m: McpManager) => void }).attachMcpManager?.(
            localChildMcpManager
          )
        }
        if (parentAskHandler) {
          ;(
            session as { setAskUserQuestionHandler?: (h: AskUserQuestionHandler) => void }
          ).setAskUserQuestionHandler?.(parentAskHandler)
        }
        return { session, forkMode: fm, childPrompt: cp, sidechain: sc, systemPrompt: sp }
      }

      let childSession: SubagentSessionLike
      let childPrompt = args.prompt
      let forkMode: ForkContextMode | undefined
      let sidechain: SubagentSidechainTranscript | undefined
      let seedTargetEndpoint: ChatEndpoint | undefined
      let seedSystemPrompt = ""
      let activeEndpoint: ChatEndpoint | undefined = initialEndpoint
      let activeModelName = initialEndpoint.model
      let activeEffort: ReasoningEffortProfile = effectiveEffort
      let activeHarness: string | undefined
      let activeBillingSource: string | undefined
      let fallbackNotice: string | undefined
      let quotaNotice: string | undefined
      let getExternalSessionId: (() => string | undefined) | undefined
      let getEstimatedUsd: (() => number) | undefined
      let releaseHarness: (() => Effect.Effect<void>) | undefined

      if (delegationHost) {
        const requestedHarness =
          "harness" in args && typeof args.harness === "string" ? args.harness : undefined
        const requestedTier =
          "tier" in args &&
          (args.tier === "easy" || args.tier === "standard" || args.tier === "escalate")
            ? args.tier
            : undefined
        const resumeId =
          "resume" in args && typeof args.resume === "string" ? args.resume.trim() : undefined
        const resumeExternalSessionId = resumeId
          ? (delegationHost.lookupExternalSessionId(resumeId) ?? resumeId)
          : undefined
        const dispatched = yield* delegationHost.dispatchSubagent({
          subagentId,
          subagentType,
          customProfile,
          description: args.description,
          prompt: args.prompt,
          requestedHarness,
          requestedModel: args.model ?? customProfile?.model ?? deps.getDefaultSubagentModel?.(),
          requestedEffort: args.reasoning_effort ?? customProfile?.effort,
          tier: requestedTier,
          resumeExternalSessionId,
          cwd: effectiveCwd,
          worktreePath: worktreeHandle?.worktreePath,
          worktreeNotice: worktreeHandle?.worktreeNotice,
          permissionMode: childPermissionMode,
          maxTurns,
          parentForkSnapshot,
          forkTurns: args.fork_turns,
          evidenceBriefing: deps.getEvidenceBriefing?.(),
          onApprovalRequest: hooks.onApprovalRequest,
          onAskUserQuestion: parentAskHandler,
          mcpManager: parentMcpManager,
          allowedMcpServerNames: customProfile?.mcpServers,
          createLocalChildSession: ({ endpoint, effort }) => {
            const built = buildChildSessionForEndpoint(endpoint, effort)
            forkMode = built.forkMode
            childPrompt = built.childPrompt
            sidechain = built.sidechain
            seedTargetEndpoint = endpoint
            seedSystemPrompt = built.systemPrompt
            activeEndpoint = endpoint
            return built.session
          },
          createCloudChildSession: ({ endpoint, effort }) => {
            const built = buildChildSessionForEndpoint(endpoint, effort)
            forkMode = built.forkMode
            childPrompt = built.childPrompt
            sidechain = built.sidechain
            seedTargetEndpoint = endpoint
            seedSystemPrompt = built.systemPrompt
            activeEndpoint = undefined
            return built.session
          }
        })
        if (!dispatched.ok) {
          if (worktreeHandle) {
            finalizeIsolatedWorktree(worktreeHandle)
          }
          localChildMcpManager?.disconnectAll()
          localChildProxySession?.revoke()
          return { ok: false, preview: "delegation unavailable", content: dispatched.error }
        }
        childSession = dispatched.session
        activeHarness = dispatched.harness
        activeModelName = dispatched.model
        activeEffort = dispatched.effort
        activeBillingSource = dispatched.billingSource
        activeEndpoint = dispatched.localEndpoint
        fallbackNotice = dispatched.fallbackNotice
        quotaNotice = dispatched.quotaNotice
        getExternalSessionId = dispatched.getExternalSessionId
        getEstimatedUsd = dispatched.getEstimatedUsd
        releaseHarness = dispatched.release
        if (fallbackNotice) {
          const cleanNotice = sanitizeSubagentProgressLine(fallbackNotice)
          hooks.onSubagentProgress?.({
            subagentId: String(subagentId),
            subagentType,
            model: activeModelName,
            round: 1,
            phase: "status",
            detail: cleanNotice,
            toolCount: 0,
            elapsedMs: Math.max(0, Date.now() - startedAt)
          })
          hooks.onProgress?.(cleanNotice)
        }
        if (!sidechain) {
          const parentTranscript = deps.getParentTranscript?.()
          if (parentTranscript) {
            sidechain = createSubagentSidechainTranscript({
              parentTranscriptFilePath: parentTranscript.filePath,
              parentSessionId: parentTranscript.sessionId,
              subagentId,
              subagentType,
              description: args.description,
              cwd: effectiveCwd,
              endpoint: {
                provider: activeHarness,
                protocol: "openai",
                baseUrl: `harness://${activeHarness}`,
                model: activeModelName
              },
              reasoningEffort: activeEffort,
              permissionMode: childPermissionMode,
              worktreePath: worktreeHandle?.worktreePath
            })
          }
        }
      } else {
        const built = buildChildSessionForEndpoint(initialEndpoint, effectiveEffort)
        childSession = built.session
        forkMode = built.forkMode
        childPrompt = built.childPrompt
        sidechain = built.sidechain
        seedTargetEndpoint = initialEndpoint
        seedSystemPrompt = built.systemPrompt
        activeEndpoint = initialEndpoint
        activeModelName = initialEndpoint.model
        activeEffort = effectiveEffort
      }

      const purposeSummary = condensePurposeSummary(args.description, args.prompt)
      const selectedSummary = activeEndpoint
        ? selectSubagentSummaryEndpoint({
            subagentEndpoint: activeEndpoint,
            catalog: deps.getCatalog(),
            mode,
            cloudAuth: deps.getCloudAuth?.()
          })
        : undefined
      const record: SubagentRecord = deps.registry
        ? deps.registry.createRecord({
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: activeModelName,
            ...(activeHarness ? { harness: activeHarness } : {}),
            ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
            ...(quotaNotice ? { quotaNotice } : {}),
            reasoningEffort: activeEffort,
            permissionMode: childPermissionMode,
            forkMode,
            sidechainTranscriptPath: sidechain?.jsonlPath,
            sidechainMetaPath: sidechain?.metaPath,
            worktreePath: worktreeHandle?.worktreePath,
            startTime: startedAt,
            startedAtMs: startedAt,
            ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
            dispatchSequence,
            status: "running",
            progressSummary: args.description,
            session: childSession,
            endpoint: activeEndpoint,
            summaryEndpoint: selectedSummary?.endpoint,
            summarySingleSlot: selectedSummary?.singleSlotLocal
          })
        : {
            id: subagentId,
            subagentType,
            description: args.description,
            purposeSummary,
            activitySummary: "Starting up",
            prompt: args.prompt,
            model: activeModelName,
            ...(activeHarness ? { harness: activeHarness } : {}),
            ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
            ...(quotaNotice ? { quotaNotice } : {}),
            reasoningEffort: activeEffort,
            permissionMode: childPermissionMode,
            forkMode,
            sidechainTranscriptPath: sidechain?.jsonlPath,
            sidechainMetaPath: sidechain?.metaPath,
            worktreePath: worktreeHandle?.worktreePath,
            startTime: startedAt,
            startedAtMs: startedAt,
            ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
            dispatchSequence,
            status: "running",
            progressSummary: args.description,
            toolCount: 0,
            tokenCount: 0,
            dismissed: false,
            entries: [],
            abortController: createChildAbortController(),
            session: childSession,
            endpoint: activeEndpoint,
            summaryEndpoint: selectedSummary?.endpoint,
            summarySingleSlot: selectedSummary?.singleSlotLocal
          }

      const drainChildSessionResourcesEffect = (): Effect.Effect<void> => {
        localChildMcpManager?.disconnectAll()
        localChildProxySession?.revoke()
        const childTaskRt = (
          childSession as {
            readonly getTaskRuntime?: () => { readonly disposeEffect?: () => Effect.Effect<void> }
          }
        ).getTaskRuntime?.()
        const drainTasks = childTaskRt?.disposeEffect
          ? childTaskRt.disposeEffect().pipe(Effect.ignore)
          : Effect.void
        const drainHarness = releaseHarness
          ? releaseHarness().pipe(Effect.catchCause(() => Effect.void))
          : Effect.void
        return Effect.all([drainTasks, drainHarness], { discard: true })
      }
      record.onDrainEffect = drainChildSessionResourcesEffect

      if (deps.onSubagentStart) {
        yield* deps.onSubagentStart({
          subagentId,
          subagentType,
          description: args.description,
          model: activeModelName,
          permissionMode: childPermissionMode,
          cwd: effectiveCwd,
          ...(sidechain?.jsonlPath !== undefined ? { sidechainPath: sidechain.jsonlPath } : {})
        })
      }

      const subagentService = deps.getSubagentServiceEffect
        ? yield* deps.getSubagentServiceEffect()
        : undefined

      const makePrefixSeedBeforeTurn = (
        turnSignal: AbortSignal | undefined
      ): (() => Effect.Effect<void>) | undefined => {
        if (
          !seedTargetEndpoint ||
          forkMode === "same_model_cache_exact" ||
          seedTargetEndpoint.protocol === "anthropic" ||
          seedTargetEndpoint.maxSlots === 1 ||
          supportsMaxNewTokensZeroPrefixSeed(seedTargetEndpoint, deps.getCatalog()) === false
        ) {
          return undefined
        }
        const sessionCandidate = childSession as SubagentSessionLike & {
          readonly getSystemPrompt?: () => string
          readonly getTools?: () => ReadonlyArray<WorkspaceTool>
          readonly getToolSurfaceMode?: () => ToolSurfaceMode
        }
        const isRealChildSession = typeof sessionCandidate.getSystemPrompt === "function"
        const effectiveFetch = hooks.fetchImpl ?? (isRealChildSession ? fetch : undefined)
        if (!effectiveFetch) return undefined
        const targetEp = seedTargetEndpoint
        return () =>
          Effect.promise(async () => {
            const effectiveSystem =
              typeof sessionCandidate.getSystemPrompt === "function"
                ? sessionCandidate.getSystemPrompt()
                : seedSystemPrompt
            const assembledChildTools =
              typeof sessionCandidate.getTools === "function"
                ? partitionToolSurface(sessionCandidate.getTools(), {
                    surfaceMode:
                      typeof sessionCandidate.getToolSurfaceMode === "function"
                        ? sessionCandidate.getToolSurfaceMode()
                        : "all",
                    goalActive: false,
                    rsiActive: false,
                    persistentActive: false,
                    coordinatorActive: false,
                    stableLocalSurface: isLocalPsionicMetalEndpoint(targetEp),
                    depth: deps.getDepth() + 1
                  }).alwaysVisible
                : childTools
            const wireTools = toWireToolDefinitions(assembledChildTools)
            await coalesceAndSeedSubagentPrefix({
              endpoint: targetEp,
              systemPrompt: effectiveSystem,
              wireTools,
              reasoningEffort: activeEffort,
              fetchImpl: effectiveFetch,
              catalog: deps.getCatalog(),
              sessionId: _context.sessionId,
              signal: turnSignal
            })
          })
      }

      const executeViaSubagentService = (runHooks: SubagentRuntimeHooks) =>
        Effect.gen(function* () {
          if (!subagentService) {
            return yield* streamIntoSubagentRecord(
              record,
              childPrompt,
              deps.registry,
              runHooks,
              makePrefixSeedBeforeTurn(runHooks.signal)
            )
          }
          const parentSessionId =
            deps.getSessionId?.() ?? String(_context.sessionId ?? "psionic-session")
          const targetEp = activeEndpoint ?? parentEndpoint
          let streamedForensics:
            | {
                readonly inputTokens: number
                readonly cachedInputTokens: number
                readonly outputTokens: number
                readonly midTurnCompacts: number
              }
            | undefined
          const svcRes = yield* subagentService.runSubagent({
            parentSessionId,
            ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
            startedAtMs: startedAt,
            agent: subagentType,
            prompt: childPrompt,
            description: args.description,
            cwd: effectiveCwd,
            baseUrl: targetEp.baseUrl,
            model: activeModelName,
            provider: targetEp.provider,
            protocol: targetEp.protocol,
            apiKey: targetEp.apiKey,
            headers: targetEp.headers,
            reasoningEffort: activeEffort,
            permissionFloor: (childPermissionMode === "manual"
              ? "ask"
              : childPermissionMode === "plan"
                ? "dontAsk"
                : childPermissionMode) as EnginePermissionMode,
            tools: childTools,
            maxRounds: maxTurns,
            signal: runHooks.signal,
            fetchImpl: runHooks.fetchImpl,
            manageForegroundDirectly: true,
            customChildExecution: ({ signal }) =>
              streamIntoSubagentRecord(
                record,
                childPrompt,
                deps.registry,
                { ...runHooks, signal },
                makePrefixSeedBeforeTurn(signal)
              ).pipe(
                Effect.map((streamed) => {
                  streamedForensics = {
                    inputTokens: streamed.inputTokens,
                    cachedInputTokens: streamed.cachedInputTokens,
                    outputTokens: streamed.outputTokens,
                    midTurnCompacts: streamed.midTurnCompacts
                  }
                  return {
                    text: streamed.finalText,
                    ok: streamed.ok,
                    ...(streamed.error !== undefined ? { error: streamed.error } : {}),
                    mutated: streamed.mutated,
                    toolsExecuted: streamed.turnTools,
                    usage: {
                      inputTokens: streamed.inputTokens > 0 ? streamed.inputTokens : streamed.turnTokens,
                      outputTokens: streamed.outputTokens,
                      ...(streamed.cachedInputTokens > 0
                        ? { cachedInputTokens: streamed.cachedInputTokens }
                        : {})
                    }
                  }
                })
              )
          })
          return {
            ok: svcRes.ok ?? true,
            ...(svcRes.error !== undefined ? { error: svcRes.error } : {}),
            finalText: svcRes.text,
            mutated: svcRes.mutated ?? false,
            turnTools: svcRes.toolsExecuted,
            turnTokens: (svcRes.usage?.inputTokens ?? 0) + (svcRes.usage?.outputTokens ?? 0),
            inputTokens: streamedForensics?.inputTokens ?? svcRes.usage?.inputTokens ?? 0,
            cachedInputTokens:
              streamedForensics?.cachedInputTokens ?? svcRes.usage?.cachedInputTokens ?? 0,
            outputTokens: streamedForensics?.outputTokens ?? svcRes.usage?.outputTokens ?? 0,
            midTurnCompacts: streamedForensics?.midTurnCompacts ?? 0
          }
        })

      let flushedUsdWatermark = 0
      const flushSubagentSpend = (): void => {
        const estimatedUsd = getEstimatedUsd?.()
        if (estimatedUsd !== undefined && Number.isFinite(estimatedUsd) && estimatedUsd > 0) {
          record.estimatedUsd = Math.max(record.estimatedUsd ?? 0, estimatedUsd)
          const delta = estimatedUsd - flushedUsdWatermark
          if (delta > 0) {
            flushedUsdWatermark = estimatedUsd
            delegationHost?.recordSubagentSpendUsd(delta)
          }
        }
      }

      const finalizeSubagentResult = Effect.fnUntraced(function* (runResult: {
        readonly ok: boolean
        readonly error?: string | undefined
        readonly finalText: string
        readonly mutated: boolean
        readonly turnTools: number
        readonly turnTokens: number
        readonly inputTokens?: number | undefined
        readonly cachedInputTokens?: number | undefined
        readonly outputTokens?: number | undefined
        readonly midTurnCompacts?: number | undefined
      }) {
        const durationMs = Date.now() - startedAt
        flushSubagentSpend()
        const extId = getExternalSessionId?.()
        if (extId) {
          record.externalSessionId = extId
          delegationHost?.rememberExternalSessionId(subagentId, extId)
        }
        if (releaseHarness) {
          yield* releaseHarness().pipe(Effect.catchCause(() => Effect.void))
        }
        localChildMcpManager?.disconnectAll()
        localChildProxySession?.revoke()
        const cloudTotals = childSession.getCloudUsageTotals?.()
        const exportStats = childSession.getExportStats?.()
        const sidechainSummary = sidechain?.getForensicsSummary()
        const totalInTok = Math.max(
          sidechainSummary?.inputTokens ?? 0,
          cloudTotals?.inputTokens ?? 0,
          exportStats?.totalInputTokens ?? 0,
          runResult.inputTokens ?? 0
        )
        const cachedInTok = Math.min(
          totalInTok,
          Math.max(
            sidechainSummary?.cachedInputTokens ?? 0,
            cloudTotals?.cachedInputTokens ?? 0,
            childSession.getCachedInputTokens?.() ?? 0,
            runResult.cachedInputTokens ?? 0
          )
        )
        const totalOutTok = Math.max(
          sidechainSummary?.outputTokens ?? 0,
          cloudTotals?.outputTokens ?? 0,
          exportStats?.totalOutputTokens ?? 0,
          runResult.outputTokens ?? 0
        )
        const cacheHitPct = computeRoundCacheHitPct(totalInTok, cachedInTok)
        const midTurnCompacts = Math.max(
          sidechainSummary?.midTurnCompacts ?? 0,
          childSession.getMidTurnCompacts?.() ?? 0,
          runResult.midTurnCompacts ?? 0
        )
        if (
          sidechain &&
          (sidechainSummary?.roundUsageCount ?? 0) === 0 &&
          (totalInTok > 0 || totalOutTok > 0)
        ) {
          sidechain.writer.recordRoundUsage?.({
            turn: 1,
            round: 1,
            model: activeModelName,
            provider: activeHarness ?? activeEndpoint?.provider ?? "unknown",
            inputTokens: totalInTok,
            cachedInputTokens: cachedInTok,
            outputTokens: totalOutTok,
            cacheHitPct
          })
        }
        sidechain?.writer.flushSync()
        if (deps.onSubagentStop) {
          yield* deps
            .onSubagentStop({
              subagentId,
              subagentType,
              status: record.status,
              ok: runResult.ok,
              durationMs,
              toolCount: runResult.turnTools,
              tokenCount: runResult.turnTokens,
              cwd: effectiveCwd,
              ...(sidechain?.jsonlPath !== undefined ? { sidechainPath: sidechain.jsonlPath } : {}),
              ...(runResult.error !== undefined ? { error: runResult.error } : {})
            })
            .pipe(Effect.catchCause(() => Effect.void))
        }
        let worktreeSummary: IsolatedWorktreeFinalizeResult | undefined
        if (worktreeHandle) {
          worktreeSummary = finalizeIsolatedWorktree(worktreeHandle)
          record.worktreeRemoved = worktreeSummary.removed
          if (worktreeSummary.removed) {
            record.worktreePath = undefined
          }
        }
        sidechain?.writeMeta({
          status: record.status,
          endedAt: new Date(record.endTime ?? Date.now()).toISOString(),
          durationMs,
          toolCount: runResult.turnTools,
          tokenCount: runResult.turnTokens,
          inputTokens: totalInTok,
          cachedInputTokens: cachedInTok,
          outputTokens: totalOutTok,
          cacheHitPct,
          midTurnCompacts,
          ...(activeHarness ? { harness: activeHarness } : {}),
          ...(activeBillingSource ? { billingSource: activeBillingSource } : {}),
          ...(record.estimatedUsd !== undefined ? { estimatedUsd: record.estimatedUsd } : {}),
          ...(record.externalSessionId ? { externalSessionId: record.externalSessionId } : {}),
          worktreePath: worktreeSummary?.removed ? undefined : worktreeHandle?.worktreePath,
          worktreeRemoved: worktreeSummary?.removed,
          ...(runResult.error ? { error: runResult.error } : {})
        })
        if (!runResult.ok) {
          return {
            ok: false,
            mutated: worktreeHandle ? false : runResult.mutated,
            preview: `${record.status === "stopped" ? "stopped" : "failed"} after ${formatToolCount(runResult.turnTools)}`,
            content: `Subagent ${subagentId} (${subagentType}: ${args.description}) ${record.status}: ${runResult.error ?? "interrupted"}`
          } satisfies WorkspaceToolOutput
        }
        let boundedReport: string
        if (runResult.finalText.length > MAX_SUBAGENT_RESULT_CHARS) {
          boundedReport = `${runResult.finalText.slice(0, MAX_SUBAGENT_RESULT_CHARS)}\n…[truncated ${runResult.finalText.length - MAX_SUBAGENT_RESULT_CHARS} chars]`
        } else if (runResult.finalText.length > 0) {
          boundedReport = runResult.finalText
        } else {
          boundedReport = "(subagent returned an empty response)"
        }
        const extraBlocks: Array<string> = []
        if (worktreeSummary) {
          if (worktreeSummary.changed) {
            extraBlocks.push(
              [
                `<worktree_changes path="${worktreeSummary.worktreePath}" branch="${worktreeSummary.branchLabel}" head="${worktreeSummary.headSha}">`,
                worktreeSummary.diffSummary,
                "</worktree_changes>"
              ].join("\n")
            )
          } else {
            extraBlocks.push(
              `<worktree_cleanup removed="${worktreeSummary.removed}" reason="no_changes"/>`
            )
          }
        }
        if (worktreeGateNote) {
          extraBlocks.push(`<worktree_setup_gate>${worktreeGateNote}</worktree_setup_gate>`)
        }
        if (fallbackNotice) {
          extraBlocks.push(`<delegation_fallback>${fallbackNotice}</delegation_fallback>`)
        }
        const tokenPart =
          runResult.turnTokens > 0 ? ` · ${runResult.turnTokens.toLocaleString("en-US")} tok` : ""
        const wtPart = worktreeSummary?.changed ? " · worktree" : ""
        const preview = `${formatToolCount(runResult.turnTools)}${tokenPart}${wtPart}`
        const worktreeAttr = worktreeSummary?.changed
          ? ` worktree_path="${worktreeSummary.worktreePath}"`
          : ""
        const forkAttr = forkMode ? ` fork_mode="${forkMode}"` : ""
        const harnessAttr = activeHarness ? ` harness="${activeHarness}"` : ""
        const spendAttr =
          record.estimatedUsd !== undefined && record.estimatedUsd > 0
            ? ` usd="${record.estimatedUsd.toFixed(4)}"`
            : ""
        const cacheAttr =
          totalInTok > 0
            ? ` input_tokens="${totalInTok}" cached_tokens="${cachedInTok}" cache_hit_pct="${cacheHitPct.toFixed(1)}"`
            : ""
        const content = [
          `<subagent_result id="${subagentId}" type="${subagentType}" description="${args.description.replaceAll('"', "'")}"${harnessAttr} model="${activeModelName}" reasoning_effort="${activeEffort}" permission_mode="${childPermissionMode}"${forkAttr}${worktreeAttr}${spendAttr}${cacheAttr} tools="${runResult.turnTools}" tokens="${runResult.turnTokens}" duration_ms="${durationMs}">`,
          boundedReport,
          ...extraBlocks,
          "</subagent_result>"
        ].join("\n")
        return {
          ok: true,
          mutated: worktreeHandle ? false : runResult.mutated,
          preview,
          content
        } satisfies WorkspaceToolOutput
      })

      if (args.run_in_background === true) {
        if (!deps.taskRuntime) {
          if (worktreeHandle) {
            finalizeIsolatedWorktree(worktreeHandle)
          }
          return {
            ok: false,
            preview: "background unavailable",
            content: "Error: background subagent execution is not configured in this session."
          }
        }
        let stoppingFromTask = false
        let stoppingFromRecord = false
        const task = deps.taskRuntime.launchEffectTask({
          kind: "local_agent",
          label: `${subagentType}: ${args.description}`,
          ownerAgentId: _context.agentId,
          ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
          startedAtMs: startedAt,
          subagentId,
          onDrainEffect: drainChildSessionResourcesEffect,
          onStop: () => {
            if (stoppingFromRecord) return
            stoppingFromTask = true
            try {
              if (deps.registry) {
                deps.registry.stopOrDismiss(subagentId)
              } else {
                record.status = "stopped"
                record.endTime = Date.now()
                record.activitySummary = undefined
                record.progressSummary = "Stopped"
                record.abortController.abort()
              }
            } finally {
              stoppingFromTask = false
            }
          },
          run: ({ appendOutput, signal }) =>
            Effect.gen(function* () {
              appendOutput(
                `[subagent ${subagentId}] started (${subagentType}: ${args.description})\n`
              )
              const bgHooks: SubagentRuntimeHooks = {
                signal,
                fetchImpl: hooks.fetchImpl,
                onApprovalRequest: wrappedApprovalForChild(signal),
                onSubagentProgress: hooks.onSubagentProgress,
                onProgress: (detail) => {
                  appendOutput(`[progress] ${detail}\n`)
                  hooks.onProgress?.(detail)
                }
              }
              const bgRun = yield* executeViaSubagentService(bgHooks).pipe(
                Effect.ensuring(Effect.sync(flushSubagentSpend))
              )
              const finalized = yield* finalizeSubagentResult(bgRun)
              appendOutput(`${finalized.content}\n`)
              return {
                ok: finalized.ok,
                ...(finalized.ok ? {} : { error: bgRun.error ?? finalized.content })
              }
            })
        })
        record.taskId = task.id
        const runtimeForStop = deps.taskRuntime
        record.onStop = () => {
          if (stoppingFromTask) return
          stoppingFromRecord = true
          try {
            dispatchBackgroundStop(
              "PsionicEngine.Subagent.stopTask",
              runtimeForStop.stopTask(task.id).pipe(Effect.ignore)
            )
          } finally {
            stoppingFromRecord = false
          }
        }
        deps.registry?.notify()
        return {
          ok: true,
          preview: `backgrounded (${task.id})`,
          content: JSON.stringify({
            taskId: task.id,
            agentId: subagentId,
            outputFile: task.outputFile,
            status: "running"
          })
        }
      }

      if (deps.taskRuntime) {
        const taskRuntime = deps.taskRuntime
        const bridgedAbort = new AbortController()
        let promoted = false
        let settled = false
        const promotionDeferred = yield* Deferred.make<WorkspaceToolOutput>()
        const onParentAbort = (): void => {
          if (!promoted) {
            bridgedAbort.abort()
          }
        }
        if (hooks.signal) {
          if (hooks.signal.aborted) {
            bridgedAbort.abort()
          } else {
            hooks.signal.addEventListener("abort", onParentAbort, { once: true })
          }
        }
        const progressLogBuffer: Array<string> = []
        let liveAppendOutput: ((text: string) => void) | undefined
        const fgHooks: SubagentRuntimeHooks = {
          ...hooks,
          signal: bridgedAbort.signal,
          onApprovalRequest: wrappedApprovalForChild(bridgedAbort.signal),
          ...(hooks.onStreamEvent
            ? {
                onStreamEvent: (ev) => {
                  if (!promoted) {
                    hooks.onStreamEvent?.(ev)
                  }
                }
              }
            : {}),
          onSubagentProgress: (ev) => {
            if (!promoted) {
              hooks.onSubagentProgress?.(ev)
            }
          },
          onProgress: (detail) => {
            const line = `[progress] ${detail}\n`
            if (liveAppendOutput) {
              liveAppendOutput(line)
            } else if (progressLogBuffer.length < 128) {
              progressLogBuffer.push(line)
            }
            if (!promoted) {
              hooks.onProgress?.(detail)
            }
          }
        }
        const runFiber = yield* Effect.forkDetach(executeViaSubagentService(fgHooks))
        const unregisterFg = taskRuntime.registerForegroundTask({
          id: `fg-agent-${subagentId}`,
          kind: "local_agent",
          label: `${subagentType}: ${args.description}`,
          ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
          startedAtMs: startedAt,
          ownerAgentId: makeAgentId(_context.agentId),
          abort: () => {
            bridgedAbort.abort()
            record.abortController.abort()
          },
          promote: () => {
            if (settled || promoted) return undefined
            promoted = true
            if (hooks.signal) {
              hooks.signal.removeEventListener("abort", onParentAbort)
            }
            const bgTask = taskRuntime.launchEffectTask({
              kind: "local_agent",
              label: `${subagentType}: ${args.description}`,
              ownerAgentId: _context.agentId,
              ...(parentTurnNumber !== undefined ? { turnNumber: parentTurnNumber } : {}),
              startedAtMs: startedAt,
              subagentId,
              onDrainEffect: () =>
                Effect.all(
                  [
                    Fiber.interrupt(runFiber).pipe(Effect.ignore),
                    drainChildSessionResourcesEffect()
                  ],
                  { discard: true }
                ),
              onStop: () => {
                bridgedAbort.abort()
                record.abortController.abort()
              },
              run: ({ appendOutput }) => {
                liveAppendOutput = appendOutput
                appendOutput(
                  `[subagent ${subagentId}] promoted to background (${subagentType}: ${args.description})\n`
                )
                for (const buffered of progressLogBuffer) {
                  appendOutput(buffered)
                }
                progressLogBuffer.length = 0
                return Fiber.join(runFiber).pipe(
                  Effect.onInterrupt(() => Fiber.interrupt(runFiber).pipe(Effect.ignore)),
                  Effect.flatMap((bgRun) =>
                    finalizeSubagentResult(bgRun).pipe(
                      Effect.map((finalized) => {
                        appendOutput(`${finalized.content}\n`)
                        return {
                          ok: finalized.ok,
                          ...(finalized.ok ? {} : { error: bgRun.error ?? finalized.content })
                        }
                      })
                    )
                  )
                )
              }
            })
            record.taskId = bgTask.id
            deps.registry?.notify()
            Deferred.doneUnsafe(
              promotionDeferred,
              Exit.succeed({
                ok: true,
                preview: `backgrounded (${bgTask.id})`,
                content: JSON.stringify({
                  taskId: bgTask.id,
                  agentId: subagentId,
                  outputFile: bgTask.outputFile,
                  status: "running",
                  promoted: true
                })
              })
            )
            return {
              taskId: bgTask.id,
              kind: "local_agent",
              label: bgTask.label,
              outputFile: bgTask.outputFile,
              status: "running"
            }
          }
        })
        const outcome = yield* Effect.raceFirst(
          Fiber.join(runFiber).pipe(Effect.map((res) => ({ promoted: false as const, res }))),
          Deferred.await(promotionDeferred).pipe(
            Effect.map((output) => ({ promoted: true as const, output }))
          )
        ).pipe(
          Effect.onInterrupt(() =>
            promoted
              ? Effect.sync(flushSubagentSpend)
              : Effect.sync(() => {
                  bridgedAbort.abort()
                  record.abortController.abort()
                  unregisterFg()
                  if (hooks.signal) {
                    hooks.signal.removeEventListener("abort", onParentAbort)
                  }
                }).pipe(
                  Effect.andThen(Fiber.interrupt(runFiber).pipe(Effect.ignore)),
                  Effect.ensuring(Effect.sync(flushSubagentSpend))
                )
          )
        )
        settled = true
        unregisterFg()
        if (hooks.signal) {
          hooks.signal.removeEventListener("abort", onParentAbort)
        }
        if (outcome.promoted) {
          return outcome.output
        }
        return yield* finalizeSubagentResult(outcome.res)
      }

      const runResult = yield* executeViaSubagentService({
        ...hooks,
        onApprovalRequest: wrappedApprovalForChild(hooks.signal)
      }).pipe(Effect.ensuring(Effect.sync(flushSubagentSpend)))
      return yield* finalizeSubagentResult(runResult)
    })

  return {
    name: AGENT_TOOL_NAME,
    description:
      "Delegate a focused subtask to an isolated Psionic Code subagent with its own context window and workspace tools. Use `subagent_type: 'explore'` (read-only) for codebase search/analysis, `'plan'` (read-only) for architecture plans, `'general'` (read/write/shell) for implementation, `'fork'` (cache-exact context fork inheriting parent prompt & history), `'verify'` (independent read+shell verifier, no edits), or `'past_chat'` (read-only transcript archaeologist). Pass `isolation: 'worktree'` to execute inside a temporary Git worktree (auto-removed if unchanged). Multiple `agent` calls in one turn run in parallel.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "Short 3-6 word summary of the delegated task (shown in the TUI tree)."
        },
        prompt: {
          type: "string",
          description:
            "Self-contained task instructions for the subagent, including what evidence or changes to return."
        },
        subagent_type: {
          type: "string",
          description:
            "Subagent profile: built-in ('explore', 'plan', 'general', 'fork', 'verify', 'past_chat') or any custom profile discovered in .agents/agents/*.md (see /agents). Defaults to 'general'."
        },
        model: {
          type: "string",
          description: cloudCapabilities.cloudEnabled
            ? "Optional model override for cloud sessions or explicit cloud escalation (e.g. 'helium' / 'google/gemini-helium', 'neon' / 'google/gemini-4-neon', 'carbon' / 'google/gemini-4-carbon', 'inherit'). Local sessions must omit 'model' or pass 'inherit' for local subagents — delegating from one local model to a different local model is disallowed."
            : "Optional model parameter ('inherit' or omit to use the active local model). Delegating from one local model to a different local model is disallowed."
        },
        reasoning_effort: {
          type: "string",
          description:
            "Optional reasoning level for this subagent: 'off', 'low', 'medium', 'high', 'xhigh', 'auto', or 'inherit'. Omit to use the configured default subagent reasoning effort or inherit the parent session effort.",
          enum: ["off", "low", "medium", "high", "xhigh", "auto", "inherit"]
        },
        max_turns: {
          type: "number",
          description:
            "Optional maximum tool rounds for the subagent. Omit for unlimited rounds (recommended so the subagent finishes its full task)."
        },
        isolation: {
          type: "string",
          description:
            "Optional isolation mode: 'worktree' runs the subagent in a temporary detached Git worktree (kept with diff summary if modified, auto-removed if clean).",
          enum: ["worktree"]
        },
        fork_turns: {
          type: "number",
          description:
            "Optional max trailing parent messages to include when `subagent_type` is `'fork'`."
        },
        run_in_background: {
          type: "boolean",
          description:
            "Optional: launch the subagent asynchronously as a background task and return immediately with { taskId, agentId, outputFile, status: 'running' }."
        },
        ...(delegatesCapabilities.getAgentToolExtraParameters() as Record<string, never>)
      },
      required: ["description", "prompt"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() < 1,
    isConcurrencySafe: () => true,
    isReadOnly: (input) => {
      if (typeof input === "object" && input !== null && "subagent_type" in input) {
        const raw = (input as { readonly subagent_type?: unknown }).subagent_type
        if (typeof raw === "string") {
          const custom = deps
            .getCustomAgentProfiles?.()
            .find((p) => p.name.toLowerCase() === raw.trim().toLowerCase())
          if (custom) {
            return isCustomAgentProfileReadOnly(custom)
          }
          return raw === "explore" || raw === "plan" || raw === "past_chat"
        }
      }
      return false
    },
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(AgentToolArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type`, `model`, `reasoning_effort`, `max_turns`, `isolation` ('worktree')."
        }
      }
      const requested = decoded.value.subagent_type?.trim()
      if (requested) {
        const customProfiles = deps.getCustomAgentProfiles?.() ?? []
        const hasCustom = customProfiles.some(
          (p) => p.name.toLowerCase() === requested.toLowerCase()
        )
        if (!hasCustom && !isBuiltInSubagentType(requested)) {
          const available = [...BUILTIN_SUBAGENT_TYPES, ...customProfiles.map((p) => p.name)].join(
            ", "
          )
          return {
            ok: false,
            error: `Unknown subagent_type '${requested}'. Available profiles: ${available}.`
          }
        }
      }
      return { ok: true }
    },
    summarizeArgs: formatSubagentSummary,
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function isSubagentTool(tool: WorkspaceTool): tool is SubagentWorkspaceTool {
  return tool.name === AGENT_TOOL_NAME && "executeWithHooks" in tool
}
