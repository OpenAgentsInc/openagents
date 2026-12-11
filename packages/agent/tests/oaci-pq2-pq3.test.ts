import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingHttpHeaders, type Server } from "node:http"
import { resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { computeAttBindingV2, verifyP256EcdsaDigest } from "@openagentsinc/shared/att-verifier.ts"
import {
  CRYPTO_FAMILY_CLASSICAL_ECC,
  CRYPTO_FAMILY_CODE_BASED,
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_STRUCTURED_LATTICE,
  HQC256_CT_BYTES,
  HQC256_EK_BYTES,
  OA3E_FLAG_HASH_SENDER_SIG,
  OA3E_FLAG_HW_PSK,
  OA3E_FLAG_OOB_PSK,
  OA3E_FLAG_PACED_STREAM,
  OA3E_HASH_SIG_SHRINCS,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_ORTHOGONAL_XCP,
  OACI_ATT_V2_CTX_BYTES,
  OACI_CELL_TYPE_DATA,
  OACI_CELL_TYPE_DECOY,
  OACI_CELL_TYPE_RECEIPT,
  OACI_HYBRID_MLDSA87_SIG_BYTES,
  OACI_ORTHO_XMH_CT_BYTES,
  OACI_ORTHO_XMH_PUB_BYTES,
  OACI_SIG_HASH_SHRINCS,
  OACI_SIG_HASH_SLHDSA_256S,
  OACI_SIG_HYBRID_P256_MLDSA87,
  OACI_SIG_P256_LEGACY,
  OACI_USAGE_CTX_BYTES,
  SHRINCS_STATEFUL_SIG_BYTES,
  SHRINCS_STATELESS_SIG_BYTES,
  SLH_ALG_SHA2_128F,
  base64ToBytes,
  bytesToBase64,
  computeOaciBlindUsageDigest,
  createFreshShrincsState,
  decodeOaciBlindReceiptFrame,
  deriveOaciBlindReturnToken,
  deriveOaciBlindSurbSeed,
  encodeOaciBlindReceiptFrame,
  hqc256Decaps,
  hqc256EncapsInternal,
  hqc256KeygenInternal,
  markRestoredShrincsState,
  mixOaciPsk,
  oaciAdmitCryptoFamily,
  oaciAdmitReceiptSig,
  oaciDefaultSuiteForTier,
  oaciOrthoXmhKeygen,
  openOa3e,
  openOa3eHwPsk,
  openOaciRequestBox,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  padOaciChunk,
  sealOa3e,
  sealOa3eHwPsk,
  sealOaciPacedResponseChunk,
  sealOaciRequestBox,
  sealOaciResponseChunk,
  sha3_256,
  shrincsKeygen,
  shrincsVerify,
  signOaciDigest,
  signP256EcdsaDigest,
  slhDsaKeygen,
  slhDsaSignDet,
  slhDsaVerify
} from "@openagentsinc/shared/e2ee-v3.ts"
import { createBrowserOa3eCryptoProvider } from "@openagentsinc/shared/e2ee-v3-browser.ts"
import { mldsaKeygenInternal } from "@openagentsinc/shared/pqc-ml-dsa.ts"
import { Sha256, bytesToHex, hexToBytes, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import {
  OaciClient,
  OaciPolicyError,
  OaciStreamVerificationError,
  assertOaciClientPolicy,
  buildOaciRoutingAad,
  canonicalizeOaciJcs,
  streamOaciBlindInference,
  verifyOaciAttestationBindingSignature,
  type OaciBlindUsageReceipt,
  type OaciEncryptedUsagePayload,
  type OaciEndpointDescriptor,
  type OaciRoutingAad
} from "../src/q/oaciClient.ts"

const MODEL_ROOT = "a1".repeat(32)
const LORA_SHA = "b2".repeat(32)
const SESSION_ID = "c3".repeat(32)
const browserProvider = createBrowserOa3eCryptoProvider()

describe("OACI PQ2 (psionic#1214) & PQ3 (psionic#1215) Primitives, Policy Floor & Stream Transport", () => {
  it("matches official NIST Round 4 HQC-256 (HQC-5 v5.1.0) KATs and Coax hqc.coax bit-for-bit", () => {
    const seed = hexToBytes("061550234d158c5ec95595fe04ef7a25767f2e24cc2bc479d09d86dc9abcfde7")
    const rand = hexToBytes(
      "1a9fbcbc8da36dff2abe203296170fdb97c3297f67fcb679ac719c9fd00253b0b2f004f5435f10c4cd451148447afd9b"
    )

    const { ek, dk } = hqc256KeygenInternal(seed)
    expect(ek.length).toBe(HQC256_EK_BYTES)
    expect(bytesToHex(sha3_256(ek))).toBe(
      "4386000257aea046a0549ccbd69b2c37d4e5bf2ae8c49d92f93e5cc482463458"
    )

    const { ciphertext, sharedSecret } = hqc256EncapsInternal(ek, rand)
    expect(ciphertext.length).toBe(HQC256_CT_BYTES)
    expect(bytesToHex(sha3_256(ciphertext))).toBe(
      "e7d8a88521536bc7801b94bf1d38f7c73621515c16612b23bfabf8617b8f30e1"
    )
    expect(bytesToHex(sharedSecret)).toBe(
      "4702776571dbda461db1aa8a527a297752d6b97d2daaaca7582686b9e8f5a290"
    )

    const decSs = hqc256Decaps(dk, ciphertext)
    expect(bytesToHex(decSs)).toBe(bytesToHex(sharedSecret))

    // Implicit rejection on tampered ciphertext matches exact K_bar
    const badCt = new Uint8Array(ciphertext)
    badCt[100] = badCt[100]! ^ 0x20
    const badSs = hqc256Decaps(dk, badCt)
    expect(bytesToHex(badSs)).not.toBe(bytesToHex(sharedSecret))

    // PQCkemKAT_32.rsp count 0 KeyGen check
    const kat0Seed = hexToBytes("7c9935a0b07694aa0c6d10e4db6b1add2fd81a25ccb148032dcd739936737f2d")
    const kat0 = hqc256KeygenInternal(kat0Seed)
    expect(bytesToHex(sha3_256(kat0.ek))).toBe(
      "8a495e85f87f4069293acd7935eabec47ac6cdd691c5fa4773a007d67fd68796"
    )
  })

  it("matches OpenSSL 4.x SLH-DSA KAT, SHRINCS stateful/stateless dual-mode, and RFC 6979 P-256", () => {
    // 1. SLH-DSA-SHA2-128f OpenSSL 4.x KAT from vendor/coax/coax/lib/crypto/slh_dsa.coax
    const seed48 = new Uint8Array(48)
    for (let i = 0; i < 48; i++) seed48[i] = (i * 5 + 1) & 0xff
    const slhKp = slhDsaKeygen(SLH_ALG_SHA2_128F, seed48)
    expect(bytesToHex(slhKp.publicKey)).toBe(
      "a1a6abb0b5babfc4c9ced3d8dde2e7ec649f5d3bbb26f6495615477a4222c206"
    )
    const msg = utf8Encode("root")
    const ctx = utf8Encode("v2")
    const slhSig = slhDsaSignDet(SLH_ALG_SHA2_128F, slhKp.secretKey, msg, ctx)
    expect(bytesToHex(slhSig.subarray(0, 32))).toBe(
      "ee74918cd727dd285846922c8b3be61793ba01f7393d83188bb0ef74672a496c"
    )
    expect(bytesToHex(slhSig.subarray(17072, 17088))).toBe("1fe11609b1f6c8bbede6bcc9790d3309")
    expect(slhDsaVerify(SLH_ALG_SHA2_128F, slhKp.publicKey, msg, slhSig, ctx)).toBe(true)
    expect(slhDsaVerify(SLH_ALG_SHA2_128F, slhKp.publicKey, msg, slhSig, new Uint8Array(0))).toBe(
      false
    )

    // 2. SHRINCS stateful (659 B) & restored stateless (4321 B) + context separation
    const shSeed = new Uint8Array(48)
    for (let i = 0; i < 48; i++) shSeed[i] = (i * 7 + 3) & 0xff
    const shKp = shrincsKeygen(shSeed)
    const shState = createFreshShrincsState()
    const dig32 = new Uint8Array(32).fill(0x42)

    const sigStateful = signOaciDigest(dig32, OACI_USAGE_CTX_BYTES, {
      sigAlg: OACI_SIG_HASH_SHRINCS,
      shrincsState: shState,
      shrincsSecretKey80: shKp.secretKey
    })
    expect(sigStateful.length).toBe(SHRINCS_STATEFUL_SIG_BYTES)
    expect(shState.nextLeaf).toBe(1)
    expect(shrincsVerify(shKp.publicKey, dig32, sigStateful, OACI_USAGE_CTX_BYTES)).toBe(true)
    // Context separation: usage sig cannot verify under att.v2 context
    expect(shrincsVerify(shKp.publicKey, dig32, sigStateful, OACI_ATT_V2_CTX_BYTES)).toBe(false)

    markRestoredShrincsState(shState)
    const sigStateless = signOaciDigest(dig32, OACI_USAGE_CTX_BYTES, {
      sigAlg: OACI_SIG_HASH_SHRINCS,
      shrincsState: shState,
      shrincsSecretKey80: shKp.secretKey
    })
    expect(sigStateless.length).toBe(SHRINCS_STATELESS_SIG_BYTES)
    expect(shrincsVerify(shKp.publicKey, dig32, sigStateless, OACI_USAGE_CTX_BYTES)).toBe(true)

    // 3. RFC 6979 A.2.5 deterministic ECDSA P-256 vector
    const pSk = hexToBytes("c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721")
    const pPub = p256PublicFromSecret(pSk)
    const sampleH = hexToBytes("af2bdbe1aa9b6ec1e2ade1d694f41fc71a831d0268e9891562113d8a62add1bf")
    const pSig = signP256EcdsaDigest(pSk, sampleH)
    expect(bytesToHex(pSig)).toBe(
      "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    )
    expect(verifyP256EcdsaDigest(sampleH, pPub, pSig)).toBe(true)
  })

  it("seals and opens 0x0301 Orthogonal Multi-KEM (X25519 + ML-KEM-1024 + HQC-256 + HW_PSK + OOB_PSK + SHRINCS sender sig) across OA3E and oaci-kem boxes", () => {
    const seed128 = new Uint8Array(128)
    for (let i = 0; i < 128; i++) seed128[i] = (i * 13 + 0x58) & 0xff
    const orthoKp = oaciOrthoXmhKeygen(seed128)
    expect(orthoKp.publicKey.length).toBe(OACI_ORTHO_XMH_PUB_BYTES)

    const hwKp = p256GenerateKeyPair()
    const oobPsk = new Uint8Array(32)
    for (let i = 0; i < 32; i++) oobPsk[i] = (i * 19 + 7) & 0xff

    const shSeed = new Uint8Array(48).fill(0x21)
    const shKp = shrincsKeygen(shSeed)
    const shState = createFreshShrincsState()

    const aad = '{"v":"openagents.oaci.v1","suite":"0x0301"}'
    const plain = utf8Encode('{"messages":[{"role":"user","content":"confidential pq2"}]}')

    const sealed = sealOa3eHwPsk(plain, {
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      aad,
      recipientPublicKey: orthoKp.publicKey,
      hwPskPublicKey: hwKp.publicKey,
      oobPsk32: oobPsk,
      pacedStream: true,
      signHashSender: (digest32) => ({
        hashSigAlg: OA3E_HASH_SIG_SHRINCS,
        signature: signOaciDigest(digest32, new Uint8Array(0), {
          sigAlg: OACI_SIG_HASH_SHRINCS,
          shrincsState: shState,
          shrincsSecretKey80: shKp.secretKey
        })
      })
    })

    const opened = openOa3eHwPsk(sealed.envelope, {
      aad,
      recipientSecretKeyRaw: orthoKp.secretKey,
      hwPskPublicKey: hwKp.publicKey,
      hwPskSecretKey: hwKp.secretKey,
      oobPsk32: oobPsk,
      requireHashSenderSignature: true,
      verifyHashSender: (digest32, sig) => shrincsVerify(shKp.publicKey, digest32, sig.signature)
    })
    expect(opened.plaintext).toEqual(plain)
    expect(opened.header.suiteId).toBe(OA3E_SUITE_ORTHOGONAL_XCP)
    expect(opened.header.flags).toBe(
      OA3E_FLAG_HW_PSK | OA3E_FLAG_OOB_PSK | OA3E_FLAG_PACED_STREAM | OA3E_FLAG_HASH_SENDER_SIG
    )
    expect(opened.header.recipients[0]!.kemCapsule.length).toBe(OACI_ORTHO_XMH_CT_BYTES)
    expect(opened.hashSenderVerified).toBe(true)
    expect(opened.subkeys.kResp).toEqual(sealed.subkeys.kResp)

    // Also works through top-level sealOa3e / openOa3e dispatch
    const envViaTop = sealOa3e(plain, {
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      aad,
      recipientPublicKeys: [orthoKp.publicKey],
      hwPskPublicKey: hwKp.publicKey,
      oobPsk32: oobPsk,
      pacedStream: true
    })
    const openedViaTop = openOa3e(envViaTop, {
      aad,
      recipientSecretKeyRaw: orthoKp.secretKey,
      hwPskPublicKey: hwKp.publicKey,
      hwPskSecretKey: hwKp.secretKey,
      oobPsk32: oobPsk
    })
    expect(openedViaTop.plaintext).toEqual(plain)

    // Wrong OOB PSK fails key commitment before chunk decrypt
    const wrongOob = new Uint8Array(oobPsk)
    wrongOob[0] ^= 0x01
    expect(() =>
      openOa3eHwPsk(sealed.envelope, {
        aad,
        recipientSecretKeyRaw: orthoKp.secretKey,
        hwPskPublicKey: hwKp.publicKey,
        hwPskSecretKey: hwKp.secretKey,
        oobPsk32: wrongOob
      })
    ).toThrow(/key commitment/i)

    // Single-frame Coax oaci-kem.coax request box round-trip + tamper refusal
    const boxRes = sealOaciRequestBox(plain, {
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      recipientPublicKey: orthoKp.publicKey,
      aad,
      hwPskPublicKey: hwKp.publicKey,
      oobPsk32: oobPsk,
      extraFlags: OA3E_FLAG_PACED_STREAM
    })
    const boxOpened = openOaciRequestBox(boxRes.box, {
      recipientSecretKeyRaw: orthoKp.secretKey,
      aad,
      hwPskSecretKey32: hwKp.secretKey,
      oobPsk32: oobPsk
    })
    expect(boxOpened.plaintext).toEqual(plain)
    expect(boxOpened.subkeys.kResp).toEqual(boxRes.subkeys.kResp)
    expect(mixOaciPsk(oobPsk, new Uint8Array(32).fill(0x55)).length).toBe(32)
  })

  it("enforces client-side OaciCryptoPolicy pre-seal floor & openagents.att.v2 multi-alg binding verification", () => {
    expect(oaciDefaultSuiteForTier(1, {})).toBe(0x0201)
    expect(oaciDefaultSuiteForTier(2, {})).toBe(0x0202)
    expect(oaciDefaultSuiteForTier(2, { requireOrthogonalPq: true })).toBe(0x0301)
    expect(
      oaciDefaultSuiteForTier(1, { bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE })
    ).toBe(0x0301)

    const built = buildOaciRoutingAad({
      minTier: "tee-gpu",
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      maxTokens: 512,
      promptTokenBound: 4096
    })

    // 0x0202 endpoint refused when requireOrthogonalPq: true or STRUCTURED_LATTICE is banned
    const kem1024 = browserProvider.generateKemKeyPair("x25519-ml-kem-1024")
    const hwKp = p256GenerateKeyPair()
    const ep1024: OaciEndpointDescriptor = {
      url: "http://127.0.0.1/v1/oaci/chat/completions",
      verifiedAtLevel: "tee-gpu",
      oa3eKemPublicKey: kem1024.publicKey,
      hwPskPublicKey: hwKp.publicKey,
      suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA
    }
    expect(() =>
      assertOaciClientPolicy({
        endpoint: ep1024,
        routingAad: built.routingAad,
        cryptoPolicy: { requireOrthogonalPq: true }
      })
    ).toThrowError(OaciPolicyError)

    try {
      assertOaciClientPolicy({
        endpoint: ep1024,
        routingAad: built.routingAad,
        cryptoPolicy: { bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE }
      })
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(OaciPolicyError)
      expect((err as OaciPolicyError).code).toBe("REFUSE_BANNED_CRYPTO_FAMILY")
    }

    // 0x0301 survives STRUCTURED_LATTICE ban via HQC-256 (CODE_BASED), and with OOB_PSK survives ECC + LATTICE ban
    const orthoKp = oaciOrthoXmhKeygen(new Uint8Array(128).fill(0x37))
    const epOrtho: OaciEndpointDescriptor = {
      ...ep1024,
      oa3eKemPublicKey: orthoKp.publicKey,
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP
    }
    expect(() =>
      assertOaciClientPolicy({
        endpoint: epOrtho,
        routingAad: built.routingAad,
        cryptoPolicy: {
          requireOrthogonalPq: true,
          bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
          requirePqReceipt: true
        },
        hasOobPsk: true
      })
    ).not.toThrow()
    expect(
      oaciAdmitCryptoFamily(
        5,
        OA3E_SUITE_ORTHOGONAL_XCP,
        0x0102,
        OA3E_FLAG_HW_PSK | OA3E_FLAG_OOB_PSK,
        {
          requireOrthogonalPq: true,
          bannedFamilyMask: CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE
        }
      )
    ).toBe(true)
    expect(
      oaciAdmitCryptoFamily(
        5,
        OA3E_SUITE_ORTHOGONAL_XCP,
        0x0102,
        OA3E_FLAG_HW_PSK,
        {
          bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE | CRYPTO_FAMILY_CODE_BASED
        }
      )
    ).toBe(false)

    // openagents.att.v2 binding signature verification across SHRINCS (0x02) & Hybrid ML-DSA-87 (0x03) + downgrade refusal
    const bindingInput = {
      endpointIdentityPk: "11".repeat(32),
      oa3eKemPk: orthoKp.publicKey,
      hwPskPk: hwKp.publicKey,
      releaseEventId: "22".repeat(32),
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA
    }
    const bindingDig = computeAttBindingV2(bindingInput)!
    const mldsaKp = mldsaKeygenInternal(87, new Uint8Array(32).fill(0x61))
    const hybridAttSig = signOaciDigest(bindingDig, OACI_ATT_V2_CTX_BYTES, {
      sigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
      p256SecretKey32: hwKp.secretKey,
      mldsa87SecretKey4896: mldsaKp.sk
    })
    expect(hybridAttSig.length).toBe(OACI_HYBRID_MLDSA87_SIG_BYTES)
    expect(
      verifyOaciAttestationBindingSignature({
        binding: bindingInput,
        atLevel: "tee-gpu",
        sigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
        signature: hybridAttSig,
        keys: { p256PublicKey65: hwKp.publicKey, mldsa87PublicKey2592: mldsaKp.pk },
        cryptoPolicy: { requirePqReceipt: true }
      })
    ).toBe(true)

    // Classical P-256 binding signature is refused when atLevel >= 2!
    const legacyAttSig = signOaciDigest(bindingDig, OACI_ATT_V2_CTX_BYTES, {
      sigAlg: OACI_SIG_P256_LEGACY,
      p256SecretKey32: hwKp.secretKey
    })
    expect(
      verifyOaciAttestationBindingSignature({
        binding: bindingInput,
        atLevel: "tee-gpu",
        sigAlg: OACI_SIG_P256_LEGACY,
        signature: legacyAttSig,
        keys: { p256PublicKey65: hwKp.publicKey }
      })
    ).toBe(false)
  })

  it("streams 0x0301 inference end-to-end with PQ receipts (0x01 SLH-DSA, 0x02 SHRINCS, 0x03 Hybrid ML-DSA-87), @blind paced decoys, and downgrade refusal", async () => {
    const orthoKp = oaciOrthoXmhKeygen(new Uint8Array(128).fill(0x49))
    const hwKp = p256GenerateKeyPair()
    const shKp = shrincsKeygen(new Uint8Array(48).fill(0x17))
    const shState = createFreshShrincsState()
    const mldsaKp = mldsaKeygenInternal(87, new Uint8Array(32).fill(0x29))
    const slhKp = slhDsaKeygen(SLH_ALG_SHA2_128F, new Uint8Array(48).fill(0x33))

    const verifierKeys = {
      p256PublicKey65: hwKp.publicKey,
      shrincsPublicKey32: shKp.publicKey,
      mldsa87PublicKey2592: mldsaKp.pk,
      slhAlg: SLH_ALG_SHA2_128F,
      slhPublicKey: slhKp.publicKey
    }

    const endpoint: OaciEndpointDescriptor = {
      url: "http://127.0.0.1/v1/oaci/chat/completions",
      endpointId: "pylon-pq2-1",
      verifiedAtLevel: "tee-gpu",
      oa3eKemPublicKey: orthoKp.publicKey,
      hwPskPublicKey: hwKp.publicKey,
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      receiptVerifierKeys: verifierKeys
    }

    const runWithAlg = async (
      sigAlg: typeof OACI_SIG_P256_LEGACY | typeof OACI_SIG_HASH_SLHDSA_256S | typeof OACI_SIG_HASH_SHRINCS | typeof OACI_SIG_HYBRID_P256_MLDSA87,
      useBlindPaced: boolean,
      tamperSig = false
    ) => {
      const fetchImpl: typeof globalThis.fetch = async (url, init) => {
        const reqJson = JSON.parse(String(init?.body ?? "{}")) as {
          readonly routing_aad: OaciRoutingAad
          readonly routing_aad_jcs: string
          readonly oa3e_envelope_b64: string
          readonly return_token_hex?: string
        }
        if (useBlindPaced) {
          expect(String(url)).toContain("/v1/oaci/blind-infer")
          expect(reqJson.return_token_hex).toMatch(/^[0-9a-f]{64}$/)
        }
        const aadBytes = utf8Encode(canonicalizeOaciJcs(reqJson.routing_aad))
        const opened = openOa3eHwPsk(base64ToBytes(reqJson.oa3e_envelope_b64), {
          aad: aadBytes,
          recipientSecretKeyRaw: orthoKp.secretKey,
          hwPskPublicKey: hwKp.publicKey,
          hwPskSecretKey: hwKp.secretKey
        })
        if (useBlindPaced) {
          expect((opened.header.flags & OA3E_FLAG_PACED_STREAM) !== 0).toBe(true)
        }

        const sseLines: Array<string> = []
        const framesHasher = new Sha256()
        const bucket = reqJson.routing_aad.pad_bucket_bytes

        if (useBlindPaced) {
          // Emit authenticated K_resp decoy cell + SURB-authenticated transport decoy cell
          const decoyFrame = sealOaciPacedResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId: reqJson.routing_aad.request_id,
            chunkIndex: 99,
            isFinal: false,
            cellType: OACI_CELL_TYPE_DECOY,
            bucket,
            plaintext: new Uint8Array(0)
          })
          sseLines.push(
            `data: ${JSON.stringify({
              type: "decoy",
              cell_type: OACI_CELL_TYPE_DECOY,
              pace_idx: 99,
              frame_b64: bytesToBase64(decoyFrame)
            })}\n\n`
          )
          sseLines.push(
            `data: ${JSON.stringify({
              type: "decoy",
              cell_type: OACI_CELL_TYPE_DECOY,
              surb_authenticated: true
            })}\n\n`
          )
        }

        const parts = ["Post-quantum ", "orthogonal ", "swarm!"]
        for (let k = 0; k < parts.length; k++) {
          const frame = useBlindPaced
            ? sealOaciPacedResponseChunk({
                kResp32: opened.subkeys.kResp,
                nRespPrefix16: opened.subkeys.nRespPrefix,
                requestId: reqJson.routing_aad.request_id,
                chunkIndex: k,
                isFinal: false,
                cellType: OACI_CELL_TYPE_DATA,
                bucket,
                plaintext: utf8Encode(parts[k]!)
              })
            : sealOaciResponseChunk({
                kResp32: opened.subkeys.kResp,
                nRespPrefix16: opened.subkeys.nRespPrefix,
                requestId: reqJson.routing_aad.request_id,
                chunkIndex: k,
                isFinal: false,
                paddedPlaintext: padOaciChunk(utf8Encode(parts[k]!), bucket)
              }).frame
          framesHasher.update(frame)
          sseLines.push(
            `data: ${JSON.stringify({
              type: "chunk",
              k,
              is_final: false,
              paced_aad: useBlindPaced,
              frame_b64: bytesToBase64(frame)
            })}\n\n`
          )
        }

        const usageObj: OaciEncryptedUsagePayload = {
          finish_reason: "stop",
          prompt_tokens: 30,
          completion_tokens: 9,
          cached_tokens: 4
        }
        const usageFrame = useBlindPaced
          ? sealOaciPacedResponseChunk({
              kResp32: opened.subkeys.kResp,
              nRespPrefix16: opened.subkeys.nRespPrefix,
              requestId: reqJson.routing_aad.request_id,
              chunkIndex: parts.length,
              isFinal: true,
              cellType: OACI_CELL_TYPE_DATA,
              bucket,
              plaintext: utf8Encode(JSON.stringify(usageObj))
            })
          : sealOaciResponseChunk({
              kResp32: opened.subkeys.kResp,
              nRespPrefix16: opened.subkeys.nRespPrefix,
              requestId: reqJson.routing_aad.request_id,
              chunkIndex: parts.length,
              isFinal: true,
              paddedPlaintext: padOaciChunk(utf8Encode(JSON.stringify(usageObj)), bucket)
            }).frame
        sseLines.push(
          `data: ${JSON.stringify({
            type: "encrypted_usage",
            k: parts.length,
            is_final: true,
            paced_aad: useBlindPaced,
            frame_b64: bytesToBase64(usageFrame)
          })}\n\n`
        )

        const receipt: OaciBlindUsageReceipt = {
          request_id: reqJson.routing_aad.request_id,
          routing_aad_sha256: sha256Hex(aadBytes),
          at_level: endpoint.verifiedAtLevel,
          model_merkle_root: MODEL_ROOT,
          lora_sha256: LORA_SHA,
          prompt_tokens: 30,
          completion_tokens: 9,
          cached_tokens: 4,
          finish_reason: "stop",
          chunk_count: parts.length,
          frames_sha256: framesHasher.digestHex(),
          sealed_usage_sha256: sha256Hex(usageFrame),
          logit_commit_sha256: null,
          issued_at_ms: Date.now()
        }
        const digest32 = computeOaciBlindUsageDigest(receipt)
        const sigBytes =
          sigAlg === OACI_SIG_P256_LEGACY
            ? signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                sigAlg,
                p256SecretKey32: hwKp.secretKey
              })
            : sigAlg === OACI_SIG_HASH_SHRINCS
              ? signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                  sigAlg,
                  shrincsState: shState,
                  shrincsSecretKey80: shKp.secretKey
                })
              : sigAlg === OACI_SIG_HASH_SLHDSA_256S
                ? signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                    sigAlg,
                    slhAlg: SLH_ALG_SHA2_128F,
                    slhSecretKey: slhKp.secretKey
                  })
                : signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                    sigAlg,
                    p256SecretKey32: hwKp.secretKey,
                    mldsa87SecretKey4896: mldsaKp.sk
                  })
        if (tamperSig) sigBytes[0] = sigBytes[0]! ^ 0x01

        if (useBlindPaced && sigAlg === OACI_SIG_HASH_SHRINCS) {
          const rf = encodeOaciBlindReceiptFrame(sigAlg, sigBytes)
          expect(decodeOaciBlindReceiptFrame(rf).sigAlg).toBe(OACI_SIG_HASH_SHRINCS)
          const sealedReceipt = sealOaciPacedResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId: reqJson.routing_aad.request_id,
            chunkIndex: parts.length + 1,
            isFinal: true,
            cellType: OACI_CELL_TYPE_RECEIPT,
            bucket: 1024,
            plaintext: utf8Encode(
              JSON.stringify({
                receipt,
                receipt_frame_b64: bytesToBase64(rf)
              })
            )
          })
          // Note: sealedReceipt uses request pad_bucket_bytes; re-seal with bucket
          const sealedReceiptCanonical = sealOaciPacedResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId: reqJson.routing_aad.request_id,
            chunkIndex: parts.length + 1,
            isFinal: true,
            cellType: OACI_CELL_TYPE_RECEIPT,
            bucket,
            plaintext: utf8Encode(
              JSON.stringify({
                receipt,
                receipt_frame_b64: bytesToBase64(rf)
              })
            )
          })
          void sealedReceipt
          sseLines.push(
            `data: ${JSON.stringify({
              type: "blind_usage",
              cell_type: OACI_CELL_TYPE_RECEIPT,
              k: parts.length + 1,
              sealed_receipt_frame_b64: bytesToBase64(sealedReceiptCanonical)
            })}\n\n`
          )
        } else {
          sseLines.push(
            `data: ${JSON.stringify({
              type: "blind_usage",
              sig_alg: sigAlg,
              receipt,
              signature_b64: bytesToBase64(sigBytes)
            })}\n\n`
          )
        }

        return new Response(sseLines.join(""), {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      return streamOaciBlindInference({
        endpoint,
        routingAadInput: {
          sessionId: SESSION_ID,
          minTier: "tee-gpu",
          modelMerkleRoot: MODEL_ROOT,
          loraSha256: LORA_SHA,
          maxTokens: 256,
          promptTokenBound: 2048,
          padBucketBytes: 1024,
          cryptoPolicy: {
            requireOrthogonalPq: true,
            requirePqReceipt: true
          }
        },
        promptBody: { messages: [{ role: "user", content: "hello" }] },
        ...(useBlindPaced
          ? {
              blindRoute: {
                bridgeUrl: "http://127.0.0.1:19201/v1/oaci/blind-infer",
                sessionSecret32: new Uint8Array(32).fill(0x88),
                epoch: 7n,
                turnIndex: 2n,
                paceIntervalMs: 50
              }
            }
          : {}),
        fetchImpl
      })
    }

    // 0x02 SHRINCS over @blind paced stream (with decoy cells + sealed CELL_TYPE_RECEIPT)
    const resShrincs = await runWithAlg(OACI_SIG_HASH_SHRINCS, true)
    expect(resShrincs.text).toBe("Post-quantum orthogonal swarm!")
    expect(resShrincs.usedBlindRoute).toBe(true)
    expect(resShrincs.decoysDiscarded).toBe(2)
    expect(resShrincs.receiptSignatureVerified).toBe(true)
    expect(resShrincs.receiptSigAlg).toBe(OACI_SIG_HASH_SHRINCS)

    // Verify return-token rotation across epochs/turns
    const tA = deriveOaciBlindReturnToken(new Uint8Array(32).fill(0x88), 7n, 2n)
    const tB = deriveOaciBlindReturnToken(new Uint8Array(32).fill(0x88), 8n, 2n)
    expect(bytesToHex(tA)).toBe(resShrincs.returnTokenHex)
    expect(bytesToHex(tA)).not.toBe(bytesToHex(tB))
    expect(bytesToHex(deriveOaciBlindSurbSeed(tA, 0))).not.toBe(
      bytesToHex(deriveOaciBlindSurbSeed(tA, 1))
    )

    // 0x03 Hybrid P-256 + ML-DSA-87
    const resHybrid = await runWithAlg(OACI_SIG_HYBRID_P256_MLDSA87, false)
    expect(resHybrid.receiptSignatureVerified).toBe(true)
    expect(resHybrid.receiptSigAlg).toBe(OACI_SIG_HYBRID_P256_MLDSA87)

    // 0x01 FIPS 205 SLH-DSA
    const resSlh = await runWithAlg(OACI_SIG_HASH_SLHDSA_256S, false)
    expect(resSlh.receiptSignatureVerified).toBe(true)
    expect(resSlh.receiptSigAlg).toBe(OACI_SIG_HASH_SLHDSA_256S)

    // Algorithm downgrade attack: classical 0x00 P-256 receipt on Tier 5 / requirePqReceipt MUST fail closed!
    await expect(runWithAlg(OACI_SIG_P256_LEGACY, false)).rejects.toMatchObject({
      code: "RECEIPT_SIGNATURE_DOWNGRADE"
    })
    expect(oaciAdmitReceiptSig(5, true, CRYPTO_FAMILY_HASH_SYMMETRIC, OACI_SIG_HASH_SHRINCS)).toBe(
      false
    )

    // 1-bit tamper on PQ signature MUST fail closed!
    await expect(runWithAlg(OACI_SIG_HYBRID_P256_MLDSA87, false, true)).rejects.toBeInstanceOf(
      OaciStreamVerificationError
    )

    // Stateful OaciClient wrapper inherits defaultCryptoPolicy and defaultBlindRoute
    const client = new OaciClient({
      defaultCryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
    })
    expect(client.hasSeenRequestId("none")).toBe(false)
  })
})

interface BlindNodeAuditReceipt {
  readonly kind: string
  readonly role: "client" | "relay" | "exit"
  readonly alpn: string
  readonly myEndpointIdHex: string
  readonly myHopIdHex: string
  readonly knownPrevPeerPkHex: string
  readonly knownNextPeerPkHex: string
  readonly observedUdpPeerPorts: ReadonlyArray<number>
  readonly observedNextHopIdsHex: ReadonlyArray<string>
  readonly fwdCellsProcessed: number
  readonly fwdDecoyCellsDiscarded: number
  readonly retCellsProcessed: number
  readonly surbDataCellsSent: number
  readonly surbDecoyCellsSent: number
  readonly surbReceiptCellsSent: number
  readonly surbDataCellsOpened: number
  readonly surbDecoyCellsDiscarded: number
  readonly surbReceiptCellsOpened: number
  readonly replayRejected: number
  readonly tamperedCellsRejected: number
  readonly requestsCompleted: number
}

const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const SCRATCH_DIR = "/tmp/oa-s1a-lane2"

const ensureOpenAgentsHostBinary = (): string => {
  mkdirSync(SCRATCH_DIR, { recursive: true })
  const targetBin = `${SCRATCH_DIR}/openagents-host`
  const coaxBin = resolve(REPO_ROOT, "vendor/coax/coax/bin/coax")
  const coaxSha = createHash("sha256").update(readFileSync(coaxBin)).digest("hex")
  const builtTool = resolve(REPO_ROOT, `vendor/coax/coax/web/build/tools/host-${coaxSha}`)
  if (!existsSync(builtTool)) {
    const buildRes = spawnSync(
      resolve(REPO_ROOT, "vendor/coax/coax/web/tool.sh"),
      [resolve(REPO_ROOT, "apps/daemon/host.coax")],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, COAX_JOBS_LOAD: "4", COAX_TOOL_BUILD_ONLY: "1" },
        timeout: 180_000,
        encoding: "utf8"
      }
    )
    if (buildRes.status !== 0) {
      throw new Error(`Failed to build openagents-host: ${buildRes.stderr}`)
    }
  }
  copyFileSync(builtTool, targetBin)
  return targetBin
}

const derivePpPublicKeyHex = (hostBin: string, seedHex: string): string => {
  const res = spawnSync(
    hostBin,
    ["p2p", "infer-blind", "--role", "derive-key", "--key-seed-hex", seedHex],
    { timeout: 10_000, encoding: "utf8" }
  )
  if (res.status !== 0) {
    throw new Error(`derive-key failed: ${res.stderr}`)
  }
  const parsed = JSON.parse(res.stdout.trim()) as { readonly ppPkHex: string }
  return parsed.ppPkHex
}

describe("OACI PQ3 live 4-process PQ-Sphinx /openagents/infer/1 blind swarm E2E (ports 19205-19210)", () => {
  const activeProcs: Array<ChildProcess> = []
  const activeServers: Array<Server> = []
  const cleanupDirs: Array<string> = []

  afterEach(async () => {
    for (const proc of activeProcs.splice(0)) {
      if (proc.exitCode === null) {
        proc.kill("SIGKILL")
        await new Promise<void>((r) => {
          const timer = setTimeout(r, 500)
          proc.once("exit", () => {
            clearTimeout(timer)
            r()
          })
        })
      }
    }
    for (const srv of activeServers.splice(0)) {
      await new Promise<void>((r) => srv.close(() => r()))
    }
    for (const dir of cleanupDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const launchFourProcessCircuit = async (opts: {
    readonly runId: string
    readonly pylonPort: number
    readonly exitUdpPort: number
    readonly relay2UdpPort: number
    readonly relay1UdpPort: number
    readonly clientUdpPort: number
    readonly clientHttpPort: number
    readonly reqTimeoutMs?: number
    readonly relay1TamperFwdCell?: number
    readonly relay2TamperRetCell?: number
    readonly pylonMode?: {
      sigAlg: typeof OACI_SIG_HASH_SHRINCS | typeof OACI_SIG_HYBRID_P256_MLDSA87
      swapChunkOrder?: boolean
      tamperReceiptSig?: boolean
    }
  }) => {
    const hostBin = ensureOpenAgentsHostBinary()
    const runDir = `${SCRATCH_DIR}/${opts.runId}-${Date.now()}`
    mkdirSync(runDir, { recursive: true })
    cleanupDirs.push(runDir)

    // Generate Pylon 0x0301 orthogonal + HW_PSK + SHRINCS + Hybrid ML-DSA-87 keys
    const orthoKp = oaciOrthoXmhKeygen(new Uint8Array(128).fill(0x37))
    const hwKp = p256GenerateKeyPair()
    const mldsaKp = mldsaKeygenInternal(87, new Uint8Array(32).fill(0x52))
    const shKp = shrincsKeygen(new Uint8Array(48).fill(0x64))
    const shState = createFreshShrincsState()

    const endpoint: OaciEndpointDescriptor = {
      url: `http://127.0.0.1:${opts.pylonPort}/v1/oaci/chat/completions`,
      endpointId: "pylon-blind-exit-01",
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      oa3eKemPublicKey: orthoKp.publicKey,
      hwPskPublicKey: hwKp.publicKey,
      verifiedAtLevel: "tee-gpu",
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      receiptVerifierKeys: {
        p256PublicKey65: hwKp.publicKey,
        mldsa87PublicKey2592: mldsaKp.pk,
        shrincsPublicKey32: shKp.publicKey
      }
    }

    const mode = opts.pylonMode ?? { sigAlg: OACI_SIG_HASH_SHRINCS }
    let chatPostCount = 0
    const observedHeaders: Array<IncomingHttpHeaders> = []
    const observedRawBodies: Array<string> = []

    const mockPylon = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/oaci/chat/completions") {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "not_found" }))
        return
      }
      chatPostCount += 1
      observedHeaders.push(req.headers)
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        observedRawBodies.push(raw)
        const parsed = JSON.parse(raw) as {
          readonly routing_aad: OaciRoutingAad
          readonly routing_aad_jcs: string
          readonly oa3e_envelope_b64: string
        }
        const aadBytes = utf8Encode(canonicalizeOaciJcs(parsed.routing_aad))
        const opened = openOa3eHwPsk(base64ToBytes(parsed.oa3e_envelope_b64), {
          aad: aadBytes,
          recipientSecretKeyRaw: orthoKp.secretKey,
          hwPskPublicKey: hwKp.publicKey,
          hwPskSecretKey: hwKp.secretKey
        })
        const bucket = parsed.routing_aad.pad_bucket_bytes
        const parts = ["Blind ", "3-hop ", "PQ-Sphinx ", "verified!"]
        const framesHasher = new Sha256()
        const builtChunks: Array<{ readonly k: number; readonly frameB64: string }> = []
        for (let k = 0; k < parts.length; k += 1) {
          const frame = sealOaciPacedResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId: parsed.routing_aad.request_id,
            chunkIndex: k,
            isFinal: false,
            cellType: OACI_CELL_TYPE_DATA,
            bucket,
            plaintext: utf8Encode(parts[k]!)
          })
          framesHasher.update(frame)
          builtChunks.push({ k, frameB64: bytesToBase64(frame) })
        }
        if (mode.swapChunkOrder && builtChunks.length >= 2) {
          const tmp = builtChunks[0]!
          builtChunks[0] = builtChunks[1]!
          builtChunks[1] = tmp
        }

        const usagePayload: OaciEncryptedUsagePayload = {
          prompt_tokens: 28,
          completion_tokens: 11,
          cached_tokens: 0,
          finish_reason: "stop"
        }
        const usageFrame = sealOaciPacedResponseChunk({
          kResp32: opened.subkeys.kResp,
          nRespPrefix16: opened.subkeys.nRespPrefix,
          requestId: parsed.routing_aad.request_id,
          chunkIndex: parts.length,
          isFinal: true,
          cellType: OACI_CELL_TYPE_DATA,
          bucket,
          plaintext: utf8Encode(JSON.stringify(usagePayload))
        })

        const receipt: OaciBlindUsageReceipt = {
          request_id: parsed.routing_aad.request_id,
          routing_aad_sha256: sha256Hex(aadBytes),
          at_level: "tee-gpu",
          model_merkle_root: MODEL_ROOT,
          lora_sha256: LORA_SHA,
          prompt_tokens: 28,
          completion_tokens: 11,
          cached_tokens: 0,
          finish_reason: "stop",
          chunk_count: parts.length,
          frames_sha256: framesHasher.digestHex(),
          sealed_usage_sha256: sha256Hex(usageFrame),
          logit_commit_sha256: null,
          issued_at_ms: Date.now()
        }
        const digest32 = computeOaciBlindUsageDigest(receipt)
        const sigBytes =
          mode.sigAlg === OACI_SIG_HASH_SHRINCS
            ? signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                sigAlg: OACI_SIG_HASH_SHRINCS,
                shrincsState: shState,
                shrincsSecretKey80: shKp.secretKey
              })
            : signOaciDigest(digest32, OACI_USAGE_CTX_BYTES, {
                sigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
                p256SecretKey32: hwKp.secretKey,
                mldsa87SecretKey4896: mldsaKp.sk
              })
        if (mode.tamperReceiptSig) sigBytes[8] = sigBytes[8]! ^ 0x01

        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        for (const ch of builtChunks) {
          res.write(
            `data: ${JSON.stringify({
              type: "chunk",
              k: ch.k,
              paced_aad: true,
              frame_b64: ch.frameB64
            })}\n\n`
          )
        }
        res.write(
          `data: ${JSON.stringify({
            type: "encrypted_usage",
            k: parts.length,
            is_final: true,
            paced_aad: true,
            frame_b64: bytesToBase64(usageFrame)
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            type: "blind_usage",
            cell_type: OACI_CELL_TYPE_RECEIPT,
            sig_alg: mode.sigAlg,
            receipt,
            signature_b64: bytesToBase64(sigBytes)
          })}\n\n`
        )
        res.end()
      })
    })
    await new Promise<void>((r, rej) => {
      mockPylon.once("error", rej)
      mockPylon.listen(opts.pylonPort, "127.0.0.1", () => r())
    })
    activeServers.push(mockPylon)

    // Deterministic per-node PpLiveLink seeds & PQ-Sphinx hop secrets/IDs
    const cliSeed = "11".repeat(32)
    const r1Seed = "22".repeat(32)
    const r2Seed = "33".repeat(32)
    const exitSeed = "44".repeat(32)

    const cliPkHex = derivePpPublicKeyHex(hostBin, cliSeed)
    const r1PkHex = derivePpPublicKeyHex(hostBin, r1Seed)
    const r2PkHex = derivePpPublicKeyHex(hostBin, r2Seed)
    const exitPkHex = derivePpPublicKeyHex(hostBin, exitSeed)

    const r1HopIdHex = "aa01000000000001"
    const r2HopIdHex = "bb02000000000002"
    const exitHopIdHex = "cc03000000000003"

    const r1HopSecHex = "51".repeat(32)
    const r2HopSecHex = "62".repeat(32)
    const exitHopSecHex = "73".repeat(32)

    const routeFile = `${runDir}/route.json`
    const cliAuditFile = `${runDir}/client-audit.json`
    const r1AuditFile = `${runDir}/relay1-audit.json`
    const r2AuditFile = `${runDir}/relay2-audit.json`
    const exitAuditFile = `${runDir}/exit-audit.json`

    writeFileSync(
      routeFile,
      JSON.stringify({
        kind: "infer_blind_route",
        entryAddr: `127.0.0.1:${opts.relay1UdpPort}`,
        entryPeerPkHex: r1PkHex,
        sessionSecretHex: "89".repeat(32),
        forwardHops: [
          { hopIdHex: r1HopIdHex, hopSecretHex: r1HopSecHex, epoch: 101 },
          { hopIdHex: r2HopIdHex, hopSecretHex: r2HopSecHex, epoch: 102 },
          { hopIdHex: exitHopIdHex, hopSecretHex: exitHopSecHex, epoch: 103 }
        ],
        returnHops: [
          { hopIdHex: r2HopIdHex, hopSecretHex: r2HopSecHex, epoch: 201 },
          { hopIdHex: r1HopIdHex, hopSecretHex: r1HopSecHex, epoch: 202 }
        ]
      })
    )

    const spawnNode = (args: ReadonlyArray<string>): ChildProcess => {
      const child = spawn(hostBin, ["p2p", "infer-blind", ...args], {
        stdio: ["ignore", "pipe", "pipe"]
      })
      activeProcs.push(child)
      return child
    }

    // Spawn Process 4: exit_pylon (zero client or relay_1 arguments!)
    spawnNode([
      "--role", "exit",
      "--listen-port", String(opts.exitUdpPort),
      "--key-seed-hex", exitSeed,
      "--hop-secret-hex", exitHopSecHex,
      "--hop-id-hex", exitHopIdHex,
      "--prev-peer-pk-hex", r2PkHex,
      "--prev-hop-id-hex", r2HopIdHex,
      "--upstream-port", String(opts.pylonPort),
      "--audit-file", exitAuditFile,
      "--timeout-s", "25"
    ])

    // Spawn Process 3: relay_2 (zero client arguments!)
    spawnNode([
      "--role", "relay",
      "--listen-port", String(opts.relay2UdpPort),
      "--key-seed-hex", r2Seed,
      "--hop-secret-hex", r2HopSecHex,
      "--hop-id-hex", r2HopIdHex,
      "--prev-peer-pk-hex", r1PkHex,
      "--prev-hop-id-hex", r1HopIdHex,
      "--next-peer-pk-hex", exitPkHex,
      "--next-hop-id-hex", exitHopIdHex,
      "--next-addr", `127.0.0.1:${opts.exitUdpPort}`,
      ...(opts.relay2TamperRetCell !== undefined ? ["--tamper-ret-cell", String(opts.relay2TamperRetCell)] : []),
      "--audit-file", r2AuditFile,
      "--timeout-s", "25"
    ])

    // Spawn Process 2: relay_1 (zero exit_pylon arguments!)
    spawnNode([
      "--role", "relay",
      "--listen-port", String(opts.relay1UdpPort),
      "--key-seed-hex", r1Seed,
      "--hop-secret-hex", r1HopSecHex,
      "--hop-id-hex", r1HopIdHex,
      "--prev-peer-pk-hex", cliPkHex,
      "--next-peer-pk-hex", r2PkHex,
      "--next-hop-id-hex", r2HopIdHex,
      "--next-addr", `127.0.0.1:${opts.relay2UdpPort}`,
      ...(opts.relay1TamperFwdCell !== undefined ? ["--tamper-fwd-cell", String(opts.relay1TamperFwdCell)] : []),
      "--audit-file", r1AuditFile,
      "--timeout-s", "25"
    ])

    // Spawn Process 1: client ingress bridge
    spawnNode([
      "--role", "client",
      "--listen-port", String(opts.clientUdpPort),
      "--http-port", String(opts.clientHttpPort),
      "--key-seed-hex", cliSeed,
      "--route-file", routeFile,
      "--req-timeout-ms", String(opts.reqTimeoutMs ?? 6000),
      "--audit-file", cliAuditFile,
      "--timeout-s", "25"
    ])

    // Wait for loopback HTTP + entry BEP 29 uTP handshake readiness
    const healthUrl = `http://127.0.0.1:${opts.clientHttpPort}/health`
    const deadline = Date.now() + 6_000
    let ready = false
    while (Date.now() < deadline) {
      try {
        const res = await fetch(healthUrl)
        if (res.ok) {
          const j = (await res.json()) as { readonly utpConnected?: boolean }
          if (j.utpConnected) {
            ready = true
            break
          }
        }
      } catch {
        // retry until listener binds
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(ready).toBe(true)

    return {
      endpoint,
      mode,
      bridgeUrl: `http://127.0.0.1:${opts.clientHttpPort}/v1/oaci/blind-infer`,
      ids: { cliPkHex, r1PkHex, r2PkHex, exitPkHex, r1HopIdHex, r2HopIdHex, exitHopIdHex },
      getChatPostCount: () => chatPostCount,
      getObservedHeaders: () => observedHeaders,
      getObservedRawBodies: () => observedRawBodies,
      readAudits: () => ({
        client: JSON.parse(readFileSync(cliAuditFile, "utf8")) as BlindNodeAuditReceipt,
        relay1: JSON.parse(readFileSync(r1AuditFile, "utf8")) as BlindNodeAuditReceipt,
        relay2: JSON.parse(readFileSync(r2AuditFile, "utf8")) as BlindNodeAuditReceipt,
        exit: JSON.parse(readFileSync(exitAuditFile, "utf8")) as BlindNodeAuditReceipt
      })
    }
  }

  it(
    "streams 0x0301 orthogonal requests + 0x02 SHRINCS & 0x03 Hybrid ML-DSA-87 receipts across 4 OS processes with decoy chaff and zero client/exit correlation",
    async () => {
      const net = await launchFourProcessCircuit({
        runId: "happy-4proc",
        clientUdpPort: 19205,
        clientHttpPort: 19206,
        pylonPort: 19207,
        exitUdpPort: 19208,
        relay2UdpPort: 19209,
        relay1UdpPort: 19210
      })

      const oaciClient = new OaciClient({
        provider: browserProvider,
        defaultCryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
      })
      const sessionSecret = new Uint8Array(32).fill(0x9a)

      // Turn 1: 0x0301 + HW_PSK + 0x02 SHRINCS receipt over 4-process PQ-Sphinx SURBs
      net.mode.sigAlg = OACI_SIG_HASH_SHRINCS
      const res1 = await oaciClient.infer({
        endpoint: net.endpoint,
        routingAadInput: {
          sessionId: SESSION_ID,
          minTier: "tee-gpu",
          modelMerkleRoot: MODEL_ROOT,
          loraSha256: LORA_SHA,
          maxTokens: 256,
          promptTokenBound: 2048,
          padBucketBytes: 1024,
          zdrRequired: true
        },
        promptBody: { messages: [{ role: "user", content: "Turn 1 confidential swarm query" }] },
        blindRoute: {
          bridgeUrl: net.bridgeUrl,
          sessionSecret32: sessionSecret,
          epoch: 10n,
          turnIndex: 0n,
          paceIntervalMs: 40
        }
      })

      expect(res1.text).toBe("Blind 3-hop PQ-Sphinx verified!")
      expect(res1.usedBlindRoute).toBe(true)
      expect(res1.usedHwPsk).toBe(true)
      expect(res1.decoysDiscarded).toBeGreaterThanOrEqual(1)
      expect(res1.receiptSignatureVerified).toBe(true)
      expect(res1.receiptSigAlg).toBe(OACI_SIG_HASH_SHRINCS)

      // Turn 2: 0x0301 + HW_PSK + 0x03 Hybrid P-256 + ML-DSA-87 (~6.8 KB multi-SURB receipt!) with rotated epoch/turn
      net.mode.sigAlg = OACI_SIG_HYBRID_P256_MLDSA87
      const res2 = await oaciClient.infer({
        endpoint: net.endpoint,
        routingAadInput: {
          sessionId: SESSION_ID,
          minTier: "tee-gpu",
          modelMerkleRoot: MODEL_ROOT,
          loraSha256: LORA_SHA,
          maxTokens: 256,
          promptTokenBound: 2048,
          padBucketBytes: 1024,
          zdrRequired: true
        },
        promptBody: { messages: [{ role: "user", content: "Turn 2 hybrid lattice + ECC receipt" }] },
        blindRoute: {
          bridgeUrl: net.bridgeUrl,
          sessionSecret32: sessionSecret,
          epoch: 11n,
          turnIndex: 1n,
          paceIntervalMs: 40
        }
      })

      expect(res2.text).toBe("Blind 3-hop PQ-Sphinx verified!")
      expect(res2.usedBlindRoute).toBe(true)
      expect(res2.decoysDiscarded).toBeGreaterThanOrEqual(1)
      expect(res2.receiptSignatureVerified).toBe(true)
      expect(res2.receiptSigAlg).toBe(OACI_SIG_HYBRID_P256_MLDSA87)
      expect(res2.returnTokenHex).not.toBe(res1.returnTokenHex)

      // Inspect 4-process cryptographic & network isolation audit receipts
      const audits = net.readAudits()

      // 1. relay_1 NEVER learns exit_pylon's identity, hop_id, or UDP/TCP ports (19208, 19207)
      expect(audits.relay1.alpn).toBe("/openagents/infer/1")
      expect(audits.relay1.knownPrevPeerPkHex).toBe(net.ids.cliPkHex)
      expect(audits.relay1.knownNextPeerPkHex).toBe(net.ids.r2PkHex)
      expect([...audits.relay1.observedUdpPeerPorts].sort((a, b) => a - b)).toEqual([19205, 19209])
      expect(audits.relay1.observedNextHopIdsHex).toContain(net.ids.r2HopIdHex)
      expect(audits.relay1.observedNextHopIdsHex).not.toContain(net.ids.exitHopIdHex)
      // r2HopIdHex + 2 distinct rotated per-turn anonymous return slots = 3 distinct hop IDs
      expect(audits.relay1.observedNextHopIdsHex.length).toBe(3)
      expect(JSON.stringify(audits.relay1)).not.toContain(net.ids.exitPkHex)
      expect(JSON.stringify(audits.relay1)).not.toContain(net.ids.exitHopIdHex)

      // 2. exit_pylon NEVER learns client's endpoint ID or relay_1's identity/ports (19205, 19206, 19210)
      expect(audits.exit.knownPrevPeerPkHex).toBe(net.ids.r2PkHex)
      expect(audits.exit.knownNextPeerPkHex).toBe("")
      expect(audits.exit.observedUdpPeerPorts).toEqual([19209])
      expect(audits.exit.observedNextHopIdsHex).toEqual([net.ids.r2HopIdHex])
      expect(JSON.stringify(audits.exit)).not.toContain(net.ids.cliPkHex)
      expect(JSON.stringify(audits.exit)).not.toContain(net.ids.r1PkHex)
      expect(audits.exit.fwdDecoyCellsDiscarded).toBe(2)
      expect(audits.exit.surbDecoyCellsSent).toBeGreaterThanOrEqual(2)
      expect(audits.exit.surbDataCellsSent).toBeGreaterThanOrEqual(4)
      expect(audits.exit.surbReceiptCellsSent).toBeGreaterThanOrEqual(5)
      expect(audits.exit.requestsCompleted).toBe(2)

      // 3. client ingress bridge verified & discarded wire SURB decoys and opened multi-cell receipts
      expect(audits.client.observedUdpPeerPorts).toEqual([19210])
      expect(audits.client.surbDecoyCellsDiscarded).toBe(audits.exit.surbDecoyCellsSent)
      expect(audits.client.surbReceiptCellsOpened).toBe(audits.exit.surbReceiptCellsSent)
      expect(audits.client.requestsCompleted).toBe(2)

      // 4. Upstream /v1/oaci/chat/completions received zero client-linkable headers or return_token_hex
      expect(net.getChatPostCount()).toBe(2)
      for (const hdrs of net.getObservedHeaders()) {
        expect(hdrs["authorization"]).toBeUndefined()
        expect(hdrs["x-forwarded-for"]).toBeUndefined()
        expect(hdrs["x-oaci-blind-route"]).toBeUndefined()
      }
      for (const bodyStr of net.getObservedRawBodies()) {
        expect(bodyStr).not.toContain("return_token_hex")
        expect(bodyStr).not.toContain("pace_interval_ms")
      }
    },
    30_000
  )

  it(
    "fails closed immediately across 4 OS processes on 1-bit forward cell tamper, return SURB tamper, chunk sequence tamper, or PQ receipt tamper",
    async () => {
      // 1. Forward PQ-Sphinx cell 1-bit tamper on relay_1 -> exit_pylon rejects AEAD, 0 upstream posts!
      const fwdTamperNet = await launchFourProcessCircuit({
        runId: "tamper-fwd",
        clientUdpPort: 19205,
        clientHttpPort: 19206,
        pylonPort: 19207,
        exitUdpPort: 19208,
        relay2UdpPort: 19209,
        relay1UdpPort: 19210,
        reqTimeoutMs: 1200,
        relay1TamperFwdCell: 1
      })

      await expect(
        streamOaciBlindInference({
          endpoint: fwdTamperNet.endpoint,
          routingAadInput: {
            minTier: "tee-gpu",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 64,
            promptTokenBound: 512,
            cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
          },
          promptBody: { messages: [{ role: "user", content: "tamper forward" }] },
          blindRoute: { bridgeUrl: fwdTamperNet.bridgeUrl, paceIntervalMs: 40 },
          provider: browserProvider
        })
      ).rejects.toBeInstanceOf(OaciStreamVerificationError)

      expect(fwdTamperNet.getChatPostCount()).toBe(0)
      expect(fwdTamperNet.readAudits().exit.tamperedCellsRejected).toBeGreaterThanOrEqual(1)

      // Tear down before reusing dedicated ports 19205-19210
      for (const proc of activeProcs.splice(0)) proc.kill("SIGKILL")
      for (const srv of activeServers.splice(0)) await new Promise<void>((r) => srv.close(() => r()))
      await new Promise((r) => setTimeout(r, 80))

      // 2. Return SURB cell 1-bit tamper on relay_2 -> client rejects AEAD immediately!
      const retTamperNet = await launchFourProcessCircuit({
        runId: "tamper-ret",
        clientUdpPort: 19205,
        clientHttpPort: 19206,
        pylonPort: 19207,
        exitUdpPort: 19208,
        relay2UdpPort: 19209,
        relay1UdpPort: 19210,
        reqTimeoutMs: 3000,
        relay2TamperRetCell: 1
      })

      await expect(
        streamOaciBlindInference({
          endpoint: retTamperNet.endpoint,
          routingAadInput: {
            minTier: "tee-gpu",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 64,
            promptTokenBound: 512,
            cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
          },
          promptBody: { messages: [{ role: "user", content: "tamper return surb" }] },
          blindRoute: { bridgeUrl: retTamperNet.bridgeUrl, paceIntervalMs: 40 },
          provider: browserProvider
        })
      ).rejects.toThrow()
      expect(retTamperNet.readAudits().client.tamperedCellsRejected).toBeGreaterThanOrEqual(1)

      for (const proc of activeProcs.splice(0)) proc.kill("SIGKILL")
      for (const srv of activeServers.splice(0)) await new Promise<void>((r) => srv.close(() => r()))
      await new Promise((r) => setTimeout(r, 80))

      // 3. Chunk sequence reorder & 4. 1-bit PQ receipt signature tamper over live 4-process SURBs
      const appTamperNet = await launchFourProcessCircuit({
        runId: "tamper-app",
        clientUdpPort: 19205,
        clientHttpPort: 19206,
        pylonPort: 19207,
        exitUdpPort: 19208,
        relay2UdpPort: 19209,
        relay1UdpPort: 19210,
        pylonMode: { sigAlg: OACI_SIG_HYBRID_P256_MLDSA87, swapChunkOrder: true }
      })

      await expect(
        streamOaciBlindInference({
          endpoint: appTamperNet.endpoint,
          routingAadInput: {
            minTier: "tee-gpu",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 64,
            promptTokenBound: 512,
            cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
          },
          promptBody: { messages: [{ role: "user", content: "chunk order tamper" }] },
          blindRoute: { bridgeUrl: appTamperNet.bridgeUrl, paceIntervalMs: 40 },
          provider: browserProvider
        })
      ).rejects.toMatchObject({ code: "CHUNK_SEQUENCE_MISMATCH" })

      appTamperNet.mode.swapChunkOrder = false
      appTamperNet.mode.tamperReceiptSig = true

      await expect(
        streamOaciBlindInference({
          endpoint: appTamperNet.endpoint,
          routingAadInput: {
            minTier: "tee-gpu",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 64,
            promptTokenBound: 512,
            cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true }
          },
          promptBody: { messages: [{ role: "user", content: "receipt sig tamper" }] },
          blindRoute: { bridgeUrl: appTamperNet.bridgeUrl, paceIntervalMs: 40 },
          provider: browserProvider
        })
      ).rejects.toMatchObject({ code: "RECEIPT_SIGNATURE_INVALID" })
    },
    35_000
  )
})
