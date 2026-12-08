import { describe, expect, it } from "vitest"
import { Effect, Layer, Option, Redacted } from "effect"
import { ConvexAdminClient } from "../server/ConvexAdminClient.ts"
import { CmekUnavailableError } from "../server/crypto/CloudKmsProvider.ts"
import {
  ConvexDekStoreLive,
  EncryptionKeyService,
  KmsProviderService,
  readKmsEnvConfig,
  TenantDekManagerService,
  TenantDekStoreService
} from "../server/crypto/EncryptionKeyService.ts"
import { VaultCryptoError } from "../server/crypto/VaultCryptoV2.ts"
import { ProviderVaultCryptoError } from "../server/ProviderVaultCrypto.ts"

describe("KMS & DEK Effect v4 Services and Layers (#14504)", () => {
  it("parses KMS env vars via Config / Config.Redacted without exposing secret strings", async () => {
    const cfg = await Effect.runPromise(
      readKmsEnvConfig({
        OA_KMS_KEY_RESOURCE: "projects/p/locations/global/keyRings/r/cryptoKeys/k",
        OA_KMS_ACCESS_TOKEN: "ya29.super-secret-token",
        OA_ALLOW_INSECURE_DEV_KEYS: "1"
      })
    )
    expect(Option.getOrNull(cfg.keyResource)).toBe(
      "projects/p/locations/global/keyRings/r/cryptoKeys/k"
    )
    expect(Option.isSome(cfg.accessToken)).toBe(true)
    const tokenRedacted = Option.getOrThrow(cfg.accessToken)
    expect(String(tokenRedacted)).not.toContain("ya29.super-secret-token")
    expect(Redacted.value(tokenRedacted)).toBe("ya29.super-secret-token")
    expect(cfg.allowInsecureDevKeys).toBe(true)
  })

  it("composes KmsProviderService + TenantDekStoreService + TenantDekManagerService + EncryptionKeyService and zeroizes DEK cache on scope close", async () => {
    const kmsLayer = KmsProviderService.LocalDevKmsLive({
      env: { NODE_ENV: "test" },
      seed: "effect-layer-test-seed"
    })
    const storeLayer = TenantDekStoreService.InMemoryDekStoreTest
    const managerLayer = TenantDekManagerService.layer().pipe(
      Layer.provide(Layer.mergeAll(kmsLayer, storeLayer))
    )
    const encLayer = EncryptionKeyService.layerFromServices.pipe(
      Layer.provide(Layer.mergeAll(kmsLayer, managerLayer))
    )

    const svc = await Effect.runPromise(
      Effect.gen(function*() {
        const enc = yield* EncryptionKeyService
        const encrypted = yield* enc.encryptRecordString({
          tableName: "turnEvents",
          tenantScope: "account",
          tenantId: "acct_layer_1",
          recordId: "ev_1",
          plaintext: "top-secret-payload",
          forceEncrypt: true
        })
        expect(encrypted.encrypted).toBe(true)
        expect(encrypted.value).not.toContain("top-secret-payload")

        const decrypted = yield* enc.decryptRecordString({
          tableName: "turnEvents",
          tenantScope: "account",
          tenantId: "acct_layer_1",
          recordId: "ev_1",
          stored: encrypted.value
        })
        expect(decrypted).toBe("top-secret-payload")
        expect(enc.manager.cacheSize).toBeGreaterThan(0)
        return enc
      }).pipe(Effect.provide(encLayer))
    )

    expect(svc.manager.cacheSize).toBe(0)
  })

  it("UnconfiguredProductionKmsLive fails closed with Schema.TaggedError VaultCryptoError (503)", async () => {
    const err = await Effect.runPromise(
      Effect.gen(function*() {
        const kms = yield* KmsProviderService
        return yield* kms.verifyKeyAccess("projects/p/locations/global/keyRings/r/cryptoKeys/k")
      }).pipe(
        Effect.provide(KmsProviderService.UnconfiguredProductionKmsLive("KMS missing in prod")),
        Effect.flip
      )
    )
    expect(err).toBeInstanceOf(VaultCryptoError)
    expect(err._tag).toBe("VaultCryptoError")
    expect(err.status).toBe(503)
    expect(err.reason).toBe("kms_unconfigured")

    const cmekErr = new CmekUnavailableError("key-1", "disabled", 403)
    expect(cmekErr).toBeInstanceOf(VaultCryptoError)
    expect(cmekErr.status).toBe(423)

    const pErr = new ProviderVaultCryptoError("decrypt_failed", "bad tag")
    expect(pErr._tag).toBe("ProviderVaultCryptoError")
  })

  it("ConvexDekStoreLive composes ConvexAdminClient directly without mid-stack Effect.runPromise", async () => {
    const calls: Array<string> = []
    const mockConvex = Layer.succeed(
      ConvexAdminClient,
      ConvexAdminClient.of({
        url: "https://convex.example.test",
        query: <T>(path: string) => {
          calls.push(`query:${path}`)
          return Effect.succeed(null as T)
        },
        mutation: <T>(path: string, args?: Record<string, unknown>) => {
          calls.push(`mutation:${path}`)
          return Effect.succeed(args as unknown as T)
        },
        action: <T>(path: string) => {
          calls.push(`action:${path}`)
          return Effect.succeed(null as T)
        },
        watchDesktopExec: () => Effect.succeed(() => undefined)
      } as unknown as ConvexAdminClient["Service"])
    )

    const active = await Effect.runPromise(
      Effect.gen(function*() {
        const store = yield* TenantDekStoreService
        return yield* store.getActiveKey("account", "acct_convex_1")
      }).pipe(Effect.provide(ConvexDekStoreLive.pipe(Layer.provide(mockConvex))))
    )
    expect(active).toBeNull()
    expect(calls).toEqual(["query:encryptionKeys:getActiveTenantKeyInternal"])
  })
})
