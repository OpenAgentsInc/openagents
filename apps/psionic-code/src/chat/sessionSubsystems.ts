/**
 * Session subsystem helpers extracted from `ChatSession`: system prompt assembly,
 * autonomous continuation evaluation, permission rule cascade, retry/failover resolution,
 * context breakdown, transcript search/fork formatting, and team/subagent tool wiring.
 */
import {
  SessionContextDeltaTracker,
  buildSessionContextBreakdown,
  evaluateAutonomousContinuation,
  forkSessionHistoryToTranscript,
  formatSessionContextDeltaBlock,
  formatSessionModelList,
  formatSessionSavedList,
  reconstructContextDeltaBaselineFromTranscript,
  searchSessionTranscriptHistory,
  type SessionContextDeltaSnapshot
} from "@openagentsinc/agent/psionic-engine/context/sessionContextDelta.ts"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import type { RollbackToolRegistry } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import { tbenchCapabilities } from "#capabilities/tbench"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import { discoverCustomAgentProfiles, type CustomAgentProfile } from "../agents/customProfiles.ts"
import { ImplicitTeamManager, buildPsionicCoordinatorSystemPrompt } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { AgentId, SessionId } from "../contracts/ids.ts"
import {
  discoverOutputStyles,
  findOutputStyle,
  formatOutputStyleBlock,
  type OutputStyleDefinition
} from "../outputStyles/loader.ts"
import {
  checkModelAllowed,
  extractManagedPermissionRules,
  filterPermissionRulesForPolicy,
  type EnterpriseManagedPolicy
} from "../policy/managedPolicy.ts"
import { readLegacyMemoryEntries, type LegacyMemoryEntry } from "../memory/index.ts"
import type {
  BareIsolationPolicy,
  PsionicSettings,
  SettingsCascadeResult
} from "../runtime/settingsCascade.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import { canonicalizeWorkspacePath, inspectWorkspaceUntrustedArtifacts } from "../runtime/trust.ts"
import type { SkillsWatcher } from "@openagentsinc/agent/skills/index.ts"
import {
  discoverCustomSlashCommands,
  formatInvokedSkillsBlock,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry,
  type InvokedSkillRecord
} from "../skills/discovery.ts"
import {
  createSessionSkillsWatcher,
  discoverCascadeAwareSessionSkills
} from "./turnSkillsPipeline.ts"
import {
  CORE_PLUGIN_IDS,
  type SessionActivePluginSnapshot
} from "../plugins/corePluginContributors.ts"
import { resolveSessionRollbackRegistryForSupervisor } from "../plugins/clearingRuntimeHooks.ts"
import { buildPluginOwnedBaseSystemPrompt } from "../plugins/corePromptContributors.ts"
import {
  formatCompactionImmuneGotchasBlock,
  formatDynamicToolCatalogBlock,
  mergeDeferredToolCandidates,
  type DiscoveredGotchaFile,
  type ToolSurfaceMode
} from "../systemone/toolSurface.ts"
import type { TurnBriefingResult } from "../systemone/turnBriefing.ts"
import {
  EXECUTE_BATCH_TOOL_NAME,
  createBatchSessionStore,
  createExecuteBatchWorkspaceTool,
  type CreateExecuteBatchToolOptions,
  type ExecuteBatchInnerToolInvoker,
  type ExecuteBatchWorkspaceTool
} from "../tools/executeBatchTool.ts"
import type { SessionCredentialVaultManager } from "../plugins/sessionCredentialVault.ts"
import {
  TEAM_CREATE_TOOL_NAME,
  TEAM_DELETE_TOOL_NAME,
  createTeamLifecycleTools,
  createTeamTools
} from "../tools/teamTools.ts"
import { WORKFLOW_TOOL_NAME, createWorkflowTool } from "../tools/workflowTool.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { DecisionAuditStore, DecisionGateSettings } from "./decisionGate.ts"
import {
  buildActiveGoalSystemContext,
  buildPersistentModeInstructions,
  type GoalStore
} from "./goalMode.ts"
import {
  discoverWorkspaceInstructions,
  formatWorkspaceInstructionsBlock,
  NestedInstructionTracker,
  type DiscoveredInstructionFile
} from "./instructions.ts"
import type { PsionicMemoryStore } from "./memoryStore.ts"
import {
  enforcePermissionFloor,
  loadPersistedPermissionRules,
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type PermissionDecision,
  type PermissionRule
} from "./permissions.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  OPENAGENTS_PQ4A_MODEL_ID,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  buildOpenAgentsCloudEndpoint,
  buildSessionRetryOptions,
  isLocalPsionicMetalEndpoint,
  isSupportedLocalPq4aModel,
  isSupportedLocalZeratulModel,
  matchCatalogModel,
  optionToEndpoint,
  resolveKnownCloudModel,
  resolveLocalPsionicFallbackEndpoints,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"
import { buildActiveRsiSystemContext, type RsiLoopStore } from "./rsiMode.ts"
import { invokeAuditedInnerToolDirect, type SessionHooksBridge } from "./sessionHooksBridge.ts"
import { mergeBuiltinLearningOutputStyle, type ChatSessionOptions } from "./sessionTypes.ts"
import {
  AGENT_TOOL_NAME,
  createSubagentTool,
  type SubagentRegistry,
  type SubagentSessionFactoryInput,
  type SubagentWorkspaceTool
} from "./subagent.ts"
import { dedupePermissionRules } from "./toolSurfaceAssembler.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"

export {
  SessionContextDeltaTracker,
  buildSessionContextBreakdown,
  evaluateAutonomousContinuation,
  forkSessionHistoryToTranscript,
  formatSessionContextDeltaBlock,
  formatSessionModelList,
  formatSessionSavedList,
  reconstructContextDeltaBaselineFromTranscript,
  searchSessionTranscriptHistory,
  type SessionContextDeltaSnapshot
}
export function computeConfiguredSessionPermissionRules(deps: {
  readonly cascade: SettingsCascadeResult
  readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  readonly loadSettingsPermissionsEnabled: boolean
  readonly explicitPermissionRules: ReadonlyArray<PermissionRule>
  readonly cwd: string
  readonly homeDir: string | undefined
  readonly workspaceTrusted: boolean
  readonly managedSettingsPath: string | undefined
}): ReadonlyArray<PermissionRule> {
  const managedPolicyPermissionRules = extractManagedPermissionRules(deps.enterprisePolicy)
  if (!deps.loadSettingsPermissionsEnabled) {
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([...managedPolicyPermissionRules, ...deps.explicitPermissionRules]),
      deps.enterprisePolicy
    )
  }
  if (
    deps.cascade.bare &&
    deps.cascade.bareIsolation.skipUserSettings &&
    deps.cascade.bareIsolation.skipProjectSettings &&
    deps.cascade.bareIsolation.skipLocalSettings
  ) {
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([
        ...managedPolicyPermissionRules,
        ...deps.explicitPermissionRules,
        ...deps.cascade.permissionRules
      ]),
      deps.enterprisePolicy
    )
  }
  const allowedRuleSources = new Set<string>(["policy", "cli"])
  for (const src of deps.cascade.activeSources) {
    if (src === "user") allowedRuleSources.add("userSettings")
    else if (src === "project") allowedRuleSources.add("projectSettings")
    else if (src === "local") allowedRuleSources.add("localSettings")
    else allowedRuleSources.add(src)
  }
  const persistedRules = loadPersistedPermissionRules({
    cwd: deps.cwd,
    homeDir: deps.homeDir,
    trustedWorkspace: deps.workspaceTrusted,
    managedSettingsPath: deps.managedSettingsPath
  }).filter((rule) => allowedRuleSources.has(rule.source))
  return filterPermissionRulesForPolicy(
    dedupePermissionRules([
      ...managedPolicyPermissionRules,
      ...deps.explicitPermissionRules,
      ...deps.cascade.permissionRules,
      ...persistedRules
    ]),
    deps.enterprisePolicy
  )
}
export function resolveAgentProfileModelEndpoint(deps: {
  readonly requestedModel: string
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly cloudAuth: OpenAgentsStoredAuth | undefined
  readonly currentEndpoint: ChatEndpoint
  readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
}): ChatEndpoint | undefined {
  const trimmed = deps.requestedModel.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "inherit") return undefined
  const matched = matchCatalogModel(deps.catalog, trimmed)
  if (matched) {
    return checkModelAllowed(matched.id, matched.provider, deps.enterprisePolicy).allowed
      ? optionToEndpoint(matched)
      : undefined
  }
  if (cloudCapabilities.cloudEnabled && deps.mode !== "local" && deps.cloudAuth) {
    const knownCloud = resolveKnownCloudModel(trimmed)
    if (knownCloud) {
      const cloudEndpoint = buildOpenAgentsCloudEndpoint(deps.cloudAuth, knownCloud.id)
      if (
        checkModelAllowed(cloudEndpoint.model, cloudEndpoint.provider, deps.enterprisePolicy)
          .allowed
      ) {
        return cloudEndpoint
      }
    }
  }
  if (
    deps.catalog.length === 0 &&
    checkModelAllowed(trimmed, deps.currentEndpoint.provider, deps.enterprisePolicy).allowed
  ) {
    return { ...deps.currentEndpoint, model: trimmed }
  }
  return undefined
}
export function resolveActiveModelLabel(
  endpoint: ChatEndpoint,
  catalog: ReadonlyArray<AvailableModelOption>
): string | undefined {
  const hit = catalog.find((opt) => opt.id === endpoint.model && opt.baseUrl === endpoint.baseUrl)
  if (hit) return hit.label
  if (
    endpoint.model === "psionic/zeratul" ||
    endpoint.executionStrategy === "zeratul-crafted"
  ) {
    return "Zeratul · PQ4A + Zealot"
  }
  if (endpoint.provider === "psionic-pq4a" || endpoint.model === "local/pq4a") {
    return "PQ4A — Psionic Qwen 4 Abliterated (35B-A3B MoE + surgical L11–L24 LoRA on local Apple Silicon Metal)"
  }
  if (endpoint.provider === "psionic-nemochonk" || endpoint.model === "local/mistral-5-nano") {
    return "Mistral 5 Nano — NemoChonk 95B-A7B MoE on local Apple Silicon Metal"
  }
  if (endpoint.provider === "psionic-glimmer" || endpoint.model === "local/muse-glimmer-1.5") {
    return "Muse Glimmer 1.5 — Meta 30B Dense + DFlash-2 B=16 on local Apple Silicon Metal"
  }
  return undefined
}
export function resolveAvailableCloudSubagentModels(
  mode: ExecutionMode,
  catalog: ReadonlyArray<AvailableModelOption>,
  cloudAuth: OpenAgentsStoredAuth | undefined
): ReadonlyArray<string> {
  if (!cloudCapabilities.cloudEnabled || mode === "local") return []
  const cloudModels = catalog.filter((m) => m.status === "cloud" && m.provider === "openagents")
  const ids = new Set<string>()
  for (const m of cloudModels) {
    if (m.id === OPENAGENTS_NEON_MODEL_ID) {
      ids.add(`${OPENAGENTS_NEON_MODEL_ID} (alias: neon)`)
    } else if (m.id === OPENAGENTS_CARBON_MODEL_ID) {
      ids.add(`${OPENAGENTS_CARBON_MODEL_ID} (alias: carbon)`)
    }
  }
  if (ids.size === 0 && cloudAuth) {
    ids.add(`${OPENAGENTS_NEON_MODEL_ID} (alias: neon)`)
    ids.add(`${OPENAGENTS_CARBON_MODEL_ID} (alias: carbon)`)
  }
  return [...ids]
}
function formatActiveContainerBindingPromptBlock(binding: SessionContainerBinding): string {
  return [
    "[Active Terminal-Bench Container]",
    `- Container: ${binding.containerName}${binding.taskSlug ? ` (task: ${binding.taskSlug})` : ""}`,
    `- Workdir: ${binding.containerWorkdir}`,
    ...(binding.composeProjectName
      ? [
          `- Compose Project: ${binding.composeProjectName} (primary: ${binding.primaryService ?? "main"}; services: ${(binding.composeServices ?? []).join(", ")})`,
          "- Use read-only `container_logs({ service, tail, since })` to inspect sibling compose service logs."
        ]
      : []),
    ...(binding.vnc
      ? (() => {
          const vncLine = tbenchCapabilities.formatVncBridgePromptLine(binding.vnc)
          return vncLine ? [vncLine] : []
        })()
      : []),
    "- All workspace tools (`bash`, `read`, `read_image`, `list`, `glob`, `grep`, `write`, `edit`) execute directly inside this isolated Linux container.",
    "- The official verifier tests are NOT mounted inside this container — do not search `/` for hidden test files. Move promptly from inspection to writing/editing target files, and verify with a reusable self-test script under `/tmp` (leave `/app` clean of temporary files)."
  ].join("\n")
}
function filterIdleDefaultDelegationSection(
  rawSection: string | undefined,
  toolSurfaceMode: ToolSurfaceMode,
  depth: number,
  endpoint: ChatEndpoint
): string | undefined {
  if (!rawSection || rawSection.length === 0) return undefined
  if (
    toolSurfaceMode === "lean" &&
    depth === 0 &&
    !isLocalPsionicMetalEndpoint(endpoint) &&
    rawSection.startsWith('<delegation_policy scope="default" revision="0">') &&
    !rawSection.includes("Complexity advisor hint:") &&
    rawSection.includes("($0.00") &&
    !rawSection.includes("<trace_seller")
  ) {
    return undefined
  }
  return rawSection
}
export function buildSessionSystemPrompt(deps: {
  readonly explicitSystemPrompt: string | undefined
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly modelLabel: string | undefined
  readonly mode: ExecutionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly subagentModel: string | undefined
  readonly subagentEffort: ReasoningEffortProfile | undefined
  readonly availableCloudSubagentModels: ReadonlyArray<string>
  readonly headlessMode: boolean
  readonly coordinatorMode: boolean
  readonly activeProfile: CustomAgentProfile | undefined
  readonly appendSystemPromptText: string | undefined
  readonly invokedSkills: ReadonlyArray<InvokedSkillRecord>
  readonly activeOutputStyleDefinition: OutputStyleDefinition | undefined
  readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly pinnedGotchas: ReadonlyArray<DiscoveredGotchaFile>
  readonly memoryPromptSectionSnapshot: string
  readonly delegationPromptSection?: string | undefined
  readonly toolSurfaceMode: ToolSurfaceMode
  readonly depth: number
  readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
  readonly dynamicTools: ReadonlyArray<WorkspaceTool>
  readonly blanketDeniedDynamic: ReadonlySet<string>
  readonly persistentMode: boolean
  readonly goalStore: GoalStore
  readonly rsiStore: RsiLoopStore
  readonly containerBinding: SessionContainerBinding | null
  readonly pluginState?: SessionActivePluginSnapshot | undefined
}): string {
  const ps = deps.pluginState
  const allow = (id: string): boolean => (ps ? ps.isPluginEnabled(id) : true)
  const allowContainers = ps ? ps.isContainerToolsAllowed : true
  const invokedSkillsBlock = allow(CORE_PLUGIN_IDS.skills)
    ? formatInvokedSkillsBlock(deps.invokedSkills)
    : ""
  const outputStyleBlock = allow(CORE_PLUGIN_IDS.persona)
    ? formatOutputStyleBlock(deps.activeOutputStyleDefinition)
    : ""
  if (deps.explicitSystemPrompt !== undefined) {
    const dynamicExtras: Array<string> = []
    if (deps.coordinatorMode && allow(CORE_PLUGIN_IDS.subagents)) {
      dynamicExtras.push(
        buildPsionicCoordinatorSystemPrompt({
          cwd: deps.cwd,
          modelIdentity: deps.modelLabel ?? deps.endpoint.model
        })
      )
    }
    if (deps.containerBinding && allowContainers) {
      dynamicExtras.push(formatActiveContainerBindingPromptBlock(deps.containerBinding))
    }
    if (
      allow(CORE_PLUGIN_IDS.persona) &&
      deps.activeProfile &&
      deps.activeProfile.systemPrompt.trim().length > 0
    ) {
      dynamicExtras.push(
        `<agent_profile name="${deps.activeProfile.name}">\n${deps.activeProfile.systemPrompt.trim()}\n</agent_profile>`
      )
    }
    if (deps.appendSystemPromptText && deps.appendSystemPromptText.length > 0) {
      dynamicExtras.push(deps.appendSystemPromptText)
    }
    if (invokedSkillsBlock.length > 0) dynamicExtras.push(invokedSkillsBlock)
    if (outputStyleBlock.length > 0) dynamicExtras.push(outputStyleBlock)
    if (dynamicExtras.length === 0) return deps.explicitSystemPrompt
    if (deps.explicitSystemPrompt.length === 0) return dynamicExtras.join("\n\n")
    const sep = deps.explicitSystemPrompt.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
      ? "\n\n"
      : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n\n`
    return `${deps.explicitSystemPrompt}${sep}${dynamicExtras.join("\n\n")}`
  }
  if (ps?.bareModelMode && !deps.appendSystemPromptText) {
    return ""
  }
  const identity = {
    model: deps.endpoint.model,
    provider: deps.endpoint.provider,
    label: deps.modelLabel,
    mode: deps.mode,
    baseUrl: deps.endpoint.baseUrl,
    reasoningEffort: deps.reasoningEffort,
    subagentModel: deps.subagentModel,
    subagentEffort: deps.subagentEffort,
    availableCloudSubagentModels: deps.availableCloudSubagentModels
  }
  const base = buildPluginOwnedBaseSystemPrompt({
    cwd: deps.cwd,
    headlessMode: deps.headlessMode,
    identity,
    pluginState: ps
  })
  const sections: Array<string> = base.length > 0 ? [base] : []
  if (deps.coordinatorMode && allow(CORE_PLUGIN_IDS.subagents)) {
    sections.push(
      buildPsionicCoordinatorSystemPrompt({
        cwd: deps.cwd,
        modelIdentity: identity.label ?? identity.model
      })
    )
  }
  if (allow(CORE_PLUGIN_IDS.projectInstructions)) {
    const instructionsBlock = formatWorkspaceInstructionsBlock(deps.workspaceInstructions)
    if (instructionsBlock.length > 0) sections.push(instructionsBlock)
    const gotchasBlock = formatCompactionImmuneGotchasBlock(deps.pinnedGotchas)
    if (gotchasBlock.length > 0) sections.push(gotchasBlock)
  }
  if (invokedSkillsBlock.length > 0) sections.push(invokedSkillsBlock)
  if (allow(CORE_PLUGIN_IDS.memory) && deps.memoryPromptSectionSnapshot.length > 0) {
    sections.push(deps.memoryPromptSectionSnapshot)
  }
  if (allow(CORE_PLUGIN_IDS.cloudCommerce)) {
    const effectiveDelegationSection = filterIdleDefaultDelegationSection(
      deps.delegationPromptSection,
      deps.toolSurfaceMode,
      deps.depth,
      deps.endpoint
    )
    if (effectiveDelegationSection && effectiveDelegationSection.length > 0) {
      sections.push(effectiveDelegationSection)
    }
  }
  if (allow(CORE_PLUGIN_IDS.batchRouter)) {
    const catalogTools =
      deps.toolSurfaceMode === "lean" && deps.depth === 0
        ? mergeDeferredToolCandidates(deps.dynamicToolCandidates, [])
        : deps.dynamicTools.filter((t) => !deps.blanketDeniedDynamic.has(t.name))
    const dynamicCatalogBlock = formatDynamicToolCatalogBlock(catalogTools, { maxSummaryChars: 42 })
    if (dynamicCatalogBlock.length > 0) sections.push(dynamicCatalogBlock)
  }
  if (allow(CORE_PLUGIN_IDS.goalsRsi)) {
    if (deps.persistentMode) sections.push(buildPersistentModeInstructions())
    const activeGoal = deps.goalStore.getGoal()
    if (activeGoal && activeGoal.status !== "complete") {
      sections.push(buildActiveGoalSystemContext(activeGoal))
    }
    const activeRsi = deps.rsiStore.getLoop()
    if (activeRsi && activeRsi.status !== "complete") {
      sections.push(buildActiveRsiSystemContext(activeRsi))
    }
  }
  if (deps.containerBinding && allowContainers) {
    sections.push(formatActiveContainerBindingPromptBlock(deps.containerBinding))
  }
  if (
    allow(CORE_PLUGIN_IDS.persona) &&
    deps.activeProfile &&
    deps.activeProfile.systemPrompt.trim().length > 0
  ) {
    sections.push(
      `<agent_profile name="${deps.activeProfile.name}">\n${deps.activeProfile.systemPrompt.trim()}\n</agent_profile>`
    )
  }
  if (deps.appendSystemPromptText && deps.appendSystemPromptText.length > 0) {
    sections.push(deps.appendSystemPromptText)
  }
  if (outputStyleBlock.length > 0) sections.push(outputStyleBlock)
  return sections.join("\n\n")
}
export function captureSessionContextDeltaSnapshot(deps: {
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly modelLabel: string | undefined
  readonly coordinatorMode: boolean
  readonly activeProfile: CustomAgentProfile | undefined
  readonly invokedSkills: ReadonlyArray<InvokedSkillRecord>
  readonly activeOutputStyleDefinition: OutputStyleDefinition | undefined
  readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly pinnedGotchas: ReadonlyArray<DiscoveredGotchaFile>
  readonly memoryPromptSectionSnapshot: string
  readonly delegationPromptSection?: string | undefined
  readonly toolSurfaceMode: ToolSurfaceMode
  readonly depth: number
  readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
  readonly dynamicTools: ReadonlyArray<WorkspaceTool>
  readonly blanketDeniedDynamic: ReadonlySet<string>
  readonly persistentMode: boolean
  readonly goalStore: GoalStore
  readonly rsiStore: RsiLoopStore
  readonly containerBinding: SessionContainerBinding | null
  readonly pluginState?: SessionActivePluginSnapshot | undefined
}): SessionContextDeltaSnapshot {
  const ps = deps.pluginState
  const allow = (id: string): boolean => (ps ? ps.isPluginEnabled(id) : true)
  const allowContainers = ps ? ps.isContainerToolsAllowed : true
  const catalogTools = allow(CORE_PLUGIN_IDS.batchRouter)
    ? deps.toolSurfaceMode === "lean" && deps.depth === 0
      ? mergeDeferredToolCandidates(deps.dynamicToolCandidates, [])
      : deps.dynamicTools.filter((t) => !deps.blanketDeniedDynamic.has(t.name))
    : []
  const activeGoal = allow(CORE_PLUGIN_IDS.goalsRsi) ? deps.goalStore.getGoal() : undefined
  const activeRsi = allow(CORE_PLUGIN_IDS.goalsRsi) ? deps.rsiStore.getLoop() : undefined
  return {
    invokedSkillsBlock: allow(CORE_PLUGIN_IDS.skills)
      ? formatInvokedSkillsBlock(deps.invokedSkills)
      : "",
    dynamicCatalogBlock: allow(CORE_PLUGIN_IDS.batchRouter)
      ? formatDynamicToolCatalogBlock(catalogTools, { maxSummaryChars: 42 })
      : "",
    gotchasBlock: allow(CORE_PLUGIN_IDS.projectInstructions)
      ? formatCompactionImmuneGotchasBlock(deps.pinnedGotchas)
      : "",
    goalBlock:
      activeGoal && activeGoal.status !== "complete"
        ? buildActiveGoalSystemContext(activeGoal)
        : "",
    rsiBlock:
      activeRsi && activeRsi.status !== "complete" ? buildActiveRsiSystemContext(activeRsi) : "",
    persistentModeBlock:
      allow(CORE_PLUGIN_IDS.goalsRsi) && deps.persistentMode
        ? buildPersistentModeInstructions()
        : "",
    delegationBlock: allow(CORE_PLUGIN_IDS.cloudCommerce)
      ? (filterIdleDefaultDelegationSection(
          deps.delegationPromptSection,
          deps.toolSurfaceMode,
          deps.depth,
          deps.endpoint
        ) ?? "")
      : "",
    outputStyleBlock: allow(CORE_PLUGIN_IDS.persona)
      ? formatOutputStyleBlock(deps.activeOutputStyleDefinition)
      : "",
    verifiedMemoryBlock: allow(CORE_PLUGIN_IDS.memory) ? deps.memoryPromptSectionSnapshot : "",
    workspaceInstructionsBlock: allow(CORE_PLUGIN_IDS.projectInstructions)
      ? formatWorkspaceInstructionsBlock(deps.workspaceInstructions)
      : "",
    coordinatorBlock:
      deps.coordinatorMode && allow(CORE_PLUGIN_IDS.subagents)
        ? buildPsionicCoordinatorSystemPrompt({
            cwd: deps.cwd,
            modelIdentity: deps.modelLabel ?? deps.endpoint.model
          })
        : "",
    containerBindingBlock:
      deps.containerBinding && allowContainers
        ? formatActiveContainerBindingPromptBlock(deps.containerBinding)
        : "",
    activeProfileBlock:
      allow(CORE_PLUGIN_IDS.persona) &&
      deps.activeProfile &&
      deps.activeProfile.systemPrompt.trim().length > 0
        ? `<agent_profile name="${deps.activeProfile.name}">\n${deps.activeProfile.systemPrompt.trim()}\n</agent_profile>`
        : ""
  }
}
export function computeSessionRetryOptions(deps: {
  readonly endpoint: ChatEndpoint
  readonly mode: ExecutionMode
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly fallbackModel: string | undefined
  readonly fallbackEndpoints: ReadonlyArray<ChatEndpoint> | undefined
  readonly retryOptionsOverride: ProviderRetryOptions | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly onRetryCallback: ((info: ProviderRetryNotice) => void) | undefined
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly homeDir?: string | undefined
}): ProviderRetryOptions {
  const useLocalCatalogFailover =
    !cloudCapabilities.cloudEnabled ||
    deps.mode === "local" ||
    deps.endpoint.provider === "local" ||
    deps.endpoint.provider.startsWith("psionic-")
  const catalogForFailover = useLocalCatalogFailover ? deps.catalog : []
  const resolvedHeaderTimeoutMs =
    deps.retryOptionsOverride?.headerTimeoutMs ?? deps.apiTimeoutMs
  const resolvedIdleTimeoutMs =
    deps.retryOptionsOverride?.idleTimeoutMs ?? deps.apiTimeoutMs
  const base = buildSessionRetryOptions({
    primaryEndpoint: deps.endpoint,
    catalog: catalogForFailover,
    explicitFallbackModel: deps.fallbackModel,
    explicitFallbackEndpoints: deps.fallbackEndpoints,
    ...(deps.retryOptionsOverride?.maxRetries !== undefined
      ? { maxRetries: deps.retryOptionsOverride.maxRetries }
      : {}),
    ...(deps.retryOptionsOverride?.baseDelayMs !== undefined
      ? { baseDelayMs: deps.retryOptionsOverride.baseDelayMs }
      : {}),
    ...(deps.retryOptionsOverride?.maxDelayMs !== undefined
      ? { maxDelayMs: deps.retryOptionsOverride.maxDelayMs }
      : {}),
    ...(resolvedHeaderTimeoutMs !== undefined ? { headerTimeoutMs: resolvedHeaderTimeoutMs } : {}),
    ...(resolvedIdleTimeoutMs !== undefined ? { idleTimeoutMs: resolvedIdleTimeoutMs } : {}),
    ...(deps.retryOptionsOverride?.forceHeaderGuard !== undefined
      ? { forceHeaderGuard: deps.retryOptionsOverride.forceHeaderGuard }
      : {}),
    ...(deps.retryOptionsOverride?.nonStreamingFallbackOnOverload !== undefined
      ? {
          nonStreamingFallbackOnOverload: deps.retryOptionsOverride.nonStreamingFallbackOnOverload
        }
      : {}),
    onRetry: (info) => {
      deps.retryOptionsOverride?.onRetry?.(info)
      deps.onRetryCallback?.(info)
    }
  })
  const nextFallbacks: Array<ChatEndpoint> = [...(base.fallbackEndpoints ?? [])]
  if (useLocalCatalogFailover && nextFallbacks.length === 0 && catalogForFailover.length > 0) {
    const discovered = resolveLocalPsionicFallbackEndpoints(deps.endpoint, catalogForFailover, {
      explicitFallbackModel: deps.fallbackModel
    })
    nextFallbacks.push(...discovered)
  }
  // Automatic runtime Cloud PQ4A (`openagents/pq4a`) failover when local PQ4A (`:8093`) becomes contested or offline.
  // Insert FIRST so pre-flight contention guard routes immediately to fast Cloud PQ4A (~1s TTFT).
  const isPrimaryLocalPq4a =
    (deps.endpoint.provider === "psionic-local" || deps.endpoint.provider === "psionic-pq4a") &&
    (isSupportedLocalZeratulModel(deps.endpoint.model) || isSupportedLocalPq4aModel(deps.endpoint.model))
  if (isPrimaryLocalPq4a && cloudCapabilities.cloudEnabled && deps.mode !== "local") {
    const auth = deps.cloudAuth ?? cloudCapabilities.readStoredCloudAuth(deps.homeDir)
    if (auth) {
      const cloudEp: ChatEndpoint = {
        ...buildOpenAgentsCloudEndpoint(auth, OPENAGENTS_PQ4A_MODEL_ID),
        ...(deps.endpoint.executionStrategy !== undefined
          ? { executionStrategy: deps.endpoint.executionStrategy }
          : {})
      }
      if (!nextFallbacks.some((ep) => ep.baseUrl === cloudEp.baseUrl && ep.model === cloudEp.model)) {
        nextFallbacks.unshift(cloudEp)
      }
    }
  }
  if (nextFallbacks.length > 0) {
    return { ...base, fallbackEndpoints: nextFallbacks }
  }
  return base
}
export function formatSessionWorkspaceTrustStatus(
  cwd: string,
  workspaceTrusted: boolean,
  settingsCascade: SettingsCascadeResult
): string {
  const canonicalPath = canonicalizeWorkspacePath(cwd)
  const artifacts = inspectWorkspaceUntrustedArtifacts(canonicalPath)
  const lines = [
    `Workspace trust: ${workspaceTrusted ? "TRUSTED (Phase 2)" : "UNTRUSTED (Phase 1 safe env only)"}`,
    `Workspace root:  ${canonicalPath}`
  ]
  if (artifacts.detectedPaths.length > 0) {
    lines.push(`Repo config(s):  ${artifacts.detectedPaths.length} detected`)
    for (const p of artifacts.detectedPaths) lines.push(`  • ${p}`)
  } else {
    lines.push("Repo config(s):  (none detected)")
  }
  if (settingsCascade.warnings.length > 0) {
    lines.push(`Settings warnings (${settingsCascade.warnings.length}):`)
    for (const w of settingsCascade.warnings) lines.push(`  • [${w.code}] ${w.message}`)
  }
  lines.push("Usage: /trust status | /trust grant | /trust revoke")
  return lines.join("\n")
}
export function createSessionTeamAndSubagentSubsystems(deps: {
  readonly depth: number
  readonly agentId: AgentId
  readonly sessionId: SessionId
  readonly homeDir: string | undefined
  readonly workflowsDir: string
  readonly coordinatorMode: boolean
  readonly resolvedTools: ReadonlyArray<WorkspaceTool>
  readonly extraBuiltins: Array<WorkspaceTool>
  readonly sessionOptions: ChatSessionOptions | undefined
  readonly subagents: SubagentRegistry
  readonly taskRuntime: TaskRuntime
  readonly hooks: SessionHooksBridge
  readonly decisionStore: DecisionAuditStore
  readonly getCwd: () => string
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getDefaultSubagentModel: () => string | undefined
  readonly getParentReasoningEffort: () => ReasoningEffortProfile
  readonly getDefaultSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getDynamicTools: () => ReadonlyArray<WorkspaceTool>
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getCustomAgentProfiles: () => ReadonlyArray<CustomAgentProfile>
  readonly getPermissionMode: () => AgentPermissionMode
  readonly getParentTranscript: () => SessionTranscriptWriter | undefined
  readonly getSystemPrompt: () => string
  readonly getHistory: () => ReadonlyArray<ChatMessage>
  readonly getLastTurnBriefing: () => TurnBriefingResult | undefined
  readonly getPinnedGotchas: () => ReadonlyArray<DiscoveredGotchaFile>
  readonly getWorktreeRoot: () => string | undefined
  readonly getContainerBinding: () => SessionContainerBinding | null
  readonly getLastDecisionEndpoint: () => DecisionEndpoint | undefined
  readonly getDecisionSettings: () => DecisionGateSettings
  readonly isCodeModeEnabled: () => boolean
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly addSessionAllowRule: (toolName: string, pattern?: string) => void
  readonly evaluateToolPermission: (
    toolName: string,
    opts: {
      readonly isReadOnly: boolean
      readonly rawArgs?: string | undefined
      readonly parsedInput?: unknown
    }
  ) => PermissionDecision
  readonly createChildSession: (
    input: SubagentSessionFactoryInput
  ) => import("./subagent.ts").SubagentSessionLike
  readonly delegationHost?: SessionDelegationHost | undefined
  readonly getMcpManager?: (() => import("../mcp/client.ts").McpManager | undefined) | undefined
  readonly getAskUserQuestionHandler?:
    | (() => import("../tools/askUserQuestionTool.ts").AskUserQuestionHandler | undefined)
    | undefined
  readonly traceSellerHost?: SessionTraceSellerHost | undefined
  readonly getSubagentServiceEffect?:
    | (() => Effect.Effect<
        import("@openagentsinc/agent/psionic-engine/SubagentService.ts").SubagentServiceShape
      >)
    | undefined
  readonly forkBackgroundEffect?:
    | (<A, E>(label: string, effect: Effect.Effect<A, E>) => void)
    | undefined
  readonly isTraceSellerPluginAdmitted?: (() => boolean) | undefined
  readonly modWorker?: (() => ModWorkerSupervisor | undefined) | ModWorkerSupervisor | undefined
  readonly ensurePluginRuntimeReady?: (() => Promise<void>) | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
}): {
  readonly teamManager: ImplicitTeamManager | undefined
  readonly subagentTool: SubagentWorkspaceTool | undefined
  readonly executeBatchTool: ExecuteBatchWorkspaceTool | undefined
} {
  const { depth, resolvedTools, extraBuiltins, sessionOptions } = deps
  const teamManager =
    depth === 0
      ? new ImplicitTeamManager({
          sessionId: deps.sessionId,
          teamId: sessionOptions?.teamId,
          leaderId: deps.agentId,
          leaderName: sessionOptions?.agentName ?? "leader",
          leaderRole:
            sessionOptions?.agentRole ?? (deps.coordinatorMode ? "coordinator" : "leader"),
          getCwd: deps.getCwd,
          getEndpoint: deps.getEndpoint,
          getCatalog: deps.getCatalog,
          getMode: deps.getMode,
          getCloudAuth: deps.getCloudAuth,
          getDefaultSubagentModel: deps.getDefaultSubagentModel,
          getParentReasoningEffort: deps.getParentReasoningEffort,
          getDefaultSubagentEffort: deps.getDefaultSubagentEffort,
          getBaseTools: deps.getBaseTools,
          getDynamicTools: deps.getDynamicTools,
          getSkills: deps.getSkills,
          getPermissionMode: deps.getPermissionMode,
          onLeaderAllowSessionRule: (toolName) => {
            deps.addSessionAllowRule(toolName)
          },
          getParentTranscript: deps.getParentTranscript,
          getHomeDir: () => deps.homeDir,
          teamsDir: sessionOptions?.teamsDir,
          subagentRegistry: deps.subagents,
          taskRuntime: deps.taskRuntime,
          createChildSession: deps.createChildSession,
          autoRegisterLeader:
            sessionOptions?.registerInTeamDirectory === true ||
            sessionOptions?.teamsDir !== undefined ||
            sessionOptions?.homeDir !== undefined,
          mailboxPermissionTimeoutMs: sessionOptions?.mailboxPermissionTimeoutMs,
          mailboxPermissionPollIntervalMs: sessionOptions?.mailboxPermissionPollIntervalMs
        })
      : undefined
  if (depth === 0 && teamManager) {
    const teamTools = [
      ...createTeamTools(teamManager),
      ...createTeamLifecycleTools({
        teamManager,
        homeDir: deps.homeDir,
        ...(sessionOptions?.teamsDir ? { teamsRootDir: sessionOptions.teamsDir } : {})
      })
    ]
    for (const teamTool of teamTools) {
      if (
        !resolvedTools.some((t) => t.name === teamTool.name) &&
        !extraBuiltins.some((t) => t.name === teamTool.name)
      ) {
        extraBuiltins.push(teamTool)
      }
    }
  } else if (
    depth === 0 &&
    !resolvedTools.some((t) => t.name === TEAM_CREATE_TOOL_NAME) &&
    !resolvedTools.some((t) => t.name === TEAM_DELETE_TOOL_NAME)
  ) {
    extraBuiltins.push(
      ...createTeamLifecycleTools({
        homeDir: deps.homeDir,
        ...(sessionOptions?.teamsDir ? { teamsRootDir: sessionOptions.teamsDir } : {})
      })
    )
  }
  let subagentTool: SubagentWorkspaceTool | undefined
  if (
    depth === 0 &&
    sessionOptions?.enableSubagents !== false &&
    !resolvedTools.some((tool) => tool.name === AGENT_TOOL_NAME)
  ) {
    subagentTool = createSubagentTool({
      getEndpoint: deps.getEndpoint,
      getCatalog: deps.getCatalog,
      getMode: deps.getMode,
      getCloudAuth: deps.getCloudAuth,
      getDefaultSubagentModel: deps.getDefaultSubagentModel,
      getParentReasoningEffort: deps.getParentReasoningEffort,
      getDefaultSubagentEffort: deps.getDefaultSubagentEffort,
      getBaseTools: deps.getBaseTools,
      getDynamicTools: deps.getDynamicTools,
      getSkills: deps.getSkills,
      getCustomAgentProfiles: deps.getCustomAgentProfiles,
      getPermissionMode: deps.getPermissionMode,
      getParentTranscript: deps.getParentTranscript,
      getHomeDir: () => deps.homeDir,
      getSessionId: () => deps.sessionId,
      getTurnNumber: () => {
        const current = deps.taskRuntime.getCurrentTurnNumber()
        return current > 0 ? current : undefined
      },
      getParentForkSnapshot: () => ({
        provider: deps.getEndpoint().provider,
        model: deps.getEndpoint().model,
        baseUrl: deps.getEndpoint().baseUrl,
        systemPrompt: deps.getSystemPrompt(),
        messages: deps.getHistory().map((m) => ({
          ...m,
          ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
        }))
      }),
      getCwd: deps.getCwd,
      getDepth: () => depth,
      getEvidenceBriefing: () => {
        const parts: Array<string> = []
        const lastBrief = deps.getLastTurnBriefing()
        if (lastBrief && lastBrief.briefingBlock.length > 0) parts.push(lastBrief.briefingBlock)
        const gotchas = formatCompactionImmuneGotchasBlock(deps.getPinnedGotchas())
        if (gotchas.length > 0) parts.push(gotchas)
        return parts.length > 0 ? parts.join("\n\n") : undefined
      },
      registry: deps.subagents,
      taskRuntime: deps.taskRuntime,
      delegationHost: deps.delegationHost,
      getMcpManager: deps.getMcpManager,
      getAskUserQuestionHandler: deps.getAskUserQuestionHandler,
      getSubagentServiceEffect: deps.getSubagentServiceEffect,
      forkBackgroundEffect: deps.forkBackgroundEffect,
      wrapApprovalHandler: ({ workerId, workerName, leaderHandler, signal }) => {
        if (!leaderHandler) return undefined
        return async (req) => {
          if (signal?.aborted) return "deny"
          const label = workerName.trim() || workerId
          const rawDecision = await leaderHandler({
            ...req,
            summary: `[worker: ${label}] ${req.summary}`,
            reason: `${req.reason} (requested by subagent '${label}')`,
            workerId,
            workerName: label
          })
          const normalized = normalizeToolApprovalDecision(rawDecision)
          if (normalized.kind === "allow-session") {
            deps.addSessionAllowRule(req.toolName)
          }
          return rawDecision
        }
      },
      onSubagentStart: (info) => {
        teamManager?.recordSubagentLifecycle({
          agentId: info.subagentId,
          name: info.description,
          role: info.subagentType,
          cwd: info.cwd ?? deps.getCwd(),
          status: "running",
          sidechainPath: info.sidechainPath
        })
        return deps.hooks.emitSubagentStart(info)
      },
      onSubagentStop: (info) => {
        teamManager?.recordSubagentLifecycle({
          agentId: info.subagentId,
          name: deps.subagents.get(info.subagentId)?.description ?? info.subagentId,
          role: info.subagentType,
          cwd: info.cwd ?? deps.getCwd(),
          status: info.status === "stopped" ? "stopped" : info.ok ? "completed" : "failed",
          sidechainPath: info.sidechainPath
        })
        return deps.hooks.emitSubagentStop(info)
      },
      createChildSession: deps.createChildSession
    })
    extraBuiltins.push(subagentTool)
  }
  if (depth === 0 && delegatesCapabilities.delegatesEnabled && deps.delegationHost) {
    for (const policyTool of deps.delegationHost.getPolicyTools()) {
      if (!resolvedTools.some((t) => t.name === policyTool.name)) {
        extraBuiltins.push(policyTool)
      }
    }
  }
  if (
    typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" &&
    __PSIONIC_FEATURE_TRACE_SELLER__ &&
    depth === 0 &&
    traceSellerCapabilities.traceSellerEnabled &&
    deps.traceSellerHost &&
    !deps.isTraceSellerPluginAdmitted?.()
  ) {
    for (const tsTool of deps.traceSellerHost.getTools()) {
      if (!resolvedTools.some((t) => t.name === tsTool.name)) {
        extraBuiltins.push(tsTool)
      }
    }
  }
  if (
    depth === 0 &&
    subagentTool &&
    !resolvedTools.some((tool) => tool.name === WORKFLOW_TOOL_NAME)
  ) {
    const capturedSubagent = subagentTool
    extraBuiltins.push(
      createWorkflowTool({
        getDepth: () => depth,
        getWorkflowsDir: () => deps.workflowsDir,
        getSubagentTool: () => capturedSubagent,
        taskRuntime: deps.taskRuntime
      })
    )
  }
  const executeBatchTool =
    depth === 0 && !resolvedTools.some((t) => t.name === EXECUTE_BATCH_TOOL_NAME)
      ? (() => {
          const sharedSessionStore = createBatchSessionStore()
          const resolveModWorker = (): ModWorkerSupervisor | undefined =>
            typeof deps.modWorker === "function" ? deps.modWorker() : deps.modWorker
          const wrapInnerInvoker = (
            invoker: ExecuteBatchInnerToolInvoker
          ): ExecuteBatchInnerToolInvoker => {
            if (!deps.credentialVault) return invoker
            const vaultMgr = deps.credentialVault
            return ({ tool, rawArgs, context }) =>
              Effect.gen(function* () {
                if (vaultMgr.hasPendingProxyWork()) {
                  yield* Effect.promise(() => vaultMgr.ensureLastHopProxy())
                }
                const prepared = vaultMgr.prepareOutboundToolArgs(tool.name, rawArgs)
                if (!prepared.ok) {
                  return { ok: false, preview: "secret boundary denied", content: prepared.error }
                }
                const enrichedContext =
                  vaultMgr.hasActiveSecrets() || vaultMgr.getLastHopProxy() !== undefined
                    ? { ...context, sandbox: vaultMgr.enrichSandboxOptions(context.sandbox) }
                    : context
                const rawOut = yield* invoker({
                  tool,
                  rawArgs: prepared.rawArgs,
                  context: enrichedContext
                })
                return vaultMgr.scrubToolOutput(rawOut)
              })
          }
          const sharedBatchOptions: CreateExecuteBatchToolOptions = {
            isEnabled: deps.isCodeModeEnabled,
            getAvailableTools: deps.getTools,
            maxToolCalls: sessionOptions?.codeModeMaxToolCalls,
            sessionStore: sharedSessionStore,
            defaultInvokeInnerTool: wrapInnerInvoker(({ tool, rawArgs, context }) =>
              invokeAuditedInnerToolDirect(tool, rawArgs, context, {
                coordinatorMode: deps.coordinatorMode,
                containerBinding: deps.getContainerBinding(),
                permissionMode: deps.getPermissionMode(),
                cwd: deps.getCwd(),
                worktreeRoot: deps.getWorktreeRoot(),
                lastDecisionEndpoint: deps.getLastDecisionEndpoint(),
                decisionSettings: deps.getDecisionSettings(),
                decisionStore: deps.decisionStore,
                evaluateToolPermission: deps.evaluateToolPermission
              })
            )
          }
          const fallbackBatchTool = createExecuteBatchWorkspaceTool(sharedBatchOptions)
          let cachedSupervisor: ModWorkerSupervisor | undefined
          let cachedRollbackRegistry: RollbackToolRegistry | undefined
          let cachedWorkerBatchTool: ExecuteBatchWorkspaceTool | undefined
          const resolveActiveBatchTool = (): ExecuteBatchWorkspaceTool => {
            const sup = resolveModWorker()
            if (!sup) return fallbackBatchTool
            const rollbackRegistry = resolveSessionRollbackRegistryForSupervisor(sup)
            if (
              sup !== cachedSupervisor ||
              rollbackRegistry !== cachedRollbackRegistry ||
              !cachedWorkerBatchTool
            ) {
              cachedSupervisor = sup
              cachedRollbackRegistry = rollbackRegistry
              cachedWorkerBatchTool = createExecuteBatchWorkspaceTool({
                ...sharedBatchOptions,
                ...(rollbackRegistry ? { rollbackRegistry } : {}),
                modWorker: sup
              })
            }
            return cachedWorkerBatchTool
          }
          const wrapped = Object.defineProperties(
            {},
            Object.getOwnPropertyDescriptors(fallbackBatchTool)
          ) as ExecuteBatchWorkspaceTool
          const executeWithGate: ExecuteBatchWorkspaceTool["executeWithGate"] = (
            rawArgs,
            context,
            invokeInnerTool
          ) =>
            Effect.gen(function* () {
              if (deps.ensurePluginRuntimeReady) {
                yield* Effect.promise(() => deps.ensurePluginRuntimeReady!())
              }
              const target = resolveActiveBatchTool()
              const rawOut = yield* target.executeWithGate(
                rawArgs,
                context,
                wrapInnerInvoker(invokeInnerTool)
              )
              return deps.credentialVault ? deps.credentialVault.scrubToolOutput(rawOut) : rawOut
            })
          const executeRaw: ExecuteBatchWorkspaceTool["executeRaw"] = (rawArgs, context) =>
            Effect.gen(function* () {
              if (deps.ensurePluginRuntimeReady) {
                yield* Effect.promise(() => deps.ensurePluginRuntimeReady!())
              }
              const target = resolveActiveBatchTool()
              const rawOut = yield* target.executeRaw(rawArgs, context)
              return deps.credentialVault ? deps.credentialVault.scrubToolOutput(rawOut) : rawOut
            })
          return Object.assign(wrapped, { executeWithGate, executeRaw })
        })()
      : undefined
  return { teamManager, subagentTool, executeBatchTool }
}
export interface SessionStartupArtifacts {
  readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly nestedInstructionTracker: NestedInstructionTracker
  readonly memoryPromptSectionSnapshot: string
  readonly legacyMemoryEntries: ReadonlyArray<LegacyMemoryEntry>
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly allDiscoveredSkills: ReadonlyArray<DiscoveredSkillEntry>
  readonly skillsWatcher: SkillsWatcher | undefined
  readonly customCommands: ReadonlyArray<DiscoveredCustomCommand>
  readonly customAgentProfiles: ReadonlyArray<CustomAgentProfile>
  readonly outputStyles: ReadonlyArray<OutputStyleDefinition>
  readonly activeOutputStyleName: string
  readonly startupEndpointOverride?: ChatEndpoint | undefined
  readonly startupReasoningEffortOverride?: ReasoningEffortProfile | undefined
  readonly startupPermissionModeOverride?: AgentPermissionMode | undefined
}
export function discoverSessionStartupArtifacts(deps: {
  readonly depth: number
  readonly cwd: string
  readonly homeDir: string | undefined
  readonly systemPrompt: string | undefined
  readonly workspaceTrusted: boolean
  readonly bareIsolation: BareIsolationPolicy
  readonly cascade: SettingsCascadeResult
  readonly cascadedSettings: PsionicSettings
  readonly sessionOptions: ChatSessionOptions | undefined
  readonly memoryStore: PsionicMemoryStore
  readonly initialMemoryPromptSection: string
  readonly cliAgentProfiles: ReadonlyArray<CustomAgentProfile> | undefined
  readonly cliAgentDirs: ReadonlyArray<string> | undefined
  readonly managedAgentDirs: ReadonlyArray<string> | undefined
  readonly managedSettingsPath: string | undefined
  readonly activeAgentName: string | undefined
  readonly explicitModelOverride: boolean
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly cloudAuth: OpenAgentsStoredAuth | undefined
  readonly endpoint: ChatEndpoint
  readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  readonly permissionModeFloor: AgentPermissionMode | undefined
  readonly hooks: SessionHooksBridge
  readonly onSkillsWatcherChanged: () => void
}): SessionStartupArtifacts {
  const { depth, cwd, homeDir, bareIsolation, sessionOptions, cascadedSettings } = deps
  const shouldLoadInitialWorkspaceInstructions =
    depth === 0 && deps.systemPrompt === undefined && !bareIsolation.skipInstructions
  const workspaceInstructions = shouldLoadInitialWorkspaceInstructions
    ? discoverWorkspaceInstructions(cwd, {
        includeGlobalScopes: true,
        homeDir,
        managedInstructionsPath: sessionOptions?.managedInstructionsPath
      })
    : []
  const nestedInstructionTracker = new NestedInstructionTracker({
    cwd,
    initialInstructionPaths: workspaceInstructions.map((f) => f.filePath),
    disabled: bareIsolation.skipInstructions,
    onlyStrictlyBelowCwd: !shouldLoadInitialWorkspaceInstructions
  })
  deps.hooks.scheduleInstructionsLoaded(workspaceInstructions)
  let memoryPromptSectionSnapshot = deps.initialMemoryPromptSection
  let legacyMemoryEntries: ReadonlyArray<LegacyMemoryEntry> = []
  if (bareIsolation.skipAutoMemory) {
    memoryPromptSectionSnapshot = ""
  } else if (depth === 0 && deps.memoryStore.enabled) {
    legacyMemoryEntries = readLegacyMemoryEntries({ projectCwd: cwd, homeDir })
    if (legacyMemoryEntries.length > 0) {
      const legacyLines = legacyMemoryEntries
        .slice(0, 8)
        .map((e) => `- [${e.source}] ${e.title}: ${e.content.slice(0, 240)}`)
      const legacyBlock = `<legacy_memory read_only="true">\n${legacyLines.join("\n")}\n</legacy_memory>`
      memoryPromptSectionSnapshot =
        memoryPromptSectionSnapshot.length > 0
          ? `${memoryPromptSectionSnapshot}\n\n${legacyBlock}`
          : legacyBlock
    }
  }
  const discoveredPair =
    sessionOptions?.inheritedSkills !== undefined
      ? {
          allDiscoveredSkills: sessionOptions.inheritedSkills,
          enabledSkills: sessionOptions.inheritedSkills.filter((s) => s.enabled !== false)
        }
      : discoverCascadeAwareSessionSkills({
          cwd,
          homeDir: sessionOptions?.homeDir,
          adminSkillsDir: sessionOptions?.adminSkillsDir,
          cascade: deps.cascade
        })
  const skills = discoveredPair.enabledSkills
  const allDiscoveredSkills = discoveredPair.allDiscoveredSkills
  const skillsWatcher =
    depth === 0 &&
    !bareIsolation.enabled &&
    sessionOptions?.inheritedSkills === undefined &&
    sessionOptions?.watchSkills !== false
      ? createSessionSkillsWatcher({
          cwd,
          homeDir: sessionOptions?.homeDir,
          adminSkillsDir: sessionOptions?.adminSkillsDir,
          extraDirs: cascadedSettings.skills?.extraDirs,
          managedSettingsPath: deps.managedSettingsPath,
          debounceMs: sessionOptions?.skillsWatcherDebounceMs,
          onChanged: () => deps.onSkillsWatcherChanged()
        })
      : undefined
  const customCommands =
    depth === 0 ? discoverCustomSlashCommands(cwd, { homeDir: sessionOptions?.homeDir }) : []
  const customAgentProfiles =
    depth === 0
      ? discoverCustomAgentProfiles(cwd, {
          homeDir,
          trustedWorkspace: deps.workspaceTrusted,
          cliProfiles: deps.cliAgentProfiles,
          cliAgentDirs: deps.cliAgentDirs,
          managedAgentDirs: deps.managedAgentDirs,
          managedSettingsPath: deps.managedSettingsPath
        })
      : []
  const needle = deps.activeAgentName?.toLowerCase()
  const startupActiveProfile = needle
    ? customAgentProfiles.find((p) => p.name.toLowerCase() === needle)
    : undefined
  let startupEndpointOverride: ChatEndpoint | undefined
  let startupReasoningEffortOverride: ReasoningEffortProfile | undefined
  let startupPermissionModeOverride: AgentPermissionMode | undefined
  if (startupActiveProfile) {
    if (
      startupActiveProfile.model &&
      startupActiveProfile.model.toLowerCase() !== "inherit" &&
      !deps.explicitModelOverride
    ) {
      startupEndpointOverride = resolveAgentProfileModelEndpoint({
        requestedModel: startupActiveProfile.model,
        catalog: deps.catalog,
        mode: deps.mode,
        cloudAuth: deps.cloudAuth,
        currentEndpoint: deps.endpoint,
        enterprisePolicy: deps.enterprisePolicy
      })
    }
    if (
      startupActiveProfile.effort &&
      startupActiveProfile.effort !== "inherit" &&
      sessionOptions?.reasoningEffort === undefined &&
      cascadedSettings.effortLevel === undefined
    ) {
      startupReasoningEffortOverride = startupActiveProfile.effort
    }
    if (
      startupActiveProfile.permissionMode &&
      sessionOptions?.permissionMode === undefined &&
      cascadedSettings.permissionMode === undefined
    ) {
      startupPermissionModeOverride = enforcePermissionFloor(
        deps.permissionModeFloor ?? "bypassPermissions",
        startupActiveProfile.permissionMode
      )
    }
  }
  const outputStyles =
    depth === 0
      ? mergeBuiltinLearningOutputStyle(
          discoverOutputStyles(cwd, { homeDir, trustedWorkspace: deps.workspaceTrusted })
        )
      : []
  const requestedStyle = sessionOptions?.initialOutputStyle?.trim()
  const matchedStyle = requestedStyle ? findOutputStyle(outputStyles, requestedStyle) : undefined
  const activeOutputStyleName = matchedStyle ? matchedStyle.name : "default"
  return {
    workspaceInstructions,
    nestedInstructionTracker,
    memoryPromptSectionSnapshot,
    legacyMemoryEntries,
    skills,
    allDiscoveredSkills,
    skillsWatcher,
    customCommands,
    customAgentProfiles,
    outputStyles,
    activeOutputStyleName,
    ...(startupEndpointOverride !== undefined ? { startupEndpointOverride } : {}),
    ...(startupReasoningEffortOverride !== undefined ? { startupReasoningEffortOverride } : {}),
    ...(startupPermissionModeOverride !== undefined ? { startupPermissionModeOverride } : {})
  }
}
