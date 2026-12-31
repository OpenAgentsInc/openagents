export {
  deriveNip06AgentIdentity,
  deriveNip06KeypairFromMnemonic,
  entropyToMnemonic,
  entropyToMnemonic12,
  generateBip39Mnemonic12,
  generateBip39Mnemonic24,
  mnemonicToEntropy,
  mnemonicToSeedBytes,
  normalizeMnemonicPhrase,
  scrubBip39MnemonicsInText,
  validateBip39Mnemonic,
  type Nip06AgentIdentity
} from "./bip39Nip06.ts"

export { BIP39_ENGLISH_WORDS, BIP39_WORD_TO_INDEX } from "./bip39Words.ts"

export {
  buildSecurityAddGenericPasswordStdin,
  deleteMacKeychainSecret,
  DPAPI_SEED_ENVELOPE_VERSION,
  ENCRYPTED_SEED_ENVELOPE_VERSION,
  hasInitializedWalletSeedSync,
  importWalletSeed,
  loadOrCreateWalletSeed,
  openMnemonicDpapiEnvelope,
  openMnemonicEnvelope,
  readExistingWalletSeed,
  readExistingWalletSeedSync,
  readMacKeychainSecret,
  resolveWalletNetwork,
  resolveWalletPaths,
  sealMnemonicDpapiEnvelope,
  sealMnemonicEnvelope,
  SPARK_KEYCHAIN_ACCOUNT,
  SPARK_KEYCHAIN_SERVICE,
  WALLET_KEYCHAIN_ACCOUNT,
  WALLET_KEYCHAIN_SERVICE,
  writeMacKeychainSecret,
  type DpapiSeedEnvelopeV1,
  type EncryptedSeedEnvelopeV1,
  type WalletCustodyOptions,
  type WalletPaths,
  type WalletSeedMaterial,
  type WindowsDpapiProvider
} from "./custody.ts"

export {
  BetterSqlite3OnBunSqlite,
  getActiveBreezSqliteBackend,
  installBreezSqliteStorageAdapter,
  isBunRuntime,
  openBreezSqliteStores,
  type ActiveSqliteBackend,
  type BunSqliteDatabaseConstructor,
  type BunSqliteDatabaseLike,
  type BunSqliteStatementLike,
  type BunSqliteStorageOptions
} from "./bunSqliteStorage.ts"

export {
  assertBitcoinOnlyDestinationInput,
  buildBolt11InvoiceDescription,
  checkLightningAddressAvailableWithSdk,
  claimHtlcPaymentWithSdk,
  classifySparkNetworkError,
  createLnurlOwnershipProofWithSdk,
  fetchHtlcPaymentsWithSdk,
  FORBIDDEN_NON_BITCOIN_CONFIG_KEYS,
  SparkNetworkError,
  verifyLnurlOwnershipProofWithSdk,
  type BreezSdk032Extensions,
  type LnurlOwnershipProof,
  type SparkNetworkErrorSubkind,
  type WalletHtlcPaymentItem
} from "./sparkWalletV032.ts"

export {
  WalletCustodyError,
  WalletOutcomeUnknownError,
  WalletPolicyError,
  WalletSdkError,
  WalletValidationError,
  type WalletError
} from "./errors.ts"

export {
  BITCOIN_SYMBOL,
  classifyWalletDestination,
  formatDestinationKindLabel,
  formatRelativeTimestamp,
  formatSatsAsBtc,
  formatSatsNumber,
  formatWalletRailBadge,
  SATS_SYMBOL,
  truncateMiddle,
  type WalletDestinationKind
} from "./format.ts"

export {
  BetterSqlite3OnNodeSqlite,
  installBetterSqliteNodeCompat,
  installBreezWasmTimerHygiene,
  registerBreezSdkConnection,
  unregisterBreezSdkConnection,
  type NodeSqliteCompatOptions
} from "./nodeSqliteCompat.ts"

export {
  computeSpentLast24hSats,
  DEFAULT_WALLET_SPEND_POLICY,
  evaluateSpendPolicy,
  formatExplorerDisclosureDisplay,
  formatExplorerDisclosureShort,
  isValidExplorerDisclosureLevel,
  normalizeWalletSpendPolicy,
  parseExplorerDisclosureInput,
  readCachedWalletStateSync,
  readWalletPolicyFileSync,
  recordWalletSpendSync,
  saveWalletSpendPolicySync,
  writeCachedWalletStateSync,
  type ExplorerDisclosureLevel,
  type ExplorerPrivacyShortName,
  type SpendPolicyEvaluation,
  type WalletCachedState,
  type WalletPolicyFile,
  type WalletSpendPolicy,
  type WalletSpendRecord,
  type WalletSpendRecordStatus
} from "./policy.ts"

export {
  buildBitcoinOnlySparkConfig,
  createSparkWalletClient,
  DEFAULT_BREEZ_SPARK_API_KEY,
  extractSdkErrorKind,
  isRetryableSdkError,
  loadBreezSparkSdkModule,
  makeSparkWalletLive,
  normalizeErrorMessage,
  registerWalletPeerSparkAddress,
  resolveWalletPeerDestinationSync,
  SparkWallet,
  type BreezSdkInstance,
  type BreezSdkModule,
  type OnchainConfirmationSpeed,
  type SparkConfigOptions,
  type SparkWalletApi,
  type SparkWalletRuntimeOptions,
  type WalletActionSource,
  type WalletClaimDepositResult,
  type WalletConfig,
  type WalletOnchainFeeQuote,
  type WalletPaymentItem,
  type WalletReceiveMethod,
  type WalletReceiveRequest,
  type WalletReceiveResult,
  type WalletSendPrepareRequest,
  type WalletSendQuote,
  type WalletSendRequest,
  type WalletSendResult,
  type WalletStatus,
  type WalletUnclaimedDeposit
} from "./sparkWallet.ts"

export * from "./amountInput.ts"
export * from "./moneyFormat.ts"
export * from "./scannerParse.ts"
export * from "./sparkSendKey.ts"
