import { Config, ConfigProvider, Context, Effect, Layer, Option, Redacted } from "effect"
import { isProductionEnvironment } from "../Auth.ts"
import {
  CmekUnavailableError,
  GcpCloudKmsAdapter,
  InMemoryTenantDekStore,
  LocalDevKmsAdapter,
  TenantDekManager,
  type CmkConfigStatus,
  type CmkConfigurationRecord,
  type KmsProvider,
  type KmsProviderKind,
  type KmsVerifyResult,
  type KmsWrapResult,
  type TenantDekStore,
  type TenantEncryptionKeyRecord
} from "./CloudKmsProvider.ts"
import { VaultCryptoError, type VaultTenantScope } from "./VaultCryptoV2.ts"

/**
 * Effect v4 `Context.Service` + `Layer` wrappers for the KMS and Tenant DEK subsystem (#14504).
 *
 * Security invariants:
 *  - Reads KMS secrets (`OA_KMS_ACCESS_TOKEN`, `GOOGLE_APPLICATION_CREDENTIALS_JSON`) via `Config.Redacted`.
 *  - Wraps wrap/unwrap/verify/encrypt/decrypt/rotate methods with `Effect.fn` spans without logging keys/plaintext.
 *  - Zeroizes all RAM DEK cache entries via `Effect.acquireRelease` on scope close.
 */

export interface KmsEnvConfig {
  readonly keyResource: Option.Option<string>
  readonly accessToken: Option.Option<Redacted.Redacted<string>>
  readonly serviceAccountJson: Option.Option<Redacted.Redacted<string>>
  readonly credentialsPath: Option.Option<string>
  readonly allowInsecureDevKeys: boolean
  readonly requireKms: boolean
  readonly nodeEnv: Option.Option<string>
  readonly vitest: Option.Option<string>
}

const optionalTrimmedString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (raw) => {
        const trimmed = raw.trim()
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      })
    )
  )

const optionalRedacted = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const trimmed = Redacted.value(r).trim()
        return trimmed.length > 0 ? Option.some(Redacted.make(trimmed)) : Option.none()
      })
    )
  )

export const kmsEnvConfig: Config.Config<KmsEnvConfig> = Config.all({
  keyResource: optionalTrimmedString("OA_KMS_KEY_RESOURCE"),
  accessToken: optionalRedacted("OA_KMS_ACCESS_TOKEN"),
  serviceAccountJson: optionalRedacted("GOOGLE_APPLICATION_CREDENTIALS_JSON"),
  credentialsPath: optionalTrimmedString("GOOGLE_APPLICATION_CREDENTIALS"),
  allowInsecureDevKeys: Config.option(Config.String("OA_ALLOW_INSECURE_DEV_KEYS")).pipe(
    Config.map((opt) => Option.getOrElse(opt, () => "").trim() === "1")
  ),
  requireKms: Config.option(Config.String("OA_REQUIRE_KMS")).pipe(
    Config.map((opt) => Option.getOrElse(opt, () => "").trim() === "1")
  ),
  nodeEnv: optionalTrimmedString("NODE_ENV"),
  vitest: optionalTrimmedString("VITEST")
})

export const readKmsEnvConfig = (
  env?: Readonly<Record<string, string | undefined>> | undefined
): Effect.Effect<KmsEnvConfig, VaultCryptoError> => {
  const provider = env ? ConfigProvider.fromEnvRecord({ ...env }) : ConfigProvider.fromEnv()
  return kmsEnvConfig.parse(provider).pipe(
    Effect.mapError(
      (err) =>
        new VaultCryptoError(
          "kms_unconfigured",
          `Invalid KMS configuration: ${String(err)}`,
          503
        )
    )
  )
}

export const toVaultCryptoError = (err: unknown): VaultCryptoError => {
  if (err instanceof CmekUnavailableError) return err
  if (err instanceof VaultCryptoError) return err
  return new VaultCryptoError(
    "kms_unconfigured",
    err instanceof Error ? err.message : "Encryption key operation failed.",
    503
  )
}

export interface KmsProviderServiceApi {
  readonly providerKind: KmsProviderKind
  readonly defaultKeyResource: string
  readonly cloudKmsConfigured: boolean
  readonly raw: KmsProvider
  readonly wrapDek: (
    keyResource: string,
    dek32: Buffer
  ) => Effect.Effect<KmsWrapResult, VaultCryptoError>
  readonly unwrapDek: (
    keyResource: string,
    wrappedDekB64: string
  ) => Effect.Effect<Buffer, VaultCryptoError>
  readonly verifyKeyAccess: (keyResource: string) => Effect.Effect<KmsVerifyResult, VaultCryptoError>
}

export const makeKmsProviderServiceApi = (
  provider: KmsProvider,
  defaultKeyResource: string,
  cloudKmsConfigured: boolean
): KmsProviderServiceApi => ({
  providerKind: provider.providerKind,
  defaultKeyResource,
  cloudKmsConfigured,
  raw: provider,
  wrapDek: Effect.fn("kms.wrapDek")(function*(keyResource: string, dek32: Buffer) {
    return yield* Effect.tryPromise({
      try: () => provider.wrapDek(keyResource, dek32),
      catch: toVaultCryptoError
    })
  }),
  unwrapDek: Effect.fn("kms.unwrapDek")(function*(keyResource: string, wrappedDekB64: string) {
    return yield* Effect.tryPromise({
      try: () => provider.unwrapDek(keyResource, wrappedDekB64),
      catch: toVaultCryptoError
    })
  }),
  verifyKeyAccess: Effect.fn("kms.verifyKeyAccess")(function*(keyResource: string) {
    return yield* Effect.tryPromise({
      try: () => provider.verifyKeyAccess(keyResource),
      catch: toVaultCryptoError
    })
  })
})

/**
 * Fail-closed KMS provider used in production when `OA_KMS_KEY_RESOURCE` is unconfigured.
 */
export const makeUnconfiguredProductionKmsProvider = (message: string): KmsProvider => ({
  providerKind: "gcp_kms",
  async wrapDek(): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", message, 503)
  },
  async unwrapDek(): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", message, 503)
  },
  async verifyKeyAccess(): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", message, 503)
  }
})

export class KmsProviderService extends Context.Service<
  KmsProviderService,
  KmsProviderServiceApi
>()("openagents/KmsProviderService") {
  static readonly GcpKmsLive = (opts?: {
    readonly keyResource?: string | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): Layer.Layer<KmsProviderService, VaultCryptoError> =>
    Layer.effect(
      KmsProviderService,
      Effect.gen(function*() {
        const cfg = yield* readKmsEnvConfig(opts?.env)
        const keyResource =
          opts?.keyResource?.trim() || Option.getOrElse(cfg.keyResource, () => "")
        if (keyResource.length === 0) {
          return yield* Effect.fail(
            new VaultCryptoError(
              "kms_unconfigured",
              "OA_KMS_KEY_RESOURCE is required for GcpKmsLive.",
              503
            )
          )
        }
        const envOverlay: Record<string, string | undefined> = { ...(opts?.env ?? process.env) }
        if (Option.isSome(cfg.accessToken)) {
          envOverlay["OA_KMS_ACCESS_TOKEN"] = Redacted.value(cfg.accessToken.value)
        }
        if (Option.isSome(cfg.serviceAccountJson)) {
          envOverlay["GOOGLE_APPLICATION_CREDENTIALS_JSON"] = Redacted.value(
            cfg.serviceAccountJson.value
          )
        }
        if (Option.isSome(cfg.credentialsPath)) {
          envOverlay["GOOGLE_APPLICATION_CREDENTIALS"] = cfg.credentialsPath.value
        }
        const adapter = new GcpCloudKmsAdapter({
          env: envOverlay,
          fetchFn: opts?.fetchImpl
        })
        return KmsProviderService.of(makeKmsProviderServiceApi(adapter, keyResource, true))
      })
    )

  static readonly LocalDevKmsLive = (opts?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly seed?: string | undefined
    readonly defaultKeyResource?: string | undefined
  }): Layer.Layer<KmsProviderService, VaultCryptoError> =>
    Layer.effect(
      KmsProviderService,
      Effect.try({
        try: () => {
          const adapter = new LocalDevKmsAdapter({
            env: opts?.env,
            seed: opts?.seed ?? "oa-local-dev-kms-default-seed"
          })
          return KmsProviderService.of(
            makeKmsProviderServiceApi(
              adapter,
              opts?.defaultKeyResource ??
                "projects/local-dev/locations/global/keyRings/oa-dev/cryptoKeys/oa-dev-kek",
              false
            )
          )
        },
        catch: toVaultCryptoError
      })
    )

  static readonly UnconfiguredProductionKmsLive = (
    message = "OA_KMS_KEY_RESOURCE is required in production environments."
  ): Layer.Layer<KmsProviderService> =>
    Layer.succeed(
      KmsProviderService,
      KmsProviderService.of(
        makeKmsProviderServiceApi(
          makeUnconfiguredProductionKmsProvider(message),
          "unconfigured://OA_KMS_KEY_RESOURCE",
          false
        )
      )
    )

  static readonly FromEnvLive = (opts?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): Layer.Layer<KmsProviderService> =>
    Layer.effect(
      KmsProviderService,
      Effect.gen(function*() {
        const rawEnv = opts?.env ?? process.env
        const cfg = yield* readKmsEnvConfig(rawEnv).pipe(
          Effect.orElseSucceed((): KmsEnvConfig => ({
            keyResource: Option.none(),
            accessToken: Option.none(),
            serviceAccountJson: Option.none(),
            credentialsPath: Option.none(),
            allowInsecureDevKeys: false,
            requireKms: false,
            nodeEnv: Option.none(),
            vitest: Option.none()
          }))
        )
        if (Option.isSome(cfg.keyResource)) {
          const envOverlay: Record<string, string | undefined> = { ...rawEnv }
          if (Option.isSome(cfg.accessToken)) {
            envOverlay["OA_KMS_ACCESS_TOKEN"] = Redacted.value(cfg.accessToken.value)
          }
          if (Option.isSome(cfg.serviceAccountJson)) {
            envOverlay["GOOGLE_APPLICATION_CREDENTIALS_JSON"] = Redacted.value(
              cfg.serviceAccountJson.value
            )
          }
          const adapter = new GcpCloudKmsAdapter({
            env: envOverlay,
            fetchFn: opts?.fetchImpl
          })
          return KmsProviderService.of(
            makeKmsProviderServiceApi(adapter, cfg.keyResource.value, true)
          )
        }
        if (isProductionEnvironment(rawEnv)) {
          return KmsProviderService.of(
            makeKmsProviderServiceApi(
              makeUnconfiguredProductionKmsProvider(
                "OA_KMS_KEY_RESOURCE is required in production environments."
              ),
              "unconfigured://OA_KMS_KEY_RESOURCE",
              false
            )
          )
        }
        const isTest =
          Option.getOrElse(cfg.nodeEnv, () => "") === "test" || Option.isSome(cfg.vitest)
        if (!cfg.allowInsecureDevKeys && !isTest && cfg.requireKms) {
          return KmsProviderService.of(
            makeKmsProviderServiceApi(
              makeUnconfiguredProductionKmsProvider(
                "OA_KMS_KEY_RESOURCE is not set and OA_ALLOW_INSECURE_DEV_KEYS=1 is not enabled."
              ),
              "unconfigured://OA_KMS_KEY_RESOURCE",
              false
            )
          )
        }
        const local = new LocalDevKmsAdapter({
          env: rawEnv,
          seed: "oa-local-dev-kms-default-seed"
        })
        return KmsProviderService.of(
          makeKmsProviderServiceApi(
            local,
            "projects/local-dev/locations/global/keyRings/oa-dev/cryptoKeys/oa-dev-kek",
            false
          )
        )
      })
    )
}

export interface TenantDekStoreServiceApi {
  readonly raw: TenantDekStore
  readonly getActiveKey: (
    tenantScope: VaultTenantScope,
    tenantId: string
  ) => Effect.Effect<TenantEncryptionKeyRecord | null, VaultCryptoError>
  readonly getKeyByEpoch: (
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ) => Effect.Effect<TenantEncryptionKeyRecord | null, VaultCryptoError>
  readonly listKeys: (
    tenantScope: VaultTenantScope,
    tenantId: string
  ) => Effect.Effect<ReadonlyArray<TenantEncryptionKeyRecord>, VaultCryptoError>
  readonly saveKey: (
    record: TenantEncryptionKeyRecord
  ) => Effect.Effect<TenantEncryptionKeyRecord, VaultCryptoError>
  readonly getTeamCmk: (
    teamId: string
  ) => Effect.Effect<CmkConfigurationRecord | null, VaultCryptoError>
  readonly saveTeamCmk: (
    record: CmkConfigurationRecord
  ) => Effect.Effect<CmkConfigurationRecord, VaultCryptoError>
  readonly updateTeamCmkStatus: (
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number
  ) => Effect.Effect<void, VaultCryptoError>
}

export const wrapTenantDekStoreAsEffect = (store: TenantDekStore): TenantDekStoreServiceApi => ({
  raw: store,
  getActiveKey: Effect.fn("dekStore.getActiveKey")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string
  ) {
    return yield* Effect.tryPromise({
      try: () => store.getActiveKey(tenantScope, tenantId),
      catch: toVaultCryptoError
    })
  }),
  getKeyByEpoch: Effect.fn("dekStore.getKeyByEpoch")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ) {
    return yield* Effect.tryPromise({
      try: () => store.getKeyByEpoch(tenantScope, tenantId, keyEpoch),
      catch: toVaultCryptoError
    })
  }),
  listKeys: Effect.fn("dekStore.listKeys")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string
  ) {
    return yield* Effect.tryPromise({
      try: () => store.listKeys(tenantScope, tenantId),
      catch: toVaultCryptoError
    })
  }),
  saveKey: Effect.fn("dekStore.saveKey")(function*(record: TenantEncryptionKeyRecord) {
    return yield* Effect.tryPromise({
      try: () => store.saveKey(record),
      catch: toVaultCryptoError
    })
  }),
  getTeamCmk: Effect.fn("dekStore.getTeamCmk")(function*(teamId: string) {
    return yield* Effect.tryPromise({
      try: () => store.getTeamCmk(teamId),
      catch: toVaultCryptoError
    })
  }),
  saveTeamCmk: Effect.fn("dekStore.saveTeamCmk")(function*(record: CmkConfigurationRecord) {
    return yield* Effect.tryPromise({
      try: () => store.saveTeamCmk(record),
      catch: toVaultCryptoError
    })
  }),
  updateTeamCmkStatus: Effect.fn("dekStore.updateTeamCmkStatus")(function*(
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number
  ) {
    return yield* Effect.tryPromise({
      try: () => store.updateTeamCmkStatus(teamId, status, verifiedMs),
      catch: toVaultCryptoError
    })
  })
})

export class TenantDekStoreService extends Context.Service<
  TenantDekStoreService,
  TenantDekStoreServiceApi
>()("openagents/TenantDekStoreService") {
  static readonly InMemoryDekStoreTest: Layer.Layer<TenantDekStoreService> = Layer.sync(
    TenantDekStoreService,
    () => TenantDekStoreService.of(wrapTenantDekStoreAsEffect(new InMemoryTenantDekStore()))
  )

  static readonly fromStore = (store: TenantDekStore): Layer.Layer<TenantDekStoreService> =>
    Layer.succeed(TenantDekStoreService, TenantDekStoreService.of(wrapTenantDekStoreAsEffect(store)))
}

export class TenantDekManagerService extends Context.Service<
  TenantDekManagerService,
  TenantDekManager
>()("openagents/TenantDekManagerService") {
  static readonly layer = (opts?: {
    readonly ttlMs?: number | undefined
    readonly maxEntries?: number | undefined
    readonly nowMs?: (() => number) | undefined
  }): Layer.Layer<TenantDekManagerService, never, KmsProviderService | TenantDekStoreService> =>
    Layer.effect(
      TenantDekManagerService,
      Effect.gen(function*() {
        const kms = yield* KmsProviderService
        const store = yield* TenantDekStoreService
        const manager = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new TenantDekManager({
                kmsProvider: kms.raw,
                defaultKeyResource: kms.defaultKeyResource,
                store: store.raw,
                ttlMs: opts?.ttlMs,
                maxEntries: opts?.maxEntries,
                nowMs: opts?.nowMs
              })
          ),
          (m) => Effect.sync(() => { m.evictAll() })
        )
        return TenantDekManagerService.of(manager)
      })
    )
}
