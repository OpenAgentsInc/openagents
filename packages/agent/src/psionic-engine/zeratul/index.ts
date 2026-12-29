/**
 * Zeratul v0 — System One + PQ4A Crafted-Context Coding Agent Core (`PsionicEngine`).
 */
export {
  ZERATUL_STACK_PIN_SCHEMA_ID,
  ZERATUL_PROMOTED_LORA_REL_PATH,
  ZERATUL_PROMOTED_LORA_SHA256,
  ZERATUL_PROMOTED_DFLASH2_SHA256,
  ZeratulDegradationState,
  ZeratulCartridgePin,
  ZeratulExecutorPin,
  ZeratulStackPin,
  verifyArtifactBytesSha256,
  buildZeratulStackPin,
  type BuildZeratulStackPinInput
} from "./stackPin.ts"

export {
  ZeratulLineRange,
  ZeratulGoalSpec,
  ZeratulEvidenceEntry,
  ZeratulFlagSecSeverity,
  ZeratulFlagSecFinding,
  ZeratulEditRecord,
  ZeratulVerificationRecord,
  ZeratulToolOutputRecord,
  ZeratulWorkingMemory,
  detectMaskedVerificationCommand,
  isComprehensiveSelftestCommand,
  isReadOnlyBashCommand,
  isScratchTempPath,
  isHomogeneousBinaryOrDataAssetPath,
  isBlindGrepBashCommand,
  isEnvironmentOrScratchPrepBash,
  buildCompactSymbolSkeleton,
  parseStructuredPromptEnvelope,
  extractProseChecklistForBrief,
  extractGoalSpecFromPrompt,
  type ParsedPromptEnvelope,
  type ZeratulCachedFileEntry,
  type ZeratulRecallResult
} from "./workingMemory.ts"

export {
  ZeratulRouteTier,
  ZeratulSafetyVerdict,
  MAX_ROUTE_STATE_CHARS,
  MAX_ROUTE_GOAL_CHARS,
  MAX_ROUTE_ENVELOPE_CHARS,
  MAX_VERIFY_PRUNED_STDOUT_CHARS,
  resolveMountedCartridgeId,
  stripRouteGoalBoilerplate,
  formatCompactRouteEnvelope,
  formatVerifyPrunedStdoutSnippet,
  combineSafetyVerdictsMonotonic,
  classifyRouteDeterministic,
  triageRoundRouteEffect,
  rankEvidenceCandidatesBatchEffect,
  pruneLogChunkDeterministic,
  pruneLogChunkEffect,
  auditDiffSecurityDeterministic,
  auditDiffSecurityEffect,
  verifyTurnCompletionEffect,
  isWorkspaceMutationGoal,
  scrubEscalationBriefingEffect,
  isVerificationShellCommand,
  type ZeratulRouteDecision,
  type CandidateFileInput,
  type ZeratulVerifyVerdict
} from "./systemOneClient.ts"

export {
  MAX_RLM_CHUNK_CHARS,
  MAX_RLM_CHUNK_LINES,
  MAX_RLM_CHUNKS_PER_SWEEP,
  RLM_PRUNE_THRESHOLD_CHARS,
  chunkLinesForZealot,
  isNoisyBuildOrErrorLogCommand,
  pruneToolOutputWithRlmEffect,
  discoverWorkspaceCandidateSkeletons,
  rankWorkspaceFilesWithRlmEffect,
  type RlmTextChunk,
  type PrunedToolOutputResult
} from "./rlmRuntime.ts"

export {
  DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS,
  HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
  ON_DEMAND_PLUGIN_TOOL_NAME,
  ZERATUL_BARE_PLUGIN_DISCOVERY_DIRECTIVE,
  ZERATUL_BARE_SYSTEM_DIRECTIVE,
  ZERATUL_COMPACT_SYSTEM_DIRECTIVE,
  ZERATUL_LOCAL_SYSTEM_DIRECTIVE,
  isAuditOrDocumentationGoal,
  isZeratulContainerOrTBenchContext,
  estimateTextTokensFast,
  compactZeratulToolDescription,
  compactWireToolForZeratul,
  selectToolsForZeratulPhase,
  compileZeratulRoundContext,
  type CompileZeratulRoundContextInput,
  type CompiledZeratulRoundContext
} from "./contextCompiler.ts"

export {
  ZEALOT_ACTION_CARTRIDGE_ID,
  ZEALOT_ACTION_ANSWER_SLOT,
  ZEALOT_ACTION_ANSWER_DESCRIPTION,
  ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS,
  extractActionThresholdsFromArtifact,
  loadZealotActionThresholds,
  DEFAULT_ACTION_GATE_TAU_HIGH,
  DEFAULT_ACTION_GATE_MARGIN_DELTA,
  DEFAULT_ACTION_GATE_ZONE3_MIN_TOOLS,
  DEFAULT_ACTION_GATE_ZONE3_MAX_TOOLS,
  DEFAULT_PATH_ENUM_MAX_CANDIDATES,
  MAX_ACTION_GATE_STATE_QUERY_CHARS,
  MAX_ACTION_GATE_CANDIDATES,
  ZeratulActionZoneSchema,
  clearActionGateCartridgeCacheForTests,
  formatActionGateCandidates,
  formatActionGateStateQuery,
  collectVerifiedWorkspacePathsFromMemory,
  groundToolSchemaWithVerifiedPaths,
  evaluateConformalActionGate,
  scoreActionsWithZealotCartridgeEffect,
  runConformalActionGateForRoundEffect,
  type ZeratulActionZone,
  type ZeratulActionCandidateScore,
  type ConformalActionGateThresholds,
  type ConformalActionGateDecision,
  type EvaluateConformalActionGateInput
} from "./actionGate.ts"

export {
  DEFAULT_DRAGOON_BASE_URL,
  DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS,
  DEFAULT_DRAGOON_APPLY_TIMEOUT_MS,
  DEFAULT_DRAGOON_EVAL_TIMEOUT_MS,
  DEFAULT_DRAGOON_UI_CMD_TIMEOUT_MS,
  DEFAULT_DRAGOON_HEALTH_TIMEOUT_MS,
  DRAGOON_SPILL_MIN_BYTES,
  DRAGOON_SPILL_MIN_LINES,
  resetDragoonTelemetry,
  resetDragoonHealthCache,
  getDragoonTelemetrySnapshot,
  resolveDragoonConfig,
  resolveDragoonEvalBaseUrl,
  probeDragoonHealth,
  extractCriticalTailErrors,
  verifyCompactedPreservesCriticalErrors,
  compactToolOutputWithDragoon,
  checkBalancedDelimiters,
  validateMergedCodeSyntax,
  buildUnifiedSketchFromReplacement,
  applyEditSketchWithDragoon,
  planUiCommandWithDragoon,
  synthesizeEvalTestWithDragoon,
  type DragoonConfig,
  type DragoonHealthStatus,
  type DragoonTelemetrySnapshot,
  type CompactVerificationResult,
  type DragoonCompactResult,
  type DragoonApplyResult,
  type DragoonUiCmdResult,
  type DragoonEvalCallResult
} from "./dragoonClient.ts"

export {
  DRAGOON_EVAL_RECEIPT_SCHEMA,
  DEFAULT_DRAGOON_EVAL_MAX_QUEUE,
  DEFAULT_DRAGOON_EVAL_MAX_RECEIPTS,
  DEFAULT_DRAGOON_EVAL_VITEST_TIMEOUT_MS,
  scrubDragoonEvalSecrets,
  containsCh247BlindReference,
  isSafeWorkspaceRelativePath,
  isSafeTestFilePath,
  extractModifiedSourceFilesFromDiff,
  persistedToolDiffToUnifiedDiff,
  inferTargetTestFile,
  gateAtifBugFixCandidate,
  applySynthesizedTestPatch,
  verifySynthesizedTestInSandbox,
  extractBugFixCandidatesFromAtifJsonl,
  createDragoonEvalBackgroundWorker,
  type DragoonEvalReceiptStatus,
  type DragoonEvalTrajectoryInput,
  type DragoonEvalSynthesisReceipt,
  type DragoonEvalEnqueueResult,
  type DragoonEvalVerificationRunResult,
  type DragoonEvalVitestRunner,
  type DragoonEvalWorkerOptions,
  type DragoonEvalBackgroundWorker,
  type GatedDragoonEvalCandidate
} from "./dragoonEvalWorker.ts"

export {
  ZERATUL_TRACE_SCHEMA_ID,
  ZeratulLatencyBreakdown,
  ZeratulTelemetryOutcome,
  ZeratulTelemetryFrame,
  buildScrubbedZeratulTelemetryFrame,
  formatCompactTokenCount,
  formatZeratulStatusSummary
} from "./telemetry.ts"

export {
  PromptInterfaceKind,
  PromptCheckStatus,
  PromptRemoteInterface,
  PromptPortRequirement,
  PromptPathRequirement,
  PromptFileTokenRequirement,
  PromptAcceptanceContract,
  isContainerOrLocalServiceHost,
  extractPromptAcceptanceContract,
  isStrictlyReadOnlyForPromptGate,
  extractInlineTempScripts,
  classifyBashMutationForPromptGate,
  ZeratulPromptGate,
  type PromptGateViolation,
  type PromptGateCheckState,
  type PromptGateStopEvaluation,
  type PromptGateMutationClass
} from "./promptGate.ts"

export {
  ZERATUL_CANONICAL_MODEL_ID,
  ZERATUL_MODEL_ALIASES,
  isZeratulModelIdentifier,
  getOrCreateSessionZeratulMemory,
  clearSessionZeratulMemory,
  recordSessionZeratulTelemetry,
  getLatestSessionZeratulTelemetry,
  recordSessionZeratulStatusSummary,
  getLatestSessionZeratulStatusSummary,
  ZeratulTurnController,
  classifyDayToDayEscalationTarget,
  type DayToDayEscalationClass,
  type Q4c1DroppedRouteMassObservation,
  type Q4c1RoundRoutingObservation,
  type ZeratulProactiveEscalationDecision,
  type ZeratulRoundPreparation,
  type ZeratulControllerInit
} from "./controller.ts"

export {
  NO_TOOL_INTENT_MAX_NUDGES_PER_TURN,
  NO_TOOL_INTENT_NUDGE_DIRECTIVE,
  detectIncompleteActionAnnouncement,
  detectStreamDecodeRepetitionLoop,
  hasRawXmlToolCallSpill,
  stripRawXmlToolCallSpills,
  recoverRawXmlToolCallSpill,
  canonicalizeZeratulProbeSignature,
  extractNormalizedInlineScriptProbe,
  computeTokenJaccardSimilarity,
  formatDuplicateProbeBlockedMessage,
  isPostEditTestOrTypecheckCommand,
  formatVerifiedGreenBanner,
  type CanonicalZeratulProbe,
  type NormalizedInlineScriptProbe,
  type RawXmlToolCallRecoveryResult
} from "./controllerGates.ts"

export {
  createZeratulTurnHooks,
  type ZeratulTurnHooksInit,
  type ZeratulPreparedEngineRound,
  type ZeratulTurnHooks
} from "./turnLoopHooks.ts"
