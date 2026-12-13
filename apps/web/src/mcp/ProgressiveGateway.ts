import { Context, Data, Effect, Layer, Option, Schema, Stream } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  CodeModeExecutionManager,
  GatewayConnectorActionCardHintSchema,
  GatewayExecuteErrorSchema,
  GatewayExecutionStatusSchema,
  GatewayResumeInputSchema,
  PausedElicitationSchema,
  PausedInvocationSchema,
  PendingInteractionSummarySchema,
  type ExecutionStepOutcome,
  type GatewayResumeInput,
  type PauseController
} from "./CodeModeExecutions.ts"
export {
  GatewayConnectorActionCardHintSchema,
  GatewayExecuteErrorSchema,
  GatewayExecutionStatusSchema,
  GatewayResumeInputSchema,
  type GatewayResumeInput
} from "./CodeModeExecutions.ts"
import { runCodeModeProgram } from "./CodeModeRuntime.ts"
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth } from "../server/Auth.ts"
import { BriefingService } from "../server/BriefingService.ts"
import {
  InteractionService,
  makeInteractionServiceImpl
} from "../server/InteractionService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { ConsumerOAuthService } from "../server/ConsumerOAuthService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { HybridOffloadRouter } from "../server/HybridOffloadRouter.ts"
import { ManagedPolicy } from "../server/ManagedPolicy.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import { PreviewService } from "../server/PreviewService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SecretProviderRegistry } from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamDocStore } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"
import { UrlReaderService } from "../server/UrlReaderService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  BriefingsMcpToolkit,
  makeBriefingsToolkitHandlers
} from "./BriefingsControlPlane.ts"
import {
  InteractionsMcpToolkit,
  makeInteractionsToolkitHandlers
} from "./InteractionsControlPlane.ts"
import {
  makeProPrimitivesToolkitHandlers,
  ProPrimitivesMcpToolkit,
  resolveProPrimitivesServicesWithFallbacks
} from "./ProPrimitivesControlPlane.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { ActionBusMcpToolkit, makeActionBusToolkitHandlers } from "./ActionBusControlPlane.ts"
import { DocsMcpToolkit, makeDocsToolkitHandlers } from "./DocsControlPlane.ts"
import {
  BrowserMcpToolkit,
  makeBrowserToolkitHandlers
} from "./BrowserControlPlane.ts"
import {
  CapabilitiesMcpToolkit,
  makeCapabilitiesToolkitHandlers
} from "./CapabilitiesControlPlane.ts"
import {
  makeOpenAgentsToolkitHandlers,
  OPENAGENTS_CONTROL_PLANE_SKILL_FILES,
  OPENAGENTS_CONTROL_PLANE_SKILL_URI,
  OpenAgentsControlPlaneSkill,
  OpenAgentsMcpToolkit
} from "./ControlPlaneServer.ts"
import { McpCredentialVault } from "./CredentialVault.ts"
import { summarizeTurnEvents } from "./ext/Tasks.ts"
import { McpGateway, type GatewayToolDescriptor } from "./Gateway.ts"
import { hasRequiredScopes } from "./OAuthPolicy.ts"
import {
  makeMcpAuthMiddleware,
  McpCurrentAccount,
  requiredScopesForMcpCall,
  type McpAccountContext
} from "./OAuthServer.ts"
import {
  makePersonalConnectorsToolkitHandlers,
  PersonalConnectorsMcpToolkit
} from "./PersonalConnectorsControlPlane.ts"
import {
  makeScopedConnectorsToolkitHandlers,
  ScopedConnectorsMcpToolkit
} from "./ScopedConnectorsControlPlane.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import {
  OpenApiConnectorRegistry,
  type IndexedOpenApiToolDescriptor
} from "../server/connectors/openapi/OpenApiConnectorRegistry.ts"
import {
  makePreviewToolkitHandlers,
  PreviewMcpToolkit
} from "./PreviewControlPlane.ts"
import {
  makeProjectsToolkitHandlers,
  ProjectsMcpToolkit
} from "./ProjectsControlPlane.ts"
import {
  makeRuntimesToolkitHandlers,
  RuntimesMcpToolkit
} from "./RuntimesControlPlane.ts"
import {
  makeWebToolkitHandlers,
  WebMcpToolkit
} from "./WebControlPlane.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * Executor-style Constant-Size Progressive MCP Tool Gateway (`#17` / `#21` / `#14675`).
 *
 * Exposes ONLY 6 constant-size meta-tools (`skills`, `search`, `describe`,
 * `call`, `execute`, `resume`) over `POST /mcp/gateway` (and `/api/[internal/]mcp/gateway/*`)
 * while indexing:
 *   1. All built-in `openagents.*` Control Plane, Projects v2 & Historical Trace Archive tools (executed
 *      in-process against Effect services with zero self-HTTP hop).
 *   2. All mounted Project MCP Connectors (`<connectorSlug>.*` via `McpGateway`,
 *      with SWR caching, circuit breaker, and AES-256-GCM vaulted credentials).
 *   3. Safe AST-interpreted Code-Mode (`CodeModeRuntime`) with fiber-suspended
 *      `approval-required` / `input-required` pause & `resume` (`CodeModeExecutions`).
 */

export const PROGRESSIVE_GATEWAY_LIMITS = {
  defaultSearchLimit: 10,
  maxSearchLimit: 50,
  searchPageBytes: 25_000,
  searchDescriptionChars: 200,
  searchInputChars: 600,
  maxDescribePaths: 20,
  maxBatchCalls: 20,
  maxCodeChars: 65_536,
  maxToolCalls: 32,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 60_000,
  maxOutputBytes: 65_536
} as const

import {
  OPENAGENTS_NAMESPACES,
  OPENAGENTS_TOOL_PATHS
} from "./ProgressiveGatewayPaths.ts"

export { OPENAGENTS_NAMESPACES, OPENAGENTS_TOOL_PATHS }

export const ALL_OPENAGENTS_TOOLS: ReadonlyArray<string> = Object.keys(OPENAGENTS_TOOL_PATHS)

const PATH_TO_BUILTIN_NAME = new Map<string, string>()
for (const [flatName, dottedPath] of Object.entries(OPENAGENTS_TOOL_PATHS)) {
  PATH_TO_BUILTIN_NAME.set(dottedPath, flatName)
}

// ---- Schemas for the 6 Progressive Meta-Tools ----

import {
  GatewayDescribeInputSchema,
  GatewayDescribeResultSchema,
  GatewaySearchInputSchema,
  GatewaySearchResultSchema,
  GatewayUnavailableEntrySchema,
  type GatewayDescribeInput,
  type GatewayDescribeItem,
  type GatewayDescribeResult,
  type GatewayNamespaceSummary,
  type GatewaySearchInput,
  type GatewaySearchItem,
  type GatewaySearchResult,
  type GatewayUnavailableEntry
} from "./ProgressiveGatewaySchemas.ts"
export {
  GatewayDescribeInputSchema,
  GatewayDescribeItemSchema,
  GatewayDescribeResultSchema,
  GatewayNamespaceSummarySchema,
  GatewaySearchInputSchema,
  GatewaySearchItemSchema,
  GatewaySearchResultSchema,
  GatewayUnavailableEntrySchema,
  type GatewayDescribeInput,
  type GatewayDescribeItem,
  type GatewayDescribeResult,
  type GatewayNamespaceSummary,
  type GatewaySearchInput,
  type GatewaySearchItem,
  type GatewaySearchResult,
  type GatewayUnavailableEntry
} from "./ProgressiveGatewaySchemas.ts"

export const GatewayCallEntrySchema = Schema.Struct({
  path: Schema.String,
  input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})
export type GatewayCallEntry = typeof GatewayCallEntrySchema.Type

export const GatewayCallInputSchema = Schema.Struct({
  calls: Schema.Union([GatewayCallEntrySchema, Schema.Array(GatewayCallEntrySchema)]),
  project_id: Schema.optional(Schema.String),
  require_approval_for_writes: Schema.optional(Schema.Boolean),
  approval_ttl_ms: Schema.optional(Schema.Number)
})
export type GatewayCallInput = typeof GatewayCallInputSchema.Type

export const GatewayCallOutcomeSchema = Schema.Struct({
  path: Schema.String,
  ok: Schema.Boolean,
  value: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String
    })
  ),
  matches: Schema.optional(Schema.Array(Schema.String)),
  durationMs: Schema.Number
})
export type GatewayCallOutcome = typeof GatewayCallOutcomeSchema.Type

export const GatewayCallResultSchema = Schema.Struct({
  results: Schema.Array(GatewayCallOutcomeSchema),
  status: Schema.optional(GatewayExecutionStatusSchema),
  requestId: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Number),
  invocation: Schema.optional(PausedInvocationSchema),
  elicitation: Schema.optional(PausedElicitationSchema),
  approvalUrl: Schema.optional(Schema.String),
  interactionId: Schema.optional(Schema.String),
  connectorActionCard: Schema.optional(GatewayConnectorActionCardHintSchema)
})
export type GatewayCallResult = typeof GatewayCallResultSchema.Type

export const GatewayExecuteInputSchema = Schema.Struct({
  code: Schema.String,
  project_id: Schema.optional(Schema.String),
  max_tool_calls: Schema.optional(Schema.Number),
  timeout_ms: Schema.optional(Schema.Number),
  max_steps: Schema.optional(Schema.Number),
  require_approval_for_writes: Schema.optional(Schema.Boolean),
  approval_ttl_ms: Schema.optional(Schema.Number)
})
export type GatewayExecuteInput = typeof GatewayExecuteInputSchema.Type

export const GatewayExecuteCallLogSchema = Schema.Struct({
  path: Schema.String,
  ok: Schema.Boolean,
  durationMs: Schema.Number,
  error: Schema.optional(Schema.String)
})
export type GatewayExecuteCallLog = typeof GatewayExecuteCallLogSchema.Type

export const GatewayExecuteResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optional(GatewayExecutionStatusSchema),
  value: Schema.optional(Schema.Unknown),
  error: Schema.optional(GatewayExecuteErrorSchema),
  truncated: Schema.optional(Schema.Boolean),
  outputBytes: Schema.optional(Schema.Number),
  logs: Schema.optional(Schema.Array(Schema.String)),
  callLog: Schema.Array(GatewayExecuteCallLogSchema),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema),
  requestId: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Number),
  invocation: Schema.optional(PausedInvocationSchema),
  elicitation: Schema.optional(PausedElicitationSchema),
  approvalUrl: Schema.optional(Schema.String),
  interactionId: Schema.optional(Schema.String),
  connectorActionCard: Schema.optional(GatewayConnectorActionCardHintSchema),
  reason: Schema.optional(Schema.String),
  pending: Schema.optional(Schema.Array(PendingInteractionSummarySchema))
})
export type GatewayExecuteResult = typeof GatewayExecuteResultSchema.Type

export const GatewayResumeResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: GatewayExecutionStatusSchema,
  mode: Schema.optional(Schema.Literals(["call", "execute"])),
  results: Schema.optional(Schema.Array(GatewayCallOutcomeSchema)),
  value: Schema.optional(Schema.Unknown),
  error: Schema.optional(GatewayExecuteErrorSchema),
  truncated: Schema.optional(Schema.Boolean),
  outputBytes: Schema.optional(Schema.Number),
  logs: Schema.optional(Schema.Array(Schema.String)),
  callLog: Schema.optional(Schema.Array(GatewayExecuteCallLogSchema)),
  unavailable: Schema.optional(Schema.Array(GatewayUnavailableEntrySchema)),
  requestId: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Number),
  invocation: Schema.optional(PausedInvocationSchema),
  elicitation: Schema.optional(PausedElicitationSchema),
  approvalUrl: Schema.optional(Schema.String),
  interactionId: Schema.optional(Schema.String),
  connectorActionCard: Schema.optional(GatewayConnectorActionCardHintSchema),
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  pending: Schema.optional(Schema.Array(PendingInteractionSummarySchema))
})
export type GatewayResumeResult = typeof GatewayResumeResultSchema.Type

export const GatewaySkillsInputSchema = Schema.Struct({
  namespace: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  file: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String)
})
export type GatewaySkillsInput = typeof GatewaySkillsInputSchema.Type

export const GatewaySkillSummarySchema = Schema.Struct({
  namespace: Schema.String,
  name: Schema.String,
  uri: Schema.String,
  description: Schema.String,
  files: Schema.Array(Schema.String)
})
export type GatewaySkillSummary = typeof GatewaySkillSummarySchema.Type

export const GatewaySkillsResultSchema = Schema.Struct({
  skills: Schema.optional(Schema.Array(GatewaySkillSummarySchema)),
  document: Schema.optional(
    Schema.Struct({
      namespace: Schema.String,
      name: Schema.String,
      file: Schema.String,
      uri: Schema.String,
      text: Schema.String
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewaySkillsResult = typeof GatewaySkillsResultSchema.Type

import {
  formatCompactInputPreview,
  formatFullSignature,
  normalizeJsonSchema,
  normalizeToolPath,
  suggestClosestPaths,
  toPlainJson,
  truncateOneLine
} from "./ProgressiveGatewaySchemas.ts"
export { formatCompactInputPreview, normalizeJsonSchema } from "./ProgressiveGatewaySchemas.ts"

// ---- Indexed Tool Entry ----

interface IndexedGatewayTool {
  readonly path: string
  readonly namespace: string
  readonly source: "builtin" | "connector"
  readonly flatName: string
  readonly connectorId?: string | undefined
  readonly remoteToolName?: string | undefined
  readonly openApi?: IndexedOpenApiToolDescriptor | undefined
  readonly description: string
  readonly inputSchema: unknown
  readonly outputSchema?: unknown
  readonly inputPropNames: ReadonlyArray<string>
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
    readonly openWorldHint: boolean
  }
}

const extractPropNames = (schema: unknown): ReadonlyArray<string> => {
  if (!schema || typeof schema !== "object") return []
  const props = (schema as Record<string, unknown>)["properties"]
  if (!props || typeof props !== "object") return []
  return Object.keys(props as Record<string, unknown>)
}

export const ALL_BUILTIN_GATEWAY_TOOLS: ReadonlyArray<Tool.Any> = [
  ...Object.values(OpenAgentsMcpToolkit.tools),
  ...Object.values(ProjectsMcpToolkit.tools),
  ...Object.values(PreviewMcpToolkit.tools),
  ...Object.values(RuntimesMcpToolkit.tools),
  ...Object.values(CapabilitiesMcpToolkit.tools),
  ...Object.values(BrowserMcpToolkit.tools),
  ...Object.values(WebMcpToolkit.tools),
  ...Object.values(PersonalConnectorsMcpToolkit.tools),
  ...Object.values(ScopedConnectorsMcpToolkit.tools),
  ...Object.values(BriefingsMcpToolkit.tools),
  ...Object.values(InteractionsMcpToolkit.tools),
  ...Object.values(ProPrimitivesMcpToolkit.tools),
  ...Object.values(DocsMcpToolkit.tools),
  ...Object.values(ActionBusMcpToolkit.tools)
]

const buildBuiltinCatalog = (): ReadonlyArray<IndexedGatewayTool> => {
  const allTools = ALL_BUILTIN_GATEWAY_TOOLS
  return allTools.map((tool) => {
    const flatName = tool.name
    const path = OPENAGENTS_TOOL_PATHS[flatName] ?? `openagents.${flatName}`
    const lastDot = path.lastIndexOf(".")
    const namespace = lastDot > 0 ? path.slice(0, lastDot) : "openagents"
    const inputSchema = normalizeJsonSchema(Tool.getJsonSchema(tool))
    const outputSchema =
      tool.successSchema !== undefined
        ? normalizeJsonSchema(Tool.getJsonSchemaFromSchema(tool.successSchema))
        : undefined
    const readOnlyHint = Context.get(tool.annotations, Tool.Readonly)
    const destructiveHint = Context.get(tool.annotations, Tool.Destructive)
    const idempotentHint = Context.get(tool.annotations, Tool.Idempotent)
    const openWorldHint = Context.get(tool.annotations, Tool.OpenWorld)
    return {
      path,
      namespace,
      source: "builtin" as const,
      flatName,
      description: tool.description ?? flatName,
      inputSchema,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
      inputPropNames: extractPropNames(inputSchema),
      annotations: {
        readOnlyHint,
        destructiveHint,
        idempotentHint,
        openWorldHint
      }
    }
  })
}

const BUILTIN_CATALOG: ReadonlyArray<IndexedGatewayTool> = buildBuiltinCatalog()

const openApiDescriptorToIndexed = (desc: IndexedOpenApiToolDescriptor): IndexedGatewayTool => ({
  path: desc.path,
  namespace: desc.namespace,
  source: "connector",
  flatName: desc.path,
  openApi: desc,
  description: desc.operation.description || desc.operation.summary,
  inputSchema: normalizeJsonSchema(desc.operation.inputSchema),
  ...(desc.operation.outputSchema !== undefined
    ? { outputSchema: normalizeJsonSchema(desc.operation.outputSchema) }
    : {}),
  inputPropNames: extractPropNames(desc.operation.inputSchema),
  annotations: {
    readOnlyHint: desc.operation.readOnlyHint,
    destructiveHint: desc.operation.destructiveHint,
    idempotentHint: desc.operation.idempotentHint,
    openWorldHint: true
  }
})

const connectorDescriptorToIndexed = (desc: GatewayToolDescriptor): IndexedGatewayTool => {
  const ann =
    desc.annotations && typeof desc.annotations === "object"
      ? (desc.annotations as Record<string, unknown>)
      : {}
  const readOnlyHint = ann["readOnlyHint"] === true
  const destructiveHint =
    typeof ann["destructiveHint"] === "boolean" ? ann["destructiveHint"] : !readOnlyHint
  const idempotentHint = ann["idempotentHint"] === true
  const openWorldHint = ann["openWorldHint"] !== false
  const cleanConn = desc.connectorId.trim()
  const cleanName = desc.name.trim()
  return {
    path: `${cleanConn}.${cleanName}`,
    namespace: cleanConn,
    source: "connector",
    flatName: desc.qualifiedName,
    connectorId: cleanConn,
    remoteToolName: cleanName,
    description: desc.description ?? `${desc.connectorName}: ${cleanName}`,
    inputSchema: normalizeJsonSchema(desc.inputSchema),
    ...(desc.outputSchema !== undefined
      ? { outputSchema: normalizeJsonSchema(desc.outputSchema) }
      : {}),
    inputPropNames: extractPropNames(desc.inputSchema),
    annotations: {
      readOnlyHint,
      destructiveHint,
      idempotentHint,
      openWorldHint
    }
  }
}

// ---- Progressive Gateway Service API ----

export class McpGatewayError extends Data.TaggedError("McpGatewayError")<{ readonly message: string }> {
  constructor(message: string) { super({ message }) }
}
export interface ProgressiveGatewayApi {
  readonly skills: (account: McpAccountContext, input: GatewaySkillsInput) => Effect.Effect<GatewaySkillsResult, McpGatewayError>
  readonly search: (account: McpAccountContext, input: GatewaySearchInput) => Effect.Effect<GatewaySearchResult, McpGatewayError>
  readonly describe: (account: McpAccountContext, input: GatewayDescribeInput) => Effect.Effect<GatewayDescribeResult, McpGatewayError>
  readonly call: (account: McpAccountContext, input: GatewayCallInput) => Effect.Effect<GatewayCallResult, McpGatewayError>
  readonly execute: (account: McpAccountContext, input: GatewayExecuteInput) => Effect.Effect<GatewayExecuteResult, McpGatewayError>
  readonly resume: (account: McpAccountContext, input: GatewayResumeInput) => Effect.Effect<GatewayResumeResult, McpGatewayError>
  readonly readResource: (account: McpAccountContext, uri: string, projectId?: string | undefined) => Effect.Effect<{ readonly uri: string; readonly mimeType: string; readonly text: string }, McpGatewayError>
}

export class ProgressiveGateway extends Context.Service<
  ProgressiveGateway,
  ProgressiveGatewayApi
>()("openagents/mcp/ProgressiveGateway") {
  static readonly layer = Layer.effect(
    ProgressiveGateway,
    Effect.gen(function*() {
      const hub = yield* SessionHub
      const store = yield* SessionEventStore
      const desktopHub = yield* DesktopHostHub
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const workspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const coordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
      const memoryLedgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const ghPrOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const mcpVaultOpt = yield* Effect.serviceOption(McpCredentialVault)
      const backendOpt = yield* Effect.serviceOption(WorkerBackend)
      const backend = backendOpt._tag === "Some" ? backendOpt.value : undefined
      const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
      const defaultAllowedRootDir =
        workspaceOpt._tag === "Some" ? workspaceOpt.value.root : process.cwd()
      const previewOpt = yield* Effect.serviceOption(PreviewService)
      const previewService =
        previewOpt._tag === "Some"
          ? previewOpt.value
          : PreviewService.make({
              ...(backend?.preview ? { remotePreview: backend.preview } : {}),
              desktopHub,
              defaultAllowedRootDir
            })
      const acpRegistryOpt = yield* Effect.serviceOption(AcpRegistryService)
      const acpRegistry =
        acpRegistryOpt._tag === "Some"
          ? acpRegistryOpt.value
          : AcpRegistryService.make({ offlineOnly: true })
      const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const secretRegOpt = yield* Effect.serviceOption(SecretProviderRegistry)
      const hybridOffloadOpt = yield* Effect.serviceOption(HybridOffloadRouter)
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const runtimeStore =
        runtimeStoreOpt._tag === "Some"
          ? runtimeStoreOpt.value
          : AgentRuntimeStore.makeMemory({
              registry: acpRegistry,
              policy: Option.getOrUndefined(policyOpt)
            })
      const capabilityServiceOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const capabilityGrantServiceOpt = yield* Effect.serviceOption(CapabilityGrantService)
      const capabilityService =
        capabilityServiceOpt._tag === "Some"
          ? capabilityServiceOpt.value
          : TestTimeCapabilityService.make({
              grantService:
                capabilityGrantServiceOpt._tag === "Some"
                  ? capabilityGrantServiceOpt.value
                  : CapabilityGrantService.makeMemory()
            })
      const browserVaultOpt = yield* Effect.serviceOption(BrowserSessionVault)
      const browserVault =
        browserVaultOpt._tag === "Some"
          ? browserVaultOpt.value
          : BrowserSessionVault.makeMemory({
              policy: Option.getOrUndefined(policyOpt)
            })
      const urlReaderOpt = yield* Effect.serviceOption(UrlReaderService)
      const urlReader =
        urlReaderOpt._tag === "Some"
          ? urlReaderOpt.value
          : yield* Effect.provide(UrlReaderService, UrlReaderService.layerFromEnv)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const consumerOAuthOpt = yield* Effect.serviceOption(ConsumerOAuthService)
      const consumerOAuth =
        consumerOAuthOpt._tag === "Some"
          ? consumerOAuthOpt.value
          : ConsumerOAuthService.makeMemory({
              mobilePush: Option.getOrUndefined(mobilePushOpt)
            })
      const scopedConnectorsOpt = yield* Effect.serviceOption(ScopedConnectorService)
      const scopedConnectors =
        scopedConnectorsOpt._tag === "Some"
          ? scopedConnectorsOpt.value
          : ScopedConnectorService.makeMemory()
      const openApiRegistryOpt = yield* Effect.serviceOption(OpenApiConnectorRegistry)
      const openApiRegistry =
        openApiRegistryOpt._tag === "Some"
          ? openApiRegistryOpt.value
          : OpenApiConnectorRegistry.make()
      const briefingServiceOpt = yield* Effect.serviceOption(BriefingService)
      const briefingService =
        briefingServiceOpt._tag === "Some"
          ? briefingServiceOpt.value
          : BriefingService.makeMemory({
              memoryLedger: Option.getOrUndefined(memoryLedgerOpt),
              mobilePush: Option.getOrUndefined(mobilePushOpt)
            })
      const interactionServiceOpt = yield* Effect.serviceOption(InteractionService)
      const fallbackWorkspaceStore =
        workspaceStoreOpt._tag === "Some"
          ? workspaceStoreOpt.value
          : yield* Effect.provide(
              ProjectWorkspaceStore,
              ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(TeamProjectStore.layerMemory))
            )
      const interactionService =
        interactionServiceOpt._tag === "Some"
          ? interactionServiceOpt.value
          : makeInteractionServiceImpl({
              workspaceStore: fallbackWorkspaceStore,
              eventStore: store,
              hub
            })
      const proSvcs = yield* resolveProPrimitivesServicesWithFallbacks({
        interactionService,
        workspaceStore: fallbackWorkspaceStore,
        eventStore: store,
        hub
      })
      const teamDocStoreOpt = yield* Effect.serviceOption(TeamDocStore)
      const teamDocStore =
        teamDocStoreOpt._tag === "Some"
          ? teamDocStoreOpt.value
          : TeamDocStore.makeMemory(
              teamProjectStoreOpt._tag === "Some"
                ? teamProjectStoreOpt.value
                : TeamProjectStore.makeMemory()
            )

      const coreHandlersLayer = makeOpenAgentsToolkitHandlers({ hub, store, desktopHub })
      const projectsHandlersLayer = makeProjectsToolkitHandlers({
        hub,
        eventStore: store,
        teamProjectStoreOpt,
        workspaceStoreOpt,
        coordinatorOpt,
        memoryLedgerOpt,
        ghPrOpt,
        mcpGatewayOpt,
        mcpVaultOpt
      })
      const previewHandlersLayer = makePreviewToolkitHandlers({
        previewService,
        store,
        backend,
        defaultAllowedRootDir
      })
      const runtimesHandlersLayer = makeRuntimesToolkitHandlers({
        runtimeStore,
        acpRegistry,
        desktopHub,
        hybridOffloadRouter: Option.getOrUndefined(hybridOffloadOpt),
        policy: Option.getOrUndefined(policyOpt),
        secretRegistry: Option.getOrUndefined(secretRegOpt)
      })
      const capabilitiesHandlersLayer = makeCapabilitiesToolkitHandlers({
        capabilityService
      })
      const browserHandlersLayer = makeBrowserToolkitHandlers({
        vault: browserVault
      })
      const webHandlersLayer = makeWebToolkitHandlers({ urlReader })
      const personalConnectorsHandlersLayer = makePersonalConnectorsToolkitHandlers({
        consumerOAuth
      })
      const scopedConnectorsHandlersLayer = makeScopedConnectorsToolkitHandlers({
        scopedConnectors,
        teamProjectStoreOpt
      })
      const briefingsHandlersLayer = makeBriefingsToolkitHandlers({
        briefings: briefingService
      })
      const interactionsHandlersLayer = makeInteractionsToolkitHandlers({
        interactions: interactionService
      })
      const proPrimitivesHandlersLayer = makeProPrimitivesToolkitHandlers(proSvcs)
      const actionInvokeOpt = yield* Effect.serviceOption(ActionInvokeService)
      const actionInvoke =
        actionInvokeOpt._tag === "Some"
          ? actionInvokeOpt.value
          : ActionInvokeService.makeMemory()
      const docsHandlersLayer = makeDocsToolkitHandlers({ docs: teamDocStore })
      const actionBusHandlersLayer = makeActionBusToolkitHandlers({ actionInvoke })

      const coreWithHandler = yield* OpenAgentsMcpToolkit.pipe(Effect.provide(coreHandlersLayer))
      const projectsWithHandler = yield* ProjectsMcpToolkit.pipe(
        Effect.provide(projectsHandlersLayer)
      )
      const previewWithHandler = yield* PreviewMcpToolkit.pipe(
        Effect.provide(previewHandlersLayer)
      )
      const runtimesWithHandler = yield* RuntimesMcpToolkit.pipe(
        Effect.provide(runtimesHandlersLayer)
      )
      const capabilitiesWithHandler = yield* CapabilitiesMcpToolkit.pipe(
        Effect.provide(capabilitiesHandlersLayer)
      )
      const browserWithHandler = yield* BrowserMcpToolkit.pipe(
        Effect.provide(browserHandlersLayer)
      )
      const webWithHandler = yield* WebMcpToolkit.pipe(Effect.provide(webHandlersLayer))
      const personalConnectorsWithHandler = yield* PersonalConnectorsMcpToolkit.pipe(
        Effect.provide(personalConnectorsHandlersLayer)
      )
      const scopedConnectorsWithHandler = yield* ScopedConnectorsMcpToolkit.pipe(
        Effect.provide(scopedConnectorsHandlersLayer)
      )
      const briefingsWithHandler = yield* BriefingsMcpToolkit.pipe(
        Effect.provide(briefingsHandlersLayer)
      )
      const interactionsWithHandler = yield* InteractionsMcpToolkit.pipe(
        Effect.provide(interactionsHandlersLayer)
      )
      const proPrimitivesWithHandler = yield* ProPrimitivesMcpToolkit.pipe(
        Effect.provide(proPrimitivesHandlersLayer)
      )
      const docsWithHandler = yield* DocsMcpToolkit.pipe(Effect.provide(docsHandlersLayer))
      const actionBusWithHandler = yield* ActionBusMcpToolkit.pipe(
        Effect.provide(actionBusHandlersLayer)
      )
      type ToolkitHandleFn = (
        n: string,
        a: unknown
      ) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, McpGatewayError | Error | string, McpCurrentAccount>
      const toolkitDispatchers: ReadonlyArray<
        readonly [Record<string, unknown>, { readonly handle: unknown }]
      > = [
        [OpenAgentsMcpToolkit.tools, coreWithHandler],
        [PreviewMcpToolkit.tools, previewWithHandler],
        [RuntimesMcpToolkit.tools, runtimesWithHandler],
        [CapabilitiesMcpToolkit.tools, capabilitiesWithHandler],
        [BrowserMcpToolkit.tools, browserWithHandler],
        [WebMcpToolkit.tools, webWithHandler],
        [PersonalConnectorsMcpToolkit.tools, personalConnectorsWithHandler],
        [ScopedConnectorsMcpToolkit.tools, scopedConnectorsWithHandler],
        [BriefingsMcpToolkit.tools, briefingsWithHandler],
        [InteractionsMcpToolkit.tools, interactionsWithHandler],
        [ProPrimitivesMcpToolkit.tools, proPrimitivesWithHandler],
        [DocsMcpToolkit.tools, docsWithHandler],
        [ActionBusMcpToolkit.tools, actionBusWithHandler]
      ]

      const loadDynamicCatalog = (
        account: McpAccountContext,
        projectId?: string | undefined
      ): Effect.Effect<{
        readonly tools: ReadonlyArray<IndexedGatewayTool>
        readonly unavailable: ReadonlyArray<GatewayUnavailableEntry>
      }> =>
        Effect.gen(function*() {
          const cleanPid = (projectId ?? "").trim()
          const unavailable: Array<GatewayUnavailableEntry> = []
          const dynamicTools: Array<IndexedGatewayTool> = []

          // 1. Mounted Project MCP Connectors
          if (cleanPid.length > 0 && mcpGatewayOpt._tag === "Some") {
            const res = yield* mcpGatewayOpt.value
              .listProjectTools({
                accountId: account.accountId,
                projectId: cleanPid,
                publicOrigin: account.origin
              })
              .pipe(Effect.result)
            if (res._tag === "Failure") {
              unavailable.push({ namespace: `project:${cleanPid}`, reason: res.failure.message })
            } else {
              for (const a of res.success.authRequired) {
                unavailable.push({
                  namespace: a.connectorId,
                  reason: `Authentication required (${a.reason}). Authorize at ${a.authorizeUrl}`
                })
              }
              for (const e of res.success.errors) {
                unavailable.push({ namespace: e.connectorId, reason: e.message })
              }
              for (const t of res.success.tools) {
                dynamicTools.push(connectorDescriptorToIndexed(t))
              }
            }
          }

          // 2. Declarative OpenAPI Connectors (live scoped mounts + persisted & custom specs)
          let liveMounts: ReadonlyArray<import("@openagentsinc/shared/scoped-connectors.ts").ConnectorMountRecord> = []
          let resolvedTeamId: string | undefined
          if (cleanPid.length > 0) {
            const project =
              teamProjectStoreOpt._tag === "Some"
                ? yield* teamProjectStoreOpt.value
                    .getProject(account.accountId, cleanPid)
                    .pipe(Effect.orElseSucceed(() => null))
                : null
            resolvedTeamId = project?.teamId ?? undefined
            const eff = yield* scopedConnectors
              .resolveEffectiveProjectConnectors({
                callerAccountId: account.accountId,
                projectId: cleanPid,
                teamId: project?.teamId ?? null
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (eff) liveMounts = eff.effectiveMounts
          } else {
            const acctMounts = yield* scopedConnectors
              .listMounts("account", account.accountId)
              .pipe(Effect.orElseSucceed(() => []))
            liveMounts = acctMounts.filter((m) => m.liveToolsMounted && m.enabled)
          }
          const openApiTools = yield* openApiRegistry
            .listToolsForContext({
              accountId: account.accountId,
              ...(cleanPid.length > 0 ? { projectId: cleanPid } : {}),
              ...(resolvedTeamId ? { teamId: resolvedTeamId } : {}),
              liveMounts
            })
            .pipe(Effect.orElseSucceed(() => []))
          for (const desc of openApiTools) {
            dynamicTools.push(openApiDescriptorToIndexed(desc))
          }

          return {
            tools: [...BUILTIN_CATALOG, ...dynamicTools],
            unavailable
          }
        })

      const summarizeNamespaces = (
        tools: ReadonlyArray<IndexedGatewayTool>
      ): Array<GatewayNamespaceSummary> => {
        const counts = new Map<string, { source: "builtin" | "connector"; count: number }>()
        for (const t of tools) {
          const cur = counts.get(t.namespace)
          if (cur) cur.count += 1
          else counts.set(t.namespace, { source: t.source, count: 1 })
        }
        return Array.from(counts.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([namespace, info]) => ({
            namespace,
            source: info.source,
            toolCount: info.count
          }))
      }

      type ResumablePayload =
        | { readonly mode: "call"; readonly data: GatewayCallResult }
        | { readonly mode: "execute"; readonly data: GatewayExecuteResult }

      const executionManager = new CodeModeExecutionManager<ResumablePayload>()

      const invokeSingleEntry = (
        account: McpAccountContext,
        entry: GatewayCallEntry,
        projectId: string | undefined,
        catalog: ReadonlyArray<IndexedGatewayTool>,
        options?: {
          readonly pause?: PauseController | undefined
          readonly requireApprovalForWrites?: boolean | undefined
        }
      ): Effect.Effect<GatewayCallOutcome> =>
        Effect.gen(function*() {
          const startedAt = Date.now()
          const normalized = normalizeToolPath(entry.path)
          const allPaths = catalog.map((t) => t.path)

          // Resolve built-in by exact dotted path OR direct flat name
          const builtinFlatFromPath =
            PATH_TO_BUILTIN_NAME.get(normalized) ??
            (Object.prototype.hasOwnProperty.call(OPENAGENTS_TOOL_PATHS, normalized)
              ? normalized
              : undefined)
          const found =
            catalog.find((t) => t.path === normalized) ??
            (builtinFlatFromPath
              ? catalog.find((t) => t.source === "builtin" && t.flatName === builtinFlatFromPath)
              : undefined)

          if (!found) {
            return {
              path: entry.path,
              ok: false,
              error: {
                code: "unknown_tool",
                message: `Unknown tool path '${entry.path}'. Use search() to discover exact paths.`
              },
              matches: suggestClosestPaths(normalized, allPaths, 5),
              durationMs: Date.now() - startedAt
            }
          }

          const argsObj: Record<string, unknown> =
            entry.input && typeof entry.input === "object" && !Array.isArray(entry.input)
              ? { ...entry.input }
              : {}

          // Check approval gates before mutating tool execution when a PauseController is active
          let gatedMountId: string | undefined
          let gatedProvider: string | undefined
          let mountRequiresApproval = false
          if (
            options?.pause &&
            !found.annotations.readOnlyHint &&
            found.openApi?.accessMode === "approval_gated_write"
          ) {
            mountRequiresApproval = true
            gatedMountId = found.openApi.mountId
            gatedProvider = found.openApi.provider ?? found.namespace
          } else if (
            options?.pause &&
            !found.annotations.readOnlyHint &&
            typeof argsObj["mount_id"] === "string" &&
            argsObj["mount_id"].trim().length > 0
          ) {
            const candidateMountId = argsObj["mount_id"].trim()
            const matchedMount = yield* scopedConnectors
              .getMount(candidateMountId)
              .pipe(Effect.orElseSucceed(() => null))
            if (matchedMount && matchedMount.accessMode === "approval_gated_write") {
              mountRequiresApproval = true
              gatedMountId = matchedMount.mountId
              gatedProvider = matchedMount.provider
            }
          }

          const needsApproval =
            Boolean(options?.pause) &&
            !found.annotations.readOnlyHint &&
            (options?.requireApprovalForWrites === true || mountRequiresApproval)

          if (needsApproval && options?.pause) {
            const approvalDecision = yield* options.pause.requestApproval({
              invocation: {
                path: found.path,
                namespace: found.namespace,
                kind: "write",
                input: toPlainJson(argsObj),
                ...(projectId ? { projectId } : {}),
                ...(gatedMountId ? { mountId: gatedMountId } : {}),
                ...(gatedProvider ? { provider: gatedProvider } : {})
              },
              message: `Approve mutating tool call '${found.path}'?`,
              approvalUrl: `${account.origin}/teams?tab=connectors`,
              ...(gatedProvider
                ? {
                    connectorActionCard: {
                      provider: gatedProvider,
                      action: "approve_write",
                      detail: `Tool '${found.path}' requires write approval on mount '${gatedMountId ?? ""}'.`,
                      ...(gatedMountId ? { mountId: gatedMountId } : {})
                    }
                  }
                : {})
            })
            if (!approvalDecision.approved) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: approvalDecision.code,
                  message: approvalDecision.reason
                },
                durationMs: Date.now() - startedAt
              }
            }
          }

          if (found.source === "builtin") {
            const requiredScopes = requiredScopesForMcpCall("tools/call", found.flatName)
            if (!hasRequiredScopes(account.scopes, requiredScopes)) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "insufficient_scope",
                  message: `Tool '${found.path}' requires OAuth scope(s): ${requiredScopes.join(" ")}`
                },
                durationMs: Date.now() - startedAt
              }
            }

            // Inject active project_id automatically if tool accepts `project_id` and caller omitted it
            if (
              projectId &&
              projectId.trim().length > 0 &&
              found.inputPropNames.includes("project_id") &&
              argsObj["project_id"] === undefined
            ) {
              argsObj["project_id"] = projectId.trim()
            }

            const matchedDispatcher = toolkitDispatchers.find(([tools]) =>
              Object.prototype.hasOwnProperty.call(tools, found.flatName)
            )
            const targetHandler = (matchedDispatcher?.[1] ?? projectsWithHandler)
              .handle as ToolkitHandleFn
            const execEffect = targetHandler(found.flatName, argsObj)

            const runRes = yield* execEffect.pipe(
              Effect.flatMap((stream) => Stream.runLast(stream)),
              Effect.provideService(McpCurrentAccount, account),
              Effect.result
            )

            if (runRes._tag === "Failure") {
              const failure = runRes.failure
              const msg =
                typeof failure === "string"
                  ? failure
                  : failure instanceof Error
                    ? failure.message
                    : String(failure)
              return {
                path: found.path,
                ok: false,
                error: { code: "tool_error", message: msg },
                durationMs: Date.now() - startedAt
              }
            }
            const last = Option.getOrUndefined(runRes.success) as
              | { readonly result?: unknown; readonly isFailure?: boolean }
              | undefined
            if (last?.isFailure === true) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "tool_error",
                  message: typeof last.result === "string" ? last.result : JSON.stringify(last.result)
                },
                durationMs: Date.now() - startedAt
              }
            }
            return {
              path: found.path,
              ok: true,
              value: toPlainJson(last?.result ?? null),
              durationMs: Date.now() - startedAt
            }
          }

          // Declarative OpenAPI Connector tool (custom spec or scoped OAuth mount)
          if (found.openApi) {
            const desc = found.openApi
            const requiredScopes = found.annotations.readOnlyHint ? ["mcp:read"] : ["mcp:write"]
            if (!hasRequiredScopes(account.scopes, requiredScopes)) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "insufficient_scope",
                  message: `OpenAPI tool '${found.path}' requires scope(s): ${requiredScopes.join(" ")}`
                },
                durationMs: Date.now() - startedAt
              }
            }
            const callEff =
              desc.kind === "custom"
                ? openApiRegistry.invokeCustomTool({
                    accountId: account.accountId,
                    customId: desc.customId!,
                    operationName: desc.operation.name,
                    input: argsObj
                  })
                : desc.kind === "persisted"
                  ? openApiRegistry.invokePersistedTool({
                      callerAccountId: account.accountId,
                      mountId: desc.mountId!,
                      operationName: desc.operation.name,
                      input: argsObj
                    })
                  : scopedConnectors
                      .resolveMountAuth(
                        account.accountId,
                        desc.mountId!,
                        found.annotations.readOnlyHint ? "read" : "write"
                      )
                      .pipe(
                        Effect.flatMap(({ mount, accessToken }) =>
                          openApiRegistry.invokeMountTool({
                            mount,
                            accessToken,
                            operationName: desc.operation.name,
                            input: argsObj
                          })
                        )
                      )
            const openApiRes = yield* callEff.pipe(Effect.result)
            if (openApiRes._tag === "Failure") {
              const err = openApiRes.failure
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "code" in err ? err.code : "openapi_error",
                  message: err.message
                },
                durationMs: Date.now() - startedAt
              }
            }
            return {
              path: found.path,
              ok: true,
              value: toPlainJson(openApiRes.success.data),
              durationMs: Date.now() - startedAt
            }
          }

          // Mounted Project MCP Connector tool
          const cleanPid = (projectId ?? "").trim()
          if (cleanPid.length === 0 || mcpGatewayOpt._tag !== "Some") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "connector_unavailable",
                message: "Project context or McpGateway is not configured for connector tool calls."
              },
              durationMs: Date.now() - startedAt
            }
          }

          const requiredScopes = found.annotations.readOnlyHint ? ["mcp:read"] : ["mcp:write"]
          if (!hasRequiredScopes(account.scopes, requiredScopes)) {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "insufficient_scope",
                message: `Connector tool '${found.path}' requires scope(s): ${requiredScopes.join(" ")}`
              },
              durationMs: Date.now() - startedAt
            }
          }

          const gwRes = yield* mcpGatewayOpt.value
            .callConnectorTool({
              accountId: account.accountId,
              projectId: cleanPid,
              connectorId: found.connectorId!,
              toolName: found.remoteToolName!,
              arguments: argsObj,
              publicOrigin: account.origin
            })
            .pipe(Effect.result)

          if (gwRes._tag === "Failure") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: gwRes.failure.code ?? "connector_error",
                message: gwRes.failure.message
              },
              durationMs: Date.now() - startedAt
            }
          }

          const outcome = gwRes.success
          if (outcome.status === "auth_required") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "auth_required",
                message: `Connector '${outcome.connectorName}' requires user authorization at ${outcome.authorizeUrl} (${outcome.reason}). Never substitute another account automatically.`
              },
              durationMs: Date.now() - startedAt
            }
          }
          if (outcome.status === "input_required") {
            if (options?.pause) {
              const inputDecision = yield* options.pause.requestInput({
                invocation: {
                  path: found.path,
                  namespace: found.namespace,
                  kind: found.annotations.readOnlyHint ? "read" : "write",
                  input: toPlainJson(argsObj),
                  ...(cleanPid ? { projectId: cleanPid } : {})
                },
                elicitation: {
                  message: `Upstream connector '${found.connectorId}' requested interactive input for '${found.path}'.`,
                  mode: "mrtr",
                  inputRequests: toPlainJson(outcome.inputRequests),
                  ...(outcome.requestState ? { requestState: outcome.requestState } : {})
                }
              })
              if (!inputDecision.accepted) {
                return {
                  path: found.path,
                  ok: false,
                  error: {
                    code: inputDecision.code,
                    message: inputDecision.reason
                  },
                  durationMs: Date.now() - startedAt
                }
              }
              const inputResponses =
                inputDecision.decision.inputResponses ??
                (inputDecision.decision.content
                  ? { default: inputDecision.decision.content }
                  : undefined)
              const resumedGw = yield* mcpGatewayOpt.value
                .callConnectorTool({
                  accountId: account.accountId,
                  projectId: cleanPid,
                  connectorId: found.connectorId!,
                  toolName: found.remoteToolName!,
                  arguments: argsObj,
                  publicOrigin: account.origin,
                  ...(inputResponses ? { inputResponses } : {}),
                  ...(outcome.requestState ? { requestState: outcome.requestState } : {})
                })
                .pipe(Effect.result)
              if (resumedGw._tag === "Failure") {
                return {
                  path: found.path,
                  ok: false,
                  error: {
                    code: resumedGw.failure.code ?? "connector_error",
                    message: resumedGw.failure.message
                  },
                  durationMs: Date.now() - startedAt
                }
              }
              if (resumedGw.success.status === "complete") {
                const resumedPlain = toPlainJson(resumedGw.success.result) as Record<string, unknown>
                if (resumedPlain["isError"] === true) {
                  return {
                    path: found.path,
                    ok: false,
                    value: resumedPlain,
                    error: {
                      code: "upstream_tool_error",
                      message: "Upstream connector tool returned isError=true"
                    },
                    durationMs: Date.now() - startedAt
                  }
                }
                return {
                  path: found.path,
                  ok: true,
                  value: resumedPlain["structuredContent"] ?? resumedPlain,
                  durationMs: Date.now() - startedAt
                }
              }
              return {
                path: found.path,
                ok: false,
                error: {
                  code: resumedGw.success.status,
                  message: `Upstream connector returned '${resumedGw.success.status}' after input resume.`
                },
                durationMs: Date.now() - startedAt
              }
            }
            return {
              path: found.path,
              ok: false,
              error: {
                code: "input_required",
                message: "Upstream connector requested additional interactive input."
              },
              value: toPlainJson({
                inputRequests: outcome.inputRequests,
                requestState: outcome.requestState
              }),
              durationMs: Date.now() - startedAt
            }
          }
          const plainResult = toPlainJson(outcome.result) as Record<string, unknown>
          if (plainResult["isError"] === true) {
            return {
              path: found.path,
              ok: false,
              value: plainResult,
              error: {
                code: "upstream_tool_error",
                message: "Upstream connector tool returned isError=true"
              },
              durationMs: Date.now() - startedAt
            }
          }
          return {
            path: found.path,
            ok: true,
            value: plainResult["structuredContent"] ?? plainResult,
            durationMs: Date.now() - startedAt
          }
        })

      const skillsImpl = (account: McpAccountContext, input: GatewaySkillsInput) =>
        Effect.gen(function*() {
          const ns = (input.namespace ?? "").trim()
          const skillName = (input.name ?? "").trim()
          const fileName = (input.file ?? "").trim()
          const cleanPid = (input.project_id ?? "").trim()

          if (fileName.length > 0 && (ns.length === 0 || skillName.length === 0)) {
            return yield* Effect.fail("file requires both namespace and name")
          }
          if (skillName.length > 0 && ns.length === 0) {
            return yield* Effect.fail("name requires namespace (e.g. { namespace: 'openagents', name: 'control-plane' })")
          }
          if (fileName.includes("..") || fileName.startsWith("/")) {
            return yield* Effect.fail("Invalid skill file path")
          }

          // Specific skill document read
          if (ns === "openagents" && skillName.length > 0) {
            if (skillName !== "control-plane") {
              return yield* Effect.fail(
                `Unknown skill '${skillName}' in namespace 'openagents'. Available: control-plane`
              )
            }
            const targetFile = fileName.length > 0 ? fileName : "SKILL.md"
            const text = (OPENAGENTS_CONTROL_PLANE_SKILL_FILES as Readonly<Record<string, string>>)[targetFile]
            if (text === undefined) {
              return yield* Effect.fail(
                `Unknown file '${targetFile}'. Available: ${Object.keys(OPENAGENTS_CONTROL_PLANE_SKILL_FILES).join(", ")}`
              )
            }
            const uri =
              targetFile === "SKILL.md"
                ? OPENAGENTS_CONTROL_PLANE_SKILL_URI
                : `skill://openagents/control-plane/${targetFile}`
            return {
              document: {
                namespace: "openagents",
                name: "control-plane",
                file: targetFile,
                uri,
                text
              },
              unavailable: []
            }
          }

          // Connector skill read
          if (ns.length > 0 && ns !== "openagents" && skillName.length > 0) {
            if (cleanPid.length === 0 || mcpGatewayOpt._tag !== "Some") {
              return yield* Effect.fail(
                `Connector skill namespace '${ns}' requires an active project_id with McpGateway configured.`
              )
            }
            const listed = yield* mcpGatewayOpt.value
              .listProjectSkills({
                accountId: account.accountId,
                projectId: cleanPid,
                publicOrigin: account.origin,
                connectorId: ns
              })
              .pipe(Effect.mapError((e) => e.message))
            const match = listed.skills.find(
              (s) => s.name === skillName || s.uri === skillName
            )
            if (!match) {
              return yield* Effect.fail(`Skill '${skillName}' not found on connector '${ns}'`)
            }
            const readRes = yield* mcpGatewayOpt.value
              .readConnectorSkill({
                accountId: account.accountId,
                projectId: cleanPid,
                connectorId: ns,
                skillUri: match.uri,
                ...(fileName.length > 0 ? { fileUri: fileName } : {}),
                publicOrigin: account.origin
              })
              .pipe(Effect.mapError((e) => e.message))
            if (readRes.status === "auth_required") {
              return yield* Effect.fail(
                `Connector '${ns}' requires authorization at ${readRes.authorizeUrl}`
              )
            }
            const text = readRes.contents
              .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
              .join("\n")
            return {
              document: {
                namespace: ns,
                name: match.name,
                file: fileName || "SKILL.md",
                uri: match.uri,
                text
              },
              unavailable: []
            }
          }

          // List skills
          const skillsList: Array<GatewaySkillSummary> = []
          const unavailable: Array<GatewayUnavailableEntry> = []
          if (ns.length === 0 || ns === "openagents") {
            skillsList.push({
              namespace: "openagents",
              name: "control-plane",
              uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI,
              description:
                "Control OpenAgents Cloud conversations, Projects v2 workspaces, hash-chained memory ledger, durable tasks, and connected desktop hosts.",
              files: Object.keys(OPENAGENTS_CONTROL_PLANE_SKILL_FILES)
            })
          }
          if (cleanPid.length > 0 && mcpGatewayOpt._tag === "Some" && ns !== "openagents") {
            const listed = yield* mcpGatewayOpt.value
              .listProjectSkills({
                accountId: account.accountId,
                projectId: cleanPid,
                publicOrigin: account.origin,
                ...(ns.length > 0 ? { connectorId: ns } : {})
              })
              .pipe(Effect.result)
            if (listed._tag === "Success") {
              for (const s of listed.success.skills) {
                skillsList.push({
                  namespace: s.connectorId,
                  name: s.name,
                  uri: s.uri,
                  description: s.description,
                  files: ["SKILL.md"]
                })
              }
              for (const a of listed.success.authRequired) {
                unavailable.push({ namespace: a.connectorId, reason: `Auth required: ${a.reason}` })
              }
              for (const e of listed.success.errors) {
                unavailable.push({ namespace: e.connectorId, reason: e.message })
              }
            }
          }
          return { skills: skillsList, unavailable }
        }).pipe(withMcpSpan({ method: "gateway/skills" }))

      const searchImpl = (account: McpAccountContext, input: GatewaySearchInput) =>
        Effect.gen(function*() {
          const { tools, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const nsFilter = (input.namespace ?? "").trim().toLowerCase()
          const queryRaw = (input.query ?? "").trim().toLowerCase()
          const queryTerms = queryRaw.length > 0 ? queryRaw.split(/\s+/).filter(Boolean) : []
          const limit = Math.max(
            1,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxSearchLimit,
              Math.floor(input.limit ?? PROGRESSIVE_GATEWAY_LIMITS.defaultSearchLimit)
            )
          )
          const offset = Math.max(0, Math.floor(input.offset ?? 0))

          const matched = tools
            .filter((t) => {
              if (nsFilter.length > 0) {
                const nsLower = t.namespace.toLowerCase()
                const pathLower = t.path.toLowerCase()
                if (
                  nsLower !== nsFilter &&
                  !nsLower.startsWith(`${nsFilter}.`) &&
                  !pathLower.startsWith(`${nsFilter}.`)
                ) {
                  return false
                }
              }
              if (queryTerms.length === 0) return true
              const haystack = `${t.path} ${t.flatName} ${t.namespace} ${t.description} ${t.inputPropNames.join(" ")}`.toLowerCase()
              return queryTerms.every((term) => haystack.includes(term))
            })
            .map((t) => {
              let score = 0
              if (queryTerms.length > 0) {
                const pLow = t.path.toLowerCase()
                for (const term of queryTerms) {
                  if (pLow.includes(term)) score += 10
                  else if (t.description.toLowerCase().includes(term)) score += 4
                  else score += 1
                }
              }
              return { tool: t, score }
            })
            .sort((a, b) => b.score - a.score || a.tool.path.localeCompare(b.tool.path))

          const totalMatches = matched.length
          const slice = matched.slice(offset, offset + limit)
          const items: Array<GatewaySearchItem> = []
          let byteBudget = 0

          for (const { tool } of slice) {
            const preview = formatCompactInputPreview(tool.inputSchema)
            const item: GatewaySearchItem = {
              path: tool.path,
              namespace: tool.namespace,
              description: truncateOneLine(
                tool.description,
                PROGRESSIVE_GATEWAY_LIMITS.searchDescriptionChars
              ),
              input: preview.text,
              ...(preview.truncated ? { inputTruncated: true as const } : {}),
              readOnly: tool.annotations.readOnlyHint,
              destructive: tool.annotations.destructiveHint
            }
            const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8")
            if (items.length > 0 && byteBudget + itemBytes > PROGRESSIVE_GATEWAY_LIMITS.searchPageBytes) {
              break
            }
            items.push(item)
            byteBudget += itemBytes
          }

          const nextOffset = offset + items.length
          const remaining = Math.max(0, totalMatches - nextOffset)
          const next =
            remaining > 0
              ? {
                  ...(input.query !== undefined ? { query: input.query } : {}),
                  ...(input.namespace !== undefined ? { namespace: input.namespace } : {}),
                  ...(input.project_id !== undefined ? { project_id: input.project_id } : {}),
                  limit,
                  offset: nextOffset
                }
              : null

          return {
            items,
            namespaces: summarizeNamespaces(tools),
            totalMatches,
            remaining,
            next,
            unavailable: [...unavailable]
          }
        }).pipe(withMcpSpan({ method: "gateway/search" }))

      const describeImpl = (account: McpAccountContext, input: GatewayDescribeInput) =>
        Effect.gen(function*() {
          if (input.paths.length === 0) {
            return yield* Effect.fail("paths must contain at least one tool path")
          }
          if (input.paths.length > PROGRESSIVE_GATEWAY_LIMITS.maxDescribePaths) {
            return yield* Effect.fail(
              `At most ${PROGRESSIVE_GATEWAY_LIMITS.maxDescribePaths} paths may be described at once`
            )
          }
          const { tools, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const allPaths = tools.map((t) => t.path)
          const items: Array<GatewayDescribeItem> = []
          const missing: Array<{ readonly path: string; readonly matches: Array<string> }> = []

          for (const rawPath of input.paths) {
            const norm = normalizeToolPath(rawPath)
            const flat =
              PATH_TO_BUILTIN_NAME.get(norm) ??
              (Object.prototype.hasOwnProperty.call(OPENAGENTS_TOOL_PATHS, norm) ? norm : undefined)
            const found =
              tools.find((t) => t.path === norm) ??
              (flat ? tools.find((t) => t.source === "builtin" && t.flatName === flat) : undefined)
            if (!found) {
              missing.push({
                path: rawPath,
                matches: suggestClosestPaths(norm, allPaths, 5)
              })
              continue
            }
            items.push({
              path: found.path,
              namespace: found.namespace,
              description: found.description,
              signature: formatFullSignature(found.path, found.inputSchema, found.outputSchema),
              inputSchema: found.inputSchema,
              ...(found.outputSchema !== undefined ? { outputSchema: found.outputSchema } : {}),
              annotations: { ...found.annotations }
            })
          }

          return { items, missing, unavailable: [...unavailable] }
        }).pipe(withMcpSpan({ method: "gateway/describe" }))

      const mapStepToCallResult = (
        step: ExecutionStepOutcome<ResumablePayload>
      ): GatewayCallResult => {
        if (step.kind === "completed" && step.result.mode === "call") {
          return { ...step.result.data, status: "completed" }
        }
        if (step.kind === "paused") {
          return {
            results: [],
            status: step.pause.status,
            requestId: step.pause.requestId,
            expiresAt: step.pause.expiresAt,
            invocation: step.pause.invocation,
            elicitation: step.pause.elicitation,
            ...(step.pause.approvalUrl ? { approvalUrl: step.pause.approvalUrl } : {}),
            ...(step.pause.interactionId ? { interactionId: step.pause.interactionId } : {}),
            ...(step.pause.connectorActionCard
              ? { connectorActionCard: step.pause.connectorActionCard }
              : {})
          }
        }
        return {
          results: [],
          status: step.kind === "busy" ? "busy" : step.kind === "capacity-exceeded" ? "capacity-exceeded" : "unavailable"
        }
      }

      const callImpl = (account: McpAccountContext, input: GatewayCallInput) =>
        Effect.gen(function*() {
          const callsList = Array.isArray(input.calls) ? input.calls : [input.calls]
          if (callsList.length === 0) {
            return yield* Effect.fail("calls must contain at least one tool call")
          }
          if (callsList.length > PROGRESSIVE_GATEWAY_LIMITS.maxBatchCalls) {
            return yield* Effect.fail(
              `At most ${PROGRESSIVE_GATEWAY_LIMITS.maxBatchCalls} calls may be batched at once`
            )
          }
          const { tools } = yield* loadDynamicCatalog(account, input.project_id)
          const step = yield* executionManager.runResumable(
            account.accountId,
            (pause) =>
              Effect.forEach(
                callsList,
                (entry) =>
                  invokeSingleEntry(account, entry, input.project_id, tools, {
                    pause,
                    requireApprovalForWrites: input.require_approval_for_writes
                  }),
                { concurrency: input.require_approval_for_writes ? 1 : 8 }
              ).pipe(
                Effect.map((results): ResumablePayload => ({ mode: "call", data: { results } }))
              ),
            input.approval_ttl_ms
          )
          return mapStepToCallResult(step)
        }).pipe(withMcpSpan({ method: "gateway/call" }))

      const executeImpl = (
        account: McpAccountContext,
        input: GatewayExecuteInput
      ): Effect.Effect<GatewayExecuteResult, string> =>
        Effect.gen(function*() {
          const code = input.code ?? ""
          if (code.trim().length === 0) {
            return yield* Effect.fail("code is required")
          }
          if (code.length > PROGRESSIVE_GATEWAY_LIMITS.maxCodeChars) {
            return {
              ok: false,
              status: "completed" as const,
              error: {
                code: "budget_exceeded",
                kind: "ExecutionFailure",
                message: `Code exceeds maxCodeChars limit (${PROGRESSIVE_GATEWAY_LIMITS.maxCodeChars})`
              },
              callLog: [],
              unavailable: []
            }
          }

          const maxCalls = Math.max(
            1,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxToolCalls,
              Math.floor(input.max_tool_calls ?? PROGRESSIVE_GATEWAY_LIMITS.maxToolCalls)
            )
          )
          const timeoutMs = Math.max(
            500,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxTimeoutMs,
              Math.floor(input.timeout_ms ?? PROGRESSIVE_GATEWAY_LIMITS.defaultTimeoutMs)
            )
          )

          const { tools: catalog, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const callLog: Array<GatewayExecuteCallLog> = []
          let callCount = 0

          const step = yield* executionManager.runResumable(
            account.accountId,
            (pause) =>
              runCodeModeProgram({
                code,
                timeoutMs,
                maxSteps: input.max_steps,
                dispatchTool: (path, rawArgs, _loc) =>
                  Effect.gen(function*() {
                    callCount += 1
                    if (callCount > maxCalls) {
                      return {
                        ok: false as const,
                        error: {
                          code: "budget_exceeded",
                          kind: "ToolCallLimitExceeded" as const,
                          message: `BudgetExceeded: exceeded maxToolCalls (${maxCalls})`
                        }
                      }
                    }
                    const started = Date.now()
                    if (path === "search") {
                      const res = yield* searchImpl(account, {
                        ...((rawArgs as Record<string, unknown>) ?? {}),
                        ...(input.project_id ? { project_id: input.project_id } : {})
                      }).pipe(Effect.result)
                      if (res._tag === "Failure") {
                        callLog.push({ path: "search", ok: false, durationMs: Date.now() - started, error: res.failure })
                        return { ok: false as const, error: { code: "tool_error", kind: "ToolFailure" as const, message: res.failure } }
                      }
                      callLog.push({ path: "search", ok: true, durationMs: Date.now() - started })
                      return { ok: true as const, value: res.success }
                    }
                    if (path === "describe" || path === "search.describe") {
                      const res = yield* describeImpl(account, {
                        paths: Array.isArray((rawArgs as { paths?: unknown })?.paths)
                          ? ((rawArgs as { paths: Array<string> }).paths)
                          : [],
                        ...(input.project_id ? { project_id: input.project_id } : {})
                      }).pipe(Effect.result)
                      if (res._tag === "Failure") {
                        callLog.push({ path: "describe", ok: false, durationMs: Date.now() - started, error: res.failure })
                        return { ok: false as const, error: { code: "tool_error", kind: "ToolFailure" as const, message: res.failure } }
                      }
                      callLog.push({ path: "describe", ok: true, durationMs: Date.now() - started })
                      return { ok: true as const, value: res.success }
                    }
                    if (path === "skills") {
                      const res = yield* skillsImpl(account, {
                        ...((rawArgs as Record<string, unknown>) ?? {}),
                        ...(input.project_id ? { project_id: input.project_id } : {})
                      }).pipe(Effect.result)
                      if (res._tag === "Failure") {
                        callLog.push({ path: "skills", ok: false, durationMs: Date.now() - started, error: res.failure })
                        return { ok: false as const, error: { code: "tool_error", kind: "ToolFailure" as const, message: res.failure } }
                      }
                      callLog.push({ path: "skills", ok: true, durationMs: Date.now() - started })
                      return { ok: true as const, value: res.success }
                    }
                    const outcome = yield* invokeSingleEntry(
                      account,
                      {
                        path,
                        input:
                          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                            ? (rawArgs as Record<string, unknown>)
                            : {}
                      },
                      input.project_id,
                      catalog,
                      {
                        pause,
                        requireApprovalForWrites: input.require_approval_for_writes
                      }
                    )
                    callLog.push({
                      path: outcome.path,
                      ok: outcome.ok,
                      durationMs: outcome.durationMs,
                      ...(outcome.error ? { error: `${outcome.error.code}: ${outcome.error.message}` } : {})
                    })
                    if (!outcome.ok) {
                      return {
                        ok: false as const,
                        error: {
                          code: outcome.error?.code ?? "tool_error",
                          kind:
                            outcome.error?.code === "unknown_tool"
                              ? ("UnknownTool" as const)
                              : ("ToolFailure" as const),
                          message: `${outcome.error?.code ?? "tool_error"}: ${outcome.error?.message ?? "Tool call failed"}`,
                          ...(outcome.matches ? { suggestions: outcome.matches } : {})
                        }
                      }
                    }
                    return { ok: true as const, value: outcome.value }
                  })
              }).pipe(
                Effect.map((runRes): ResumablePayload => {
                  if (!runRes.ok) {
                    return {
                      mode: "execute",
                      data: {
                        ok: false,
                        status: "completed",
                        error: {
                          code: runRes.diagnostic.code,
                          kind: runRes.diagnostic.kind,
                          message: runRes.diagnostic.message,
                          ...(runRes.diagnostic.location ? { location: runRes.diagnostic.location } : {}),
                          ...(runRes.diagnostic.suggestions ? { suggestions: [...runRes.diagnostic.suggestions] } : {})
                        },
                        ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
                        callLog,
                        unavailable: [...unavailable]
                      }
                    }
                  }
                  const plain = toPlainJson(runRes.value ?? null)
                  const serialized = JSON.stringify(plain) ?? "null"
                  const outputBytes = Buffer.byteLength(serialized, "utf8")
                  if (outputBytes > PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes) {
                    const head = serialized.slice(0, PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes - 128)
                    return {
                      mode: "execute",
                      data: {
                        ok: true,
                        status: "completed",
                        value: `${head}… [truncated ${outputBytes} bytes to ${PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes} byte budget]`,
                        truncated: true,
                        outputBytes,
                        ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
                        callLog,
                        unavailable: [...unavailable]
                      }
                    }
                  }
                  return {
                    mode: "execute",
                    data: {
                      ok: true,
                      status: "completed",
                      value: plain,
                      truncated: false,
                      outputBytes,
                      ...(runRes.logs.length > 0 ? { logs: [...runRes.logs] } : {}),
                      callLog,
                      unavailable: [...unavailable]
                    }
                  }
                })
              ),
            input.approval_ttl_ms
          )

          if (step.kind === "completed" && step.result.mode === "execute") {
            return step.result.data
          }
          if (step.kind === "paused") {
            return {
              ok: false,
              status: step.pause.status,
              requestId: step.pause.requestId,
              expiresAt: step.pause.expiresAt,
              invocation: step.pause.invocation,
              elicitation: step.pause.elicitation,
              ...(step.pause.approvalUrl ? { approvalUrl: step.pause.approvalUrl } : {}),
              ...(step.pause.interactionId ? { interactionId: step.pause.interactionId } : {}),
              ...(step.pause.connectorActionCard
                ? { connectorActionCard: step.pause.connectorActionCard }
                : {}),
              callLog,
              unavailable: [...unavailable]
            }
          }
          return {
            ok: false,
            status:
              step.kind === "busy"
                ? ("busy" as const)
                : step.kind === "capacity-exceeded"
                  ? ("capacity-exceeded" as const)
                  : ("unavailable" as const),
            callLog,
            unavailable: [...unavailable]
          }
        }).pipe(withMcpSpan({ method: "gateway/execute" }))

      const resumeImpl = (account: McpAccountContext, input: GatewayResumeInput) =>
        Effect.gen(function*() {
          const step = yield* executionManager.resume(
            account.accountId,
            input.request_id,
            input.decision
          )
          if (step.kind === "completed") {
            if (step.result.mode === "call") {
              return {
                ok: step.result.data.results.every((r) => r.ok),
                status: "completed" as const,
                mode: "call" as const,
                results: step.result.data.results
              }
            }
            return {
              ...step.result.data,
              status: "completed" as const,
              mode: "execute" as const
            }
          }
          if (step.kind === "paused") {
            return {
              ok: false,
              status: step.pause.status,
              requestId: step.pause.requestId,
              expiresAt: step.pause.expiresAt,
              invocation: step.pause.invocation,
              elicitation: step.pause.elicitation,
              ...(step.pause.approvalUrl ? { approvalUrl: step.pause.approvalUrl } : {}),
              ...(step.pause.interactionId ? { interactionId: step.pause.interactionId } : {}),
              ...(step.pause.connectorActionCard
                ? { connectorActionCard: step.pause.connectorActionCard }
                : {})
            }
          }
          if (step.kind === "busy") {
            return {
              ok: false,
              status: "busy" as const,
              requestId: step.requestId,
              message: `Interaction '${step.requestId}' is already resuming.`
            }
          }
          if (step.kind === "capacity-exceeded") {
            return {
              ok: false,
              status: "capacity-exceeded" as const,
              message: "Pending interaction capacity exceeded."
            }
          }
          return {
            ok: false,
            status: "unavailable" as const,
            requestId: step.requestId,
            reason: step.reason,
            message: step.message,
            pending: [...step.pending]
          }
        }).pipe(withMcpSpan({ method: "gateway/resume" }))

      const readResourceImpl = (
        account: McpAccountContext,
        rawUri: string,
        projectId?: string | undefined
      ) =>
        Effect.gen(function*() {
          const uri = rawUri.trim()
          const cleanPid = (projectId ?? "").trim()

          // Route SEP-2640 skill:// URIs (advertised by `skills`) so `oa-mcp resource skill://...`
          // works seamlessly for both built-in `openagents/control-plane` and mounted connector skills.
          if (uri.startsWith("skill://")) {
            const skillMatch = /^skill:\/\/([^/]+)\/([^/]+)(?:\/(.+))?$/.exec(uri)
            if (skillMatch) {
              let ns: string
              let skillName: string
              let fileName: string | undefined
              try {
                ns = decodeURIComponent(skillMatch[1]!).trim()
                skillName = decodeURIComponent(skillMatch[2]!).trim()
                fileName = skillMatch[3] ? decodeURIComponent(skillMatch[3]).trim() : undefined
              } catch {
                return yield* Effect.fail(`Invalid skill URI encoding: ${uri}`)
              }
              if (fileName && (fileName.includes("..") || fileName.startsWith("/"))) {
                return yield* Effect.fail("Invalid skill file path")
              }
              const viaSkills = yield* skillsImpl(account, {
                namespace: ns,
                name: skillName,
                ...(fileName ? { file: fileName } : {}),
                ...(cleanPid.length > 0 ? { project_id: cleanPid } : {})
              }).pipe(Effect.result)
              if (viaSkills._tag === "Success" && viaSkills.success.document) {
                const doc = viaSkills.success.document
                return {
                  uri: doc.uri,
                  mimeType: doc.file.toLowerCase().endsWith(".md")
                    ? "text/markdown"
                    : "text/plain",
                  text: doc.text
                }
              }
              if (ns === "openagents" && viaSkills._tag === "Failure") {
                return yield* Effect.fail(viaSkills.failure)
              }
            }
            // Fallback: match exact skill URI advertised by any mounted Project MCP Connector
            if (cleanPid.length > 0 && mcpGatewayOpt._tag === "Some") {
              const listed = yield* mcpGatewayOpt.value
                .listProjectSkills({
                  accountId: account.accountId,
                  projectId: cleanPid,
                  publicOrigin: account.origin
                })
                .pipe(Effect.mapError((e) => e.message))
              const matched = listed.skills.find((s) => {
                if (s.uri === uri) return true
                const base = s.uri.replace(/\/SKILL\.md$/i, "")
                return uri === base || uri.startsWith(`${base}/`)
              })
              if (matched) {
                const base = matched.uri.replace(/\/SKILL\.md$/i, "")
                const relFile =
                  uri === matched.uri || uri === base
                    ? undefined
                    : uri.slice(base.length + 1)
                if (relFile && (relFile.includes("..") || relFile.startsWith("/"))) {
                  return yield* Effect.fail("Invalid skill file path")
                }
                const readRes = yield* mcpGatewayOpt.value
                  .readConnectorSkill({
                    accountId: account.accountId,
                    projectId: cleanPid,
                    connectorId: matched.connectorId,
                    skillUri: matched.uri,
                    ...(relFile ? { fileUri: relFile } : {}),
                    publicOrigin: account.origin
                  })
                  .pipe(Effect.mapError((e) => e.message))
                if (readRes.status === "auth_required") {
                  return yield* Effect.fail(
                    `Connector '${matched.connectorId}' requires authorization at ${readRes.authorizeUrl}`
                  )
                }
                const text = readRes.contents
                  .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
                  .join("\n")
                return {
                  uri,
                  mimeType: (relFile ?? "SKILL.md").toLowerCase().endsWith(".md")
                    ? "text/markdown"
                    : "text/plain",
                  text
                }
              }
            }
            return yield* Effect.fail(`Resource not found: ${uri}`)
          }

          if (uri === "openagents://projects") {
            if (teamProjectStoreOpt._tag !== "Some") {
              return { uri, mimeType: "application/json", text: JSON.stringify({ projects: [] }, null, 2) }
            }
            const projects = yield* teamProjectStoreOpt.value
              .listProjects(account.accountId, { includeArchived: false })
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ projects }, null, 2) }
          }
          if (uri === "openagents://conversations") {
            const conversations = yield* store
              .listConversations(account.accountId, { includeArchived: false, limit: 50 })
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ conversations }, null, 2) }
          }
          if (uri === "openagents://hosts") {
            const res = yield* desktopHub
              .listHosts(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ hosts: res.hosts }, null, 2) }
          }
          if (uri === "openagents://runtimes") {
            const runtimes = yield* runtimeStore
              .listRuntimes(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ runtimes }, null, 2) }
          }
          if (uri === "openagents://capabilities") {
            const capabilities = yield* capabilityService.listCapabilities(account.accountId)
            return { uri, mimeType: "application/json", text: JSON.stringify({ capabilities }, null, 2) }
          }
          if (uri === "openagents://browser-sessions") {
            const sessions = yield* browserVault
              .listSessions(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ sessions }, null, 2) }
          }
          if (uri === "openagents://briefings") {
            const listed = yield* briefingService
              .listBriefings(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify(listed, null, 2) }
          }
          const convMatch = /^openagents:\/\/conversations\/([^/]+)$/.exec(uri)
          if (convMatch) {
            const cid = decodeURIComponent(convMatch[1]!)
            const conv = yield* store
              .getConversation(account.accountId, cid)
              .pipe(Effect.mapError((e) => e.message))
            if (!conv) return yield* Effect.fail(`Conversation '${cid}' not found`)
            const events = yield* store
              .listEvents(account.accountId, cid, 0, 200)
              .pipe(Effect.mapError((e) => e.message))
            return {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(
                { conversation: conv, url: `${account.origin}/chat/${cid}`, summary: summarizeTurnEvents(events), events },
                null,
                2
              )
            }
          }
          const projMatch = /^openagents:\/\/projects\/([^/]+)\/(workspace|memory|prs|library|routines)$/.exec(uri)
          if (projMatch) {
            const pid = decodeURIComponent(projMatch[1]!)
            const section = projMatch[2]!
            if (section === "memory") {
              if (teamProjectStoreOpt._tag !== "Some") {
                return yield* Effect.fail("TeamProjectStore is not configured")
              }
              const project = yield* teamProjectStoreOpt.value
                .getProject(account.accountId, pid)
                .pipe(Effect.mapError((e) => e.message))
              if (!project) return yield* Effect.fail(`Project '${pid}' not found`)
              const ledger =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .searchFacts(account.accountId, { scope: "project", ownerKey: pid, limit: 100 })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              const verification =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .verifyChain(account.accountId, { scope: "project", ownerKey: pid })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              return {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(
                  {
                    projectId: pid,
                    memoryDoc: project.memoryDoc ?? "",
                    memoryUpdatedAtMs: project.memoryUpdatedAtMs ?? null,
                    ledger,
                    verification
                  },
                  null,
                  2
                )
              }
            }
            if (workspaceStoreOpt._tag !== "Some") {
              return yield* Effect.fail("ProjectWorkspaceStore is not configured")
            }
            const ws = yield* workspaceStoreOpt.value
              .getWorkspace(account.accountId, pid)
              .pipe(Effect.mapError((e) => e.message))
            if (!ws) return yield* Effect.fail(`Project '${pid}' not found`)
            const payload =
              section === "workspace"
                ? { workspace: ws, url: `${account.origin}/projects/${pid}` }
                : section === "prs"
                  ? { projectId: pid, pullRequests: ws.pullRequests }
                  : section === "library"
                    ? { projectId: pid, items: ws.libraryItems }
                    : { projectId: pid, routines: ws.routines }
            return { uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) }
          }
          return yield* Effect.fail(`Resource not found: ${uri}`)
        }).pipe(withMcpSpan({ method: "gateway/resource" }))

      const toGwErr = (e: unknown): McpGatewayError => e instanceof McpGatewayError ? e : new McpGatewayError(e instanceof Error ? e.message : String(e))
      return ProgressiveGateway.of({
        skills: (a, i) => skillsImpl(a, i).pipe(Effect.mapError(toGwErr)),
        search: (a, i) => searchImpl(a, i).pipe(Effect.mapError(toGwErr)),
        describe: (a, i) => describeImpl(a, i).pipe(Effect.mapError(toGwErr)),
        call: (a, i) => callImpl(a, i).pipe(Effect.mapError(toGwErr)),
        execute: (a, i) => executeImpl(a, i).pipe(Effect.mapError(toGwErr)),
        resume: (a, i) => resumeImpl(a, i).pipe(Effect.mapError(toGwErr)),
        readResource: (a, u, p) => readResourceImpl(a, u, p).pipe(Effect.mapError(toGwErr))
      })
    })
  )
}

// ---- Constant 5-Tool Progressive MCP Toolkit (`POST /mcp/gateway`) ----

const ProgressiveSkillsTool = Tool.make("skills", {
  description:
    "Discover and read workflow skills (SEP-2640). Pass {} to list all skills, { namespace } for one namespace, or { namespace, name, file? } to read a skill guide.",
  parameters: GatewaySkillsInputSchema,
  success: GatewaySkillsResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveSearchTool = Tool.make("search", {
  description:
    "Search OpenAgents Control Plane, Projects v2, and mounted project MCP tools by keywords or namespace. Returns compact dotted paths (e.g. openagents.projects.list), 1-line descriptions, input previews, and pagination cursor without flooding context.",
  parameters: GatewaySearchInputSchema,
  success: GatewaySearchResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveDescribeTool = Tool.make("describe", {
  description:
    "Load the full description, TypeScript signature, and JSON input/output schemas for 1–20 exact tool paths returned by search. Unknown paths return closest matches.",
  parameters: GatewayDescribeInputSchema,
  success: GatewayDescribeResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveCallTool = Tool.make("call", {
  description:
    "Invoke one tool ({ path, input }) or a concurrent batch of independent tools by exact path from search. Enforces per-tool OAuth scopes and Vault credential isolation.",
  parameters: GatewayCallInputSchema,
  success: GatewayCallResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ProgressiveExecuteTool = Tool.make("execute", {
  description:
    "Code-Mode: run a bounded async JavaScript snippet over tools.<namespace>.<tool>(input) to chain multiple calls or filter large responses before returning a compact result + callLog.",
  parameters: GatewayExecuteInputSchema,
  success: GatewayExecuteResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ProgressiveResumeTool = Tool.make("resume", {
  description:
    "Resume a paused call() or execute() run that returned status='approval-required' (apr_*) or status='input-required' (elc_*) with the user's decision or input response. Never rerun the original code or call to continue.",
  parameters: GatewayResumeInputSchema,
  success: GatewayResumeResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const ProgressiveGatewayToolkit = Toolkit.make(
  ProgressiveSkillsTool,
  ProgressiveSearchTool,
  ProgressiveDescribeTool,
  ProgressiveCallTool,
  ProgressiveExecuteTool,
  ProgressiveResumeTool
)

export const OPENAGENTS_PROGRESSIVE_MCP_META = {
  name: "openagents-mcp-gateway",
  version: "2.0.0",
  description: "OpenAgents Progressive MCP Tool Gateway (6 constant-size meta-tools over Projects v2, Control Plane & Project MCP Connectors)",
  websiteUrl: "https://openagents.com",
  instructions:
    "Progressive MCP Gateway: use search() to discover exact tool paths under openagents.* (projects, threads, prs, library, routines, memory, conversations, desktop, connectors) and mounted project connectors; describe() for full schemas; call() for direct single/batch execution; execute() for safe AST Code-Mode filtering/chaining; resume() to continue paused approval-required/input-required runs without replaying earlier side effects; skills() for workflow guides.",
  cacheHints: {
    discover: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    tools: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    skills: { ttl: "5 minutes" as const, cacheScope: "private" as const }
  }
} as const

export const makeProgressiveGatewayRegistrations = (options?: {
  readonly fallbackAccount?: McpAccountContext | undefined
  readonly fallbackOrigin?: string | undefined
}) =>
  Layer.unwrap(
    Effect.gen(function*() {
      const auth = yield* Auth
      const gateway = yield* ProgressiveGateway
      const authMiddleware = makeMcpAuthMiddleware(auth, {
        ...options,
        resourcePath: "/mcp/gateway"
      })

      const handlers = ProgressiveGatewayToolkit.toLayer({
        skills: (params) => Effect.gen(function*() { return yield* gateway.skills(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message)),
        search: (params) => Effect.gen(function*() { return yield* gateway.search(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message)),
        describe: (params) => Effect.gen(function*() { return yield* gateway.describe(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message)),
        call: (params) => Effect.gen(function*() { return yield* gateway.call(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message)),
        execute: (params) => Effect.gen(function*() { return yield* gateway.execute(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message)),
        resume: (params) => Effect.gen(function*() { return yield* gateway.resume(yield* McpCurrentAccount, params) }).pipe(Effect.mapError((e) => e.message))
      })

      return Layer.mergeAll(
        McpServer.toolkit(ProgressiveGatewayToolkit).pipe(Layer.provide(handlers)),
        OpenAgentsControlPlaneSkill
      ).pipe(Layer.provide(authMiddleware.layer))
    })
  )
