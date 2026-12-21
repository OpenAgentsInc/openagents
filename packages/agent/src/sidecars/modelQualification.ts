// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
/**
 * Post-load `P1–P6` inference capability qualification runner and content-addressed
 * `~/.openagents/models/profiles.json` receipt store (`#14360`).
 */
export {
  ModelProfileStore,
  SYNTHETIC_64X64_RED_PNG_BASE64,
  SYNTHETIC_64X64_RED_PNG_DATA_URL,
  buildModelProfileKey,
  buildSyntheticRedSquarePngBytes,
  formatQualificationBadgeSummary,
  redactQualificationExcerpt,
  type ModelProfileKeyParts,
  type ModelProfileStoreOptions,
  type ModelProfilesFileSchema,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus,
} from "./modelProfileStore.ts";

export {
  ALWAYS_THINKING_P1_MIN_TOKENS,
  MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS,
  MAX_QUALIFICATION_BUDGET_MS,
  ModelQualificationError,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE,
  buildLongContextNeedlePrompt,
  evaluateLongContextNeedleResponse,
  generateQualificationNeedles,
  hasLeakedToolMarkup,
  inspectThinkTagHygiene,
  parseQwen4XmlToolCalls,
  type LongContextNeedlePromptSpec,
  type LongContextNeedleVerdict,
  type QualifyModelOptions,
} from "./qualification/hygieneAndNeedles.ts";

export { parseSidecarQualifyReceiptJson } from "./qualification/receiptParser.ts";

export {
  ModelQualificationService,
  qualifyLocalModel,
  qualifyLocalModelEffect,
  type ModelQualificationServiceShape,
} from "./qualification/runner.ts";
