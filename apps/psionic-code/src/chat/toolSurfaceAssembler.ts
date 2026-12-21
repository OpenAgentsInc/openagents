/**
 * Tool registration, policy/agent/blanket-deny filtering, `partitionToolSurface` deferred proxy
 * wiring, and `WorkspaceToolContext` construction (preserving `allowedRoots` confinement and
 * `ShellOutputWatchdog` / `maxOutputBytes` runaway output protection without host OS sandboxing).
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  buildSubagentSystemPrompt,
  countOutstandingGoalTasks,
  createVerifySubagentTools,
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand,
  parseVerifySubagentVerdict,
  unwrapEffectiveToolTarget,
  type GoalGateCommandOutput,
  type VerifySubagentOutcome,
  type VerifySubagentRequest
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "@openagentsinc/agent/sandbox/hostShellSandbox.ts"
import { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import {
  resetSessionBashCwd,
  setSessionBashCwd,
  toWireToolDefinitions
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { filterToolsByPolicy, type CustomAgentProfile } from "../agents/customProfiles.ts"
import { isToolAllowedInCoordinatorMode } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { AgentId, SessionId } from "../contracts/ids.ts"
import { assembleToolPool, type ToolExecutionContext } from "../contracts/tool.ts"
import type { McpManager } from "../mcp/client.ts"
import type { PluginSessionRuntime } from "../plugins/sessionRuntime.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import type { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  SKILL_LIST_TOOL_NAME,
  createSkillTool,
  expandHomePrefix,
  isSkillTool,
  matchesSkillPaths,
  readSkillBody,
  type DiscoveredSkillEntry,
  type SkillForkInvocationInput,
  type SkillWorkspaceTool
} from "../skills/discovery.ts"
import {
  createDeferredDynamicTools,
  createInHistoryCapabilityDisclosureTools,
  hasDeferredToolSurface,
  parseDeferredToolInvocation,
  partitionToolSurface,
  pinEpochToolCatalog,
  WorkspaceMcpBudget,
  type PinnedEpochToolCatalog,
  type ToolSurfaceMode
} from "../systemone/toolSurface.ts"
import type { CapabilityProvenanceItem, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionTool,
  type AskUserQuestionHandler
} from "../tools/askUserQuestionTool.ts"
import {
  CONFIG_TOOL_NAME,
  createConfigTool,
  type SessionAccentColor
} from "../tools/configTool.ts"
import {
  createTodoTools,
  createWebFetchTool,
  type TodoStore,
  type WebFetchDnsLookup
} from "../tools/extraTools.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { walletCapabilities } from "#capabilities/wallet"
import { buildAdmittedFirstPartySessionTools } from "../plugins/sessionRuntime.ts"
import { createLspTool, LSP_TOOL_NAME, SessionLspBridge } from "../tools/lspTools.ts"
import {
  createMcpResourceTools,
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME
} from "../tools/mcpResourceTools.ts"
import {
  createTaskDagTools,
  SYNTHETIC_OUTPUT_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  type SyntheticOutputWorkspaceTool,
  type TaskDagStore
} from "../tools/taskDagTools.ts"
import {
  createTaskOutputTool,
  createTaskStopTool,
  TASK_OUTPUT_TOOL_NAME,
  TASK_STOP_TOOL_NAME
} from "../tools/taskTools.ts"
import {
  createWebSearchWorkspaceTool,
  WEBSEARCH_TOOL_NAME,
  type CreateWebSearchToolOptions
} from "../tools/webSearchTool.ts"
import {
  FileStateCache,
  validateToolParameters,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolSandboxOptions
} from "../tools/workspaceTools.ts"
import {
  createWorktreeTools,
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
  MainSessionWorktreeManager,
  type ActiveSessionWorktree
} from "../tools/worktreeTools.ts"
import { createGoalTools, type GoalStore } from "./goalMode.ts"
import {
  parsePermissionRuleSpec,
  type AgentPermissionMode,
  type PermissionRule,
  type StructuredToolApprovalHandler
} from "./permissions.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatTurnEvent,
  isLocalPsionicMetalEndpoint,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ExecutionMode,
  type ReasoningEffortProfile
} from "./provider.ts"
import { createRsiTools, type RsiLoopStore } from "./rsiMode.ts"
import type { SubagentSessionFactoryInput, SubagentWorkspaceTool } from "./subagent.ts"
import { toLegacyToolApprovalHandler, type ChatSessionOptions } from "./sessionTypes.ts"
import {
  expandSkillContentWithHooksEffect,
  expandSkillPromptWithHooksEffect
} from "./turnSkillsPipeline.ts"
import type { SessionHooksBridge } from "./sessionHooksBridge.ts"
import type { HookDefinition } from "../hooks/index.ts"

export interface ResolvedPermissionTarget {
  readonly effectiveTool: WorkspaceTool
  readonly effectiveName: string
  readonly effectiveSummary: string
  readonly effectiveRawArgs: string
}

export interface EpochPinnedSurfaceCache {
  sessionEpoch: number
  visibleTools: ReadonlyArray<WorkspaceTool>
  pinnedCatalog: PinnedEpochToolCatalog
}

export interface TurnToolSurface {
  readonly visibleTools: ReadonlyArray<WorkspaceTool>
  readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
  readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
  readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  readonly pinnedCatalogDigest?: string | undefined
}

export interface ContainerExtraToolSlots {
  readonly containerLogsTool: WorkspaceTool | undefined
  readonly containerReadImageTool: WorkspaceTool | undefined
  readonly containerVncScreenshotTool: WorkspaceTool | undefined
  readonly containerVncActionTool: WorkspaceTool | undefined
}

export function parseJsonArgsStrict(
  rawArgs: string
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: {} }
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Expected a JSON object for tool arguments." }
    }
    return { ok: true, value: parsed as Record<string, unknown> }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Malformed JSON arguments: ${detail}` }
  }
}

export function extractToolFilePath(rawArgs: string): string | undefined {
  const parsed = parseJsonArgsStrict(rawArgs)
  if (!parsed.ok) return undefined
  for (const key of [
    "filePath",
    "path",
    "file_path",
    "output_path",
    "notebook_path",
    "notebookPath"
  ]) {
    const val = parsed.value[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

export function validateToolInputStrict(
  tool: WorkspaceTool,
  input: Record<string, unknown>,
  ctx: WorkspaceToolContext
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (tool.validateInput) {
    const customCheck = tool.validateInput(input, ctx)
    if (!customCheck.ok) return customCheck
    if (tool.name !== "todowrite") {
      const paramCheck = validateToolParameters(tool.parameters, input)
      if (!paramCheck.ok) return paramCheck
    }
    return { ok: true }
  }
  return validateToolParameters(tool.parameters, input)
}

export function resolvePermissionTarget(
  call: ChatToolCall,
  tool: WorkspaceTool,
  deferredCandidatePool: ReadonlyArray<WorkspaceTool>,
  toolMap: ReadonlyMap<string, WorkspaceTool>
): ResolvedPermissionTarget {
  return unwrapEffectiveToolTarget({
    call,
    tool,
    deferredCandidatePool,
    toolMap,
    customResolver: (rawArgs, candidates) => parseDeferredToolInvocation(rawArgs, candidates)
  })
}

export function dedupePermissionRules(
  rules: ReadonlyArray<PermissionRule>
): Array<PermissionRule> {
  const seen = new Set<string>()
  const out: Array<PermissionRule> = []
  for (const rule of rules) {
    const pat = rule.pattern?.trim() ?? ""
    const key = `${rule.source}|${rule.behavior}|${rule.toolName}|${pat}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(rule)
  }
  return out
}

export function canonicalizeDirForSession(cwd: string, rawDir: string): string | undefined {
  const trimmed = rawDir.trim()
  if (trimmed.length === 0) return undefined
  const resolved = path.resolve(cwd, expandHomePrefix(trimmed))
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function parseInlineAgentProfiles(
  raw: Readonly<Record<string, unknown>> | undefined
): ReadonlyArray<CustomAgentProfile> {
  if (!raw) return []
  const profiles: Array<CustomAgentProfile> = []
  for (const [rawName, rawSpec] of Object.entries(raw)) {
    const name = rawName.trim()
    if (!name || typeof rawSpec !== "object" || rawSpec === null || Array.isArray(rawSpec)) {
      continue
    }
    const spec = rawSpec as Record<string, unknown>
    const description =
      typeof spec["description"] === "string" && spec["description"].trim().length > 0
        ? spec["description"].trim()
        : `Inline CLI agent '${name}'`
    const systemPrompt =
      typeof spec["prompt"] === "string"
        ? spec["prompt"]
        : typeof spec["systemPrompt"] === "string"
          ? spec["systemPrompt"]
          : ""
    const rawTools = Array.isArray(spec["tools"])
      ? spec["tools"].filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : undefined
    const rawDisallowed = Array.isArray(spec["disallowedTools"])
      ? spec["disallowedTools"].filter(
          (t): t is string => typeof t === "string" && t.trim().length > 0
        )
      : undefined
    const model =
      typeof spec["model"] === "string" && spec["model"].trim().length > 0
        ? spec["model"].trim()
        : undefined
    profiles.push({
      name,
      description,
      systemPrompt,
      filePath: `<cli-agents>:${name}`,
      realPath: `<cli-agents>:${name}`,
      tier: "cli",
      ...(rawTools && rawTools.length > 0 ? { allowedTools: rawTools } : {}),
      ...(rawDisallowed && rawDisallowed.length > 0 ? { disallowedTools: rawDisallowed } : {}),
      ...(model ? { model } : {})
    })
  }
  return profiles
}

export function computeActiveAgentPermissionRules(
  profile: CustomAgentProfile | undefined,
  candidateTools: ReadonlyArray<WorkspaceTool>
): ReadonlyArray<PermissionRule> {
  if (!profile) return []
  const rules: Array<PermissionRule> = []
  for (const rawSpec of profile.disallowedTools ?? []) {
    const parsed = parsePermissionRuleSpec(rawSpec, "deny", "cli")
    if (parsed) rules.push(parsed)
  }
  for (const rawSpec of profile.allowedTools ?? []) {
    const parsed = parsePermissionRuleSpec(rawSpec, "allow", "cli")
    if (parsed) rules.push(parsed)
  }
  if (
    (profile.allowedTools && profile.allowedTools.length > 0) ||
    (profile.mcpServers && profile.mcpServers.length > 0)
  ) {
    const permittedNames = new Set(
      filterToolsByPolicy(candidateTools, {
        allowedTools: profile.allowedTools,
        mcpServers: profile.mcpServers
      }).map((t) => t.name)
    )
    for (const tool of candidateTools) {
      if (!permittedNames.has(tool.name)) {
        rules.push({
          toolName: tool.name,
          behavior: "deny",
          source: "cli"
        })
      }
    }
  }
  return dedupePermissionRules(rules)
}

export function shouldAllowAutoSkillTool(
  resolvedTools: ReadonlyArray<WorkspaceTool>,
  policy: {
    readonly allowedTools?: ReadonlyArray<string> | undefined
    readonly disallowedTools?: ReadonlyArray<string> | undefined
  }
): boolean {
  if (resolvedTools.some((t) => t.name === "skill")) return false
  const dummySkillProbe: WorkspaceTool = {
    name: "skill",
    description: "",
    origin: "builtin",
    parameters: { type: "object", properties: {}, required: [] },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "",
    executeRaw: () => Effect.succeed({ ok: true, preview: "", content: "" })
  }
  return filterToolsByPolicy([dummySkillProbe], policy).length > 0
}

export interface CreateStaticExtraBuiltinsDeps {
  readonly depth: number
  readonly resolvedTools: ReadonlyArray<WorkspaceTool>
  readonly homeDir: string | undefined
  readonly pluginRuntime?: PluginSessionRuntime | undefined
  readonly todoStore: TodoStore
  readonly taskDagStore: TaskDagStore
  readonly syntheticOutputTool: SyntheticOutputWorkspaceTool | undefined
  readonly fileStateCache: FileStateCache
  readonly taskRuntime: TaskRuntime
  readonly worktreeManager: MainSessionWorktreeManager
  readonly cronScheduler: CronScheduler
  readonly sleepWakeupBus: SleepWakeupBus
  readonly goalStore: GoalStore
  readonly rsiStore: RsiLoopStore
  readonly readPdfOptions: CreateReadPdfToolOptions | undefined
  readonly webSearchOptions: CreateWebSearchToolOptions | undefined
  readonly hookFetchImpl: typeof fetch | undefined
  readonly hookLookupImpl: WebFetchDnsLookup | undefined
  readonly getActiveTurnFetchImpl: () => typeof fetch | undefined
  readonly getActiveTurnApprovalHandler?: (() => StructuredToolApprovalHandler | undefined) | undefined
  readonly getPermissionMode?: (() => string) | undefined
  readonly getEndpoint: () => ChatEndpoint
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getCwd: () => string
  readonly getSessionBashCwd: () => string
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly isPersistentMode: () => boolean
  readonly getConfigSnapshot: () => {
    readonly reasoningEffort: ReasoningEffortProfile
    readonly outputStyle: string
    readonly color: SessionAccentColor
    readonly prefersReducedMotion: boolean
    readonly subagentEffort: ReasoningEffortProfile | "inherit"
  }
  readonly getAvailableOutputStyles: () => ReadonlyArray<string>
  readonly runSessionEffectPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>
  readonly onApplyConfigSetting: (
    key: string,
    value: string | boolean
  ) =>
    | { readonly ok: true; readonly value?: string | boolean | undefined }
    | { readonly ok: false; readonly error: string }
  readonly runGoalVerificationCommand?:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  readonly runGoalVerifySubagent?:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
  readonly isToolAllowedByPlugins?: ((toolName: string) => boolean) | undefined
}

const DEFAULT_GOAL_VERIFY_CMD_TIMEOUT_MS = 60_000
const MAX_VERIFY_SUBAGENT_ROUNDS = 8

function executeReadOnlyGoalVerificationCommand(
  command: string,
  cwd: string
): Effect.Effect<GoalGateCommandOutput> {
  const verdict = isVerifyReadOnlyBashCheckCommand(command)
  if (!verdict.allowed) {
    return Effect.succeed({
      ok: false,
      exitCode: 126,
      stdout: "",
      stderr: verdict.reason ?? "Disallowed verification command."
    })
  }
  return Effect.callback((resume) => {
    const child = execFile(
      "/bin/sh",
      ["-lc", command],
      {
        cwd,
        timeout: DEFAULT_GOAL_VERIFY_CMD_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          CI: "1"
        }
      },
      (err, stdout, stderr) => {
        const exitCode =
          err && typeof err.code === "number" ? err.code : err !== null ? 1 : 0
        resume(
          Effect.succeed({
            ok: err === null && exitCode === 0,
            exitCode,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? "")
          })
        )
      }
    )
    return Effect.sync(() => {
      try {
        child.kill("SIGKILL")
      } catch {
        // Ignore terminated child
      }
    })
  })
}

function runSessionReadOnlyVerifySubagent(
  deps: CreateStaticExtraBuiltinsDeps,
  req: VerifySubagentRequest
): Effect.Effect<VerifySubagentOutcome> {
  return Effect.gen(function* () {
    let verifierReadCount = 0
    let verifierBashCheckCount = 0
    const pendingGateReceipts: Array<{
      readonly command: string
      readonly output: GoalGateCommandOutput
    }> = []
    const flushVerifiedGateReceipts = (): void => {
      if (!req.snapshot.isGitRepo) return
      for (const rec of pendingGateReceipts) {
        deps.goalStore.getGateCache().store(req.snapshot.digest, rec.command, rec.output)
      }
    }
    const verifyWatchdog = createSessionShellOutputWatchdog()
    const rawVerifyTools = createVerifySubagentTools({
      confineWorkspace: true,
      allowedRoots: () => deps.getAdditionalDirs(),
      sandbox: {
        ...buildWatchdogOptionsForToolContext({
          homeDir: deps.homeDir,
          additionalDirs: deps.getAdditionalDirs(),
          maxOutputBytes: undefined,
          watchdog: verifyWatchdog,
          forceSandboxEnabled: true
        }),
        enabled: true,
        sandboxNetworkPolicy: "isolated"
      },
      onReadToolExecuted: () => {
        verifierReadCount += 1
      },
      onBashCheckExecuted: (cmd, out) => {
        verifierBashCheckCount += 1
        if (req.snapshot.isGitRepo && isAuthoritativeVerificationCheckCommand(cmd)) {
          pendingGateReceipts.push({
            command: cmd,
            output: {
              ok: out.ok,
              exitCode: out.ok ? 0 : 1,
              stdout: out.ok ? out.content : "",
              stderr: out.ok ? "" : out.content
            }
          })
        }
      }
    })
    const verifyTools = deps.isToolAllowedByPlugins
      ? rawVerifyTools.filter((t) => deps.isToolAllowedByPlugins!(t.name))
      : rawVerifyTools
    const toolMap = new Map<string, WorkspaceTool>(verifyTools.map((t) => [t.name, t]))
    const wireTools = toWireToolDefinitions(verifyTools)
    const endpoint = deps.getEndpoint()
    const verifyFileStateCache = new FileStateCache()
    const verifySessionId = `${req.goal.sessionId}:verify_${crypto.randomBytes(3).toString("hex")}`
    const toolContext: WorkspaceToolContext = {
      cwd: req.cwd,
      sessionId: verifySessionId,
      agentId: "verify",
      model: endpoint.model,
      provider: endpoint.provider,
      endpointBaseUrl: endpoint.baseUrl,
      confineWorkspace: true,
      allowedRoots: () => deps.getAdditionalDirs(),
      persistBashCwd: false,
      fileStateCache: verifyFileStateCache,
      signal: req.signal
    }

    const messages: Array<ChatMessage> = [
      {
        role: "system",
        content: buildSubagentSystemPrompt("verify", req.cwd)
      },
      {
        role: "user",
        content: req.verificationPrompt
      }
    ]

    let lastReply = ""
    for (let round = 0; round < MAX_VERIFY_SUBAGENT_ROUNDS; round += 1) {
      let roundText = ""
      let roundCalls: ReadonlyArray<ChatToolCall> = []
      yield* streamChatTurn(endpoint, messages, {
        tools: wireTools,
        reasoningEffort: "medium",
        homeDir: deps.homeDir,
        retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
        signal: req.signal,
        fetchImpl: deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ChatTurnEvent.guards.Delta(ev)) {
              roundText += ev.text
            } else if (ChatTurnEvent.guards.Done(ev)) {
              if (ev.text.trim().length > 0) {
                roundText = ev.text
              }
              roundCalls = ev.toolCalls ?? []
            }
          })
        )
      )

      lastReply = roundText
      if (roundCalls.length === 0) {
        const verdict = parseVerifySubagentVerdict(roundText)
        if (verdict.passed) {
          flushVerifiedGateReceipts()
        }
        return {
          passed: verdict.passed,
          summary: verdict.summary,
          verifierReadCount,
          verifierBashCheckCount,
          gaps: verdict.gaps
        } satisfies VerifySubagentOutcome
      }

      messages.push({
        role: "assistant",
        content: roundText,
        toolCalls: roundCalls.map((c) => ({ ...c }))
      })

      for (const call of roundCalls) {
        const targetTool = toolMap.get(call.name)
        const out: { readonly ok: boolean; readonly content: string } = targetTool
          ? yield* targetTool.executeRaw(call.arguments, {
              ...toolContext,
              toolCallId: call.id
            })
          : {
              ok: false,
              content: `Tool '${call.name}' is prohibited for read-only 'verify' subagent.`
            }
        messages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: out.content
        })
      }
    }

    const fallbackVerdict = parseVerifySubagentVerdict(lastReply)
    if (fallbackVerdict.passed) {
      flushVerifiedGateReceipts()
    }
    return {
      passed: fallbackVerdict.passed,
      summary: fallbackVerdict.summary,
      verifierReadCount,
      verifierBashCheckCount,
      gaps: fallbackVerdict.gaps
    } satisfies VerifySubagentOutcome
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed<VerifySubagentOutcome>({
        passed: false,
        summary: `Verify subagent failed closed: ${err instanceof Error ? err.message : String(err)}`,
        verifierReadCount: 0,
        verifierBashCheckCount: 0,
        gaps: [`Verify subagent error: ${err instanceof Error ? err.message : String(err)}`]
      })
    )
  )
}

export function createStaticExtraBuiltins(
  deps: CreateStaticExtraBuiltinsDeps
): {
  readonly extraBuiltins: Array<WorkspaceTool>
  readonly getAdmittedFirstPartyTools: () => ReadonlyArray<WorkspaceTool>
} {
  const extraBuiltins: Array<WorkspaceTool> = []
  const getAdmittedFirstPartyTools = (): ReadonlyArray<WorkspaceTool> => {
    const rt = deps.pluginRuntime
    if (!rt || deps.depth !== 0) return []
    return buildAdmittedFirstPartySessionTools({
      getAdmittedSnapshots: () => rt.getAdmittedSnapshots(),
      ensureModSupervisor: () => rt.ensureModSupervisor(),
      withScopedHandleTable: (opts, use) => rt.withScopedHandleTable(opts, use),
      registerSleepSignal: (id, sig) => rt.registerSleepSignal(id, sig),
      takeExtractedPdfAttachments: (hid) => rt.takeExtractedPdfAttachments(hid),
      credentialVault: rt.getCredentialVault(),
      onRecordPluginToolProvenance: (pluginId, toolName, snap) =>
        rt.recordCapabilityProvenance({
          kind: "tool",
          pillLabel: `tool:${pluginId}.${toolName}@${snap.releaseDigest.slice(0, 8)}`,
          pluginId,
          capabilityId: toolName,
          shortDigest: snap.releaseDigest.slice(0, 8),
          usdMicros: snap.pricing.priceUsdMicros
        }),
      fileStateCache: deps.fileStateCache,
      getSessionBashCwd: deps.getSessionBashCwd,
      getAdditionalDirs: deps.getAdditionalDirs,
      readPdfOptions: deps.readPdfOptions,
      getEndpointProvider: () => deps.getEndpoint().provider,
      cronScheduler: deps.cronScheduler,
      sleepWakeupBus: deps.sleepWakeupBus,
      taskRuntime: deps.taskRuntime,
      getCloudAuth: deps.getCloudAuth,
      homeDir: deps.homeDir,
      getFetchImpl: () => deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl,
      getDepth: () => deps.depth,
      getPermissionMode: deps.getPermissionMode,
      getActiveApprovalHandler: deps.getActiveTurnApprovalHandler
    })
  }
  if (deps.depth !== 0) return { extraBuiltins, getAdmittedFirstPartyTools }
  const hasTool = (name: string): boolean => deps.resolvedTools.some((t) => t.name === name)

  if (!hasTool("todowrite")) {
    extraBuiltins.push(...createTodoTools(deps.todoStore))
  }
  if (!hasTool("webfetch")) {
    extraBuiltins.push(
      createWebFetchTool(
        (input, init) => (deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl ?? fetch)(input, init),
        {
          lookupImpl: deps.hookLookupImpl,
          extractWithPrompt: async (req) => {
            try {
              let extractedText = ""
              await deps.runSessionEffectPromise(
                streamChatTurn(
                  deps.getEndpoint(),
                  [
                    {
                      role: "system",
                      content:
                        "Extract concise, accurate answers from the provided web page Markdown according to the user's extraction prompt. Do not call tools."
                    },
                    {
                      role: "user",
                      content: `URL: ${req.url}\nExtraction prompt: ${req.prompt}\n\nFetched content:\n${req.content.slice(0, 32_000)}`
                    }
                  ],
                  {
                    toolChoice: "none",
                    reasoningEffort: "low",
                    retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
                    signal: req.signal,
                    fetchImpl: deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl
                  }
                ).pipe(
                  Stream.runForEach((ev) =>
                    Effect.sync(() => {
                      if (ChatTurnEvent.guards.Delta(ev)) {
                        extractedText += ev.text
                      } else if (
                        ChatTurnEvent.guards.Done(ev) &&
                        extractedText.trim().length === 0 &&
                        ev.text.trim().length > 0
                      ) {
                        extractedText = ev.text
                      }
                    })
                  )
                )
              )
              const trimmed = extractedText.trim()
              return trimmed.length > 0 ? trimmed : req.content
            } catch {
              return req.content
            }
          }
        }
      )
    )
  }
  if (!hasTool(WEBSEARCH_TOOL_NAME)) {
    extraBuiltins.push(createWebSearchWorkspaceTool(deps.webSearchOptions))
  }
  if (!hasTool(TASK_CREATE_TOOL_NAME)) {
    extraBuiltins.push(...createTaskDagTools(deps.taskDagStore))
  }
  if (deps.syntheticOutputTool && !hasTool(SYNTHETIC_OUTPUT_TOOL_NAME)) {
    extraBuiltins.push(deps.syntheticOutputTool)
  }
  if (!hasTool(CONFIG_TOOL_NAME)) {
    extraBuiltins.push(
      createConfigTool({
        homeDir: deps.homeDir,
        getSnapshot: deps.getConfigSnapshot,
        getAvailableOutputStyles: deps.getAvailableOutputStyles,
        onApplySetting: (key, value) => deps.onApplyConfigSetting(key, value)
      })
    )
  }
  if (!hasTool(TASK_STOP_TOOL_NAME)) {
    extraBuiltins.push(createTaskStopTool(deps.taskRuntime))
  }
  if (!hasTool(TASK_OUTPUT_TOOL_NAME)) {
    extraBuiltins.push(createTaskOutputTool(deps.taskRuntime))
  }
  if (!hasTool(ENTER_WORKTREE_TOOL_NAME) && !hasTool(EXIT_WORKTREE_TOOL_NAME)) {
    extraBuiltins.push(...createWorktreeTools(deps.worktreeManager).tools)
  }
  if (!hasTool("get_goal")) {
    const getOutstandingBackgroundTasks = () =>
      countOutstandingGoalTasks(deps.taskRuntime.listTasks({ status: "running" }))
    const runVerificationCommand =
      deps.runGoalVerificationCommand ?? executeReadOnlyGoalVerificationCommand
    const runVerifySubagent =
      deps.runGoalVerifySubagent ??
      ((req: VerifySubagentRequest) => runSessionReadOnlyVerifySubagent(deps, req))
    deps.goalStore.bindRuntimeHooks({
      cwd: () => deps.getCwd(),
      getOutstandingBackgroundTasks,
      runVerificationCommand,
      runVerifySubagent
    })
    extraBuiltins.push(
      ...createGoalTools(deps.goalStore, deps.isPersistentMode, {
        getCwd: () => deps.getCwd(),
        getOutstandingBackgroundTasks,
        runVerificationCommand,
        runVerifySubagent
      })
    )
  }
  if (!hasTool("rsi_loop_state")) {
    extraBuiltins.push(
      ...createRsiTools({
        store: deps.rsiStore,
        getCloudAuth: deps.getCloudAuth,
        getCwd: deps.getCwd
      })
    )
  }
  if (
    typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
    __PSIONIC_FEATURE_CLOUD__ &&
    cloudCapabilities.cloudEnabled &&
    !hasTool("openagents_cloud")
  ) {
    const cloudApiTool = cloudCapabilities.createCloudApiTool({
      getCloudAuth: deps.getCloudAuth,
      getCwd: deps.getCwd,
      getHomeDir: () => deps.homeDir,
      getFetchImpl: () => deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl
    })
    if (cloudApiTool) extraBuiltins.push(cloudApiTool)
  }
  if (
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
    __PSIONIC_FEATURE_WALLET__ &&
    walletCapabilities.walletEnabled &&
    !hasTool("wallet_balance")
  ) {
    extraBuiltins.push(
      ...walletCapabilities.createWorkspaceTools({
        requestSpendApproval: async (req) => {
          const handler = toLegacyToolApprovalHandler(deps.getActiveTurnApprovalHandler?.())
          if (!handler) return false
          const decision = await handler({
            toolName: "wallet_send",
            summary: `Send ₿ ${req.amountSats.toLocaleString("en-US")} sats (+${req.feeSats.toLocaleString("en-US")} sats fee) via ${req.method} to ${req.destination.slice(0, 48)}`,
            rawArgs: JSON.stringify({
              destination: req.destination,
              amountSats: req.amountSats,
              feeSats: req.feeSats,
              method: req.method,
              memo: req.memo
            }),
            reason: req.reason
          })
          return decision === "allow" || decision === "allow-session"
        }
      })
    )
  }
  return { extraBuiltins, getAdmittedFirstPartyTools }
}

export function buildSessionSkillTool(deps: {
  readonly allowAutoSkillTool: boolean
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly trustedWorkspace?: boolean | (() => boolean) | undefined
  readonly hooks?: SessionHooksBridge | undefined
  readonly getPermissionRules?: (() => ReadonlyArray<PermissionRule>) | undefined
  readonly onSkillInvoked: (
    skill: DiscoveredSkillEntry,
    body: string,
    source: "tool" | "slash" | "paths"
  ) => void
  readonly executeForkedSkill: (input: SkillForkInvocationInput) => Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
    readonly mutated?: boolean | undefined
  }>
}): SkillWorkspaceTool | undefined {
  if (!deps.allowAutoSkillTool || deps.getSkills().length === 0) return undefined
  const resolveTrusted = (): boolean =>
    typeof deps.trustedWorkspace === "function"
      ? deps.trustedWorkspace()
      : deps.trustedWorkspace === true
  return createSkillTool(deps.getSkills, {
    trustedWorkspace: deps.trustedWorkspace,
    onSkillInvoked: deps.onSkillInvoked,
    executeForkedSkill: deps.executeForkedSkill,
    expandSkillPromptWithHooks: (skill, args, ctx) =>
      expandSkillPromptWithHooksEffect(skill, args, {
        sessionId: ctx.sessionId,
        cwd: ctx.cwd,
        trustedWorkspace: resolveTrusted(),
        rules: deps.getPermissionRules?.(),
        hooks: deps.hooks
      }),
    expandSkillContentWithHooks: (skill, args, ctx) =>
      expandSkillContentWithHooksEffect(skill, args, {
        sessionId: ctx.sessionId,
        cwd: ctx.cwd,
        trustedWorkspace: resolveTrusted(),
        rules: deps.getPermissionRules?.(),
        hooks: deps.hooks
      })
  })
}

export function buildInteractiveAndMcpTools(deps: {
  readonly depth: number
  readonly baseTools: ReadonlyArray<WorkspaceTool>
  readonly staticExtraBuiltins: ReadonlyArray<WorkspaceTool>
  readonly askUserQuestionHandler: AskUserQuestionHandler | undefined
  readonly allowAutoLspTool: boolean
  readonly skipLsp: boolean
  readonly lspBridge: SessionLspBridge
  readonly mcpManager: McpManager | undefined
}): ReadonlyArray<WorkspaceTool> {
  if (deps.depth !== 0) return []
  const dynamicBuiltins: Array<WorkspaceTool> = []
  const baseAndStaticNames = new Set([
    ...deps.baseTools.map((t) => t.name),
    ...deps.staticExtraBuiltins.map((t) => t.name)
  ])
  if (!baseAndStaticNames.has(ASK_USER_QUESTION_TOOL_NAME)) {
    dynamicBuiltins.push(
      createAskUserQuestionTool({
        onAskUserQuestion: deps.askUserQuestionHandler
      })
    )
  }
  if (deps.allowAutoLspTool && !deps.skipLsp && !baseAndStaticNames.has(LSP_TOOL_NAME)) {
    dynamicBuiltins.push(createLspTool(deps.lspBridge))
  }
  if (
    deps.mcpManager &&
    !baseAndStaticNames.has(LIST_MCP_RESOURCES_TOOL_NAME) &&
    !baseAndStaticNames.has(READ_MCP_RESOURCE_TOOL_NAME)
  ) {
    dynamicBuiltins.push(...createMcpResourceTools(deps.mcpManager))
  }
  return dynamicBuiltins
}

export function assembleSessionTools(deps: {
  readonly baseTools: ReadonlyArray<WorkspaceTool>
  readonly staticExtraBuiltins: ReadonlyArray<WorkspaceTool>
  readonly interactiveAndMcp: ReadonlyArray<WorkspaceTool>
  readonly skillTool: WorkspaceTool | undefined
  readonly skillListTool?: WorkspaceTool | undefined
  readonly toolsFilter: ReadonlyArray<string> | undefined
  readonly activeProfile: CustomAgentProfile | undefined
  readonly getBlanketDeniedToolNames: (
    tools: ReadonlyArray<WorkspaceTool>
  ) => ReadonlySet<string>
}): {
  readonly allAssembledTools: ReadonlyArray<WorkspaceTool>
  readonly tools: ReadonlyArray<WorkspaceTool>
} {
  const autoSkillList =
    deps.skillListTool ??
    (deps.skillTool &&
    isSkillTool(deps.skillTool) &&
    deps.staticExtraBuiltins.length > 0 &&
    !deps.baseTools.some((t) => t.name === SKILL_LIST_TOOL_NAME) &&
    !deps.staticExtraBuiltins.some((t) => t.name === SKILL_LIST_TOOL_NAME)
      ? deps.skillTool.skillListTool
      : undefined)
  let assembled = assembleToolPool([
    ...deps.baseTools,
    ...deps.staticExtraBuiltins,
    ...deps.interactiveAndMcp,
    ...(deps.skillTool ? [deps.skillTool] : []),
    ...(autoSkillList ? [autoSkillList] : [])
  ])
  if (deps.toolsFilter !== undefined) {
    const allowSet = new Set(deps.toolsFilter.map((name) => name.trim().toLowerCase()))
    if (allowSet.size === 0) {
      assembled = []
    } else if (!allowSet.has("default")) {
      assembled = assembled.filter((tool) => allowSet.has(tool.name.toLowerCase()))
    }
  }
  let filtered = deps.activeProfile
    ? filterToolsByPolicy(assembled, {
        allowedTools: deps.activeProfile.allowedTools,
        disallowedTools: deps.activeProfile.disallowedTools,
        mcpServers: deps.activeProfile.mcpServers
      })
    : assembled
  const blanketDenied = deps.getBlanketDeniedToolNames(filtered)
  if (blanketDenied.size > 0) {
    filtered = filtered.filter((tool) => !blanketDenied.has(tool.name))
  }
  return {
    allAssembledTools: assembled,
    tools: filtered
  }
}

export function combineSessionDynamicAndPluginTools(
  dynamicTools: ReadonlyArray<WorkspaceTool>,
  projectedPluginModTools: ReadonlyArray<WorkspaceTool>,
  firstPartyTools: ReadonlyArray<WorkspaceTool> = []
): ReadonlyArray<WorkspaceTool> {
  if (projectedPluginModTools.length === 0 && firstPartyTools.length === 0) {
    return dynamicTools
  }
  const merged: Array<WorkspaceTool> = [...dynamicTools]
  const seen = new Set(merged.map((t) => t.name))
  for (const tool of [...firstPartyTools, ...projectedPluginModTools]) {
    if (seen.has(tool.name)) continue
    seen.add(tool.name)
    merged.push(tool)
  }
  return merged
}

export function getActiveContainerExtraTools(
  containerBinding: SessionContainerBinding | null,
  slots: ContainerExtraToolSlots
): ReadonlyArray<WorkspaceTool> {
  if (!containerBinding) return []
  const extras: Array<WorkspaceTool> = []
  if (slots.containerReadImageTool) {
    extras.push(slots.containerReadImageTool)
  }
  if (containerBinding.composeProjectName && slots.containerLogsTool) {
    extras.push(slots.containerLogsTool)
  }
  if (containerBinding.vnc) {
    if (slots.containerVncScreenshotTool) extras.push(slots.containerVncScreenshotTool)
    if (slots.containerVncActionTool) extras.push(slots.containerVncActionTool)
  }
  return extras
}

export function resolveTurnToolSurface(deps: {
  readonly allAssembledTools: ReadonlyArray<WorkspaceTool>
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly codeModeEnabled: boolean
  readonly executeBatchTool: WorkspaceTool | undefined
  readonly containerBinding: SessionContainerBinding | null
  readonly containerExtraSlots: ContainerExtraToolSlots
  readonly dynamicTools: ReadonlyArray<WorkspaceTool>
  readonly activeProfile: CustomAgentProfile | undefined
  readonly getBlanketDeniedToolNames: (
    tools: ReadonlyArray<WorkspaceTool>
  ) => ReadonlySet<string>
  readonly toolSurfaceMode: ToolSurfaceMode
  readonly goalActive: boolean
  readonly rsiActive: boolean
  readonly persistentActive: boolean
  readonly coordinatorMode: boolean
  readonly endpoint: ChatEndpoint
  readonly depth: number
  readonly permissionMode: AgentPermissionMode
  readonly syntheticOutputTool: SyntheticOutputWorkspaceTool | undefined
  readonly sessionEpoch?: number | undefined
  readonly epochPinnedCache?: { current?: EpochPinnedSurfaceCache | undefined } | undefined
  readonly enableInHistorySelectTools?: boolean | undefined
  readonly enableDeferredDynamicProxies?: boolean | undefined
  readonly capabilityBudget?: WorkspaceMcpBudget | undefined
  readonly getAdmittedPlugins?: (() => ReadonlyArray<ResolvedPluginSnapshot>) | undefined
  readonly onRecordProvenance?: ((item: CapabilityProvenanceItem) => void) | undefined
}): TurnToolSurface {
  const registeredBase =
    deps.allAssembledTools.length > 0 ? deps.allAssembledTools : deps.tools
  const registeredWithBatch =
    deps.codeModeEnabled && deps.executeBatchTool
      ? [...registeredBase, deps.executeBatchTool]
      : registeredBase
  const containerExtras = getActiveContainerExtraTools(
    deps.containerBinding,
    deps.containerExtraSlots
  )
  const withContainerExtras =
    containerExtras.length > 0
      ? [...registeredWithBatch, ...containerExtras]
      : registeredWithBatch
  const allRegistered = assembleToolPool(
    deps.dynamicTools.length === 0
      ? withContainerExtras
      : [...withContainerExtras, ...deps.dynamicTools]
  )
  const profileFiltered = deps.activeProfile
    ? filterToolsByPolicy(allRegistered, {
        allowedTools: deps.activeProfile.allowedTools,
        disallowedTools: deps.activeProfile.disallowedTools,
        mcpServers: deps.activeProfile.mcpServers
      })
    : allRegistered
  const blanketDenied = deps.getBlanketDeniedToolNames(allRegistered)
  const allActive = assembleToolPool(profileFiltered, blanketDenied)
  const partition = partitionToolSurface(allActive, {
    surfaceMode: deps.toolSurfaceMode,
    goalActive: deps.goalActive,
    rsiActive: deps.rsiActive,
    persistentActive: deps.persistentActive,
    coordinatorActive: deps.coordinatorMode,
    stableLocalSurface: isLocalPsionicMetalEndpoint(deps.endpoint),
    depth: deps.depth
  })
  const filterForSession = (list: ReadonlyArray<WorkspaceTool>): ReadonlyArray<WorkspaceTool> => {
    let filtered = list
    if (deps.coordinatorMode) {
      filtered = filtered.filter((t) => isToolAllowedInCoordinatorMode(t).allowed)
    }
    if (deps.containerBinding !== null) {
      filtered = filtered.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
    }
    return filtered
  }
  const visibleBaseList = filterForSession(partition.alwaysVisible)
  const activeVisibleExtras = filterForSession(containerExtras).filter(
    (extra) =>
      !blanketDenied.has(extra.name) &&
      !visibleBaseList.some((existing) => existing.name === extra.name)
  )
  let visibleBase =
    activeVisibleExtras.length > 0
      ? [...visibleBaseList, ...activeVisibleExtras]
      : visibleBaseList
  const syntheticActive =
    deps.syntheticOutputTool !== undefined &&
    allActive.some((t) => t.name === SYNTHETIC_OUTPUT_TOOL_NAME)
  if (
    syntheticActive &&
    deps.syntheticOutputTool &&
    !visibleBase.some((t) => t.name === SYNTHETIC_OUTPUT_TOOL_NAME)
  ) {
    visibleBase = [...visibleBase, deps.syntheticOutputTool]
  }
  // Keep full dynamic candidates in `deferredCandidatePool` (excluding only container/coordinator
  // exclusions) so `call_dynamic_tool` can unwrap mutating tools and return explicit
  // permission denials rather than `unknown tool` / `invalid arguments`.
  let deferredCandidatePool =
    deps.containerBinding !== null
      ? partition.dynamicCandidates.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
      : partition.dynamicCandidates
  if (deps.coordinatorMode) {
    deferredCandidatePool = deferredCandidatePool.filter(
      (t) => isToolAllowedInCoordinatorMode(t).allowed
    )
  }
  if (syntheticActive) {
    deferredCandidatePool = deferredCandidatePool.filter(
      (t) => t.name !== SYNTHETIC_OUTPUT_TOOL_NAME
    )
  }
  const dynamicToolCandidates = filterForSession(
    syntheticActive
      ? partition.dynamicCandidates.filter((t) => t.name !== SYNTHETIC_OUTPUT_TOOL_NAME)
      : partition.dynamicCandidates
  )
  // Include registered (even blanket-denied) tools in toolMap so hallucinated calls
  // hit `evaluatePermission()` and return an explicit permission-rule denial.
  const toolMap = new Map<string, WorkspaceTool>(allRegistered.map((t) => [t.name, t]))

  let visibleTools: ReadonlyArray<WorkspaceTool> = visibleBase
  const allowDeferredProxies = deps.enableDeferredDynamicProxies !== false
  const hasDeferred =
    allowDeferredProxies &&
    hasDeferredToolSurface(deferredCandidatePool, {
      surfaceMode: deps.toolSurfaceMode,
      depth: deps.depth
    })
  if (hasDeferred || (allowDeferredProxies && deps.enableInHistorySelectTools === true)) {
    const deferredProxies = createDeferredDynamicTools(() => deferredCandidatePool)
    const inHistoryExtras =
      deps.enableInHistorySelectTools === true
        ? createInHistoryCapabilityDisclosureTools({
            candidatesSource: () => deferredCandidatePool,
            budget: deps.capabilityBudget,
            getAdmittedPlugins: deps.getAdmittedPlugins,
            onRecordProvenance: deps.onRecordProvenance
          }).tools
        : []
    const existingNames = new Set(visibleBase.map((t) => t.name))
    const appended: Array<WorkspaceTool> = [...visibleBase]
    for (const proxy of [...deferredProxies, ...inHistoryExtras]) {
      toolMap.set(proxy.name, proxy)
      if (!existingNames.has(proxy.name)) {
        appended.push(proxy)
        existingNames.add(proxy.name)
      }
    }
    visibleTools = appended
  }

  let assembledVisible = assembleToolPool(visibleTools, blanketDenied)
  let pinnedCatalogDigest: string | undefined

  if (deps.sessionEpoch !== undefined) {
    const existingPin = deps.epochPinnedCache?.current
    if (existingPin && existingPin.sessionEpoch === deps.sessionEpoch) {
      // Preserve exact Turn-0 `Snapshot A` wire surface across `/plan` toggles, MCP hot-attach,
      // and account switches while binding live `toolMap` executors behind the frozen names.
      const preserved = existingPin.visibleTools.map((frozen) => toolMap.get(frozen.name) ?? frozen)
      if (hasDeferred && !preserved.some((t) => t.name === "call_dynamic_tool")) {
        const existingNames = new Set(preserved.map((t) => t.name))
        const tailExtras = assembledVisible.filter(
          (t) =>
            (t.name === "call_dynamic_tool" || t.name === "get_dynamic_tools") &&
            !existingNames.has(t.name)
        )
        const extended = [...preserved, ...tailExtras]
        const nextPinned = pinEpochToolCatalog(
          deps.sessionEpoch,
          toWireToolDefinitions(extended),
          { profile: "preserve-supplied" }
        )
        assembledVisible = extended
        pinnedCatalogDigest = nextPinned.catalogDigest
        if (deps.epochPinnedCache) {
          deps.epochPinnedCache.current = {
            sessionEpoch: deps.sessionEpoch,
            visibleTools: extended,
            pinnedCatalog: nextPinned
          }
        }
      } else {
        assembledVisible = preserved
        pinnedCatalogDigest = existingPin.pinnedCatalog.catalogDigest
      }
    } else {
      const sortedVisible = [...assembledVisible].sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      )
      const pinnedCatalog = pinEpochToolCatalog(
        deps.sessionEpoch,
        toWireToolDefinitions(sortedVisible),
        { profile: "preserve-supplied" }
      )
      pinnedCatalogDigest = pinnedCatalog.catalogDigest
      assembledVisible = sortedVisible
      if (deps.epochPinnedCache) {
        deps.epochPinnedCache.current = {
          sessionEpoch: deps.sessionEpoch,
          visibleTools: sortedVisible,
          pinnedCatalog
        }
      }
    }
  }

  return {
    visibleTools: assembledVisible,
    dynamicToolCandidates,
    deferredCandidatePool,
    toolMap,
    ...(pinnedCatalogDigest !== undefined ? { pinnedCatalogDigest } : {})
  }
}

export function resolveConfiguredMaxOutputBytes(configuredMax?: number): number {
  const envMaxRaw = process.env["OA_MAX_SHELL_OUTPUT_BYTES"]?.trim()
  const envMax = envMaxRaw ? Number.parseInt(envMaxRaw, 10) : Number.NaN
  if (typeof configuredMax === "number" && Number.isFinite(configuredMax) && configuredMax > 0) {
    return configuredMax
  }
  if (Number.isFinite(envMax) && envMax > 0) {
    return envMax
  }
  return DEFAULT_MAX_SHELL_OUTPUT_BYTES
}

export function createSessionShellOutputWatchdog(options?: {
  readonly maxOutputBytes?: number | undefined
  readonly watchdogPollIntervalMs?: number | undefined
}): ShellOutputWatchdog {
  return new ShellOutputWatchdog({
    maxOutputBytes: resolveConfiguredMaxOutputBytes(options?.maxOutputBytes),
    pollIntervalMs: options?.watchdogPollIntervalMs ?? 50,
    shellOutputDirs: []
  })
}

/**
 * Builds the watchdog-only `WorkspaceToolSandboxOptions` object passed into `WorkspaceToolContext`.
 * Host OS shell sandboxing (`sandbox-exec`/`bwrap`) is permanently disabled (`enabled: false`),
 * while `maxOutputBytes` (`ShellOutputWatchdog`) runaway output protection is strictly preserved.
 */
export function buildWatchdogOptionsForToolContext(deps: {
  readonly homeDir: string | undefined
  readonly additionalDirs: ReadonlyArray<string>
  readonly maxOutputBytes: number | undefined
  readonly watchdog: ShellOutputWatchdog
  readonly untrustedWorkspace?: boolean | undefined
  readonly forceSandboxEnabled?: boolean | undefined
}): WorkspaceToolSandboxOptions {
  const sessionsRoot = deps.homeDir
    ? path.join(deps.homeDir, ".openagents", "sessions")
    : undefined
  const envSandboxNet =
    process.env["PSIONIC_SANDBOX_NET"]?.trim() ||
    process.env["OA_SANDBOX_NETWORK"]?.trim()
  const enableSandbox =
    deps.forceSandboxEnabled === true ||
    deps.untrustedWorkspace === true ||
    envSandboxNet === "isolated" ||
    process.env["OA_ENABLE_HOST_SANDBOX"] === "1"
  return {
    enabled: enableSandbox,
    ...(deps.untrustedWorkspace === true ? { untrustedWorkspace: true } : {}),
    ...(deps.untrustedWorkspace === true || envSandboxNet === "isolated"
      ? { sandboxNetworkPolicy: "isolated" as const }
      : {}),
    ...(deps.maxOutputBytes !== undefined ? { maxOutputBytes: deps.maxOutputBytes } : {}),
    ...(sessionsRoot !== undefined ? { sessionsRoot } : {}),
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    ...(deps.additionalDirs.length > 0 ? { extraAllowedWriteDirs: [...deps.additionalDirs] } : {}),
    watchdog: deps.watchdog
  }
}

export interface BuildWorkspaceToolContextDeps {
  readonly cwd: string
  readonly sessionId: SessionId
  readonly agentId: AgentId
  readonly endpoint: ChatEndpoint
  readonly modelLabel: string | undefined
  readonly mode: ExecutionMode
  readonly signal: AbortSignal | undefined
  readonly homeDir: string | undefined
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly maxOutputBytes: number | undefined
  readonly getWatchdog: () => ShellOutputWatchdog
  readonly fileStateCache: FileStateCache
  readonly scrubEnv: boolean
  readonly envAllowlist: ReadonlyArray<string> | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly forceSandboxEnabled?: boolean | undefined
  readonly taskRuntime: TaskRuntime
  readonly onBashCwdChange: (nextCwd: string, previousCwd: string) => void
}

export function buildWorkspaceToolContext(
  deps: BuildWorkspaceToolContextDeps
): ToolExecutionContext & WorkspaceToolContext {
  const watchdog = deps.getWatchdog()
  return {
    cwd: deps.cwd,
    sessionId: deps.sessionId,
    agentId: deps.agentId,
    model: deps.endpoint.model,
    modelLabel: deps.modelLabel,
    provider: deps.endpoint.provider,
    mode: deps.mode,
    endpointBaseUrl: deps.endpoint.baseUrl,
    confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1",
    allowedRoots: () => deps.getAdditionalDirs(),
    onBashCwdChange: deps.onBashCwdChange,
    signal: deps.signal,
    sandbox: buildWatchdogOptionsForToolContext({
      homeDir: deps.homeDir,
      additionalDirs: deps.getAdditionalDirs(),
      maxOutputBytes: deps.maxOutputBytes,
      watchdog,
      untrustedWorkspace: deps.untrustedWorkspace,
      forceSandboxEnabled: deps.forceSandboxEnabled
    }),
    fileStateCache: deps.fileStateCache,
    scrubEnv: deps.scrubEnv,
    envAllowlist: deps.envAllowlist,
    backgroundBash: async (req) => {
      const launched = deps.taskRuntime.launchLocalBash({
        command: req.command,
        shell: req.shell,
        shellFlag: req.shellFlag,
        ...(req.shellArgs ? { shellArgs: req.shellArgs } : {}),
        cwd: req.cwd,
        env: req.env,
        label: req.rawCommand,
        ownerAgentId: deps.agentId,
        maxOutputBytes: deps.maxOutputBytes,
        watchdog,
        cleanupFilesOnExit: req.cleanupFilesOnExit
      })
      return {
        taskId: launched.id,
        outputFile: launched.outputFile,
        status: "running" as const,
        ...(launched.pid !== undefined ? { pid: launched.pid } : {})
      }
    },
    registerForegroundBash: (handle) =>
      deps.taskRuntime.registerForegroundTask({
        id: `fg-bash-${crypto.randomBytes(4).toString("hex")}`,
        kind: "local_bash",
        label: handle.command.replace(/\s+/g, " ").trim().slice(0, 80) || "bash",
        ownerAgentId: deps.agentId,
        promote: () => {
          const attached = deps.taskRuntime.attachPromotedLocalBash({
            label: handle.command.replace(/\s+/g, " ").trim().slice(0, 80) || "bash",
            command: handle.command,
            cwd: handle.cwd,
            ownerAgentId: deps.agentId,
            pid: handle.getPid(),
            maxOutputBytes: deps.maxOutputBytes,
            watchdog,
            cleanupFilesOnExit: handle.cleanupFilesOnExit
          })
          handle.promote({
            taskId: attached.task.id,
            outputFile: attached.task.outputFile,
            appendOutput: attached.appendOutput,
            registerProcessControl: attached.registerProcessControl,
            onProcessComplete: attached.complete
          })
          return {
            taskId: attached.task.id,
            kind: "local_bash",
            label: attached.task.label,
            outputFile: attached.task.outputFile,
            status: "running",
            ...(attached.task.pid !== undefined ? { pid: attached.task.pid } : {})
          }
        }
      })
  }
}

export function buildManagedChildSessionOptions(
  input: SubagentSessionFactoryInput,
  parent: {
    readonly contentReplacementState: import("./toolOutputSpill.ts").ContentReplacementState
    readonly fileStateCache: FileStateCache
    readonly turnSnapshots: import("./turnSnapshots.ts").TurnSnapshotStore
    readonly goalStore: GoalStore
    readonly spillBaseTmpDir: string | undefined
    readonly lspBridge: SessionLspBridge
    readonly permissionRules: ReadonlyArray<PermissionRule>
    readonly hookSnapshot: ReadonlyArray<HookDefinition>
    readonly hookFetchImpl: typeof fetch | undefined
    readonly hookLookupImpl: WebFetchDnsLookup | undefined
    readonly homeDir: string | undefined
    readonly teamsDir: string | undefined
    readonly maxOutputBytes: number | undefined
    readonly watchdogPollIntervalMs: number | undefined
    readonly workspaceTrusted: boolean
    readonly scrubEnvEnabled: boolean
    readonly envAllowlist: ReadonlyArray<string> | undefined
    readonly bareMode: boolean
    readonly bareModel?: boolean | undefined
    readonly inheritedActivePluginIds?: ReadonlySet<string> | undefined
    readonly engineAmbientContext?: import("effect/Context").Context<never> | undefined
  }
): ChatSessionOptions {
  const shareWorkspaceSnapshots = input.worktreeRoot === undefined
  const forceSubagentSandbox =
    input.subagentType === "verify" || input.subagentType === "plan"
  return {
    depth: input.depth,
    ...(parent.bareModel !== undefined ? { bareModel: parent.bareModel } : {}),
    ...(parent.inheritedActivePluginIds !== undefined
      ? { inheritedActivePluginIds: parent.inheritedActivePluginIds }
      : {}),
    maxToolRounds: input.maxToolRounds,
    enableSubagents: false,
    reasoningEffort: input.reasoningEffort,
    contentReplacementState: parent.contentReplacementState.clone(),
    fileStateCache:
      input.subagentType === "fork" ? parent.fileStateCache.clone() : new FileStateCache(),
    ...(shareWorkspaceSnapshots
      ? {
          turnSnapshots: parent.turnSnapshots,
          goalStore: parent.goalStore
        }
      : {}),
    ...(forceSubagentSandbox ? { agentRole: input.subagentType } : {}),
    spillBaseTmpDir: parent.spillBaseTmpDir,
    lspBridge: parent.lspBridge,
    permissionMode: input.permissionMode,
    permissionModeFloor: input.permissionMode,
    permissionRules: parent.permissionRules,
    loadSettingsPermissions: false,
    hooks: parent.hookSnapshot,
    loadSettingsHooks: false,
    hookFetchImpl: parent.hookFetchImpl,
    hookLookupImpl: parent.hookLookupImpl,
    inheritedSkills: input.skills,
    allowedToolsPolicy: input.allowedToolsPolicy,
    disallowedToolsPolicy: input.disallowedToolsPolicy,
    initialHistory: input.initialHistory,
    worktreeRoot: input.worktreeRoot,
    homeDir: parent.homeDir,
    teamsDir: parent.teamsDir,
    maxOutputBytes: parent.maxOutputBytes,
    watchdogPollIntervalMs: parent.watchdogPollIntervalMs,
    trustedWorkspace: parent.workspaceTrusted,
    scrubEnv: parent.scrubEnvEnabled,
    envAllowlist: parent.envAllowlist,
    ...(parent.bareMode ? { bare: true } : {}),
    ...(parent.engineAmbientContext !== undefined
      ? { engineAmbientContext: parent.engineAmbientContext }
      : {})
  }
}

export function activateMatchingPathSkillsForSession(deps: {
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly activatedPathSkills: Set<string>
  readonly targetFilePath: string
  readonly toolCwd: string
  readonly recordInvokedSkill: (
    skill: DiscoveredSkillEntry,
    body: string,
    source: "paths",
    matchedPath: string
  ) => void
}): ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> {
  const activated: Array<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> = []
  for (const skill of deps.skills) {
    if (skill.disableModelInvocation === true || !skill.paths || skill.paths.length === 0) continue
    const key = skill.name.toLowerCase()
    if (
      deps.activatedPathSkills.has(key) ||
      !matchesSkillPaths(skill, deps.targetFilePath, deps.toolCwd)
    ) {
      continue
    }
    const body = readSkillBody(skill)
    if (!body) continue
    deps.activatedPathSkills.add(key)
    deps.recordInvokedSkill(skill, body, "paths", deps.targetFilePath)
    activated.push({
      skill,
      block: `<skill name="${skill.name}" path="${skill.skillPath}" activated_by="paths" matched_path="${deps.targetFilePath}">\n${body}\n</skill>`
    })
  }
  return activated
}

export function executeForkedSkillInputForSession(
  subagentTool: SubagentWorkspaceTool | undefined,
  input: SkillForkInvocationInput
): Effect.Effect<{
  readonly ok: boolean
  readonly content: string
  readonly preview: string
  readonly mutated?: boolean | undefined
}> {
  if (!subagentTool) {
    return Effect.succeed({
      ok: true,
      preview: `${input.body.split("\n").length} lines (inline fallback)`,
      content: `<skill name="${input.skill.name}" path="${input.skill.skillPath}">\n${input.body}\n</skill>`
    })
  }
  const rawAgentArgs: Record<string, unknown> = {
    description: `skill:${input.skill.name}`,
    prompt: input.expandedPrompt,
    subagent_type: input.skill.agent ?? "fork",
    ...(input.skill.model ? { model: input.skill.model } : {}),
    ...(input.skill.effort ? { reasoning_effort: input.skill.effort } : {})
  }
  return subagentTool.executeWithHooks(JSON.stringify(rawAgentArgs), input.context, {
    signal: input.signal,
    fetchImpl: input.fetchImpl,
    onApprovalRequest: input.onApprovalRequest,
    onProgress: input.onProgress,
    ...(input.skill.allowedTools && input.skill.allowedTools.length > 0
      ? { allowedToolsOverride: input.skill.allowedTools }
      : {})
  })
}

export function runForkedSkillForSession(deps: {
  readonly skillName: string
  readonly args: string
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly subagentTool: SubagentWorkspaceTool | undefined
  readonly cwd: string
  readonly sessionId: SessionId
  readonly agentId: AgentId
  readonly endpoint: ChatEndpoint
  readonly mode: ExecutionMode
  readonly homeDir: string | undefined
  readonly additionalDirs: ReadonlyArray<string>
  readonly maxOutputBytes: number | undefined
  readonly watchdog: ShellOutputWatchdog
  readonly fileStateCache: FileStateCache
  readonly scrubEnv: boolean
  readonly envAllowlist: ReadonlyArray<string> | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly preExpandedPrompt?: string | undefined
  readonly hooks?: SessionHooksBridge | undefined
  readonly rules?: ReadonlyArray<PermissionRule> | undefined
  readonly invocationSource?: "slash" | "mention" | undefined
  readonly recordInvokedSkill: (
    skill: DiscoveredSkillEntry,
    body: string,
    source: "slash" | "mention"
  ) => void
  readonly options: {
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
    readonly onProgress?: ((detail: string) => void) | undefined
  }
}): Effect.Effect<{
  readonly ok: boolean
  readonly content: string
  readonly preview: string
  readonly mutated?: boolean | undefined
}> {
  return Effect.gen(function* () {
    const hit = deps.skills.find(
      (s) => s.name.toLowerCase() === deps.skillName.trim().toLowerCase()
    )
    if (!hit) {
      return {
        ok: false,
        preview: "skill not found",
        content: `Skill '${deps.skillName}' not found.`
      }
    }
    const body = readSkillBody(hit)
    const expanded =
      deps.preExpandedPrompt ??
      (yield* expandSkillPromptWithHooksEffect(hit, deps.args, {
        sessionId: deps.sessionId,
        cwd: deps.cwd,
        trustedWorkspace: deps.trustedWorkspace === true,
        rules: deps.rules,
        hooks: deps.hooks
      }))
    if (!body || !expanded) {
      return {
        ok: false,
        preview: "read failed",
        content: `Failed to read skill '${hit.name}' at ${hit.skillPath}.`
      }
    }
    deps.recordInvokedSkill(hit, body, deps.invocationSource ?? "slash")
    const context: WorkspaceToolContext = {
      cwd: deps.cwd,
      sessionId: deps.sessionId,
      agentId: deps.agentId,
      model: deps.endpoint.model,
      provider: deps.endpoint.provider,
      mode: deps.mode,
      endpointBaseUrl: deps.endpoint.baseUrl,
      allowedRoots: () => deps.additionalDirs,
      signal: deps.options.signal,
      sandbox: buildWatchdogOptionsForToolContext({
        homeDir: deps.homeDir,
        additionalDirs: deps.additionalDirs,
        maxOutputBytes: deps.maxOutputBytes,
        watchdog: deps.watchdog,
        untrustedWorkspace: deps.trustedWorkspace === false
      }),
      fileStateCache: deps.fileStateCache,
      scrubEnv: deps.scrubEnv,
      envAllowlist: deps.envAllowlist
    }
    return yield* executeForkedSkillInputForSession(deps.subagentTool, {
      skill: hit,
      args: deps.args,
      expandedPrompt: expanded,
      body,
      context,
      signal: deps.options.signal,
      fetchImpl: deps.options.fetchImpl,
      onApprovalRequest: toLegacyToolApprovalHandler(deps.options.onApprovalRequest),
      onProgress: deps.options.onProgress
    })
  })
}

export function applySessionConfigSetting(
  target: {
    readonly setReasoningEffort: (effort: ReasoningEffortProfile) => void
    readonly setOutputStyle: (name: string) => {
      readonly ok: boolean
      readonly style?: { readonly name: string } | undefined
      readonly message: string
    }
    readonly setSessionColor: (color: SessionAccentColor) => void
    readonly setPrefersReducedMotion: (enabled: boolean) => void
    readonly setSubagentEffort: (effort: ReasoningEffortProfile | undefined) => void
  },
  key: string,
  value: string | boolean
):
  | { readonly ok: true; readonly value?: string | boolean | undefined }
  | { readonly ok: false; readonly error: string } {
  if (key === "reasoningEffort" && typeof value === "string") {
    target.setReasoningEffort(value as ReasoningEffortProfile)
    return { ok: true, value }
  }
  if (key === "outputStyle" && typeof value === "string") {
    const res = target.setOutputStyle(value)
    return res.ok && res.style
      ? { ok: true, value: res.style.name }
      : { ok: false, error: res.message }
  }
  if (key === "color" && typeof value === "string") {
    target.setSessionColor(value as SessionAccentColor)
    return { ok: true, value }
  }
  if (key === "prefersReducedMotion" && typeof value === "boolean") {
    target.setPrefersReducedMotion(value)
    return { ok: true, value }
  }
  if (key === "subagentEffort" && typeof value === "string") {
    target.setSubagentEffort(value === "inherit" ? undefined : (value as ReasoningEffortProfile))
    return { ok: true, value }
  }
  return { ok: true, value }
}

export function addSessionDirectory(
  cwd: string,
  additionalDirs: Array<string>,
  dirPath: string
): {
  readonly ok: boolean
  readonly path?: string | undefined
  readonly alreadyAdded?: boolean | undefined
  readonly error?: string | undefined
} {
  const trimmed = dirPath.trim()
  if (trimmed.length === 0) return { ok: false, error: "Directory path must not be empty." }
  const resolved = path.resolve(cwd, expandHomePrefix(trimmed))
  let canonical = resolved
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) return { ok: false, error: `Not a directory: ${resolved}` }
    canonical = fs.realpathSync(resolved)
  } catch {
    return { ok: false, error: `Directory does not exist or is unreadable: ${resolved}` }
  }
  if (additionalDirs.includes(canonical)) return { ok: true, path: canonical, alreadyAdded: true }
  additionalDirs.push(canonical)
  return { ok: true, path: canonical, alreadyAdded: false }
}

export function removeSessionDirectory(
  cwd: string,
  additionalDirs: Array<string>,
  dirPath: string
): boolean {
  const trimmed = dirPath.trim()
  if (trimmed.length === 0) return false
  const resolved = path.resolve(cwd, expandHomePrefix(trimmed))
  const canonical = canonicalizeDirForSession(cwd, trimmed)
  let removed = false
  for (let idx = additionalDirs.length - 1; idx >= 0; idx -= 1) {
    const existing = additionalDirs[idx]!
    if (existing === canonical || existing === resolved) {
      additionalDirs.splice(idx, 1)
      removed = true
    }
  }
  return removed
}

export function removeSessionPermissionRule(
  configuredPermissionRules: Array<PermissionRule>,
  sessionAllowRules: Array<PermissionRule>,
  rule: Pick<PermissionRule, "toolName" | "behavior"> & { readonly pattern?: string | undefined }
): { readonly nextConfigured: Array<PermissionRule>; readonly removed: boolean } {
  const targetPattern = rule.pattern?.trim() || undefined
  const matchesTarget = (c: PermissionRule): boolean =>
    c.toolName === rule.toolName &&
    c.behavior === rule.behavior &&
    (c.pattern?.trim() || undefined) === targetPattern
  let removed = false
  const nextConfigured = configuredPermissionRules.filter((c) => {
    if (matchesTarget(c)) {
      removed = true
      return false
    }
    return true
  })
  for (let idx = sessionAllowRules.length - 1; idx >= 0; idx -= 1) {
    if (matchesTarget(sessionAllowRules[idx]!)) {
      sessionAllowRules.splice(idx, 1)
      removed = true
    }
  }
  return { nextConfigured, removed }
}

export function createSessionWorktreeManager(deps: {
  readonly initialCwd: string
  readonly getCwd: () => string
  readonly getSessionId: () => SessionId
  readonly worktreesBaseDir: string | undefined
  readonly explicitLspBridgeProvided: boolean
  readonly getLspBridge: () => SessionLspBridge
  readonly setLspBridge: (bridge: SessionLspBridge) => void
  readonly setCwdAndBashCwd: (nextCwd: string) => void
  readonly rebuildTools: () => void
  readonly onCwdChanged: (previousCwd: string, nextCwd: string) => void
  readonly onWorktreeCreate: (worktree: ActiveSessionWorktree) => void
  readonly onWorktreeRemove: (info: {
    readonly worktree: ActiveSessionWorktree
    readonly removed: boolean
    readonly keptChanges: boolean
  }) => void
}): MainSessionWorktreeManager {
  return new MainSessionWorktreeManager({
    initialCwd: deps.initialCwd,
    getCwd: deps.getCwd,
    worktreesBaseDir: deps.worktreesBaseDir,
    onCwdChange: (nextCwd, previousCwd) => {
      deps.setCwdAndBashCwd(nextCwd)
      const sid = deps.getSessionId()
      resetSessionBashCwd(sid)
      setSessionBashCwd(sid, nextCwd, nextCwd)
      if (!deps.explicitLspBridgeProvided) {
        const preservedBackends = [...deps.getLspBridge().getExternalBackends()]
        deps.getLspBridge().dispose()
        deps.setLspBridge(new SessionLspBridge(nextCwd, { externalBackends: preservedBackends }))
        deps.rebuildTools()
      } else {
        deps.getLspBridge().clearDiagnosticCache()
      }
      deps.onCwdChanged(previousCwd, nextCwd)
    },
    onWorktreeCreate: deps.onWorktreeCreate,
    onWorktreeRemove: deps.onWorktreeRemove
  })
}
