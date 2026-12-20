export {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  normalizeMnemonicPhrase,
  scrubBip39MnemonicsInText,
  validateBip39Mnemonic,
  type Nip06AgentIdentity
} from "./bip39Nip06.ts"

export {
  hasInitializedWalletSeedSync,
  importWalletSeed,
  loadOrCreateWalletSeed,
  readExistingWalletSeed,
  resolveWalletNetwork,
  resolveWalletPaths,
  WALLET_KEYCHAIN_ACCOUNT,
  WALLET_KEYCHAIN_SERVICE,
  type WalletCustodyOptions,
  type WalletPaths,
  type WalletSeedMaterial
} from "./custody.ts"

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

export { installBetterSqliteNodeCompat } from "./nodeSqliteCompat.ts"

export {
  computeSpentLast24hSats,
  DEFAULT_WALLET_SPEND_POLICY,
  evaluateSpendPolicy,
  normalizeWalletSpendPolicy,
  readCachedWalletStateSync,
  readWalletPolicyFileSync,
  recordWalletSpendSync,
  saveWalletSpendPolicySync,
  writeCachedWalletStateSync,
  type SpendPolicyEvaluation,
  type WalletCachedState,
  type WalletPolicyFile,
  type WalletSpendPolicy,
  type WalletSpendRecord
} from "./policy.ts"

export {
  createSparkWalletClient,
  makeSparkWalletLive,
  SparkWallet,
  type OnchainConfirmationSpeed,
  type SparkWalletApi,
  type SparkWalletRuntimeOptions,
  type WalletActionSource,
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
