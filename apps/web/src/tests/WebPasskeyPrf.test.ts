import { assert, describe, it } from "@effect/vitest"
import { generateDeviceKeyPair } from "@openagentsinc/shared/e2ee-key-hierarchy.ts"
import { randomBytes } from "@openagentsinc/shared/e2ee-v3.ts"
import { createNodeOa3eCryptoProvider } from "@openagentsinc/shared/node/e2ee-v3-node.ts"
import { bytesToHex, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  E2eeDeviceManager,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport
} from "../client/services/E2eeDeviceManager.ts"
import {
  createWebLocalCryptoController,
  deriveKeyFromPrfOutput,
  isWebLocalEncryptedEnvelope
} from "../client/services/WebLocalCrypto.ts"
import {
  computePasskeyPrfSalt,
  createPasskeyWithPrf,
  evaluatePasskeyPrf,
  isWebAuthnPrfSupported,
  PASSKEY_PRF_SALT_DOMAIN,
  unlockLocalAndE2eeWithPasskeyPrf,
  type WebAuthnCredentialLike,
  type WebAuthnPrfEnvironment
} from "../client/services/WebPasskeyPrf.ts"

const createInMemoryE2eeRpc = (accountId: string): E2eeRpcTransport => {
  const devices = new Map<string, E2eeDeviceDoc>()
  const epochs: Array<E2eeEpochDoc> = []
  const bundles = new Map<string, E2eeKeyBundleDoc>()

  const bundleKey = (epoch: number, targetId: string) => `${epoch}\0${targetId}`

  return {
    async registerE2eeDevice(args) {
      const status: E2eeDeviceDoc["status"] = args.bootstrapInitialEpoch ? "active" : "pending"
      const doc: E2eeDeviceDoc = {
        accountId,
        deviceId: args.deviceId,
        name: args.name,
        platform: args.platform,
        kemPublicKeyB64: args.kemPublicKeyB64,
        sigPublicKeyB64: args.sigPublicKeyB64,
        status
      }
      devices.set(args.deviceId, doc)
      if (args.bootstrapInitialEpoch) {
        epochs.push({
          accountId,
          epoch: 1,
          prevEpochHash: "",
          minWriteEpoch: 1,
          epochDirectoryJson: args.bootstrapInitialEpoch.epochDirectoryJson,
          directorySig: args.bootstrapInitialEpoch.directorySig,
          createdByDeviceId: args.deviceId,
          createdMs: Date.now()
        })
        for (const b of args.bootstrapInitialEpoch.bundles ?? []) {
          bundles.set(bundleKey(1, b.targetId), {
            accountId,
            epoch: 1,
            targetId: b.targetId,
            targetKind: b.targetKind,
            wrappedKeyEnvelopeB64: b.wrappedKeyEnvelopeB64
          })
        }
      }
      return doc
    },

    async approveE2eeDevice(args) {
      const existing = devices.get(args.deviceId)
      if (!existing) throw new Error(`Device ${args.deviceId} not found`)
      const updated: E2eeDeviceDoc = {
        ...existing,
        status: "active",
        approvedByDeviceId: args.approvedByDeviceId,
        approvalSig: args.approvalSig
      }
      devices.set(args.deviceId, updated)
      if (args.keyBundle) {
        const targetId = `dev:${args.deviceId}`
        bundles.set(bundleKey(args.keyBundle.epoch, targetId), {
          accountId,
          epoch: args.keyBundle.epoch,
          targetId,
          targetKind: "device",
          wrappedKeyEnvelopeB64: args.keyBundle.wrappedKeyEnvelopeB64
        })
      }
      return updated
    },

    async revokeE2eeDevice() {
      throw new Error("Not used in Passkey PRF unit tests")
    },

    async listE2eeDevices(args) {
      const all = Array.from(devices.values())
      return args?.includeRevoked ? all : all.filter((d) => d.status !== "revoked")
    },

    async getEpochChain(args) {
      const after = args?.afterEpoch ?? 0
      return epochs.filter((e) => e.epoch > after)
    },

    async getDeviceKeyBundle(args) {
      const targetEpoch = args.epoch ?? epochs[epochs.length - 1]?.epoch ?? 1
      return bundles.get(bundleKey(targetEpoch, args.targetId)) ?? null
    },

    async uploadDeviceKeyBundle(args) {
      const doc: E2eeKeyBundleDoc = {
        accountId,
        epoch: args.epoch,
        targetId: args.targetId,
        targetKind: args.targetKind ?? "device",
        wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64
      }
      bundles.set(bundleKey(args.epoch, args.targetId), doc)
      return doc
    },

    async applyEncryptedSync() {
      return { kind: "ok" as const }
    }
  }
}

describe("WebPasskeyPrf: Browser WebAuthn Passkey PRF Bridge", () => {
  it("computes deterministic 32-byte salt SHA-256('openagents.e2ee.prf.salt.v1:' || accountId)", () => {
    const salt = computePasskeyPrfSalt("acct_prf_42")
    assert.strictEqual(salt.byteLength, 32)
    assert.strictEqual(
      bytesToHex(salt),
      sha256Hex(`${PASSKEY_PRF_SALT_DOMAIN}acct_prf_42`)
    )
    assert.notStrictEqual(
      bytesToHex(computePasskeyPrfSalt("acct_prf_42")),
      bytesToHex(computePasskeyPrfSalt("acct_prf_99"))
    )
  })

  it("detects WebAuthn PRF capability cleanly across supported, insecure, and unsupported environments", () => {
    const supportedEnv: WebAuthnPrfEnvironment = {
      isSecureContext: true,
      publicKeyCredential: function MockPublicKeyCredential() {},
      navigator: {
        credentials: {
          create: async () => null,
          get: async () => null
        }
      },
      crypto: globalThis.crypto
    }
    assert.isTrue(isWebAuthnPrfSupported(supportedEnv))
    assert.isFalse(isWebAuthnPrfSupported({ ...supportedEnv, isSecureContext: false }))
    assert.isFalse(isWebAuthnPrfSupported({ ...supportedEnv, publicKeyCredential: undefined }))
    assert.isFalse(isWebAuthnPrfSupported({ ...supportedEnv, navigator: {} }))
  })

  it("registers and evaluates WebAuthn PRF extensions with deterministic account salt and typed fallbacks", async () => {
    const accountId = "acct_webauthn_test"
    const expectedSaltHex = bytesToHex(computePasskeyPrfSalt(accountId))
    const prfOutput32 = randomBytes(32)

    let seenCreateSaltHex = ""
    let seenGetSaltHex = ""
    let seenAllowCredCount = 0

    const mockEnv: WebAuthnPrfEnvironment = {
      isSecureContext: true,
      publicKeyCredential: function MockPublicKeyCredential() {},
      crypto: globalThis.crypto,
      navigator: {
        credentials: {
          create: async (opts) => {
            const pk = opts?.publicKey as unknown as {
              extensions?: { prf?: { eval?: { first?: Uint8Array } } }
            }
            seenCreateSaltHex = bytesToHex(new Uint8Array(pk.extensions!.prf!.eval!.first!))
            const cred: WebAuthnCredentialLike = {
              id: "cred_browser_main",
              getClientExtensionResults: () => ({
                prf: { enabled: true, results: { first: new Uint8Array(prfOutput32).buffer } }
              })
            }
            return cred
          },
          get: async (opts) => {
            const pk = opts?.publicKey as unknown as {
              allowCredentials?: ReadonlyArray<unknown>
              extensions?: { prf?: { eval?: { first?: Uint8Array } } }
            }
            seenGetSaltHex = bytesToHex(new Uint8Array(pk.extensions!.prf!.eval!.first!))
            seenAllowCredCount = pk.allowCredentials?.length ?? 0
            const cred: WebAuthnCredentialLike = {
              id: "cred_browser_main",
              getClientExtensionResults: () => ({
                prf: { results: { first: new Uint8Array(prfOutput32).buffer } }
              })
            }
            return cred
          }
        }
      }
    }

    const created = await createPasskeyWithPrf({
      accountId,
      userName: "alice@openagents.com",
      env: mockEnv
    })
    assert.isTrue(created.ok)
    if (created.ok) {
      assert.strictEqual(created.credentialId, "cred_browser_main")
      assert.isTrue(created.prfEnabled)
      assert.strictEqual(bytesToHex(created.prfOutput32!), bytesToHex(prfOutput32))
    }
    assert.strictEqual(seenCreateSaltHex, expectedSaltHex)

    const evaluated = await evaluatePasskeyPrf(accountId, ["Y3JlZF9icm93c2VyX21haW4"], {
      rpId: "openagents.com",
      env: mockEnv
    })
    assert.isTrue(evaluated.ok)
    if (evaluated.ok) {
      assert.strictEqual(evaluated.credentialId, "cred_browser_main")
      assert.strictEqual(bytesToHex(evaluated.prfOutput32), bytesToHex(prfOutput32))
    }
    assert.strictEqual(seenGetSaltHex, expectedSaltHex)
    assert.strictEqual(seenAllowCredCount, 1)

    // User cancellation (NotAllowedError)
    const cancelledRes = await evaluatePasskeyPrf(accountId, undefined, {
      env: {
        ...mockEnv,
        navigator: {
          credentials: {
            create: async () => null,
            get: async () => {
              const err = new Error("The operation either timed out or was not allowed.")
              err.name = "NotAllowedError"
              throw err
            }
          }
        }
      }
    })
    assert.isFalse(cancelledRes.ok)
    if (!cancelledRes.ok) {
      assert.strictEqual(cancelledRes.reason, "cancelled")
    }

    // Authenticator lacks PRF support (missing prf.results.first)
    const noPrfRes = await evaluatePasskeyPrf(accountId, undefined, {
      env: {
        ...mockEnv,
        navigator: {
          credentials: {
            create: async () => null,
            get: async () => ({
              id: "cred_legacy_no_prf",
              getClientExtensionResults: () => ({})
            })
          }
        }
      }
    })
    assert.isFalse(noPrfRes.ok)
    if (!noPrfRes.ok) {
      assert.strictEqual(noPrfRes.reason, "prf_unsupported")
    }

    // Unsupported browser graceful fallback (no navigator.credentials)
    const unsupportedRes = await evaluatePasskeyPrf(accountId, undefined, {
      env: { isSecureContext: true, publicKeyCredential: undefined, navigator: {} }
    })
    assert.isFalse(unsupportedRes.ok)
    if (!unsupportedRes.ok) {
      assert.strictEqual(unsupportedRes.reason, "unsupported")
    }
  })

  it("unlocks BOTH WebLocalCrypto IndexedDB CryptoKey and E2eeDeviceManager ASK+AIK in a single Passkey PRF tap", async () => {
    const accountId = "acct_single_tap_unlock"
    const provider = createNodeOa3eCryptoProvider()
    const rpc = createInMemoryE2eeRpc(accountId)
    const prfSecret32 = randomBytes(32)
    const credentialId = "cred_yubikey_prf_01"

    // 1. Founding device bootstraps Epoch 1 with Passkey PRF slot
    const desktopA = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_desktop_a", { provider }),
      deviceName: "MacBook Pro",
      platform: "macos",
      rpc,
      provider
    })
    const boot = await desktopA.bootstrapFoundingDevice({
      passkeyPrfSlots: [{ credentialId, prfOutput32: new Uint8Array(prfSecret32) }]
    })
    assert.strictEqual(boot.epoch, 1)

    // Founding device seals an E2EE conversation operation at Epoch 1
    const sealedOp = await desktopA.enqueueConversationOp({
      opId: "op_msg_1",
      conversationId: "conv_e2ee_prf_test",
      plaintext: "E2EE_SINGLE_TAP_SECRET_PAYLOAD_4422"
    })

    // 2. Fresh browser device unlocks BOTH WebLocalCrypto + E2eeDeviceManager in ONE biometric tap!
    const webB = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_web_b", { provider }),
      deviceName: "Safari Browser",
      platform: "web",
      rpc,
      provider
    })
    const localCrypto = createWebLocalCryptoController()
    assert.isFalse(localCrypto.hasActiveKey())
    assert.strictEqual(webB.getCurrentEpoch(), 0)

    let prfPromptCount = 0
    const browserEnv: WebAuthnPrfEnvironment = {
      isSecureContext: true,
      publicKeyCredential: function MockPublicKeyCredential() {},
      crypto: globalThis.crypto,
      navigator: {
        credentials: {
          create: async () => null,
          get: async () => {
            prfPromptCount += 1
            return {
              id: credentialId,
              getClientExtensionResults: () => ({
                prf: { results: { first: new Uint8Array(prfSecret32).buffer } }
              })
            }
          }
        }
      }
    }

    const unlockRes = await webB.unlockWithBrowserPasskeyPrf({
      localCrypto,
      expectedRootAikPublicKey: boot.aikPublicKey,
      prfOptions: { env: browserEnv }
    })

    assert.isTrue(unlockRes.ok)
    assert.strictEqual(prfPromptCount, 1, "Passkey PRF must be evaluated exactly once (single biometric tap)")
    if (unlockRes.ok) {
      assert.strictEqual(unlockRes.credentialId, credentialId)
      assert.strictEqual(unlockRes.epoch, 1)
      assert.strictEqual(unlockRes.device.status, "active")
      assert.strictEqual(unlockRes.localStorageKey.extractable, false)
    }

    // Verify Layer 1 WebLocalCrypto is unlocked and matches deriveKeyFromPrfOutput
    assert.isTrue(localCrypto.hasActiveKey())
    const sealedLocal = await localCrypto.encryptJson("LocalCache", "conv:1", {
      draft: "LOCAL_INDEXEDDB_SECRET_8899"
    })
    assert.isTrue(isWebLocalEncryptedEnvelope(sealedLocal))
    assert.notInclude(sealedLocal, "LOCAL_INDEXEDDB_SECRET_8899")

    // Verify independent re-derivation decrypts the exact same IndexedDB envelope
    const verifierCtrl = createWebLocalCryptoController()
    verifierCtrl.setActiveKey(await deriveKeyFromPrfOutput(prfSecret32, accountId))
    const decryptedLocal = await verifierCtrl.decryptJson<{ draft: string }>(
      "LocalCache",
      "conv:1",
      sealedLocal
    )
    assert.strictEqual(decryptedLocal.draft, "LOCAL_INDEXEDDB_SECRET_8899")

    // Verify Layer 2 E2eeDeviceManager unwrapped ASK_1 and decrypts Desktop A's OA3E envelope!
    assert.strictEqual(webB.getCurrentEpoch(), 1)
    assert.strictEqual(
      bytesToHex(webB.getRootAikPublicKey()!),
      bytesToHex(boot.aikPublicKey)
    )
    const openedPlaintext = webB.decryptConversationEnvelope({
      conversationId: sealedOp.conversationId,
      keyEpoch: sealedOp.keyEpoch,
      ciphertextEnvelopeB64: sealedOp.ciphertextEnvelopeB64,
      aad: sealedOp.aad
    })
    assert.strictEqual(openedPlaintext, "E2EE_SINGLE_TAP_SECRET_PAYLOAD_4422")

    // 3. Cancellation and unsupported browser leave WebLocalCrypto & E2eeDeviceManager safely locked
    const webC = new E2eeDeviceManager({
      accountId,
      deviceKeyPair: generateDeviceKeyPair("dev_web_c", { provider }),
      deviceName: "Unsupported Browser",
      platform: "web",
      rpc,
      provider
    })
    const localCryptoC = createWebLocalCryptoController()
    const fallbackRes = await unlockLocalAndE2eeWithPasskeyPrf({
      accountId,
      e2eeManager: webC,
      localCrypto: localCryptoC,
      options: {
        env: { isSecureContext: true, publicKeyCredential: undefined, navigator: {} }
      }
    })
    assert.isFalse(fallbackRes.ok)
    if (!fallbackRes.ok) {
      assert.strictEqual(fallbackRes.reason, "unsupported")
    }
    assert.isFalse(localCryptoC.hasActiveKey())
    assert.strictEqual(webC.getCurrentEpoch(), 0)
  })
})
