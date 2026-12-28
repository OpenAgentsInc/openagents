/**
 * Shared Effect v4 wire contracts, service ports, and injected adapter interfaces
 * for `/api/setup/*` and `/api/auth/*` (`#15120`, Epic `#15128`).
 *
 * Pure protocol seam — zero cloud hostnames, third-party provider URLs, or
 * static auth persistence imports so `--local` bundles stay 100% pure.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { LocalHardwareTier, type LocalHardwareTier as LocalHardwareTierType } from "./localModelsSchemas.ts"

export const SetupActiveMode = Schema.Literals([
  "cloud",
  "local",
  "hybrid",
  "byok",
  "none"
])
export type SetupActiveMode = typeof SetupActiveMode.Type

export interface SetupUpdatedEventData {
  readonly configured: boolean
  readonly activeMode: SetupActiveMode
  readonly pinnedProvider: string | null
  readonly pinnedModel: string | null
  readonly firstRunSkipped: boolean
}

export const SetupUpdatedEventData = Schema.Struct({
  configured: Schema.Boolean,
  activeMode: SetupActiveMode,
  pinnedProvider: Schema.NullOr(Schema.String),
  pinnedModel: Schema.NullOr(Schema.String),
  firstRunSkipped: Schema.Boolean
}) satisfies Schema.Schema<SetupUpdatedEventData>

export interface SetupCloudStatus {
  readonly signedIn: boolean
  readonly email: string | null
  readonly balanceUsdMicros: number | null
  readonly starterCreditEligible: boolean
  readonly grantExpiresAtMs: number | null
  readonly grantExpiringSoon: boolean
}

export const SetupCloudStatus = Schema.Struct({
  signedIn: Schema.Boolean,
  email: Schema.NullOr(Schema.String),
  balanceUsdMicros: Schema.NullOr(Schema.Number),
  starterCreditEligible: Schema.Boolean,
  grantExpiresAtMs: Schema.NullOr(Schema.Number),
  grantExpiringSoon: Schema.Boolean
}) satisfies Schema.Schema<SetupCloudStatus>

export interface SetupZeratulStackSummary {
  readonly s1ZealotReady: boolean
  readonly s15DragoonReady: boolean
  readonly s2Loaded: boolean
  readonly s2Contested: boolean
  readonly holderPid: number | null
  readonly holderCmd: string | null
}

export const SetupZeratulStackSummary = Schema.Struct({
  s1ZealotReady: Schema.Boolean,
  s15DragoonReady: Schema.Boolean,
  s2Loaded: Schema.Boolean,
  s2Contested: Schema.Boolean,
  holderPid: Schema.NullOr(Schema.Number),
  holderCmd: Schema.NullOr(Schema.String)
}) satisfies Schema.Schema<SetupZeratulStackSummary>

export interface SetupLocalStatus {
  readonly hardwareTier: LocalHardwareTierType
  readonly deviceSummary: string
  readonly recommendedPackId: string | null
  readonly recommendedPackName: string | null
  readonly recommendedDownloadBytes: number
  readonly reusableBlobSavedBytes: number
  readonly installedPackIds: ReadonlyArray<string>
  readonly zeratulStack: SetupZeratulStackSummary
}

export const SetupLocalStatus = Schema.Struct({
  hardwareTier: LocalHardwareTier,
  deviceSummary: Schema.String,
  recommendedPackId: Schema.NullOr(Schema.String),
  recommendedPackName: Schema.NullOr(Schema.String),
  recommendedDownloadBytes: Schema.Number,
  reusableBlobSavedBytes: Schema.Number,
  installedPackIds: Schema.Array(Schema.String),
  zeratulStack: SetupZeratulStackSummary
}) satisfies Schema.Schema<SetupLocalStatus>

export interface SetupDetectedHarnessSummary {
  readonly harness: string
  readonly sessionCount: number
}

export const SetupDetectedHarnessSummary = Schema.Struct({
  harness: Schema.String,
  sessionCount: Schema.Number
}) satisfies Schema.Schema<SetupDetectedHarnessSummary>

export interface SetupStatusResponse {
  readonly configured: boolean
  readonly firstRunSkipped: boolean
  readonly activeMode: SetupActiveMode
  readonly pinnedProvider: string | null
  readonly pinnedModel: string | null
  readonly cloud: SetupCloudStatus
  readonly local: SetupLocalStatus
  readonly byokProviders: ReadonlyArray<string>
  readonly externalHarnessesDetected: ReadonlyArray<SetupDetectedHarnessSummary>
}

export const SetupStatusResponse = Schema.Struct({
  configured: Schema.Boolean,
  firstRunSkipped: Schema.Boolean,
  activeMode: SetupActiveMode,
  pinnedProvider: Schema.NullOr(Schema.String),
  pinnedModel: Schema.NullOr(Schema.String),
  cloud: SetupCloudStatus,
  local: SetupLocalStatus,
  byokProviders: Schema.Array(Schema.String),
  externalHarnessesDetected: Schema.Array(SetupDetectedHarnessSummary)
}) satisfies Schema.Schema<SetupStatusResponse>

export interface SetupRuntimeCheckRequest {
  readonly provider?: string | undefined
  readonly model?: string | undefined
}

export const SetupRuntimeCheckRequest = Schema.Struct({
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String)
}) satisfies Schema.Schema<SetupRuntimeCheckRequest>

export const SetupRuntimeCheckSource = Schema.Literals([
  "cloud",
  "local",
  "byok",
  "custom",
  "none"
])
export type SetupRuntimeCheckSource = typeof SetupRuntimeCheckSource.Type

export const SetupRuntimeCheckCode = Schema.Literals([
  "ok",
  "not_configured",
  "cloud_token_expired",
  "cloud_refresh_failed",
  "cloud_credits_exhausted",
  "local_binary_missing",
  "local_model_missing",
  "local_gpu_contested",
  "local_server_unreachable",
  "byok_key_invalid",
  "custom_endpoint_unreachable"
])
export type SetupRuntimeCheckCode = typeof SetupRuntimeCheckCode.Type

export const SetupSuggestedAction = Schema.Literals([
  "reauth_cloud",
  "switch_local",
  "use_api_key",
  "pick_provider",
  "evict_gpu_holder",
  "quickstart_local"
])
export type SetupSuggestedAction = typeof SetupSuggestedAction.Type

export interface SetupRuntimeCheckResponse {
  readonly ok: boolean
  readonly provider: string | null
  readonly model: string | null
  readonly source: SetupRuntimeCheckSource
  readonly code: SetupRuntimeCheckCode
  readonly message: string
  readonly detail: string | null
  readonly suggestedActions: ReadonlyArray<SetupSuggestedAction>
}

export const SetupRuntimeCheckResponse = Schema.Struct({
  ok: Schema.Boolean,
  provider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  source: SetupRuntimeCheckSource,
  code: SetupRuntimeCheckCode,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  suggestedActions: Schema.Array(SetupSuggestedAction)
}) satisfies Schema.Schema<SetupRuntimeCheckResponse>

export interface SetupSkipRequest {
  readonly skipped?: boolean | undefined
}

export const SetupSkipRequest = Schema.Struct({
  skipped: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<SetupSkipRequest>

export interface SetupImportSessionEntry {
  readonly harness: string
  readonly sessionCount: number
  readonly latestTitle: string | null
}

export const SetupImportSessionEntry = Schema.Struct({
  harness: Schema.String,
  sessionCount: Schema.Number,
  latestTitle: Schema.NullOr(Schema.String)
}) satisfies Schema.Schema<SetupImportSessionEntry>

export interface SetupReusableBlobEntry {
  readonly packId: string
  readonly savedBytes: number
  readonly sourceKind: string
}

export const SetupReusableBlobEntry = Schema.Struct({
  packId: Schema.String,
  savedBytes: Schema.Number,
  sourceKind: Schema.String
}) satisfies Schema.Schema<SetupReusableBlobEntry>

export interface SetupImportPreviewResponse {
  readonly sessions: ReadonlyArray<SetupImportSessionEntry>
  readonly reusableBlobs: ReadonlyArray<SetupReusableBlobEntry>
  readonly totalReusableBytes: number
}

export const SetupImportPreviewResponse = Schema.Struct({
  sessions: Schema.Array(SetupImportSessionEntry),
  reusableBlobs: Schema.Array(SetupReusableBlobEntry),
  totalReusableBytes: Schema.Number
}) satisfies Schema.Schema<SetupImportPreviewResponse>

export const AuthProviderKind = Schema.Literals([
  "cloud",
  "local",
  "byok",
  "custom",
  "acp"
])
export type AuthProviderKind = typeof AuthProviderKind.Type

export const AuthProviderMethod = Schema.Literals([
  "browser_pkce",
  "google",
  "apple",
  "device_code",
  "magic_code",
  "api_key",
  "local_quickstart",
  "custom_endpoint",
  "acp_delegate"
])
export type AuthProviderMethod = typeof AuthProviderMethod.Type

export interface AuthProviderDescriptor {
  readonly id: string
  readonly label: string
  readonly kind: AuthProviderKind
  readonly recommended: boolean
  readonly configured: boolean
  readonly authMethods: ReadonlyArray<AuthProviderMethod>
  readonly defaultModel?: string | null | undefined
  readonly models?: ReadonlyArray<string> | undefined
  readonly envVarName?: string | null | undefined
  readonly baseUrlConfigurable?: boolean | undefined
}

export const AuthProviderDescriptor = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: AuthProviderKind,
  recommended: Schema.Boolean,
  configured: Schema.Boolean,
  authMethods: Schema.Array(AuthProviderMethod),
  defaultModel: Schema.optional(Schema.NullOr(Schema.String)),
  models: Schema.optional(Schema.Array(Schema.String)),
  envVarName: Schema.optional(Schema.NullOr(Schema.String)),
  baseUrlConfigurable: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthProviderDescriptor>

export interface AuthProvidersResponse {
  readonly providers: ReadonlyArray<AuthProviderDescriptor>
}

export const AuthProvidersResponse = Schema.Struct({
  providers: Schema.Array(AuthProviderDescriptor)
}) satisfies Schema.Schema<AuthProvidersResponse>

export const AuthCloudStartMethod = Schema.Literals([
  "browser_pkce",
  "google",
  "apple",
  "device_code"
])
export type AuthCloudStartMethod = typeof AuthCloudStartMethod.Type

export const AuthFlowMethod = Schema.Literals([
  "browser_pkce",
  "google",
  "apple",
  "device_code",
  "magic_code",
  "api_key"
])
export type AuthFlowMethod = typeof AuthFlowMethod.Type

export const AuthAttemptStatus = Schema.Literals([
  "idle",
  "starting",
  "awaiting_browser",
  "polling_device",
  "awaiting_magic_code",
  "exchanging",
  "verifying",
  "confirming_model",
  "success",
  "error",
  "cancelled"
])
export type AuthAttemptStatus = typeof AuthAttemptStatus.Type

export interface AuthCloudStartRequest {
  readonly method: AuthCloudStartMethod
  readonly keepExistingDefault?: boolean | undefined
}

export const AuthCloudStartRequest = Schema.Struct({
  method: AuthCloudStartMethod,
  keepExistingDefault: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthCloudStartRequest>

export interface AuthCloudStartResponse {
  readonly attemptId: string
  readonly status: AuthAttemptStatus
  readonly authUrl: string | null
  readonly userCode?: string | undefined
  readonly verificationUri?: string | undefined
  readonly verificationUriComplete?: string | undefined
  readonly expiresAtMs: number
}

export const AuthCloudStartResponse = Schema.Struct({
  attemptId: Schema.String,
  status: AuthAttemptStatus,
  authUrl: Schema.NullOr(Schema.String),
  userCode: Schema.optional(Schema.String),
  verificationUri: Schema.optional(Schema.String),
  verificationUriComplete: Schema.optional(Schema.String),
  expiresAtMs: Schema.Number
}) satisfies Schema.Schema<AuthCloudStartResponse>

export interface AuthAttemptSnapshot {
  readonly attemptId: string
  readonly method: AuthFlowMethod
  readonly status: AuthAttemptStatus
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly expiresAtMs: number
  readonly keepExistingDefault: boolean
  readonly authUrl?: string | null | undefined
  readonly userCode?: string | null | undefined
  readonly verificationUri?: string | null | undefined
  readonly email?: string | null | undefined
  readonly accountId?: string | null | undefined
  readonly balanceUsdMicros?: number | null | undefined
  readonly starterCreditEligible?: boolean | undefined
  readonly needsThirdPartyLink?: boolean | undefined
  readonly availableModels?: ReadonlyArray<string> | undefined
  readonly selectedModel?: string | null | undefined
  readonly errorCode?: string | null | undefined
  readonly errorMessage?: string | null | undefined
}

export const AuthAttemptSnapshot = Schema.Struct({
  attemptId: Schema.String,
  method: AuthFlowMethod,
  status: AuthAttemptStatus,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  keepExistingDefault: Schema.Boolean,
  authUrl: Schema.optional(Schema.NullOr(Schema.String)),
  userCode: Schema.optional(Schema.NullOr(Schema.String)),
  verificationUri: Schema.optional(Schema.NullOr(Schema.String)),
  email: Schema.optional(Schema.NullOr(Schema.String)),
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  balanceUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  starterCreditEligible: Schema.optional(Schema.Boolean),
  needsThirdPartyLink: Schema.optional(Schema.Boolean),
  availableModels: Schema.optional(Schema.Array(Schema.String)),
  selectedModel: Schema.optional(Schema.NullOr(Schema.String)),
  errorCode: Schema.optional(Schema.NullOr(Schema.String)),
  errorMessage: Schema.optional(Schema.NullOr(Schema.String))
}) satisfies Schema.Schema<AuthAttemptSnapshot>

export interface AuthMagicStartRequest {
  readonly email: string
  readonly keepExistingDefault?: boolean | undefined
}

export const AuthMagicStartRequest = Schema.Struct({
  email: Schema.String,
  keepExistingDefault: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthMagicStartRequest>

export interface AuthMagicStartResponse {
  readonly attemptId: string
  readonly status: "awaiting_magic_code"
  readonly expiresAtMs: number
}

export const AuthMagicStartResponse = Schema.Struct({
  attemptId: Schema.String,
  status: Schema.Literal("awaiting_magic_code"),
  expiresAtMs: Schema.Number
}) satisfies Schema.Schema<AuthMagicStartResponse>

export interface AuthMagicVerifyRequest {
  readonly attemptId: string
  readonly code: string
}

export const AuthMagicVerifyRequest = Schema.Struct({
  attemptId: Schema.String,
  code: Schema.String
}) satisfies Schema.Schema<AuthMagicVerifyRequest>

export interface AuthMagicVerifyResponse {
  readonly attempt: AuthAttemptSnapshot
  readonly starterCreditEligible: boolean
  readonly needsThirdPartyLink: boolean
}

export const AuthMagicVerifyResponse = Schema.Struct({
  attempt: AuthAttemptSnapshot,
  starterCreditEligible: Schema.Boolean,
  needsThirdPartyLink: Schema.Boolean
}) satisfies Schema.Schema<AuthMagicVerifyResponse>

export interface AuthCloudKeyRequest {
  readonly apiKey: string
  readonly keepExistingDefault?: boolean | undefined
}

export const AuthCloudKeyRequest = Schema.Struct({
  apiKey: Schema.String,
  keepExistingDefault: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthCloudKeyRequest>

export interface AuthCloudKeyResponse {
  readonly ok: boolean
  readonly runtimeCheck: SetupRuntimeCheckResponse
  readonly status: SetupStatusResponse
}

export const AuthCloudKeyResponse = Schema.Struct({
  ok: Schema.Boolean,
  runtimeCheck: SetupRuntimeCheckResponse,
  status: SetupStatusResponse
}) satisfies Schema.Schema<AuthCloudKeyResponse>

export interface AuthByokRequest {
  readonly provider: string
  readonly apiKey: string
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly keepExistingDefault?: boolean | undefined
}

export const AuthByokRequest = Schema.Struct({
  provider: Schema.String,
  apiKey: Schema.String,
  baseUrl: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  keepExistingDefault: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthByokRequest>

export interface AuthByokResponse {
  readonly ok: boolean
  readonly runtimeCheck: SetupRuntimeCheckResponse
  readonly status: SetupStatusResponse
}

export const AuthByokResponse = Schema.Struct({
  ok: Schema.Boolean,
  runtimeCheck: SetupRuntimeCheckResponse,
  status: SetupStatusResponse
}) satisfies Schema.Schema<AuthByokResponse>

export interface AuthCustomProbeRequest {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
}

export const AuthCustomProbeRequest = Schema.Struct({
  baseUrl: Schema.String,
  apiKey: Schema.optional(Schema.String)
}) satisfies Schema.Schema<AuthCustomProbeRequest>

export interface AuthCustomProbeResponse {
  readonly reachable: boolean
  readonly models: ReadonlyArray<string>
  readonly selectedModel: string | null
  readonly needsModelInput: boolean
  readonly error: string | null
}

export const AuthCustomProbeResponse = Schema.Struct({
  reachable: Schema.Boolean,
  models: Schema.Array(Schema.String),
  selectedModel: Schema.NullOr(Schema.String),
  needsModelInput: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
}) satisfies Schema.Schema<AuthCustomProbeResponse>

export const AuthConfirmModelMode = Schema.Literals([
  "cloud",
  "local",
  "hybrid",
  "byok"
])
export type AuthConfirmModelMode = typeof AuthConfirmModelMode.Type

export interface AuthConfirmModelRequest {
  readonly mode: AuthConfirmModelMode
  readonly provider: string
  readonly model: string
  readonly hybridOffload?: boolean | undefined
}

export const AuthConfirmModelRequest = Schema.Struct({
  mode: AuthConfirmModelMode,
  provider: Schema.String,
  model: Schema.String,
  hybridOffload: Schema.optional(Schema.Boolean)
}) satisfies Schema.Schema<AuthConfirmModelRequest>

export interface AuthConfirmModelResponse {
  readonly ok: boolean
  readonly status: SetupStatusResponse
}

export const AuthConfirmModelResponse = Schema.Struct({
  ok: Schema.Boolean,
  status: SetupStatusResponse
}) satisfies Schema.Schema<AuthConfirmModelResponse>

export interface AuthLogoutRequest {
  readonly provider?: string | undefined
}

export const AuthLogoutRequest = Schema.Struct({
  provider: Schema.optional(Schema.String)
}) satisfies Schema.Schema<AuthLogoutRequest>

export interface AuthLogoutResponse {
  readonly ok: boolean
  readonly status: SetupStatusResponse
}

export const AuthLogoutResponse = Schema.Struct({
  ok: Schema.Boolean,
  status: SetupStatusResponse
}) satisfies Schema.Schema<AuthLogoutResponse>

// ---------------------------------------------------------------------------
// Cross-Worker Seam 1: `SetupLocalModelsPort` (Worker 1 <-> Worker 2)
// ---------------------------------------------------------------------------

export const SetupLocalRuntimeFailureCode = Schema.Literals([
  "ok",
  "local_binary_missing",
  "local_model_missing",
  "local_gpu_contested",
  "local_server_unreachable"
])
export type SetupLocalRuntimeFailureCode = typeof SetupLocalRuntimeFailureCode.Type

export interface SetupLocalRuntimeProbeResult {
  readonly ok: boolean
  readonly code: SetupLocalRuntimeFailureCode
  readonly model: string | null
  readonly message: string
  readonly detail: string | null
  readonly binaryAvailable: boolean
  readonly modelInstalled: boolean
  readonly s1ZealotReady: boolean
  readonly s15DragoonReady: boolean
  readonly s2Loaded: boolean
  readonly s2Contested: boolean
  readonly holderPid: number | null
  readonly holderCmd: string | null
}

export interface SetupReusableBlobPreview {
  readonly reusableBlobs: ReadonlyArray<SetupReusableBlobEntry>
  readonly totalReusableBytes: number
}

export interface SetupLocalModelsPortService {
  readonly getSetupLocalSnapshot: (options?: {
    readonly forceRefresh?: boolean | undefined
  }) => Effect.Effect<SetupLocalStatus>
  readonly probeLocalRuntimeHealth: (options?: {
    readonly model?: string | undefined
  }) => Effect.Effect<SetupLocalRuntimeProbeResult>
  readonly getReusableBlobPreview: () => Effect.Effect<SetupReusableBlobPreview>
}

export class SetupLocalModelsPort extends Context.Service<
  SetupLocalModelsPort,
  SetupLocalModelsPortService
>()("@openagentsinc/agent/protocol/SetupLocalModelsPort") {}

export const EMPTY_SETUP_LOCAL_STATUS: SetupLocalStatus = {
  hardwareTier: "cloud-only",
  deviceSummary: "Local hardware probe not initialized",
  recommendedPackId: null,
  recommendedPackName: null,
  recommendedDownloadBytes: 0,
  reusableBlobSavedBytes: 0,
  installedPackIds: [],
  zeratulStack: {
    s1ZealotReady: false,
    s15DragoonReady: false,
    s2Loaded: false,
    s2Contested: false,
    holderPid: null,
    holderCmd: null
  }
}

export const makeNoopSetupLocalModelsPortLayer = (): Layer.Layer<SetupLocalModelsPort> =>
  Layer.succeed(
    SetupLocalModelsPort,
    SetupLocalModelsPort.of({
      getSetupLocalSnapshot: () => Effect.succeed(EMPTY_SETUP_LOCAL_STATUS),
      probeLocalRuntimeHealth: (options) =>
        Effect.succeed({
          ok: false,
          code: "local_binary_missing",
          model: options?.model ?? null,
          message: "Local runtime binary is not installed",
          detail: null,
          binaryAvailable: false,
          modelInstalled: false,
          s1ZealotReady: false,
          s15DragoonReady: false,
          s2Loaded: false,
          s2Contested: false,
          holderPid: null,
          holderCmd: null
        }),
      getReusableBlobPreview: () =>
        Effect.succeed({
          reusableBlobs: [],
          totalReusableBytes: 0
        })
    })
  )

// ---------------------------------------------------------------------------
// Cross-Worker Seam 2: `SetupAuthControlAdapter` (injected into `ServerFetch`)
// ---------------------------------------------------------------------------

export interface SetupPreferencesSnapshot {
  readonly mode?: SetupActiveMode | undefined
  readonly provider?: string | null | undefined
  readonly model?: string | null | undefined
  readonly onboardingCompleted?: boolean | undefined
  readonly firstRunSkipped?: boolean | undefined
  readonly hybridOffload?: boolean | undefined
  readonly permissionMode?: string | undefined
  readonly mtimeMs?: number | null | undefined
}

export interface SetupPreferencesPatch {
  readonly mode?: SetupActiveMode | undefined
  readonly provider?: string | null | undefined
  readonly model?: string | null | undefined
  readonly onboardingCompleted?: boolean | undefined
  readonly firstRunSkipped?: boolean | undefined
  readonly hybridOffload?: boolean | undefined
}

export class SetupAuthControlError extends Schema.TaggedError<SetupAuthControlError>()(
  "SetupAuthControlError",
  {
    code: Schema.String,
    message: Schema.String,
    status: Schema.optional(Schema.Number)
  }
) {}

/**
 * Plain adapter interface injected via `ServerFetchOptions` from capability
 * layers (`cloud.live.ts` / `cloud.disabled.ts`) so daemon HTTP routers never
 * statically import cloud auth, credential vault, or Keychain modules.
 */
export interface SetupAuthControlAdapter {
  readonly cloudEnabled: boolean
  readonly getStateFingerprint?: (() => Effect.Effect<string>) | undefined
  readonly readPreferences: () => Effect.Effect<
    SetupPreferencesSnapshot,
    SetupAuthControlError
  >
  readonly writePreferencesPatch: (
    patch: SetupPreferencesPatch
  ) => Effect.Effect<SetupPreferencesSnapshot, SetupAuthControlError>
  readonly getCloudStatus: () => Effect.Effect<SetupCloudStatus, SetupAuthControlError>
  readonly listProviders: () => Effect.Effect<
    ReadonlyArray<AuthProviderDescriptor>,
    SetupAuthControlError
  >
  readonly listConfiguredByokProviders: () => Effect.Effect<
    ReadonlyArray<string>,
    SetupAuthControlError
  >
  readonly checkCloudRuntime: (options?: {
    readonly model?: string | undefined
  }) => Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError>
  readonly checkProviderRuntime: (input: {
    readonly provider: string
    readonly model?: string | undefined
  }) => Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError>
  readonly startCloudAuth: (
    input: AuthCloudStartRequest
  ) => Effect.Effect<AuthCloudStartResponse, SetupAuthControlError>
  readonly getCloudAuthAttempt: (
    attemptId: string
  ) => Effect.Effect<AuthAttemptSnapshot | null, SetupAuthControlError>
  readonly startMagicEmailAuth: (
    input: AuthMagicStartRequest
  ) => Effect.Effect<AuthMagicStartResponse, SetupAuthControlError>
  readonly verifyMagicEmailAuth: (
    input: AuthMagicVerifyRequest
  ) => Effect.Effect<AuthMagicVerifyResponse, SetupAuthControlError>
  readonly saveCloudApiKey: (
    input: AuthCloudKeyRequest
  ) => Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError>
  readonly saveByokCredential: (
    input: AuthByokRequest
  ) => Effect.Effect<SetupRuntimeCheckResponse, SetupAuthControlError>
  readonly probeCustomEndpoint: (
    input: AuthCustomProbeRequest
  ) => Effect.Effect<AuthCustomProbeResponse, SetupAuthControlError>
  readonly logout: (
    input: AuthLogoutRequest
  ) => Effect.Effect<void, SetupAuthControlError>
}

export class SetupAuthControlPort extends Context.Service<
  SetupAuthControlPort,
  SetupAuthControlAdapter
>()("@openagentsinc/agent/protocol/SetupAuthControlPort") {}
