import { generateKeyPairSync, randomBytes } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  CmekUnavailableError,
  createKmsProviderFromEnv,
  GcpCloudKmsAdapter,
  InMemoryTenantDekStore,
  LocalDevKmsAdapter,
  TenantDekManager
} from "../server/crypto/CloudKmsProvider.ts"
import {
  EncryptionKeyService,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import {
  buildVaultV2Aad,
  computeVaultV2Hmac,
  decryptVaultV2Bytes,
  decryptVaultV2Json,
  decryptVaultV2String,
  deriveVaultV2Subkey,
  encryptVaultV2Bytes,
  encryptVaultV2Json,
  encryptVaultV2String,
  isVaultCryptoV2Envelope,
  parseVaultCryptoV2Envelope,
  VaultCryptoError,
  type VaultV2Aad,
  verifyVaultV2Hmac
} from "../server/crypto/VaultCryptoV2.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { EncryptionRoutes } from "../server/routes/encryptionRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const EXAMPLE_KEK = "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK = "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"

describe("Wave E0: VaultCryptoV2 primitive", () => {
  it("encrypts and decrypts strings, bytes, and JSON with strict oa_v2 envelope format", () => {
    const dek = randomBytes(32)
    const key = {
      dek,
      keyEpoch: 1,
      kmsKeyVersion: `${EXAMPLE_KEK}/cryptoKeyVersions/1`
    }
    const aad = {
      tableName: "workspaceFiles",
      tenantScope: "team" as const,
      tenantId: "team_alpha",
      recordId: "file_123",
      keyEpoch: 1
    }

    const envStr = encryptVaultV2String({ key, aad, plaintext: "top-secret-document-text" })
    assert.isTrue(isVaultCryptoV2Envelope(envStr))
    assert.isFalse(envStr.includes("top-secret-document-text"))
    const parsed = parseVaultCryptoV2Envelope(envStr)
    assert.strictEqual(parsed.version, "oa_v2")
    assert.strictEqual(parsed.keyEpoch, 1)
    assert.strictEqual(parsed.iv.length, 12)
    assert.strictEqual(parsed.tag.length, 16)
    assert.strictEqual(decryptVaultV2String({ key, aad, envelope: envStr }), "top-secret-document-text")

    const envJson = encryptVaultV2Json({ key, aad, payload: { apiKey: "sk-test-secret", nested: [1, 2] } })
    assert.deepStrictEqual(
      decryptVaultV2Json<{ apiKey: string; nested: Array<number> }>({ key, aad, envelope: envJson }),
      { apiKey: "sk-test-secret", nested: [1, 2] }
    )

    const rawBytes = Buffer.from([0, 1, 2, 255, 128, 64, 32])
    const envBytes = encryptVaultV2Bytes({ key, aad, plaintext: rawBytes })
    assert.deepStrictEqual(decryptVaultV2Bytes({ key, aad, envelope: envBytes }), rawBytes)
  })

  it("derives distinct HKDF-SHA256 subkeys across purpose (aead vs hmac), tableName, subPurpose, and keyEpoch", () => {
    const dek = randomBytes(32)
    const ver = `${EXAMPLE_KEK}/cryptoKeyVersions/1`
    const aeadFiles = deriveVaultV2Subkey({ dek, keyEpoch: 1, kmsKeyVersion: ver, purpose: "aead", tableName: "workspaceFiles" })
    const hmacFiles = deriveVaultV2Subkey({ dek, keyEpoch: 1, kmsKeyVersion: ver, purpose: "hmac", tableName: "workspaceFiles" })
    const aeadVault = deriveVaultV2Subkey({ dek, keyEpoch: 1, kmsKeyVersion: ver, purpose: "aead", tableName: "vaultCredentials" })
    const aeadEpoch2 = deriveVaultV2Subkey({ dek, keyEpoch: 2, kmsKeyVersion: ver, purpose: "aead", tableName: "workspaceFiles" })

    try {
      assert.strictEqual(aeadFiles.length, 32)
      assert.notStrictEqual(aeadFiles.toString("hex"), hmacFiles.toString("hex"))
      assert.notStrictEqual(aeadFiles.toString("hex"), aeadVault.toString("hex"))
      assert.notStrictEqual(aeadFiles.toString("hex"), aeadEpoch2.toString("hex"))

      const mac = computeVaultV2Hmac({
        key: { dek, keyEpoch: 1, kmsKeyVersion: ver },
        tableName: "workspaceFiles",
        message: "payload-to-authenticate"
      })
      assert.isTrue(
        verifyVaultV2Hmac({
          key: { dek, keyEpoch: 1, kmsKeyVersion: ver },
          tableName: "workspaceFiles",
          message: "payload-to-authenticate",
          expectedMacB64Url: mac
        })
      )
      assert.isFalse(
        verifyVaultV2Hmac({
          key: { dek, keyEpoch: 1, kmsKeyVersion: ver },
          tableName: "vaultCredentials",
          message: "payload-to-authenticate",
          expectedMacB64Url: mac
        })
      )
    } finally {
      aeadFiles.fill(0)
      hmacFiles.fill(0)
      aeadVault.fill(0)
      aeadEpoch2.fill(0)
    }
  })

  it("rejects cross-tenant, cross-table, cross-record, and cross-epoch AAD tampering", () => {
    const dek = randomBytes(32)
    const key = { dek, keyEpoch: 1, kmsKeyVersion: `${EXAMPLE_KEK}/cryptoKeyVersions/1` }
    const aad: VaultV2Aad = {
      tableName: "workspaceFiles",
      tenantScope: "team",
      tenantId: "team_a",
      recordId: "file_1",
      keyEpoch: 1
    }
    const env = encryptVaultV2String({ key, aad, plaintext: "sensitive" })

    const assertDecryptFails = (badAad: typeof aad, badKey = key) => {
      let thrown: unknown = null
      try {
        decryptVaultV2String({ key: badKey, aad: badAad, envelope: env })
      } catch (err) {
        thrown = err
      }
      assert.instanceOf(thrown, VaultCryptoError)
      assert.strictEqual((thrown as VaultCryptoError).reason, "decrypt_failed")
    }

    assertDecryptFails({ ...aad, tenantId: "team_b" })
    assertDecryptFails({ ...aad, tenantScope: "account" })
    assertDecryptFails({ ...aad, tableName: "vaultCredentials" })
    assertDecryptFails({ ...aad, recordId: "file_2" })
    assertDecryptFails({ ...aad, keyEpoch: 2 }, { ...key, keyEpoch: 2 })
  })

  it("rejects empty or NUL-injected AAD fields and truncated IV/tag envelopes", () => {
    for (const badField of ["", "bad\0value"]) {
      let err: unknown = null
      try {
        buildVaultV2Aad({
          tableName: "workspaceFiles",
          tenantScope: "team",
          tenantId: badField,
          recordId: "rec_1",
          keyEpoch: 1
        })
      } catch (e) {
        err = e
      }
      assert.instanceOf(err, VaultCryptoError)
      assert.strictEqual((err as VaultCryptoError).reason, "invalid_aad")
    }

    // Truncated IV (8B instead of 12B) and truncated tag (12B instead of 16B)
    const shortIv = randomBytes(8).toString("base64url")
    const validIv = randomBytes(12).toString("base64url")
    const shortTag = randomBytes(12).toString("base64url")
    const validTag = randomBytes(16).toString("base64url")
    const ct = randomBytes(10).toString("base64url")

    for (const badEnv of [
      `oa_v2:1:${shortIv}:${validTag}:${ct}`,
      `oa_v2:1:${validIv}:${shortTag}:${ct}`,
      `oa_v1:1:${validIv}:${validTag}:${ct}`,
      `oa_v2:0:${validIv}:${validTag}:${ct}`
    ]) {
      let err: unknown = null
      try {
        parseVaultCryptoV2Envelope(badEnv)
      } catch (e) {
        err = e
      }
      assert.instanceOf(err, VaultCryptoError)
      assert.strictEqual((err as VaultCryptoError).reason, "invalid_envelope")
    }
  })

  it("fails closed in production environments (NODE_ENV=production, VERCEL_ENV=production, K_SERVICE)", () => {
    for (const prodEnv of [
      { NODE_ENV: "production" },
      { VERCEL_ENV: "production" },
      { K_SERVICE: "openagents-web-prod" },
      { NODE_ENV: "production", OA_ALLOW_INSECURE_DEV_KEYS: "1" }
    ]) {
      let adapterErr: unknown = null
      try {
        new LocalDevKmsAdapter({ env: prodEnv })
      } catch (err) {
        adapterErr = err
      }
      assert.instanceOf(adapterErr, VaultCryptoError)
      assert.strictEqual((adapterErr as VaultCryptoError).reason, "kms_unconfigured")

      let factoryErr: unknown = null
      try {
        createKmsProviderFromEnv(prodEnv)
      } catch (err) {
        factoryErr = err
      }
      assert.instanceOf(factoryErr, VaultCryptoError)
      assert.strictEqual((factoryErr as VaultCryptoError).reason, "kms_unconfigured")
    }
  })

  it("defers missing production OA_KMS_KEY_RESOURCE in makeEncryptionKeyService so non-KMS routes boot while KMS calls fail closed", async () => {
    const svc = makeEncryptionKeyService({
      env: { VERCEL_ENV: "production", NODE_ENV: "production" }
    })
    const status = await Effect.runPromise(svc.getStatus({ accountId: "acct_prod" }))
    assert.strictEqual(status.kmsProvider, "gcp_kms")
    assert.strictEqual(status.cloudKmsConfigured, false)

    const cmkExit = await Effect.runPromiseExit(
      svc.registerTeamCmk({
        teamId: "team_prod",
        kmsProvider: "gcp_kms",
        kmsKeyResource: "projects/p/locations/us/keyRings/r/cryptoKeys/k"
      })
    )
    assert.isTrue(cmkExit._tag === "Failure")
    assert.include(String(cmkExit), "OA_KMS_KEY_RESOURCE is required in production environments.")

    let directErr: unknown = null
    try {
      await svc.manager.encryptString({
        tableName: "providerSecrets",
        tenantScope: "account",
        tenantId: "acct_prod",
        recordId: "sec_1",
        plaintext: "secret"
      })
    } catch (err) {
      directErr = err
    }
    assert.instanceOf(directErr, VaultCryptoError)
    assert.strictEqual((directErr as VaultCryptoError).reason, "kms_unconfigured")
    assert.strictEqual((directErr as VaultCryptoError).status, 503)
  })
})

describe("Wave E0: CloudKmsProvider & TenantDekManager lifecycle", () => {
  it("caches DEKs for 5 minutes, zeroizes Buffer bytes on eviction/expiry, rotates epochs, and rekeys KEK versions", async () => {
    let now = 1_700_000_000_000
    const localKms = new LocalDevKmsAdapter({ seed: "test-lifecycle-seed" })
    let wrapCalls = 0
    let unwrapCalls = 0
    const countingKms = {
      providerKind: localKms.providerKind,
      wrapDek: async (res: string, dek: Buffer) => {
        wrapCalls += 1
        return localKms.wrapDek(res, dek)
      },
      unwrapDek: async (res: string, wrapped: string) => {
        unwrapCalls += 1
        return localKms.unwrapDek(res, wrapped)
      },
      verifyKeyAccess: (res: string) => localKms.verifyKeyAccess(res)
    }

    const mgr = new TenantDekManager({
      kmsProvider: countingKms,
      defaultKeyResource: EXAMPLE_KEK,
      store: new InMemoryTenantDekStore(),
      ttlMs: 300_000,
      maxEntries: 2,
      nowMs: () => now
    })

    // First write provisions epoch 1 (1 wrap call, 0 unwrap calls)
    const enc1 = await mgr.encryptString({
      tableName: "workspaceFiles",
      tenantScope: "team",
      tenantId: "team_1",
      recordId: "file_1",
      plaintext: "epoch-1-secret"
    })
    assert.strictEqual(enc1.keyEpoch, 1)
    assert.strictEqual(wrapCalls, 1)
    assert.strictEqual(unwrapCalls, 0)

    // Hold a reference to the cached DEK Buffer and confirm cache hit (0 unwrap calls)
    const cachedRef = await mgr.getActiveDek("team", "team_1")
    assert.strictEqual(unwrapCalls, 0)
    assert.isTrue(cachedRef.dek.some((b) => b !== 0), "live DEK must have non-zero bytes")

    // Advance time past 5-minute TTL -> next access zeroizes old Buffer and unwraps from KMS
    now += 300_001
    const decAfterExpiry = await mgr.decryptString({
      tableName: "workspaceFiles",
      tenantScope: "team",
      tenantId: "team_1",
      recordId: "file_1",
      envelope: enc1.envelope
    })
    assert.strictEqual(decAfterExpiry, "epoch-1-secret")
    assert.strictEqual(unwrapCalls, 1)
    assert.isTrue(cachedRef.dek.every((b) => b === 0), "expired DEK Buffer MUST be zeroized in RAM")

    // Explicit eviction zeroizes the newly cached DEK Buffer immediately
    const secondRef = await mgr.getActiveDek("team", "team_1")
    assert.isTrue(secondRef.dek.some((b) => b !== 0))
    const evicted = mgr.evictTenant("team", "team_1")
    assert.strictEqual(evicted, 1)
    assert.isTrue(secondRef.dek.every((b) => b === 0), "evicted DEK Buffer MUST be zeroized in RAM")

    // Rotate DEK: epoch 1 -> decrypt_only, epoch 2 -> active
    const rotatedRec = await mgr.rotateTenantDek("team", "team_1")
    assert.strictEqual(rotatedRec.keyEpoch, 2)
    assert.strictEqual(rotatedRec.status, "active")
    const epoch1Rec = await mgr.store.getKeyByEpoch("team", "team_1", 1)
    assert.strictEqual(epoch1Rec?.status, "decrypt_only")

    // New writes use epoch 2; old epoch 1 ciphertext still decrypts cleanly
    const enc2 = await mgr.encryptString({
      tableName: "workspaceFiles",
      tenantScope: "team",
      tenantId: "team_1",
      recordId: "file_2",
      plaintext: "epoch-2-secret"
    })
    assert.strictEqual(enc2.keyEpoch, 2)
    assert.strictEqual(
      await mgr.decryptString({
        tableName: "workspaceFiles",
        tenantScope: "team",
        tenantId: "team_1",
        recordId: "file_1",
        envelope: enc1.envelope
      }),
      "epoch-1-secret"
    )
    assert.strictEqual(
      await mgr.decryptString({
        tableName: "workspaceFiles",
        tenantScope: "team",
        tenantId: "team_1",
        recordId: "file_2",
        envelope: enc2.envelope
      }),
      "epoch-2-secret"
    )

    // KEK version re-wrapping (v1 -> v2) without touching user data rows!
    const nextKekVer = localKms.rotateKeyVersion(EXAMPLE_KEK)
    assert.isTrue(nextKekVer.endsWith("/cryptoKeyVersions/2"))
    const rekeyed = await mgr.rekeyWrappedDek("team", "team_1", 1)
    assert.strictEqual(rekeyed.kmsKeyVersion, nextKekVer)
    // Old epoch-1 ciphertext STILL decrypts cleanly after KEK re-wrap!
    assert.strictEqual(
      await mgr.decryptString({
        tableName: "workspaceFiles",
        tenantScope: "team",
        tenantId: "team_1",
        recordId: "file_1",
        envelope: enc1.envelope
      }),
      "epoch-1-secret"
    )
  })

  it("GcpCloudKmsAdapter parses REST encrypt/decrypt, maps 403/400/404 to CmekUnavailableError (423), and supports SA JWT exchange", async () => {
    const dek = randomBytes(32)
    let authHeaderSeen = ""
    let lastAction = ""

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      authHeaderSeen = String((init?.headers as Record<string, string>)?.["authorization"] ?? "")
      if (url.endsWith(":encrypt")) {
        lastAction = "encrypt"
        const body = JSON.parse(String(init?.body ?? "{}")) as { plaintext: string }
        return new Response(
          JSON.stringify({
            name: `${EXAMPLE_KEK}/cryptoKeyVersions/3`,
            ciphertext: Buffer.from(`wrapped:${body.plaintext}`, "utf8").toString("base64")
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith(":decrypt")) {
        lastAction = "decrypt"
        const body = JSON.parse(String(init?.body ?? "{}")) as { ciphertext: string }
        const decoded = Buffer.from(body.ciphertext, "base64").toString("utf8")
        const pt = decoded.replace(/^wrapped:/, "")
        return new Response(JSON.stringify({ plaintext: pt }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("not found", { status: 404 })
    }

    const gcp = new GcpCloudKmsAdapter({
      env: { OA_GCP_ACCESS_TOKEN: "test-oauth-token-never-logged" },
      fetchFn: mockFetch
    })

    const wrapped = await gcp.wrapDek(EXAMPLE_KEK, dek)
    assert.strictEqual(lastAction, "encrypt")
    assert.strictEqual(authHeaderSeen, "Bearer test-oauth-token-never-logged")
    assert.strictEqual(wrapped.kmsKeyVersion, `${EXAMPLE_KEK}/cryptoKeyVersions/3`)

    const unwrapped = await gcp.unwrapDek(EXAMPLE_KEK, wrapped.wrappedDekB64)
    assert.strictEqual(lastAction, "decrypt")
    assert.deepStrictEqual(unwrapped, dek)

    // Verify 403 PERMISSION_DENIED and 400 FAILED_PRECONDITION map to CmekUnavailableError (423)
    for (const [status, grpcStatus] of [
      [403, "PERMISSION_DENIED"],
      [400, "FAILED_PRECONDITION"],
      [404, "NOT_FOUND"]
    ] as const) {
      const deniedAdapter = new GcpCloudKmsAdapter({
        getAccessToken: async () => "token",
        fetchFn: async () =>
          new Response(JSON.stringify({ error: { code: status, status: grpcStatus } }), { status })
      })
      let caught: unknown = null
      try {
        await deniedAdapter.unwrapDek(EXAMPLE_CMEK, wrapped.wrappedDekB64)
      } catch (err) {
        caught = err
      }
      assert.instanceOf(caught, CmekUnavailableError)
      assert.strictEqual((caught as CmekUnavailableError).status, 423)
      assert.strictEqual((caught as CmekUnavailableError).reason, "cmk_unavailable")
      assert.isFalse((caught as Error).message.includes("test-oauth-token-never-logged"))
    }

    // Verify dynamic in-memory RSA service account JWT exchange (no hardcoded PEMs)
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const saJson = JSON.stringify({
      client_email: "kms-worker@example-project.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      token_uri: "https://oauth2.example.test/token"
    })
    let tokenExchanged = false
    const saAdapter = new GcpCloudKmsAdapter({
      env: { OA_GCP_SERVICE_ACCOUNT_JSON: saJson },
      fetchFn: async (input, init) => {
        const url = String(input)
        if (url === "https://oauth2.example.test/token") {
          tokenExchanged = true
          return new Response(JSON.stringify({ access_token: "sa-exchanged-token", expires_in: 3600 }), {
            status: 200
          })
        }
        return mockFetch(input, init)
      }
    })
    const verified = await saAdapter.verifyKeyAccess(EXAMPLE_KEK)
    assert.isTrue(tokenExchanged)
    assert.isTrue(verified.ok)
  })
})

describe("Wave E0: Enterprise CMEK Kill-Switch E2E Drill & Encryption HTTP Routes", () => {
  it("encrypts workspaceFiles under team CMEK, returns 423 Locked when disabled + evicted, and recovers cleanly on re-enable", async () => {
    const localKms = new LocalDevKmsAdapter({ seed: "cmek-e2e-drill-seed" })
    const encryptionApi = makeEncryptionKeyService({
      kmsProvider: localKms,
      defaultKeyResource: EXAMPLE_KEK
    })

    // Instantiate shared TeamProjectStore and PlatformV1CoreService instances so
    // HTTP routes and direct raw-storage assertions observe the exact same state.
    const teamStore = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* TeamProjectStore
      }).pipe(Effect.provide(TeamProjectStore.layerMemory))
    )
    const creditLedger = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* CreditLedgerService
      }).pipe(Effect.provide(CreditLedgerService.layerFromEnv))
    )
    const coreService = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* PlatformV1CoreService
      }).pipe(
        Effect.provide(
          PlatformV1CoreService.layerMemory({ encryptionService: encryptionApi }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(TeamProjectStore, teamStore),
                Layer.succeed(CreditLedgerService, creditLedger)
              )
            )
          )
        )
      )
    )

    const sharedLayer = Layer.mergeAll(
      Auth.layerDev("acct_owner"),
      Layer.succeed(TeamProjectStore, teamStore),
      Layer.succeed(CreditLedgerService, creditLedger),
      Layer.succeed(EncryptionKeyService, encryptionApi),
      Layer.succeed(PlatformV1CoreService, coreService),
      HttpServer.layerServices
    )

    const routerLayer = Layer.mergeAll(EncryptionRoutes, PlatformV1CoreRoutes).pipe(
      Layer.provide(sharedLayer)
    )
    const webApp = HttpRouter.toWebHandler(routerLayer)

    try {
      const team = await Effect.runPromise(
        teamStore.createTeam("acct_owner", { name: "Acme Enterprise" })
      )

      const teamId = team.id

      // 1. Check /api/encryption/status before CMEK
      const statusBeforeResp = await webApp.handler(
        new Request(`http://localhost/api/encryption/status?teamId=${teamId}`, { method: "GET" })
      )
      assert.strictEqual(statusBeforeResp.status, 200)
      const statusBefore = (await statusBeforeResp.json()) as Record<string, unknown>
      assert.strictEqual(statusBefore["kmsProvider"], "local_dev")
      assert.strictEqual(statusBefore["teamCmkActive"], false)

      // 2. Register team CMEK via POST /api/teams/:teamId/cmk
      const regResp = await webApp.handler(
        new Request(`http://localhost/api/teams/${teamId}/cmk`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kmsKeyResource: EXAMPLE_CMEK,
            kmsProvider: "gcp_kms",
            serviceAccountEmail: "cmek-sa@example-project.iam.gserviceaccount.com"
          })
        })
      )
      assert.strictEqual(regResp.status, 200)
      const regJson = (await regResp.json()) as { ok: boolean; cmkKeyId: string; status: string }
      assert.isTrue(regJson.ok)
      assert.strictEqual(regJson.status, "active")
      assert.isTrue(regJson.cmkKeyId.startsWith("cmk_"))

      // 3. Verify /api/encryption/status now reports active team CMEK
      const statusAfterResp = await webApp.handler(
        new Request(`http://localhost/api/encryption/status?teamId=${teamId}`, { method: "GET" })
      )
      assert.strictEqual(statusAfterResp.status, 200)
      const statusAfter = (await statusAfterResp.json()) as Record<string, unknown>
      assert.strictEqual(statusAfter["teamCmkActive"], true)
      assert.strictEqual(statusAfter["teamCmkKeyId"], regJson.cmkKeyId)
      assert.strictEqual(statusAfter["activeKeyEpoch"], 1)

      // 4. Upload a team workspaceFile via POST /v1/files (through PlatformV1CoreRoutes!)
      const secretBody = "CONFIDENTIAL_BOARD_DECK_SENTINEL_948271"
      const createFileResp = await webApp.handler(
        new Request("http://localhost/v1/files", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            filename: "board-deck.txt",
            mime_type: "text/plain",
            content: secretBody,
            team_id: teamId
          })
        })
      )
      assert.strictEqual(createFileResp.status, 201)
      const createdFile = (await createFileResp.json()) as Record<string, unknown>
      const fileId = String(createdFile["id"])
      assert.strictEqual(createdFile["cmk_key_id"], regJson.cmkKeyId)
      assert.strictEqual(createdFile["encrypted"], true)

      // 5. Inspect raw stored doc -> verify extractedText is oa_v2: ciphertext and 0 plaintext bytes stored!
      const rawDoc = await Effect.runPromise(coreService.getRawStoredFileForInspection!(fileId))
      assert.isNotNull(rawDoc)
      assert.strictEqual(rawDoc!.cmkKeyId, regJson.cmkKeyId)
      assert.strictEqual(rawDoc!.plaintextBytesLength, 0)
      assert.isTrue(isVaultCryptoV2Envelope(rawDoc!.extractedText))
      assert.isTrue(isVaultCryptoV2Envelope(rawDoc!.encryptedBytesEnvelope))
      assert.isFalse(String(rawDoc!.extractedText).includes(secretBody))

      // 6. Normal read works while CMEK is active
      const readOkResp = await webApp.handler(
        new Request(`http://localhost/v1/files/${fileId}/content`, { method: "GET" })
      )
      assert.strictEqual(readOkResp.status, 200)
      assert.strictEqual(await readOkResp.text(), secretBody)

      // 7. KILL-SWITCH DRILL: Customer disables CMEK + triggers instant eviction endpoint
      localKms.disableKey(EXAMPLE_CMEK)
      const evictResp = await webApp.handler(
        new Request(`http://localhost/api/teams/${teamId}/cmk/evict`, { method: "POST" })
      )
      assert.strictEqual(evictResp.status, 200)
      const evictJson = (await evictResp.json()) as { ok: boolean; evictedCount: number }
      assert.isTrue(evictJson.ok)
      assert.isAbove(evictJson.evictedCount, 0)

      // 8. Reads now fail closed with 423 Locked (cmk_unavailable)!
      const lockedContentResp = await webApp.handler(
        new Request(`http://localhost/v1/files/${fileId}/content`, { method: "GET" })
      )
      assert.strictEqual(lockedContentResp.status, 423)
      const lockedBody = (await lockedContentResp.json()) as { error: { code: string } }
      assert.strictEqual(lockedBody.error.code, "cmk_unavailable")

      const lockedMetaResp = await webApp.handler(
        new Request(`http://localhost/v1/files/${fileId}`, { method: "GET" })
      )
      assert.strictEqual(lockedMetaResp.status, 423)

      // Verify cmkConfigurations status transitioned to key_unavailable
      const cmkState = await encryptionApi.manager.store.getTeamCmk(teamId)
      assert.strictEqual(cmkState?.status, "key_unavailable")

      // 9. Customer re-enables CMEK -> reads recover and decrypt cleanly!
      localKms.enableKey(EXAMPLE_CMEK)
      const recoveredResp = await webApp.handler(
        new Request(`http://localhost/v1/files/${fileId}/content`, { method: "GET" })
      )
      assert.strictEqual(recoveredResp.status, 200)
      assert.strictEqual(await recoveredResp.text(), secretBody)

      const recoveredCmkState = await encryptionApi.manager.store.getTeamCmk(teamId)
      assert.strictEqual(recoveredCmkState?.status, "active")

      // 10. Non-member cannot register or evict another team's CMEK -> 403 Forbidden
      const outsiderLayer = Layer.mergeAll(
        Auth.layerDev("acct_outsider"),
        Layer.succeed(TeamProjectStore, teamStore),
        Layer.succeed(EncryptionKeyService, encryptionApi),
        HttpServer.layerServices
      )
      const outsiderApp = HttpRouter.toWebHandler(EncryptionRoutes.pipe(Layer.provide(outsiderLayer)))
      try {
        const forbiddenReg = await outsiderApp.handler(
          new Request(`http://localhost/api/teams/${teamId}/cmk`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kmsKeyResource: EXAMPLE_CMEK })
          })
        )
        assert.strictEqual(forbiddenReg.status, 403)

        const forbiddenEvict = await outsiderApp.handler(
          new Request(`http://localhost/api/teams/${teamId}/cmk/evict`, { method: "POST" })
        )
        assert.strictEqual(forbiddenEvict.status, 403)

        const forbiddenStatus = await outsiderApp.handler(
          new Request(`http://localhost/api/encryption/status?teamId=${teamId}`, { method: "GET" })
        )
        assert.strictEqual(forbiddenStatus.status, 403)
      } finally {
        await outsiderApp.dispose()
      }

      // 11. Unauthenticated requests fail closed with 401 when Auth mode is required
      const reqAuth = Auth.make({
        mode: "required",
        sessionSecret: "oa-test-session-secret-0123456789abcdef",
        apiTokens: new Map(),
        defaultDevAccount: "acct_local_dev"
      })
      const unauthLayer = Layer.mergeAll(
        Layer.succeed(Auth, reqAuth),
        Layer.succeed(TeamProjectStore, teamStore),
        Layer.succeed(EncryptionKeyService, encryptionApi),
        HttpServer.layerServices
      )
      const unauthApp = HttpRouter.toWebHandler(EncryptionRoutes.pipe(Layer.provide(unauthLayer)))
      try {
        const r1 = await unauthApp.handler(new Request("http://localhost/api/encryption/status"))
        assert.strictEqual(r1.status, 401)
        const r2 = await unauthApp.handler(
          new Request(`http://localhost/api/teams/${teamId}/cmk`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kmsKeyResource: EXAMPLE_CMEK })
          })
        )
        assert.strictEqual(r2.status, 401)
        const r3 = await unauthApp.handler(
          new Request(`http://localhost/api/teams/${teamId}/cmk/evict`, { method: "POST" })
        )
        assert.strictEqual(r3.status, 401)
      } finally {
        await unauthApp.dispose()
      }
    } finally {
      await webApp.dispose()
    }
  })
})
