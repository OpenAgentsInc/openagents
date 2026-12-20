/**
 * Streaming & interval secret masking barrel re-exporting from `./secretScrubber.ts`
 * and `./secretScrubberVariants.ts` (`#14270`, `#14929`).
 */
export {
  _mask_occurrences,
  createStreamingSecretMask,
  isCodeExpressionLikeSecret,
  maskSecretOccurrences,
  mergeSecretIntervals,
  scrubSecretsWithIntervals,
  scrubSplitEgressText,
  scrubSplitMessages,
  StreamingSecretScrubber,
  type RegisteredSecretsInput,
  type ScrubResult,
  type ScrubTextOptions,
  type SecretInterval,
  type SecretScrubVaultSource,
  type StreamingSecretMask,
  type StreamingSecretScrubberOptions
} from "./secretScrubber.ts"
