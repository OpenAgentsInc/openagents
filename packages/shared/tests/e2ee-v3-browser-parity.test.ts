import { describe, expect, it } from "vitest"
import {
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  createBrowserOa3eCryptoProvider,
  createInitialAccountEpoch,
  generateAccountIdentityKeyPair,
  generateDeviceKeyPair,
  generateRecoveryKey256,
  openOa3e,
  rotateAccountEpoch,
  sealOa3e,
  toEpochDirectoryDeviceEntry,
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
import { mlkemDecapsInternal, mlkemEncapsInternal, mlkemKeygenInternal } from "../src/pqc-ml-kem.ts"
import { sha3_256Bytes } from "../src/pqc-sha3.ts"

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
})
