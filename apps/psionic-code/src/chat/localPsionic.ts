/**
 * Layer 2 — Local Psionic Metal sidecar discovery, PQ4A surgical LoRA support & on-demand launcher facade.
 *
 * Decomposed into topical modules under `./localPsionic/`:
 * - `schemasAndCatalog.ts` — wire schemas, PQ4A LoRA checkpoint inspection, model discovery, pack downloader
 * - `probesAndHealthGenerate.ts` — `/server_info`, `/props`, `/health`, and `/health_generate` probes + caches
 * - `processHygieneAndStop.ts` — listening process probe, stale/ephemeral binary assessment, graceful stop
 * - `serverLifecycle.ts` — launch plan builder, LoRA disk bootstrap, sidecar lifecycle supervisor
 * - `qwen4WireNormalizer.ts` — Qwen4-35B (PQ4A) effort/thinking/tool-JSON wire normalization
 */
export {
  acquireLocalPsionicParentBinding,
  isLocalPsionicParentBindingActive
} from "../runtime/parentBinding.ts"

export {
  auditSidecarConfinement,
  SIDECAR_CONFINEMENT_CONTRACT,
  extractPsionicSidecarConfinement,
  formatBytesHumanCompact,
  formatPsionicResidencySummary,
  formatPsionicSandboxSummary,
  isStrictSidecarConfinementEnabled,
  isValidTrustManifestSha256,
  supportsPsionicWireV2FromServerInfo,
  type PsionicServerSandboxInfo,
  type SidecarConfinementAuditOptions,
  type SidecarConfinementAuditResult,
  type SidecarConfinementVerdict
} from "./sidecarConfinement.ts"

export {
  PQ4A_LORA_DOWNLOAD_URL,
  PQ4A_LORA_SHA256,
  PQ4A_V24_LORA_SHA256,
  PQ4A_ADAPTER_CONFIG_URL,
  PQ4A_ADAPTER_CONFIG_SHA256,
  inspectInstalledPq4aLoraCheckpoint,
  PsionicActiveBackendSchema,
  PsionicAppliedModelDefaultSchema,
  PsionicModelDefaultsSchema,
  PsionicCapacitiesSchema,
  PsionicCapabilitiesSchema,
  PsionicCacheStatsSchema,
  PsionicDefaultGenerationSettingsSchema,
  PsionicSandboxSchema,
  PsionicServerInfoSchema,
  PsionicHealthGenerateWireSchema,
  resolvePreferredGlimmerBinaryPath,
  localPsionicProviderName,
  isPq4aLoraPath,
  discoverInstalledLocalPsionicModels,
  downloadLocalModelPack,
  discoverInstalledLocalDecisionServer,
  ensureLocalDecisionServer,
  buildLoopbackZealotBaseUrl,
  DEFAULT_ZEALOT_GATE_PORT,
  downloadZealotSystemOneStack,
  ensureZeratulStackReady,
  getCachedZeratulZealotBaseUrl,
  inspectZeratulZealotStackOnDisk,
  resolveExistingZealotCartridgePath,
  stopManagedZealotGateServer,
  DEFAULT_DRAGOON_SERVE_PORT,
  buildLoopbackDragoonBaseUrl,
  ensureDragoonStackReady,
  getCachedDragoonBaseUrl,
  inspectDragoonStackOnDisk,
  probeDragoonHealth,
  stopManagedDragoonServer,
  type Pq4aLoraCheckpointInfo,
  type InstalledLocalPsionicModel,
  type PsionicActiveBackend,
  type PsionicAppliedModelDefault,
  type PsionicModelDefaults,
  type PsionicCapacities,
  type PsionicCapabilities,
  type PsionicCacheStats,
  type PsionicDefaultGenerationSettings,
  type PsionicSandboxWire,
  type PsionicServerInfo,
  type PsionicHealthGenerateWire,
  type PsionicHealthGenerateState,
  type PsionicHealthGenerateResult,
  type PsionicServerProps,
  type PsionicProbedServerInfo,
  type LocalPackDownloadProgress,
  type InstalledLocalDecisionServer,
  type EnsureZeratulStackReadyOptions,
  type VerifiedZealotCartridgeOnDisk,
  type ZeratulStackReadyResult,
  type ZeratulZealotDiskInspection,
  type DragoonDiskInspection,
  type DragoonHealthProbe,
  type DragoonStackReadyResult,
  type EnsureDragoonStackReadyOptions
} from "./localPsionic/schemasAndCatalog.ts"

export {
  resolvePsionicServerRootUrl,
  normalizePsionicProbeCacheKey,
  getCachedPsionicServerInfo,
  setCachedPsionicServerInfo,
  getCachedPsionicHealthGenerate,
  clearPsionicServerProbeCachesForTests,
  decodePsionicServerInfoText,
  makeUnsupportedPsionicHealthGenerateResult,
  isLocalPsionicHealthBodyContested,
  probeLocalPsionicPq4aContention,
  probePsionicServerInfo,
  probePsionicServerProps,
  probePsionicHealthGenerate,
  probePsionicServerInfoSync,
  probePsionicHealthGenerateSync,
  DEFAULT_Q4C1_EMPTY_SHELF_THRESHOLDS,
  evaluateQ4c1EmptyShelfTelemetry,
  mountLocalPsionicQ4c1Cartridge,
  ensureWorkspaceQ4c1CartridgeMounted,
  type LocalPsionicContentionProbeResult,
  type ProbePsionicServerInfoOptions,
  type ProbePsionicHealthGenerateOptions,
  type Q4c1EmptyShelfThresholds,
  type Q4c1EmptyShelfVerdict,
  type Q4c1MountReceipt
} from "./localPsionic/probesAndHealthGenerate.ts"

export {
  formatHeavyMetalLockBusyError,
  inspectHeavyMetalLockBusy,
  isEphemeralTempPath,
  parseHeavyMetalLockBusy,
  probeListeningPortForPid,
  probeListeningProcessExecutable,
  resolvePsionicPortIdentityPath,
  isStaleOrEphemeralServerBinary,
  stopExistingPsionicOnPort,
  type HeavyMetalLockBusyDiagnosis,
  type HeavyMetalLockHolder,
  type ListeningProcessInfo,
  type StaleServerBinaryReason,
  type StaleServerBinaryAssessment,
  type LocalPsionicProcessProbeDeps,
  type StopExistingPsionicOnPortOptions
} from "./localPsionic/processHygieneAndStop.ts"

export {
  buildLocalPsionicLaunchPlans,
  isCliUsageFailure,
  isTransientGpuMemoryFailure,
  computeLoraPoolVramMb,
  formatProcessFailureLog,
  ensureLocalPsionicServer,
  pinLocalPsionicSidecar,
  unpinLocalPsionicSidecar,
  isLocalPsionicSidecarPinned,
  listActiveLocalPsionicPids,
  unloadIdleUnpinnedLocalPsionicSidecars,
  stopLocalPsionicServerOnPort,
  stopManagedPsionicServers,
  type LocalPsionicLaunchPlan,
  type BuildLocalPsionicLaunchPlanOptions,
  type UnloadIdleLocalSidecarsOptions,
  type UnloadIdleLocalSidecarsResult
} from "./localPsionic/serverLifecycle.ts"

export {
  QWEN4_NATIVE_EFFORT_TIERS,
  QWEN4_MIN_THINKING_BUDGET_TOKENS,
  QWEN4_DEFAULT_ANSWER_ROOM_TOKENS,
  QWEN4_NON_THINKING_MAX_TOKENS,
  clampQwen4NativeReasoningEffort,
  clampQwen4ThinkingBudget,
  sanitizeQwen4ToolChoiceForThinking,
  legalizeLocalOpenAiToolArgumentsJson,
  sanitizeLocalOpenAiWireMessages,
  normalizeLocalQwen4WireRequest,
  type Qwen4NativeActiveEffort,
  type Qwen4NormalizedEffort,
  type ClampQwen4ThinkingBudgetOptions,
  type SanitizeLocalOpenAiWireMessagesOptions,
  type NormalizeLocalQwen4WireRequestOptions
} from "./localPsionic/qwen4WireNormalizer.ts"
