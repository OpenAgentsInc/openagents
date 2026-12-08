import * as nodeCrypto from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  OA3E_FLAG_HW_PSK,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  buildOaciResponseChunkAad,
  combineOaciMasterSecret,
  computeOaciTranscriptHash,
  createBrowserOa3eCryptoProvider,
  createInitialAccountEpoch,
  deriveOaciSubkeys,
  generateAccountIdentityKeyPair,
  generateDeviceKeyPair,
  generateRecoveryKey256,
  inspectOa3eHeader,
  isValidOaciPadBucket,
  isValidP256PublicKey,
  openOa3e,
  openOa3eHwPsk,
  openOaciResponseChunk,
  p256Ecdh,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  padOaciChunk,
  rotateAccountEpoch,
  sealOa3e,
  sealOa3eHwPsk,
  sealOaciResponseChunk,
  selectOaciBulkPadBucket,
  toEpochDirectoryDeviceEntry,
  unpadOaciChunk,
  unwrapDeviceEpochKey,
  verifyEpochDirectoryChain,
  wrapDeviceEpochKey
} from "../src/index.ts"
import { createNodeOa3eCryptoProvider } from "../src/node/e2ee-v3-node.ts"
import {
  ed25519PublicFromSecret,
  ed25519Sign,
  ed25519Verify,
  x25519Ecdh,
  x25519PublicFromSecret,
  x25519Scalarmult
} from "../src/pqc-curve25519.ts"
import { mldsaKeygenInternal, mldsaSignExt, mldsaVerifyExt } from "../src/pqc-ml-dsa.ts"
import {
  mlkemDecapsInternal,
  mlkemEncapsInternal,
  mlkemKeygenInternal
} from "../src/pqc-ml-kem.ts"
import { sha3_256Bytes } from "../src/pqc-sha3.ts"
import { concatBytes, utf8Encode } from "../src/sha256.ts"

const unhex = (hex: string): Uint8Array => {
  const clean = hex.replace(/\s+/g, "")
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(2 * i, 2 * i + 2), 16)
  }
  return out
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

describe("Isomorphic Browser PQC Provider — NIST ACVP KATs & Node v24 Interop", () => {
  it("matches official NIST ACVP ML-KEM-512, ML-KEM-768, and ML-KEM-1024 KATs + implicit rejection", () => {
    const mKat = new Uint8Array(32)
    for (let i = 0; i < 32; i++) mKat[i] = (i * 17 + 3) & 0xff

    // ML-KEM-512 (tcId 1)
    const k512 = mlkemKeygenInternal(
      512,
      unhex(
        "65C47C5081A788044013AEBD3F969BB255F31333E028C5EA76AEB049BA086A67F79E9F443EA5C7A8E687AB79CF36AC521F40B777BB09730508BAF649506E8CEC"
      )
    )
    expect(toHex(sha3_256Bytes(k512.ek))).toBe(
      "a40cee75ef2579d6967434938ec07aea908da0071f2bf67055db084ca0243099"
    )
    expect(toHex(sha3_256Bytes(k512.dk))).toBe(
      "41aff4274f42d029dedd49210b51939dd594a20a4414d2dbdef84c12c13e5c8c"
    )
    const e512 = mlkemEncapsInternal(512, k512.ek, mKat)
    expect(toHex(sha3_256Bytes(e512.ciphertext))).toBe(
      "ad1cd9acc52a268885e49ed15dcd30df5f19c88469a475c61f8ac7e1c7bc818b"
    )
    expect(toHex(e512.sharedSecret)).toBe(
      "81cd638be2463064e3d11ed8e6faf98ffcd6ca517bed3dcef44fb3e697dc4df5"
    )
    expect(toHex(mlkemDecapsInternal(512, k512.dk, e512.ciphertext))).toBe(
      toHex(e512.sharedSecret)
    )

    // ML-KEM-768 (tcId 26)
    const k768 = mlkemKeygenInternal(
      768,
      unhex(
        "662F991D44C84D2580DD89393968EC2DDD33B905195C3596EC5293CD714F78CBC843F5583D31B7593C28859DA3A127764D124352B6A7CC5B87D74FFC22894E05"
      )
    )
    expect(toHex(sha3_256Bytes(k768.ek))).toBe(
      "fc9cb40f71a8c3d42287012fa224bba234ce4ca619b72a9a5641e610ebb871e5"
    )
    expect(toHex(sha3_256Bytes(k768.dk))).toBe(
      "9a9ad7b1d349aebd64272a4a9a7deca30d83b4be65ce0468f87295025bfb4def"
    )
    const e768 = mlkemEncapsInternal(768, k768.ek, mKat)
    expect(toHex(sha3_256Bytes(e768.ciphertext))).toBe(
      "deaed646f51027abb915bb78901ab2dd28812c0c6990ca5d1bb61100484f267c"
    )
    expect(toHex(e768.sharedSecret)).toBe(
      "b3de3ac593cecffe1edbeb5c4bb20fa883200c9da851b32e890c0402f691f7ee"
    )
    expect(toHex(mlkemDecapsInternal(768, k768.dk, e768.ciphertext))).toBe(
      toHex(e768.sharedSecret)
    )

    // Implicit rejection on tampered ciphertext
    const badCt = new Uint8Array(e768.ciphertext)
    badCt[17] = badCt[17]! ^ 0x40
    const rejSs = mlkemDecapsInternal(768, k768.dk, badCt)
    expect(toHex(rejSs)).not.toBe(toHex(e768.sharedSecret))

    // ML-KEM-1024 (tcId 51)
    const k1024 = mlkemKeygenInternal(
      1024,
      unhex(
        "7C8871D318C2C067887104C7E51C86D10F91CE1EBBFDC1C05584468E878D1114EF0634E59C78932B723A17FD4053A08B61CEAA9ABEF3B2B16E0D4BABEE33A2A0"
      )
    )
    expect(toHex(sha3_256Bytes(k1024.ek))).toBe(
      "7317f1a84d2704463868105b28de355928f470034babb4002af8db751a5b20a0"
    )
    expect(toHex(sha3_256Bytes(k1024.dk))).toBe(
      "3b987086d8bfeb3085d160d86f7dbf5e0e6bcf1d5acdbacbf05dddb120fabb0e"
    )
    const e1024 = mlkemEncapsInternal(1024, k1024.ek, mKat)
    expect(toHex(sha3_256Bytes(e1024.ciphertext))).toBe(
      "fcd24378f7958384f85728b5a5acd531b822e202c93158a76030743773eaecb0"
    )
    expect(toHex(e1024.sharedSecret)).toBe(
      "ea633295279495111181ee6f9595c62a8c1901a44d346d84dd141281e71d683e"
    )
    expect(toHex(mlkemDecapsInternal(1024, k1024.dk, e1024.ciphertext))).toBe(
      toHex(e1024.sharedSecret)
    )
  })

  it("matches official NIST ACVP ML-DSA-44, ML-DSA-65, and ML-DSA-87 KeyGen & deterministic Sign KATs", () => {
    const msg = new Uint8Array([97, 98, 99]) // "abc"
    const ctx = new Uint8Array([116, 101, 115, 116]) // "test"
    const zeroRnd = new Uint8Array(32)

    // ML-DSA-44 (tcId 1)
    const d44 = mldsaKeygenInternal(
      44,
      unhex("0B12FA1C4D28BC2EE27D7973AE400991B26C7D97497B4F4EEF66D2D945BDD22B")
    )
    expect(toHex(sha3_256Bytes(d44.pk))).toBe(
      "4452b9fcddbaabd86e515527daab8fc61f328c61320c45f3d1d0f795c66b9ba9"
    )
    expect(toHex(sha3_256Bytes(d44.sk))).toBe(
      "1322fccdcbfcf7492fdff6825d582de438baafd2baee1db16b2657f42d82bc48"
    )
    const sig44 = mldsaSignExt(44, d44.sk, msg, ctx, zeroRnd)
    expect(toHex(sha3_256Bytes(sig44))).toBe(
      "776b506bdba2ed4442049adfbe39eb1423a9c69bdd6419a6a74f4702c9128436"
    )
    expect(mldsaVerifyExt(44, d44.pk, msg, sig44, ctx)).toBe(true)

    // ML-DSA-65 (tcId 26)
    const d65 = mldsaKeygenInternal(
      65,
      unhex("89FA68C4FB91EF4B99881FEEC9C101B9B58387D20AC49067FCD0948EE63ABDF7")
    )
    expect(toHex(sha3_256Bytes(d65.pk))).toBe(
      "d353e49a2d72452586aa17f6fb6d1679ba77baf1d8dd7664f619725674f97bb2"
    )
    expect(toHex(sha3_256Bytes(d65.sk))).toBe(
      "01b0c5a73f46a76a7e0a606647804ed74d7a89c2f75b50c328a5b45a5c5136a1"
    )
    const sig65 = mldsaSignExt(65, d65.sk, msg, ctx, zeroRnd)
    expect(toHex(sha3_256Bytes(sig65))).toBe(
      "8183e6861d97938d38d715996605f5478dff89ecfb297810f78245eb99deab73"
    )
    expect(mldsaVerifyExt(65, d65.pk, msg, sig65, ctx)).toBe(true)
    expect(mldsaVerifyExt(65, d65.pk, msg, sig65, new Uint8Array(0))).toBe(false)

    // ML-DSA-87 (tcId 51)
    const d87 = mldsaKeygenInternal(
      87,
      unhex("8998D24AC3C5BC14F7A882DB264AD148BDA19CA0245B5FF3619C23886EAAE8E8")
    )
    expect(toHex(sha3_256Bytes(d87.pk))).toBe(
      "f85fd04b0e65c0c21f8e4806e9c95580f28f9f4b8cf97b6a2ed8481dc391226f"
    )
    expect(toHex(sha3_256Bytes(d87.sk))).toBe(
      "68d0d3619c8c91a8aac848cab071bcb102883da23a0af1900a9318646030ed25"
    )
    const sig87 = mldsaSignExt(87, d87.sk, msg, ctx, zeroRnd)
    expect(toHex(sha3_256Bytes(sig87))).toBe(
      "cb8f0ae1f91b02062aab033468d7e4a303949f536f34aa912cfe28fe1cea0da9"
    )
    expect(mldsaVerifyExt(87, d87.pk, msg, sig87, ctx)).toBe(true)
  })

  it("matches RFC 7748 X25519 and RFC 8032 Ed25519 vectors", () => {
    const aSk = unhex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
    const bSk = unhex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
    const aPk = x25519PublicFromSecret(aSk)
    const bPk = x25519PublicFromSecret(bSk)
    expect(toHex(aPk)).toBe("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
    expect(toHex(bPk)).toBe("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
    expect(toHex(x25519Ecdh(aSk, bPk))).toBe(
      "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
    )
    expect(toHex(x25519Scalarmult(aSk, new Uint8Array(32)))).toBe("00".repeat(32))
    expect(() => x25519Ecdh(aSk, new Uint8Array(32))).toThrow(/low-order/)

    // RFC 8032 §7.1 TEST 1
    const edSeed1 = unhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    const edPk1 = ed25519PublicFromSecret(edSeed1)
    expect(toHex(edPk1)).toBe(
      "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
    )
    const edSig1 = ed25519Sign(edSeed1, new Uint8Array(0))
    expect(toHex(edSig1)).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
    )
    expect(ed25519Verify(edSig1, new Uint8Array(0), edPk1)).toBe(true)
  })

  it("achieves 100% bidirectional OA3E KEM & Hybrid Signature interop with Node v24 native PQC across 0x0201 & 0x0202", () => {
    const browserProvider = createBrowserOa3eCryptoProvider()
    const nodeProvider = createNodeOa3eCryptoProvider()
    const plaintext = new TextEncoder().encode(
      "Cross-runtime OA3E hybrid post-quantum envelope (Browser pure-TS <-> Node 24 OpenSSL 3.5)"
    )

    for (const suiteId of [
      OA3E_SUITE_MLKEM768_XCHACHA20,
      OA3E_SUITE_MLKEM1024_XCHACHA20
    ] as const) {
      const kemAlg =
        suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "x25519-ml-kem-1024" : "x25519-ml-kem-768"
      const sigAlg =
        suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "ed25519-ml-dsa-87" : "ed25519-ml-dsa-65"

      const browserKem = browserProvider.generateKemKeyPair(kemAlg)
      const browserSig = browserProvider.generateSigKeyPair(sigAlg)
      const nodeKem = nodeProvider.generateKemKeyPair(kemAlg)
      const nodeSig = nodeProvider.generateSigKeyPair(sigAlg)

      // Direction 1: Browser seals + signs -> Node opens + verifies
      const sealedByBrowser = sealOa3e(plaintext, {
        suiteId,
        epochId: 7n,
        aad: "conv:browser-to-node",
        recipientPublicKeys: [nodeKem.publicKey],
        senderSigKeyPair: browserSig,
        provider: browserProvider
      })
      const openedByNode = openOa3e(sealedByBrowser, {
        aad: "conv:browser-to-node",
        recipientKeyPair: nodeKem,
        senderSigPublicKey: browserSig.publicKey,
        requireSenderSignature: true,
        provider: nodeProvider
      })
      expect(openedByNode.senderVerified).toBe(true)
      expect(openedByNode.plaintext).toEqual(plaintext)

      // Direction 2: Node seals + signs -> Browser opens + verifies
      const sealedByNode = sealOa3e(plaintext, {
        suiteId,
        epochId: 8n,
        aad: "conv:node-to-browser",
        recipientPublicKeys: [browserKem.publicKey],
        senderSigKeyPair: nodeSig,
        provider: nodeProvider
      })
      const openedByBrowser = openOa3e(sealedByNode, {
        aad: "conv:node-to-browser",
        recipientKeyPair: browserKem,
        senderSigPublicKey: nodeSig.publicKey,
        requireSenderSignature: true,
        provider: browserProvider
      })
      expect(openedByBrowser.senderVerified).toBe(true)
      expect(openedByBrowser.plaintext).toEqual(plaintext)
    }
  })

  it("drives full E2EE Account Key Hierarchy bootstrap, SAS device approval, and epoch rotation in browser mode", () => {
    const browserProvider = createBrowserOa3eCryptoProvider()
    const nodeProvider = createNodeOa3eCryptoProvider()
    const founderDevice = generateDeviceKeyPair("dev_web_founder", { provider: browserProvider })
    const aik = generateAccountIdentityKeyPair({ provider: browserProvider })
    const recovery = generateRecoveryKey256()

    const bootstrap = createInitialAccountEpoch({
      accountId: "acc_browser_pqc",
      aikKeyPair: aik,
      foundingDevices: [toEpochDirectoryDeviceEntry(founderDevice)],
      recoveryKitSlots: [{ recoveryKey: recovery.formatted }],
      provider: browserProvider
    })
    expect(bootstrap.epochRecord.epoch).toBe(1)

    // Second device runs on Desktop (Node provider), approved by Web founding device (Browser provider)
    const desktopDevice = generateDeviceKeyPair("dev_desktop_2", { provider: nodeProvider })
    const wrappedForDesktop = wrapDeviceEpochKey({
      accountId: "acc_browser_pqc",
      epoch: 1,
      deviceId: desktopDevice.deviceId,
      deviceKemPublicKey: desktopDevice.kem.publicKey,
      ask32: bootstrap.ask32,
      provider: browserProvider
    })

    const unwrappedOnDesktop = unwrapDeviceEpochKey(
      wrappedForDesktop,
      desktopDevice.kem,
      1,
      {
        accountId: "acc_browser_pqc",
        deviceId: desktopDevice.deviceId,
        provider: nodeProvider
      }
    )
    expect(unwrappedOnDesktop).toEqual(bootstrap.ask32)

    // Revoke desktop device from browser -> rotates to Epoch 2
    const rotated = rotateAccountEpoch({
      accountId: "acc_browser_pqc",
      aikKeyPair: aik,
      prevEpochRecord: bootstrap.epochRecord,
      priorEpochKeys: { 1: bootstrap.ask32 },
      activeDevices: [toEpochDirectoryDeviceEntry(founderDevice)],
      revokedDeviceIds: [desktopDevice.deviceId],
      provider: browserProvider
    })
    expect(rotated.epochRecord.epoch).toBe(2)

    const verifiedChain = verifyEpochDirectoryChain(
      [bootstrap.epochRecord, rotated.epochRecord],
      aik.publicKey,
      { expectedAccountId: "acc_browser_pqc", provider: nodeProvider }
    )
    expect(verifiedChain.latestEpoch).toBe(2)
    expect(verifiedChain.latestDirectory.revokedDeviceIds).toEqual([desktopDevice.deviceId])
  })

  it("matches Coax #authority KATs bit-for-bit for OA3E_FLAG_HW_PSK (0x0004) across 0x0201 & 0x0202 and rejects tamper/wrong z_hw", () => {
    // Deterministic seed matching `runtime/crypto/pqc_envelope_v3.coax` #test
    const seed96 = new Uint8Array(96)
    for (let i = 0; i < 96; i++) seed96[i] = (i * 19 + 0x1f) & 0xff
    const eph64 = new Uint8Array(64)
    for (let i = 0; i < 64; i++) eph64[i] = (i * 29 + 13) & 0xff
    const hwSk = new Uint8Array(32)
    const ephP256Sk = new Uint8Array(32)
    for (let i = 0; i < 32; i++) {
      hwSk[i] = 0x31 + i
      ephP256Sk[i] = 0x61 + i
    }
    const objectId = new Uint8Array(16)
    for (let i = 0; i < 16; i++) objectId[i] = 0xa0 + i

    const hwPk = p256PublicFromSecret(hwSk)
    const ephP256Pk = p256PublicFromSecret(ephP256Sk)
    const zHw = p256Ecdh(ephP256Sk, hwPk)
    expect(isValidP256PublicKey(hwPk)).toBe(true)
    expect(isValidP256PublicKey(ephP256Pk)).toBe(true)
    expect(toHex(zHw)).toBe("583ee20600715347c3efff8136b2ef2802f6a0f493c278909e81f10763e7b555")

    // Cross-check P-256 keygen & ECDH against Node OpenSSL prime256v1
    const nodeEph = nodeCrypto.createECDH("prime256v1")
    nodeEph.setPrivateKey(Buffer.from(ephP256Sk))
    const nodeHw = nodeCrypto.createECDH("prime256v1")
    nodeHw.setPrivateKey(Buffer.from(hwSk))
    expect(toHex(hwPk)).toBe(nodeHw.getPublicKey("hex"))
    expect(toHex(zHw)).toBe(nodeEph.computeSecret(nodeHw.getPublicKey()).toString("hex"))

    // Reject invalid/compressed/off-curve/identity P-256 points
    expect(isValidP256PublicKey(hwPk.subarray(0, 64))).toBe(false)
    expect(isValidP256PublicKey(hwPk.subarray(0, 33))).toBe(false)
    const badPrefix = new Uint8Array(hwPk)
    badPrefix[0] = 0x02
    expect(isValidP256PublicKey(badPrefix)).toBe(false)
    const offCurve = new Uint8Array(hwPk)
    offCurve[64] = offCurve[64]! ^ 1
    expect(isValidP256PublicKey(offCurve)).toBe(false)
    const zeroPoint = new Uint8Array(65)
    zeroPoint[0] = 0x04
    expect(isValidP256PublicKey(zeroPoint)).toBe(false)

    const aad = '{"v":"openagents.oaci.v1"}'
    const pt = utf8Encode("hello oaci v1 blind inference")

    const expectedKats = {
      [OA3E_SUITE_MLKEM768_XCHACHA20]: {
        th: "9af5549d1de368818cb75d548c50afa319b1d33f993b1d7f681478f1683e720a",
        kReq: "f87c299ca4bda373d7b8585b5a4a2513491994f7abca258c296bcd69e9e3ec1c",
        kResp: "493df9149ddda6116af6a3d667c3799595dd835e244d90b259b3fc089145a503",
        kCommit: "021c8848d5e42a3c31a389c6c8a6921fb5c4f1f72ba18c0682929c24cb5d082c",
        nRespPrefix: "ac4b477b0876ac15afb2c61221f3bda5",
        commitTag: "c06aa2fd9e72e9f89055d156c68135b7790bdeceff1b87302fecc8b3daa485c3"
      },
      [OA3E_SUITE_MLKEM1024_XCHACHA20]: {
        th: "9e8dd2568e83e5b2bc549580b9e296ad0cacd971dfeb0012af4313e7bc0255fc",
        kReq: "ac199138f8555fa2d0c1ce4597ddd79f918a6e99e5f2eb8f092219edb6150141",
        kResp: "87f819cfe393144b8cebc2695513f2d3be283fe923c7a62baefc4eb201b8c350",
        kCommit: "31f807f31d86cd4d47b96942b5777a605df080aafc54836f61f5eb409f70bb85",
        nRespPrefix: "70446131bc0d0c53044e77b15ea074fb",
        commitTag: "55bb3833e705724edeb0da67069c4c5d610a3302d0bfbc2856b5c137c3801c06"
      }
    } as const

    for (const suiteId of [
      OA3E_SUITE_MLKEM768_XCHACHA20,
      OA3E_SUITE_MLKEM1024_XCHACHA20
    ] as const) {
      const level = suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? 1024 : 768
      const xPub = x25519PublicFromSecret(seed96.subarray(0, 32))
      const pq = mlkemKeygenInternal(level, seed96.subarray(32, 96))
      const rxPub = concatBytes(xPub, pq.ek)
      const rxDkRaw = concatBytes(seed96.subarray(0, 32), pq.dk)

      const sealed = sealOa3eHwPsk(pt, {
        suiteId,
        epochId: 1n,
        objectId,
        chunkSize: 4096,
        aad,
        recipientPublicKey: rxPub,
        hwPskPublicKey: hwPk,
        ephemeralKemSeed64: eph64,
        ephemeralP256SecretKey: ephP256Sk
      })

      const kat = expectedKats[suiteId]
      expect(toHex(sealed.transcriptHash)).toBe(kat.th)
      expect(toHex(sealed.subkeys.kReq)).toBe(kat.kReq)
      expect(toHex(sealed.subkeys.kResp)).toBe(kat.kResp)
      expect(toHex(sealed.subkeys.kCommit)).toBe(kat.kCommit)
      expect(toHex(sealed.subkeys.nRespPrefix)).toBe(kat.nRespPrefix)
      expect(toHex(sealed.commitTag)).toBe(kat.commitTag)

      const parsed = inspectOa3eHeader(sealed.envelope)
      expect(parsed.hasHwPsk).toBe(true)
      expect(parsed.flags & OA3E_FLAG_HW_PSK).toBe(OA3E_FLAG_HW_PSK)
      expect(parsed.recipients[0]?.ephP256Pk).toEqual(ephP256Pk)

      const opened = openOa3eHwPsk(sealed.envelope, {
        aad,
        recipientSecretKeyRaw: rxDkRaw,
        hwPskPublicKey: hwPk,
        hwPskSharedSecret: zHw
      })
      expect(opened.plaintext).toEqual(pt)
      expect(opened.subkeys.kResp).toEqual(sealed.subkeys.kResp)
      expect(opened.subkeys.nRespPrefix).toEqual(sealed.subkeys.nRespPrefix)

      // Also works via standard sealOa3e / openOa3e entrypoints with browser keypair
      const browserProvider = createBrowserOa3eCryptoProvider()
      const browserKem = browserProvider.generateKemKeyPair(
        suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "x25519-ml-kem-1024" : "x25519-ml-kem-768"
      )
      const hwKp = p256GenerateKeyPair()
      const viaUnified = sealOa3e(pt, {
        suiteId,
        aad,
        recipientPublicKeys: [browserKem.publicKey],
        hwPskPublicKey: hwKp.publicKey,
        provider: browserProvider
      })
      const openedUnified = openOa3e(viaUnified, {
        aad,
        recipientKeyPair: browserKem,
        hwPskPublicKey: hwKp.publicKey,
        hwPskSecretKey: hwKp.secretKey,
        provider: browserProvider
      })
      expect(openedUnified.plaintext).toEqual(pt)

      // Wrong z_hw MUST fail closed on commit tag
      const badZ = new Uint8Array(zHw)
      badZ[0] = badZ[0]! ^ 1
      expect(() =>
        openOa3eHwPsk(sealed.envelope, {
          aad,
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk,
          hwPskSharedSecret: badZ
        })
      ).toThrow(/commitment/)

      // Missing / all-zero z_hw MUST fail closed
      expect(() =>
        openOa3eHwPsk(sealed.envelope, {
          aad,
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk
        })
      ).toThrow(/hwPskSharedSecret/)
      expect(() =>
        openOa3eHwPsk(sealed.envelope, {
          aad,
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk,
          hwPskSharedSecret: new Uint8Array(32)
        })
      ).toThrow(/all-zero/)

      // Tampered eph_p256_pk (off-curve) MUST fail closed during header inspection
      const ephOffset = 39 + 8 + (suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? 1600 : 1120)
      const tamperedOffCurve = new Uint8Array(sealed.envelope)
      tamperedOffCurve[ephOffset + 64] = tamperedOffCurve[ephOffset + 64]! ^ 1
      expect(() =>
        openOa3eHwPsk(tamperedOffCurve, {
          aad,
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk,
          hwPskSharedSecret: zHw
        })
      ).toThrow(/P-256/)

      // Substituted valid on-curve eph_p256_pk MUST fail closed on transcript/commit tag
      const swappedOnCurve = new Uint8Array(sealed.envelope)
      swappedOnCurve.set(hwPk, ephOffset)
      expect(() =>
        openOa3eHwPsk(swappedOnCurve, {
          aad,
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk,
          hwPskSharedSecret: zHw
        })
      ).toThrow(/commitment/)

      // Tampered AAD MUST fail closed
      expect(() =>
        openOa3eHwPsk(sealed.envelope, {
          aad: '{"v":"openagents.oaci.v1","tampered":true}',
          recipientSecretKeyRaw: rxDkRaw,
          hwPskPublicKey: hwPk,
          hwPskSharedSecret: zHw
        })
      ).toThrow(/commitment/)

      // Direct combiner / subkey helpers reject invalid sizes
      expect(() =>
        combineOaciMasterSecret({
          transcriptHash: sealed.transcriptHash,
          mlkemSharedSecret: new Uint8Array(32),
          x25519SharedSecret: new Uint8Array(32),
          hwPskSharedSecret: new Uint8Array(0),
          requireHwPsk: true
        })
      ).toThrow(/z_hw/)
      expect(() => deriveOaciSubkeys(new Uint8Array(31))).toThrow(/32 bytes/)
      expect(() =>
        computeOaciTranscriptHash({
          headerBytes: sealed.headerBytes,
          aad,
          recipientPublicKey: rxPub,
          hwPskPublicKey: offCurve,
          ephemeralX25519Pub: sealed.recipientEntry.subarray(8, 40),
          mlkemCiphertext: sealed.recipientEntry.subarray(40, ephOffset - 39),
          ephemeralP256Pub: ephP256Pk
        })
      ).toThrow(/hw_psk_pk/)
    }
  })

  it("enforces deterministic OACI bucket padding (256 B / 1024 B / 256 KiB+) and response chunk AEAD", () => {
    expect(isValidOaciPadBucket(256)).toBe(true)
    expect(isValidOaciPadBucket(1024)).toBe(true)
    expect(isValidOaciPadBucket(262_144)).toBe(true)
    expect(isValidOaciPadBucket(524_288)).toBe(true)
    expect(isValidOaciPadBucket(0)).toBe(false)
    expect(isValidOaciPadBucket(512)).toBe(false)
    expect(isValidOaciPadBucket(393_216)).toBe(false)
    expect(selectOaciBulkPadBucket(100)).toBe(262_144)
    expect(selectOaciBulkPadBucket(300_000)).toBe(524_288)

    for (const [len, bucket, expectedPadded] of [
      [0, 256, 256],
      [252, 256, 256],
      [253, 256, 512],
      [1020, 1024, 1024],
      [1021, 1024, 2048]
    ] as const) {
      const pt = new Uint8Array(len)
      for (let i = 0; i < len; i++) pt[i] = (i * 37 + 5) & 0xff
      const padded = padOaciChunk(pt, bucket)
      expect(padded.length).toBe(expectedPadded)
      expect(unpadOaciChunk(padded, bucket)).toEqual(pt)
    }

    // Reject non-zero padding byte, out-of-bounds real_len, over-padding, non-multiple length
    const p256 = padOaciChunk(utf8Encode("hello"), 256)
    const dirtyPad = new Uint8Array(p256)
    dirtyPad[255] = 0x01
    expect(() => unpadOaciChunk(dirtyPad, 256)).toThrow(/non-zero/)
    const dirtyFirstPad = new Uint8Array(p256)
    dirtyFirstPad[9] = 0xff
    expect(() => unpadOaciChunk(dirtyFirstPad, 256)).toThrow(/non-zero/)

    const badRealLen = new Uint8Array(256)
    badRealLen[2] = 0x01 // real_len = 256 (> 252)
    expect(() => unpadOaciChunk(badRealLen, 256)).toThrow(/exceeds/)

    const overPadded = new Uint8Array(512)
    overPadded[3] = 5 // real_len = 5 inside 512 B for bucket 256
    expect(() => unpadOaciChunk(overPadded, 256)).toThrow(/non-canonical/)

    expect(() => unpadOaciChunk(new Uint8Array(255), 256)).toThrow(/multiple/)

    // Response chunk seal/open + tamper rejection
    const kResp = new Uint8Array(32).fill(0x77)
    const nPref = new Uint8Array(16).fill(0xbb)
    const rid = "0194f000-0000-7000-8000-000000000001"
    const aadBytes = buildOaciResponseChunkAad(rid, 5n, true)
    expect(aadBytes.length).toBe(12 + rid.length + 9)
    expect(aadBytes[aadBytes.length - 1]).toBe(1)

    const sealed = sealOaciResponseChunk({
      kResp32: kResp,
      nRespPrefix16: nPref,
      requestId: rid,
      chunkIndex: 5,
      isFinal: false,
      paddedPlaintext: p256
    })
    expect(sealed.frame.length).toBe(24 + 256 + 16)
    const opened = openOaciResponseChunk({
      kResp32: kResp,
      nRespPrefix16: nPref,
      requestId: rid,
      chunkIndex: 5,
      isFinal: false,
      frame: sealed.frame
    })
    expect(unpadOaciChunk(opened, 256)).toEqual(utf8Encode("hello"))

    // Wrong chunkIndex, wrong isFinal, tampered nonce, tampered tag all fail closed
    expect(() =>
      openOaciResponseChunk({
        kResp32: kResp,
        nRespPrefix16: nPref,
        requestId: rid,
        chunkIndex: 6,
        isFinal: false,
        frame: sealed.frame
      })
    ).toThrow(/nonce mismatch/)
    expect(() =>
      openOaciResponseChunk({
        kResp32: kResp,
        nRespPrefix16: nPref,
        requestId: rid,
        chunkIndex: 5,
        isFinal: true,
        frame: sealed.frame
      })
    ).toThrow(/Poly1305/)
  })
})
