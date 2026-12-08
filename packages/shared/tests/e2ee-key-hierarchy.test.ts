import { describe, expect, it } from "vitest"
import {
  computeDeviceSasCode,
  createInitialAccountEpoch,
  deriveConversationDek,
  deriveTurnStreamKey,
  encodeDeviceApprovalQrPayload,
  formatRecoveryKey256,
  generateAccountIdentityKeyPair,
  generateDeviceKeyPair,
  generateRecoveryKey256,
  openEpochHistoryBox,
  parseRecoveryKey256,
  rotateAccountEpoch,
  signDeviceApproval,
  toEpochDirectoryDeviceEntry,
  unwrapAccountKeysFromPasskeyPrf,
  unwrapAccountKeysFromRecoveryKey,
  unwrapDeviceEpochKey,
  verifyDeviceApproval,
  verifyDeviceApprovalQrPayload,
  verifyEpochDirectoryChain,
  wrapAccountKeysForPasskeyPrf,
  wrapAccountKeysForRecoveryKey
} from "../src/e2ee-key-hierarchy.ts"
import {
  bytesToBase64,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  randomBytes
} from "../src/e2ee-v3.ts"
import { createNodeOa3eCryptoProvider } from "../src/node/e2ee-v3-node.ts"

const provider = createNodeOa3eCryptoProvider()

describe("Wave E4: 4-Level Hybrid PQ Key Hierarchy & Onboarding", () => {
  it("computes deterministic 6-digit SAS codes and signs/verifies Path B QR pairing payloads", () => {
    const accountId = "acct_sas_demo"
    const iosDk = generateDeviceKeyPair("dev_ios_c", { provider })
    const sas1 = computeDeviceSasCode(iosDk.kem.publicKey, iosDk.sig.publicKey, accountId)
    const sas2 = computeDeviceSasCode(iosDk.kem.publicKey, iosDk.sig.publicKey, accountId)
    expect(sas1).toMatch(/^\d{3}-\d{3}$/)
    expect(sas1).toBe(sas2)

    // Different account produces a different SAS binding
    const otherSas = computeDeviceSasCode(iosDk.kem.publicKey, iosDk.sig.publicKey, "acct_other")
    expect(otherSas).not.toBe(sas1)

    const nowMs = 1_700_000_000_000
    const { qrString, payload } = encodeDeviceApprovalQrPayload({
      accountId,
      deviceKeyPair: iosDk,
      name: "iPhone 17 Pro",
      platform: "ios",
      nowMs,
      ttlMs: 60_000,
      provider
    })
    expect(payload.sasCode).toBe(sas1)

    const verified = verifyDeviceApprovalQrPayload(qrString, {
      expectedAccountId: accountId,
      expectedSasCode: sas1,
      nowMs: nowMs + 10_000,
      provider
    })
    expect(verified.deviceId).toBe("dev_ios_c")
    expect(verified.sasCode).toBe(sas1)

    // Wrong SAS fails
    expect(() =>
      verifyDeviceApprovalQrPayload(qrString, {
        expectedAccountId: accountId,
        expectedSasCode: sas1 === "000-000" ? "000-001" : "000-000",
        nowMs: nowMs + 10_000,
        provider
      })
    ).toThrow(/SAS code verification failed/)

    // Expired QR fails
    expect(() =>
      verifyDeviceApprovalQrPayload(qrString, {
        expectedAccountId: accountId,
        nowMs: nowMs + 120_000,
        provider
      })
    ).toThrow(/expired/)

    // Hybrid device approval signature round-trip
    const aik = generateAccountIdentityKeyPair({ provider })
    const statement = {
      accountId,
      deviceId: iosDk.deviceId,
      kemPublicKeyB64: bytesToBase64(iosDk.kem.publicKey),
      sigPublicKeyB64: bytesToBase64(iosDk.sig.publicKey),
      approvedByDeviceId: "dev_mac_a",
      epoch: 1
    }
    const sig = signDeviceApproval(statement, aik, provider)
    expect(verifyDeviceApproval(statement, aik.publicKey, sig, aik.algorithm, provider)).toBe(true)
    expect(
      verifyDeviceApproval({ ...statement, epoch: 2 }, aik.publicKey, sig, aik.algorithm, provider)
    ).toBe(false)
  })

  it("rotates epochs 1 -> 2 -> 3 with EpochHistoryBox, verifies full & anchored chains, and rejects rollback or rogue device injection", () => {
    const accountId = "acct_chain_test"
    const aik = generateAccountIdentityKeyPair({ provider })
    const mac = generateDeviceKeyPair("dev_mac", { provider })
    const webB = generateDeviceKeyPair("dev_web_b", { provider })
    const iosC = generateDeviceKeyPair("dev_ios_c", { provider })
    const rogue = generateDeviceKeyPair("dev_rogue", { provider })
    const prfOutput = randomBytes(32)
    const rk = generateRecoveryKey256()

    const e1 = createInitialAccountEpoch({
      accountId,
      aikKeyPair: aik,
      foundingDevices: [
        toEpochDirectoryDeviceEntry(mac),
        toEpochDirectoryDeviceEntry(webB),
        toEpochDirectoryDeviceEntry(iosC)
      ],
      passkeyPrfSlots: [{ credentialId: "cred_1", prfOutput32: prfOutput }],
      recoveryKitSlots: [{ recoveryKey: rk.formatted }],
      provider
    })

    // Unwrap ASK_1 for Mac, Web B, iOS C
    const macBundle1 = e1.bundles.find((b) => b.targetId === "dev:dev_mac")!
    const unwrappedAsk1 = unwrapDeviceEpochKey(macBundle1.wrappedKeyEnvelopeB64, mac.kem, 1, {
      accountId,
      deviceId: "dev_mac",
      provider
    })
    expect(Buffer.from(unwrappedAsk1).equals(Buffer.from(e1.ask32))).toBe(true)

    // Rotate 1 -> 2 revoking webB
    const e2 = rotateAccountEpoch({
      accountId,
      aikKeyPair: aik,
      prevEpochRecord: e1.epochRecord,
      priorEpochKeys: new Map([[1, e1.ask32]]),
      activeDevices: [toEpochDirectoryDeviceEntry(mac), toEpochDirectoryDeviceEntry(iosC)],
      revokedDeviceIds: ["dev_web_b"],
      recoveryKitSlots: [{ recoveryKey: rk.formatted }],
      provider
    })
    expect(e2.bundles.some((b) => b.targetId === "dev:dev_web_b")).toBe(false)
    expect(e2.epochRecord.epochHistoryBoxEnc).toBeDefined()

    // Rotate 2 -> 3
    const e3 = rotateAccountEpoch({
      accountId,
      aikKeyPair: aik,
      prevEpochRecord: e2.epochRecord,
      priorEpochKeys: new Map([
        [1, e1.ask32],
        [2, e2.ask32]
      ]),
      activeDevices: [toEpochDirectoryDeviceEntry(mac), toEpochDirectoryDeviceEntry(iosC)],
      revokedDeviceIds: [],
      provider
    })

    // Full chain verification succeeds
    const verified = verifyEpochDirectoryChain(
      [e1.epochRecord, e2.epochRecord, e3.epochRecord],
      aik.publicKey,
      { expectedAccountId: accountId, provider }
    )
    expect(verified.latestEpoch).toBe(3)
    expect(verified.latestDirectory.revokedDeviceIds).toEqual(["dev_web_b"])

    // Anchored catchup (iOS C catching up from Epoch 1 -> 3) succeeds
    const anchored = verifyEpochDirectoryChain([e2.epochRecord, e3.epochRecord], aik.publicKey, {
      expectedAccountId: accountId,
      anchor: { epoch: 1, epochHash: e1.epochRecord.epochHash, minWriteEpoch: 1 },
      provider
    })
    expect(anchored.latestEpoch).toBe(3)

    // iOS C unwraps ASK_3 and opens EpochHistoryBox for O(1) access to ASK_1 and ASK_2
    const iosBundle3 = e3.bundles.find((b) => b.targetId === "dev:dev_ios_c")!
    const iosAsk3 = unwrapDeviceEpochKey(iosBundle3.wrappedKeyEnvelopeB64, iosC.kem, 3, {
      accountId,
      deviceId: "dev_ios_c",
      provider
    })
    expect(Buffer.from(iosAsk3).equals(Buffer.from(e3.ask32))).toBe(true)

    const history = openEpochHistoryBox(e3.epochRecord.epochHistoryBoxEnc!, iosAsk3, {
      accountId,
      expectedEpoch: 3
    })
    expect(Buffer.from(history.get(1)!).equals(Buffer.from(e1.ask32))).toBe(true)
    expect(Buffer.from(history.get(2)!).equals(Buffer.from(e2.ask32))).toBe(true)

    // Level 4 conversation DEK & per-turn stream key derivation
    const cdek = deriveConversationDek(iosAsk3, "conv_1", 3)
    const streamKey1 = deriveTurnStreamKey(cdek, "turn_1")
    const streamKey2 = deriveTurnStreamKey(cdek, "turn_2")
    expect(cdek).toHaveLength(32)
    expect(streamKey1).toHaveLength(32)
    expect(Buffer.from(streamKey1).equals(Buffer.from(streamKey2))).toBe(false)

    // Negative: server rollback / skipped epoch rejected
    expect(() =>
      verifyEpochDirectoryChain([e1.epochRecord, e3.epochRecord], aik.publicKey, { provider })
    ).toThrow(/discontinuity|rollback/)

    // Negative: tampered prevEpochHash rejected
    expect(() =>
      verifyEpochDirectoryChain(
        [e1.epochRecord, { ...e2.epochRecord, prevEpochHash: "0".repeat(64) }],
        aik.publicKey,
        { provider }
      )
    ).toThrow(/prevEpochHash mismatch/)

    // Negative: rogue device injected into EpochDirectory JSON rejected by AIK hybrid signature
    const tamperedDir = JSON.stringify({
      ...e2.directory,
      devices: [...e2.directory.devices, toEpochDirectoryDeviceEntry(rogue)]
    })
    expect(() =>
      verifyEpochDirectoryChain(
        [e1.epochRecord, { ...e2.epochRecord, epochDirectoryJson: tamperedDir }],
        aik.publicKey,
        { provider }
      )
    ).toThrow(/signature verification failed/)

    // Negative: rogue AIK signing Epoch 2 rejected against pinned root AIK
    const rogueAik = generateAccountIdentityKeyPair({ provider })
    const rogueE2 = rotateAccountEpoch({
      accountId,
      aikKeyPair: rogueAik,
      prevEpochRecord: e1.epochRecord,
      priorEpochKeys: new Map([[1, e1.ask32]]),
      activeDevices: [toEpochDirectoryDeviceEntry(rogue)],
      revokedDeviceIds: [],
      provider
    })
    expect(() =>
      verifyEpochDirectoryChain([e1.epochRecord, rogueE2.epochRecord], aik.publicKey, { provider })
    ).toThrow(/AIK public key mismatch/)
  })

  it("wraps and unwraps account keys via Passkey PRF and 256-bit Crockford Recovery Kit (plus CNSA 2.0 ML-DSA-87 / ML-KEM-1024)", () => {
    const accountId = "acct_recovery_cnsa"
    const aik = generateAccountIdentityKeyPair({
      suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
      provider
    })
    expect(aik.algorithm).toBe("ed25519-ml-dsa-87")
    const ask1 = randomBytes(32)

    // Passkey PRF slot
    const prfOutput = randomBytes(32)
    const prfWrapped = wrapAccountKeysForPasskeyPrf({
      prfOutput32: prfOutput,
      accountId,
      epoch: 1,
      ask32: ask1,
      aikKeyPair: aik,
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20
    })
    const prfUnwrapped = unwrapAccountKeysFromPasskeyPrf({
      envelopeB64: prfWrapped,
      prfOutput32: prfOutput,
      accountId,
      expectedEpoch: 1
    })
    expect(Buffer.from(prfUnwrapped.ask32).equals(Buffer.from(ask1))).toBe(true)
    expect(
      Buffer.from(prfUnwrapped.aikKeyPair.publicKey).equals(Buffer.from(aik.publicKey))
    ).toBe(true)

    // Wrong PRF output fails cleanly
    expect(() =>
      unwrapAccountKeysFromPasskeyPrf({
        envelopeB64: prfWrapped,
        prfOutput32: randomBytes(32),
        accountId,
        expectedEpoch: 1
      })
    ).toThrow()

    // 256-bit Recovery Kit Crockford Base32 round-trip + typo checksum check
    const rk = generateRecoveryKey256()
    expect(rk.formatted.startsWith("OA-")).toBe(true)
    expect(formatRecoveryKey256(rk.rawKey32)).toBe(rk.formatted)
    expect(Buffer.from(parseRecoveryKey256(rk.formatted.toLowerCase())).equals(Buffer.from(rk.rawKey32))).toBe(true)

    // Corrupting 1 character fails checksum
    const badChar = rk.formatted.endsWith("0") ? "1" : "0"
    const corrupted = rk.formatted.slice(0, -1) + badChar
    expect(() => parseRecoveryKey256(corrupted)).toThrow(/checksum/)

    const rkWrapped = wrapAccountKeysForRecoveryKey({
      recoveryKey: rk.formatted,
      accountId,
      epoch: 1,
      ask32: ask1,
      aikKeyPair: aik
    })
    const rkUnwrapped = unwrapAccountKeysFromRecoveryKey({
      envelopeB64: rkWrapped,
      recoveryKey: rk.formatted,
      accountId,
      expectedEpoch: 1
    })
    expect(Buffer.from(rkUnwrapped.ask32).equals(Buffer.from(ask1))).toBe(true)
    expect(rkUnwrapped.aikKeyPair.algorithm).toBe("ed25519-ml-dsa-87")
  })
})
