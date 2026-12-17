/**
 * Root barrel export for browser-safe `@openagentsinc/shared` E2EE & offline sync primitives.
 * Individual subpaths (`@openagentsinc/shared/e2ee-v3.ts`, `@openagentsinc/shared/mode.ts`, etc.)
 * remain directly importable.
 */

export * from "./att-verifier.ts"
export * from "./behavioral-surgery.ts"
export * from "./behavioral-surgery-viz.ts"
export * from "./colleague-communication.ts"
export * from "./company-alignment.ts"
export * from "./decision-calibration.ts"
export * from "./decision-settings.ts"
export * from "./e2ee-key-hierarchy.ts"
export * from "./e2ee-v3-browser.ts"
export * from "./offline-outbox-core.ts"
export * from "./operator-identity-policy.ts"
export * from "./operator-roles.ts"
export * from "./operator-triage-policy.ts"
export * from "./reanchor.ts"
export * from "./router-calibration.ts"
export * from "./sarah-ep289.ts"
export {
  AT_LEVELS,
  AT_LEVEL_SPECS,
  AtLevelSchema,
  EARN_ROGUE_SCOPE_KIND,
  EARN_XP_RULES,
  EarnClassSummarySchema,
  EarnXpRuleSchema,
  ROGUE_SCOPE_SCHEMA_ID,
  RogueScopeManifestSchema,
  XP_CLASSES,
  XpClassSchema,
  applyTierXpMultiplier,
  buildMultiClassAwardEvent,
  buildRogueScopeManifestEvent,
  compareAtLevels,
  deriveAttRebuildUniquenessKey,
  deriveEarnUniquenessKey,
  deriveEarnXpLedger,
  deriveEarnXpLedgerFromEvents,
  derivePylonCheckUniquenessKey,
  derivePylonServeUniquenessKey,
  derivePylonSplitStageUniquenessKey,
  deriveRogueAuditUniquenessKey,
  deriveSurgeryForgeUniquenessKey,
  getAtLevelMultiplier,
  getAtLevelMultiplierBps,
  getAtLevelTierNumber,
  isAtLevel,
  isEarnXpRule,
  isXpClass,
  meetsMinAtLevel,
  ruleToXpClass,
  validateRogueScopeManifest,
  type AtLevel,
  type AtLevelSpec,
  type DerivedEarnXpLedger,
  type EarnClassSummarySnapshot,
  type EarnClassXpSummary,
  type EarnPubkeyXpSummary,
  type EarnUniquenessKeyInput,
  type EarnXpAwardRecord,
  type EarnXpRule,
  type MultiClassAwardEventBody,
  type RogueScopeManifest,
  type RogueScopeValidationResult,
  type XpClass
} from "./earn-xp.ts"
export {
  OA3E_AEAD_TAG_BYTES,
  OA3E_COMMIT_TAG_BYTES,
  OA3E_DEFAULT_CHUNK_SIZE,
  OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_PQ_SENDER_SIG,
  OA3E_HEADER_BYTES,
  OA3E_KID_BYTES,
  OA3E_MAGIC,
  OA3E_MAX_CHUNK_SIZE,
  OA3E_MAX_RECIPIENTS,
  OA3E_MIN_CHUNK_SIZE,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_AES256GCM,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_SUITES,
  OA3E_VERSION,
  OA3E_WRAPPED_DEK_BYTES,
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  buildOa3eChunkAad,
  bytesToBase64,
  chacha20Poly1305Open,
  chacha20Poly1305Seal,
  combineHybridKemSecrets,
  computeOa3eCommitTag,
  computeOa3eHeaderHash,
  computeOa3eKeyId,
  constantTimeEqual,
  deriveEpochObjectDek,
  deriveOa3eChunkKey,
  deriveStreamDek,
  encodeOa3eHeader,
  getDefaultOa3eCryptoProvider,
  getOa3eSuiteSpec,
  hChaCha20,
  hkdfSha256,
  hmacSha256,
  inspectOa3eHeader,
  openOa3e,
  openOa3eBase64,
  openOa3eChunk,
  randomBytes,
  sealOa3e,
  sealOa3eBase64,
  sealOa3eChunk,
  setDefaultOa3eCryptoProvider,
  sha3_256,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes,
  type HybridKemEncapResult,
  type HybridKemKeyPair,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eAeadAlgorithm,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type Oa3eParsedHeader,
  type Oa3eRecipientWrap,
  type Oa3eSigAlgorithm,
  type Oa3eSuiteId,
  type Oa3eSuiteSpec,
  type OpenOa3eOptions,
  type OpenOa3eResult,
  type SealOa3eOptions
} from "./e2ee-v3.ts"
export * from "./openagents-mode.ts"
export * from "./verifier-cascade.ts"
export * from "./tb-sprt-calibration.ts"
export * from "./step-algebra.ts"
export * from "./test-time-capabilities.ts"
export * from "./openagents-handoff.ts"
export {
  PQ_MLS_ALLOW,
  PQ_MLS_DENY_BANNED_FAMILY,
  PQ_MLS_DENY_CIPHERSUITE,
  PQ_MLS_DENY_EPOCH_NON_MONOTONIC,
  PQ_MLS_DENY_INVALID_LEAF,
  PQ_MLS_DENY_MISSING_HASH_ROOT,
  PQ_MLS_DENY_MISSING_HYBRID_SIG,
  PQ_MLS_DENY_MISSING_PQ_PATH,
  PQ_MLS_DENY_PSK_MISMATCH,
  PQ_MLS_DENY_SENDER_REMOVED,
  PQ_MLS_HASH_ROOT_SHRINCS,
  PQ_MLS_HASH_ROOT_SLH_DSA,
  PQ_MLS_SUITE_HYBRID_1024,
  PQ_MLS_SUITE_HYBRID_768,
  PQ_MLS_SUITE_ORTHOGONAL_V3,
  admitPqMlsCommitV3,
  deriveOobPsk,
  deriveOobPskSasDigest,
  derivePqMlsEpochSecretsCoax,
  deriveRoomId,
  mixOobPsk,
  type PqMlsHashRootAlg
} from "./pq-mls-team.ts"
export * from "./pq-zk-membership.ts"
export * from "./mesh.ts"
export {
  EffectFlock,
  LayerNode,
  Teardown,
  appTags,
  makeGlobalNode,
  makeLocationNode,
  withoutParentSpan,
  type GlobalGraph,
  type GlobalTag,
  type LocationGraph,
  type LocationTag
} from "./effect/index.ts"
