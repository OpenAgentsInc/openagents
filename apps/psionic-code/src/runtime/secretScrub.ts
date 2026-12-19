/**
 * Layer 2 — Subprocess environment & streaming secret scrubbing + RAM-only session-nonce
 * secret vault facade for Psionic Code (#14906).
 *
 * Re-exports the canonical `@openagentsinc/agent/sandbox/secretScrub.ts` and
 * `@openagentsinc/agent/sandbox/secretScrubber.ts` primitives so `bashTool`, `ChatSession`,
 * `McpManager`, and tool-argument rehydration share identical credential scrubbing and
 * single-pass RAM vault boundaries.
 */
export {
  DEFAULT_SENSITIVE_ENV_NAMES,
  DEFAULT_SENSITIVE_ENV_PATTERNS,
  SAFE_RUNTIME_ENV_NAMES,
  isSensitiveEnvKey,
  scrubSubprocessEnv,
  scrubSubprocessEnvWithReport,
  type ScrubSubprocessEnvOptions,
  type ScrubSubprocessEnvReport
} from "@openagentsinc/agent/sandbox/secretScrub.ts"

export {
  _mask_occurrences,
  createStreamingSecretMask,
  isCodeExpressionLikeSecret,
  maskSecretOccurrences,
  mergeSecretIntervals,
  restoreSecretsSinglePass,
  scrubSecretsWithIntervals,
  scrubSplitEgressText,
  scrubSplitMessages,
  SecretVault,
  SecretVaultBoundaryError,
  SessionNonceSecretVault,
  StreamingSecretScrubber,
  type RegisteredSecretsInput,
  type ScrubResult,
  type ScrubTextOptions,
  type SecretBoundaryContext,
  type SecretInterval,
  type SecretPlaceholderStyle,
  type SecretRegistrationPolicy,
  type SecretVaultOptions,
  type StreamingSecretMask,
  type StreamingSecretScrubberOptions
} from "@openagentsinc/agent/sandbox/secretScrubber.ts"
