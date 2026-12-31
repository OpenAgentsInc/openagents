import { describe, expect, it } from "vitest"
import { Db } from "@openagentsinc/server-core/server"
import { Effect, Layer, Option, Redacted } from "effect"
import { CmekUnavailableError } from "../server/crypto/CloudKmsProvider.ts"
import {
  EffuseDekStoreLive,
  EncryptionKeyService,
  KmsProviderService,
  readKmsEnvConfig,
  TenantDekManagerService,
  TenantDekStoreService
} from "../server/crypto/EncryptionKeyService.ts"
import { VaultCryptoError } from "../server/crypto/VaultCryptoV2.ts"
import { bootMigratedEffuseDeps } from "../server/domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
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

  it("EffuseDekStoreLive persists DEKs, rotates active epochs, and stores CMKs in real SQL tables", async () => {
    const { db, closeAll } = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )
    try {
      const dbLayer = Layer.succeed(Db, db)
      const dekLayer = EffuseDekStoreLive.pipe(Layer.provide(dbLayer))

      await Effect.runPromise(
        Effect.gen(function*() {
          const store = yield* TenantDekStoreService
          const initial = yield* store.getActiveKey("account", "acct_effuse_1")
          expect(initial).toBeNull()

          yield* store.saveKey({
            tenantScope: "account",
            tenantId: "acct_effuse_1",
            keyEpoch: 1,
            kmsProvider: "gcp_kms",
            kmsKeyResource: "projects/p/locations/global/keyRings/r/cryptoKeys/k1",
            kmsKeyVersion: "projects/p/locations/global/keyRings/r/cryptoKeys/k1/cryptoKeyVersions/1",
            wrappedDekB64: "d3JhcHBlZF9kZWtfMQ==",
            status: "active",
            writeCountEstimate: 0,
            createdMs: 1_000
          })
          const ep1 = yield* store.getActiveKey("account", "acct_effuse_1")
          expect(ep1?.keyEpoch).toBe(1)

          // Saving epoch 2 atomically demotes epoch 1 to decrypt_only
          yield* store.saveKey({
            tenantScope: "account",
            tenantId: "acct_effuse_1",
            keyEpoch: 2,
            kmsProvider: "gcp_kms",
            kmsKeyResource: "projects/p/locations/global/keyRings/r/cryptoKeys/k1",
            kmsKeyVersion: "projects/p/locations/global/keyRings/r/cryptoKeys/k1/cryptoKeyVersions/2",
            wrappedDekB64: "d3JhcHBlZF9kZWtfMg==",
            status: "active",
            writeCountEstimate: 0,
            createdMs: 2_000
          })
          const active = yield* store.getActiveKey("account", "acct_effuse_1")
          expect(active?.keyEpoch).toBe(2)
          const oldEpoch = yield* store.getKeyByEpoch("account", "acct_effuse_1", 1)
          expect(oldEpoch?.status).toBe("decrypt_only")

          yield* store.saveTeamCmk({
            teamId: "team_effuse_1",
            cmkKeyId: "cmk_effuse_1",
            kmsProvider: "gcp_kms",
            kmsKeyResource: "projects/cust/locations/us/keyRings/r/cryptoKeys/cmk",
            serviceAccountEmail: "kms@openagents.iam.gserviceaccount.com",
            status: "active",
            lastVerifiedMs: 2_500,
            createdMs: 2_500
          })
          const cmk = yield* store.getTeamCmk("team_effuse_1")
          expect(cmk?.kmsKeyResource).toBe(
            "projects/cust/locations/us/keyRings/r/cryptoKeys/cmk"
          )
        }).pipe(Effect.provide(dekLayer))
      )
    } finally {
      await Effect.runPromise(closeAll)
    }
  })
})
