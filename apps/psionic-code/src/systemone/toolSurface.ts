/**
 * Layer 2 — System One Lean 6-Tool Surface Facade (`<= 1,500` LOC decomposed into
 * `systemone/toolSurface/*` per `TC-05` `#14958`).
 */
export {
  pinEpochToolCatalog,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  WorkspaceMcpBudget,
  type PinEpochToolCatalogOptions,
  type PinnedEpochToolCatalog,
  type WorkspaceMcpBudgetSnapshot
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"

export {
  CALL_DYNAMIC_TOOL_NAME,
  DAYTODAY_FIRST_PARTY_TOOL_NAMES,
  DEFERRED_BUILTIN_TOOL_NAMES,
  DEFERRED_META_TOOL_SET,
  DEFERRED_TOOL_DIRECT_ATTACH_LIMIT,
  GET_DYNAMIC_TOOLS_NAME,
  LEAN_CORE_TOOL_NAMES,
  LOCAL_STABLE_EXTRA_TOOL_NAMES,
  SEARCH_CAPABILITIES_NAME,
  SELECT_TOOLS_NAME,
  ToolSurfaceMode,
  UNLOAD_TOOLS_NAME,
  USE_CAPABILITY_NAME,
  compareToolsByName,
  extractToolNamespaceAndShortName,
  hasDeferredToolSurface,
  isMcpCandidateTool,
  lexicalToolMatchScore,
  mergeDeferredToolCandidates,
  partitionToolSurface,
  selectDynamicToolsDecision,
  type DynamicToolSelectionResult,
  type HasDeferredToolSurfaceOptions,
  type ToolSurfacePartition
} from "./toolSurface/surfaceConstantsAndScoring.ts"

export {
  buildHeadlessSystemPrompt,
  discoverSubdirectoryGotchas,
  formatCompactionImmuneGotchasBlock,
  selectRelevantGotchasDecision,
  type DiscoveredGotchaFile,
  type GotchaSelectionResult
} from "./toolSurface/gotchasAndHeadlessPrompt.ts"

export {
  createCallDynamicToolMetaTool,
  createDeferredDynamicTools,
  createGetDynamicToolsMetaTool,
  createInHistoryCapabilityDisclosureTools,
  formatDynamicToolCatalog,
  formatDynamicToolCatalogBlock,
  parseDeferredToolInvocation,
  scoreDeferredToolSearch,
  summarizeToolDescription,
  type CapabilityCandidateDescriptor,
  type DeferredToolCandidateSource,
  type DynamicToolCatalogOptions,
  type InHistoryCapabilityDisclosureToolsOptions,
  type ResolvedDeferredToolInvocation
} from "./toolSurface/dynamicDiscoveryAndProxies.ts"
