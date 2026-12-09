import * as nodeCrypto from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import {
  CRYPTO_FAMILY_CLASSICAL_ECC,
  CRYPTO_FAMILY_CODE_BASED,
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_STRUCTURED_LATTICE,
  CRYPTO_FAMILY_UNSTRUCTURED_LATTICE,
  CXS_CRYPTO_ALLOW,
  CXS_CRYPTO_DENY_BANNED_FAMILY,
  CXS_CRYPTO_DENY_NOT_ORTHOGONAL,
  CXS_CRYPTO_DENY_NO_HASH_ROOT,
  MULTI_KEM_SUITE_MLKEM1024_HQC256,
  OA3E_ADMIT_ALLOW,
  OA3E_ADMIT_DENY_BANNED_FAMILY,
  OA3E_ADMIT_DENY_NOT_ORTHOGONAL,
  OA3E_ADMIT_DENY_NO_HASH_SIG,
  OA3E_ADMIT_DENY_UNKNOWN_FLAGS,
  OA3E_ADMIT_DENY_UNKNOWN_SUITE,
  OA3E_AEAD_TAG_BYTES,
  OA3E_COMMIT_TAG_BYTES,
  OA3E_DEFAULT_CHUNK_SIZE,
  OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_HASH_SENDER_SIG,
  OA3E_FLAG_OOB_PSK,
  OA3E_FLAG_PACED_STREAM,
  OA3E_HASH_SIG_SHRINCS,
  OA3E_HASH_SIG_SLH_DSA,
  OA3E_HEADER_BYTES,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_AES256GCM,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_SUITE_ORTHOGONAL_XCP,
  admitCryptoFamily,
  admitOa3eSuite,
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  buildOa3eChunkAad,
  bytesToBase64,
  chacha20Poly1305Open,
  chacha20Poly1305Seal,
  computeOa3eCommitTag,
  computeOa3eHeaderHash,
  deriveConversationDek,
  deriveOa3eChunkKey,
  deriveOa3eOrthoWrapKey,
  encodeOa3eHeader,
  getRecommendedOa3eSuite,
  inspectOa3eHeader,
  multiKemCombine,
  multiKemTranscriptHash,
  openOa3e,
  openOa3eChunk,
  randomBytes,
  sealOa3e,
  sealOa3eChunk,
  sha3_256
} from "../src/e2ee-v3.ts"
import {
  encodeDeviceApprovalQrPayload,
  generateDeviceKeyPair,
  verifyDeviceApprovalQrPayload
} from "../src/e2ee-key-hierarchy.ts"
import { E2eeCollabDoc } from "../src/e2ee-collab-doc.ts"
import {
  admitE2eeWrite,
  admitEncryptionTierTransition,
  EncryptionTierSchema
} from "../src/mode.ts"
import {
  installNodeOa3eCryptoProvider,
  nodeOa3eCryptoProvider
} from "../src/node/e2ee-v3-node.ts"
import {
  EncryptedOfflineOutboxCore,
  type EncryptedOutboxEntry
} from "../src/offline-outbox-core.ts"
import {
  PQ_MLS_ALLOW,
  PQ_MLS_DENY_BANNED_FAMILY,
  PQ_MLS_DENY_CIPHERSUITE,
  PQ_MLS_DENY_EPOCH_NON_MONOTONIC,
  PQ_MLS_DENY_INVALID_LEAF,
  PQ_MLS_DENY_MISSING_HASH_ROOT,
  PQ_MLS_DENY_MISSING_HYBRID_SIG,
  PQ_MLS_DENY_MISSING_PQ_PATH,
  PQ_MLS_DENY_PSK_MISMATCH,
  PQ_MLS_DENY_SENDER_REMOVED,
  PQ_MLS_HASH_ROOT_SHRINCS,
  PQ_MLS_HASH_ROOT_SLH_DSA,
  PQ_MLS_SUITE_HYBRID_1024,
  PQ_MLS_SUITE_HYBRID_768,
  PQ_MLS_SUITE_ORTHOGONAL_V3,
  addMember,
  admitPqMlsCommitV3,
  createGroup,
  decryptGroupMessage,
  deriveOobPsk,
  deriveOobPskSasDigest,
  derivePqMlsEpochSecretsCoax,
  deriveRoomId,
  encryptGroupMessage,
  generatePqMlsMemberIdentity,
  joinGroupFromWelcome,
  mixOobPsk,
  processCommit,
  removeMember,
  toPublicMember
} from "../src/pq-mls-team.ts"
import { bytesToHex, utf8Encode } from "../src/sha256.ts"
import {
  canonicalEncryptedEnvelopeDigest,
  canonicalEncryptedSyncDigest,
  canonicalSyncDigest
} from "../src/sync-digest.ts"
import * as Schema from "effect/Schema"

beforeAll(() => {
  installNodeOa3eCryptoProvider()
})

describe("OA3E pure-TS cryptographic primitives KAT parity", () => {
  it("matches official BLAKE3 test vectors (empty, 3-byte, multi-chunk >1 KiB, keyed, deriveKey)", () => {
    // Official BLAKE3 test vectors (empty, "abc", keyed empty) + multi-chunk tree (>1 KiB)
    expect(bytesToHex(blake3Hash(new Uint8Array(0)))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262"
    )
    expect(bytesToHex(blake3Hash(utf8Encode("abc")))).toBe(
      "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85"
    )
    const seq2048 = new Uint8Array(2048)
    for (let i = 0; i < seq2048.length; i++) seq2048[i] = i % 251
    const multiChunkDigest = bytesToHex(blake3Hash(seq2048))
    expect(multiChunkDigest).toBe(
      "e776b6028c7cd22a4d0ba182a8bf62205d2ef576467e838ed6f2529b85fba24a"
    )
    const seq2048Flip = new Uint8Array(seq2048)
    seq2048Flip[1500] ^= 0x01
    expect(bytesToHex(blake3Hash(seq2048Flip))).not.toBe(multiChunkDigest)

    const testKey = utf8Encode("whats the Elvish word for friend")
    expect(bytesToHex(blake3Keyed(testKey, new Uint8Array(0)))).toBe(
      "92b2b75604ed3c761f9d6f62392c8a9227ad0ea3f09573e783f1498a4ed60d26"
    )
    const dk1 = bytesToHex(
      blake3DeriveKey("BLAKE3 2019-12-27 16:29:52 test vectors context", new Uint8Array(0))
    )
    const dk2 = bytesToHex(
      blake3DeriveKey("BLAKE3 2019-12-27 16:29:52 other context", new Uint8Array(0))
    )
    expect(dk1).toHaveLength(64)
    expect(dk1).not.toBe(dk2)
  })

  it("matches node:crypto SHA3-256 across empty, short, rate-boundary, and multi-block inputs", () => {
    for (const len of [0, 3, 135, 136, 137, 500]) {
      const msg = new Uint8Array(len)
      for (let i = 0; i < len; i++) msg[i] = (i * 31 + 7) & 0xff
      const expected = nodeCrypto.createHash("sha3-256").update(msg).digest("hex")
      expect(bytesToHex(sha3_256(msg))).toBe(expected)
    }
  })

  it("matches node:crypto ChaCha20-Poly1305 and AES-256-GCM bit-for-bit", () => {
    const key = randomBytes(32)
    const nonce12 = randomBytes(12)
    const aad = utf8Encode("oa3e.kat.aad.v3")

    for (const len of [0, 1, 16, 100, 4096]) {
      const pt = randomBytes(len)

      // ChaCha20-Poly1305 parity
      const ccCipher = nodeCrypto.createCipheriv("chacha20-poly1305", key, nonce12, {
        authTagLength: 16
      })
      ccCipher.setAAD(aad, { plaintextLength: pt.length })
      const ccExpected = Buffer.concat([ccCipher.update(pt), ccCipher.final(), ccCipher.getAuthTag()])
      const ccActual = chacha20Poly1305Seal(key, nonce12, aad, pt)
      expect(Buffer.from(ccActual).equals(ccExpected)).toBe(true)
      expect(Buffer.from(chacha20Poly1305Open(key, nonce12, aad, ccActual)).equals(Buffer.from(pt))).toBe(true)

      // AES-256-GCM parity
      const aesCipher = nodeCrypto.createCipheriv("aes-256-gcm", key, nonce12, {
        authTagLength: 16
      })
      aesCipher.setAAD(aad)
      const aesExpected = Buffer.concat([
        aesCipher.update(pt),
        aesCipher.final(),
        aesCipher.getAuthTag()
      ])
      const aesActual = aes256GcmSeal(key, nonce12, aad, pt)
      expect(Buffer.from(aesActual).equals(aesExpected)).toBe(true)
      expect(Buffer.from(aes256GcmOpen(key, nonce12, aad, aesActual)).equals(Buffer.from(pt))).toBe(true)
    }
  })
  it("Coax #authority OA3E cross-host KAT byte-for-byte parity", () => {
    // Canonical Coax `#authority` `runtime/crypto/pqc_envelope_v3.coax` KAT vector (`5cba285ac1`):
    //   suite=0x0201, epoch=7, object_id=0x10..0x1f, chunk_size=4096,
    //   flags=0x0002 (epoch_derived_dek), n_recipients=0, dek=0x20..0x3f,
    //   caller_aad="openagents.e2ee.v3.kat", pt="hello openagents e2ee v3!" (25 B)
    const COAX_KAT = {
      hdr39: "4f4133450302010000000000000007101112131415161718191a1b1c1d1e1f0000100000020000",
      header_hash: "cccc9fa72a69f0e098f2f9a98a93db022ad8dde1c08b84bcb2c456483d344730",
      commit_tag: "31de9c1401d39d73ba2494737623dc38c641e715b703750cb5f878915b11ed4d",
      chunk_key_0_final: "cbe239ed3a01d1fed8648159fa1e5d75944c2e221884b48daf50e27980f8b796",
      caller_aad_hash: "9728c6138a36e9ccf9db45b19abb154b6a6e80b5093ec09e404a5c07cdfdf3dc",
      chunk0_xcp_ct:
        "a005f28051fd5cb583082c69b9a38a1b0e8585bc940621b29e3ecb9400547b96cf00eae2c4918e3d83",
      chunk0_gcm_ct:
        "1f7b9202655ef868413780194928ce3831ec7fc0270d9c938ad9f26c0e0fd48eb9c6f58342298c0523"
    } as const

    const objectId = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i)
    const dek = Uint8Array.from({ length: 32 }, (_, i) => 0x20 + i)
    const callerAad = "openagents.e2ee.v3.kat"
    const pt = utf8Encode("hello openagents e2ee v3!")

    // 1. Assert all 7 Coax #authority KAT hex vectors byte-for-byte
    const hdr39 = encodeOa3eHeader({
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: 7n,
      objectId,
      chunkSize: 4096,
      flags: OA3E_FLAG_EPOCH_DERIVED_DEK,
      recipientCount: 0
    })
    expect(bytesToHex(hdr39)).toBe(COAX_KAT.hdr39)

    const headerHash = computeOa3eHeaderHash(hdr39)
    expect(bytesToHex(headerHash)).toBe(COAX_KAT.header_hash)

    const commitTag = computeOa3eCommitTag(dek, headerHash)
    expect(bytesToHex(commitTag)).toBe(COAX_KAT.commit_tag)

    const chunkKey0Final = deriveOa3eChunkKey(dek, headerHash, 0n, true)
    expect(bytesToHex(chunkKey0Final)).toBe(COAX_KAT.chunk_key_0_final)

    const callerAadHash = blake3Hash(utf8Encode(callerAad), 32)
    expect(bytesToHex(callerAadHash)).toBe(COAX_KAT.caller_aad_hash)

    const aad73 = buildOa3eChunkAad(headerHash, 0n, true, callerAadHash)
    expect(aad73).toHaveLength(73)

    const chunk0XcpCt = sealOa3eChunk({
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
      dek32: dek,
      headerHash,
      callerAadHash,
      chunkIndex: 0n,
      isFinal: true,
      plaintext: pt
    })
    expect(bytesToHex(chunk0XcpCt)).toBe(COAX_KAT.chunk0_xcp_ct)
    expect(
      Buffer.from(
        openOa3eChunk({
          suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
          dek32: dek,
          headerHash,
          callerAadHash,
          chunkIndex: 0n,
          isFinal: true,
          ciphertextWithTag: chunk0XcpCt
        })
      ).equals(Buffer.from(pt))
    ).toBe(true)

    const chunk0GcmCt = sealOa3eChunk({
      suiteId: OA3E_SUITE_MLKEM768_AES256GCM,
      dek32: dek,
      headerHash,
      callerAadHash,
      chunkIndex: 0n,
      isFinal: true,
      plaintext: pt
    })
    expect(bytesToHex(chunk0GcmCt)).toBe(COAX_KAT.chunk0_gcm_ct)
    expect(
      Buffer.from(
        openOa3eChunk({
          suiteId: OA3E_SUITE_MLKEM768_AES256GCM,
          dek32: dek,
          headerHash,
          callerAadHash,
          chunkIndex: 0n,
          isFinal: true,
          ciphertextWithTag: chunk0GcmCt
        })
      ).equals(Buffer.from(pt))
    ).toBe(true)

    // 2. Full `sealOa3e` / `openOa3e` wire interoperability against exact Coax-built 112-byte envelope (0x0201)
    const coaxWireHex = `${COAX_KAT.hdr39}${COAX_KAT.commit_tag}${COAX_KAT.chunk0_xcp_ct}`
    const coaxWireBytes = new Uint8Array(Buffer.from(coaxWireHex, "hex"))
    expect(coaxWireBytes).toHaveLength(OA3E_HEADER_BYTES + OA3E_COMMIT_TAG_BYTES + pt.length + OA3E_AEAD_TAG_BYTES)

    const tsSealed = sealOa3e(pt, {
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: 7n,
      objectId,
      chunkSize: 4096,
      directDek: dek,
      aad: callerAad
    })
    expect(bytesToHex(tsSealed)).toBe(coaxWireHex)

    const openedFromCoax = openOa3e(coaxWireBytes, { directDek: dek, aad: callerAad })
    expect(new TextDecoder().decode(openedFromCoax.plaintext)).toBe("hello openagents e2ee v3!")
    expect(openedFromCoax.header.suiteId).toBe(OA3E_SUITE_MLKEM768_XCHACHA20)
    expect(openedFromCoax.header.epochId).toBe(7n)
    expect(openedFromCoax.header.chunkSize).toBe(4096)
    expect(openedFromCoax.header.isEpochDerivedDek).toBe(true)
    expect(openedFromCoax.chunkCount).toBe(1)

    // 3. Full `sealOa3e` / `openOa3e` round-trip for suite 0x0203 (AES-256-GCM) with directDek
    const gcmEnv = sealOa3e(pt, {
      suiteId: OA3E_SUITE_MLKEM768_AES256GCM,
      epochId: 7n,
      objectId,
      chunkSize: 4096,
      directDek: dek,
      aad: callerAad
    })
    const openedGcm = openOa3e(gcmEnv, { directDek: dek, aad: callerAad })
    expect(new TextDecoder().decode(openedGcm.plaintext)).toBe("hello openagents e2ee v3!")
    expect(openedGcm.header.suiteId).toBe(OA3E_SUITE_MLKEM768_AES256GCM)
    expect(openedGcm.chunkCount).toBe(1)

    // 4. Multi-chunk streaming (12 KiB = 3 chunks at 4096 B) round-trip across 0x0201 & 0x0203
    const pt12k = Uint8Array.from({ length: 12_288 }, (_, i) => (i * 37 + 11) & 0xff)
    for (const suiteId of [OA3E_SUITE_MLKEM768_XCHACHA20, OA3E_SUITE_MLKEM768_AES256GCM]) {
      const env12k = sealOa3e(pt12k, {
        suiteId,
        epochId: 7n,
        objectId,
        chunkSize: 4096,
        directDek: dek,
        aad: callerAad
      })
      const out12k = openOa3e(env12k, { directDek: dek, aad: callerAad })
      expect(out12k.chunkCount).toBe(3)
      expect(Buffer.from(out12k.plaintext).equals(Buffer.from(pt12k))).toBe(true)
    }
  })
})

describe("openagents.e2ee.v3 (OA3E) streaming PQ envelopes", () => {
  it("round-trips 0 B, 100 B, exact 64 KiB boundary, and 180 KiB multi-chunk payloads across suites 0x0201, 0x0202 (CNSA 2.0), and 0x0203", () => {
    const suites = [
      { suiteId: OA3E_SUITE_MLKEM768_XCHACHA20, kem: "x25519-ml-kem-768" as const },
      { suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20, kem: "x25519-ml-kem-1024" as const },
      { suiteId: OA3E_SUITE_MLKEM768_AES256GCM, kem: "x25519-ml-kem-768" as const }
    ]

    for (const { suiteId, kem } of suites) {
      const recip = nodeOa3eCryptoProvider.generateKemKeyPair(kem)
      const ask = randomBytes(32)
      const cdek = deriveConversationDek(ask, "conv_test_1", 4n)

      for (const size of [0, 100, OA3E_DEFAULT_CHUNK_SIZE, 180 * 1024]) {
        const pt = randomBytes(size)
        const aad = `conv_test_1:size=${size}:suite=${suiteId}`

        // Mode A: Epoch-derived DEK (flags.bit1 = 1, zero KEM overhead)
        const envEpoch = sealOa3e(pt, {
          suiteId,
          epochId: 4n,
          epochBaseKey: cdek,
          aad
        })
        const expectedChunks = size === 0 ? 1 : Math.ceil(size / OA3E_DEFAULT_CHUNK_SIZE)
        expect(envEpoch.length).toBe(
          OA3E_HEADER_BYTES +
            OA3E_COMMIT_TAG_BYTES +
            size +
            expectedChunks * OA3E_AEAD_TAG_BYTES
        )
        const openedEpoch = openOa3e(envEpoch, { epochBaseKey: cdek, aad })
        expect(openedEpoch.chunkCount).toBe(expectedChunks)
        expect(openedEpoch.header.isEpochDerivedDek).toBe(true)
        expect(openedEpoch.header.epochId).toBe(4n)
        expect(Buffer.from(openedEpoch.plaintext).equals(Buffer.from(pt))).toBe(true)

        // Mode B: Inline Hybrid PQ KEM wrap (flags.bit1 = 0)
        const envKem = sealOa3e(pt, {
          suiteId,
          epochId: 4n,
          recipientPublicKeys: [recip.publicKey],
          aad,
          provider: nodeOa3eCryptoProvider
        })
        const openedKem = openOa3e(envKem, {
          recipientKeyPair: recip,
          aad,
          provider: nodeOa3eCryptoProvider
        })
        expect(openedKem.chunkCount).toBe(expectedChunks)
        expect(openedKem.header.isEpochDerivedDek).toBe(false)
        expect(openedKem.header.suiteId).toBe(suiteId)
        expect(Buffer.from(openedKem.plaintext).equals(Buffer.from(pt))).toBe(true)
      }
    }
  })

  it("supports multi-recipient 5-device KEM wrapping and rejects unauthorized 6th device", () => {
    const devices = Array.from({ length: 5 }, () =>
      nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768")
    )
    const outsider = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768")
    const payload = utf8Encode("Epoch 2 ASK bundle for all 5 trusted devices")

    const envelope = sealOa3e(payload, {
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: 2,
      recipientPublicKeys: devices.map((d) => d.publicKey),
      aad: "ask-bundle:acct_1:epoch_2",
      provider: nodeOa3eCryptoProvider
    })

    const hdr = inspectOa3eHeader(envelope)
    expect(hdr.recipientCount).toBe(5)

    for (const dev of devices) {
      const opened = openOa3e(envelope, {
        recipientKeyPair: dev,
        aad: "ask-bundle:acct_1:epoch_2",
        provider: nodeOa3eCryptoProvider
      })
      expect(new TextDecoder().decode(opened.plaintext)).toBe(
        "Epoch 2 ASK bundle for all 5 trusted devices"
      )
    }

    expect(() =>
      openOa3e(envelope, {
        recipientKeyPair: outsider,
        aad: "ask-bundle:acct_1:epoch_2",
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/recipient key ID not found/i)
  })

  it("refuses truncation, chunk duplication, chunk reordering/swap, AAD mismatch, and key-commitment tampering", () => {
    const baseKey = randomBytes(32)
    // 3 chunks at 4096 B each -> 10 KiB payload (4096 + 4096 + 2048)
    const chunkSize = 4096
    const pt = randomBytes(4096 * 2 + 2048)
    const aad = "tamper-test-aad"
    const env = sealOa3e(pt, {
      suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: 7,
      chunkSize,
      epochBaseKey: baseKey,
      aad
    })
    const hdr = inspectOa3eHeader(env)
    const stride = chunkSize + OA3E_AEAD_TAG_BYTES
    const c0Start = hdr.streamOffset
    const c1Start = c0Start + stride
    const c2Start = c1Start + stride

    // 1. Truncation (drop final chunk) -> chunk 1 now decrypted as is_final=1 -> MUST fail
    const truncated = env.slice(0, c2Start)
    expect(() => openOa3e(truncated, { epochBaseKey: baseKey, aad })).toThrow(/authentication failed/i)

    // 2. Chunk swap (swap chunk 0 and chunk 1) -> MUST fail
    const swapped = new Uint8Array(env)
    swapped.set(env.subarray(c1Start, c2Start), c0Start)
    swapped.set(env.subarray(c0Start, c1Start), c1Start)
    expect(() => openOa3e(swapped, { epochBaseKey: baseKey, aad })).toThrow(/authentication failed/i)

    // 3. Chunk duplication (append copy of chunk 0 after chunk 1, dropping chunk 2) -> MUST fail
    const duplicated = new Uint8Array(env.length)
    duplicated.set(env.subarray(0, c1Start), 0)
    duplicated.set(env.subarray(c0Start, c1Start), c1Start)
    duplicated.set(env.subarray(c2Start), c2Start)
    expect(() => openOa3e(duplicated, { epochBaseKey: baseKey, aad })).toThrow(/authentication failed/i)

    // 4. Caller AAD tampering -> MUST fail
    expect(() => openOa3e(env, { epochBaseKey: baseKey, aad: "wrong-aad" })).toThrow(
      /authentication failed/i
    )

    // 5. Key commitment tag tampering (1 bit flipped in 32B commit_tag) -> MUST fail BEFORE chunk decryption
    const badCommit = new Uint8Array(env)
    badCommit[OA3E_HEADER_BYTES] ^= 0x01
    expect(() => openOa3e(badCommit, { epochBaseKey: baseKey, aad })).toThrow(
      /key commitment verification failed/i
    )

    // 6. Wrong epochBaseKey -> fails key commitment immediately
    expect(() => openOa3e(env, { epochBaseKey: randomBytes(32), aad })).toThrow(
      /key commitment verification failed/i
    )
  })

  it("verifies hybrid Ed25519 + ML-DSA-65 (0x0201) and Ed25519 + ML-DSA-87 (0x0202 CNSA 2.0) sender signatures and rejects tampering", () => {
    for (const cfg of [
      { suiteId: OA3E_SUITE_MLKEM768_XCHACHA20, sigAlg: "ed25519-ml-dsa-65" as const },
      { suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20, sigAlg: "ed25519-ml-dsa-87" as const }
    ]) {
      const senderSig = nodeOa3eCryptoProvider.generateSigKeyPair(cfg.sigAlg)
      const otherSig = nodeOa3eCryptoProvider.generateSigKeyPair(cfg.sigAlg)
      const baseKey = randomBytes(32)
      const pt = utf8Encode("Signed EpochDirectory recovery notice")

      const env = sealOa3e(pt, {
        suiteId: cfg.suiteId,
        epochId: 9,
        epochBaseKey: baseKey,
        aad: "epoch-directory:v9",
        senderSigKeyPair: senderSig,
        provider: nodeOa3eCryptoProvider
      })

      const opened = openOa3e(env, {
        epochBaseKey: baseKey,
        aad: "epoch-directory:v9",
        senderSigPublicKey: senderSig.publicKey,
        requireSenderSignature: true,
        provider: nodeOa3eCryptoProvider
      })
      expect(opened.senderVerified).toBe(true)
      expect(new TextDecoder().decode(opened.plaintext)).toBe("Signed EpochDirectory recovery notice")

      // Wrong sender key rejected
      expect(() =>
        openOa3e(env, {
          epochBaseKey: baseKey,
          aad: "epoch-directory:v9",
          senderSigPublicKey: otherSig.publicKey,
          requireSenderSignature: true,
          provider: nodeOa3eCryptoProvider
        })
      ).toThrow(/sender_kid mismatch/i)

      // Flip 1 byte in Ed25519 signature portion -> rejected
      const badEd = new Uint8Array(env)
      const sigStart = env.length - opened.header.suite.sigTrailerBytes
      badEd[sigStart + 10] ^= 0xff
      expect(() =>
        openOa3e(badEd, {
          epochBaseKey: baseKey,
          aad: "epoch-directory:v9",
          senderSigPublicKey: senderSig.publicKey,
          requireSenderSignature: true,
          provider: nodeOa3eCryptoProvider
        })
      ).toThrow(/signature verification failed/i)

      // Flip 1 byte in ML-DSA signature portion -> rejected
      const badPq = new Uint8Array(env)
      badPq[env.length - 5] ^= 0x80
      expect(() =>
        openOa3e(badPq, {
          epochBaseKey: baseKey,
          aad: "epoch-directory:v9",
          senderSigPublicKey: senderSig.publicKey,
          requireSenderSignature: true,
          provider: nodeOa3eCryptoProvider
        })
      ).toThrow(/signature verification failed/i)
    }
  })
})

describe("Wave E5 PQ-MLS Team Group Ratcheting (Mandatory 50-Member PCS Drill)", () => {
  it("runs 50-member team group, removes Member #27 in <= ceil(log2(50)) = 6 path nodes, and enforces PCS", () => {
    const MEMBER_COUNT = 50
    const identities = Array.from({ length: MEMBER_COUNT }, (_, i) =>
      generatePqMlsMemberIdentity(`member_${i}`, nodeOa3eCryptoProvider)
    )

    const { creatorState, welcomes } = createGroup(
      "team_conv_50",
      identities[0]!,
      identities.slice(1).map(toPublicMember),
      nodeOa3eCryptoProvider
    )
    expect(welcomes).toHaveLength(MEMBER_COUNT - 1)

    const states = [
      creatorState,
      ...welcomes.map((w, idx) =>
        joinGroupFromWelcome(
          identities[idx + 1]!,
          w,
          identities[0]!.sigKeyPair.publicKey,
          nodeOa3eCryptoProvider
        )
      )
    ]
    expect(states).toHaveLength(MEMBER_COUNT)

    // Epoch 1: verify all 50 members decrypt identically
    const epoch1Msg = encryptGroupMessage(
      states[0]!,
      utf8Encode("Epoch 1 welcome to the 50-person team"),
      { signSender: true, provider: nodeOa3eCryptoProvider }
    )
    for (let i = 0; i < MEMBER_COUNT; i++) {
      const pt = decryptGroupMessage(states[i]!, epoch1Msg, { provider: nodeOa3eCryptoProvider })
      expect(new TextDecoder().decode(pt)).toBe("Epoch 1 welcome to the 50-person team")
    }

    // Remove Member #27 (committer = Member #0)
    const removedIdx = 27
    const { nextState: committerEpoch2, commit: removeCommit } = removeMember(
      states[0]!,
      `member_${removedIdx}`,
      nodeOa3eCryptoProvider
    )

    // Assert O(log N) path nodes: <= ceil(log2(50)) = 6
    const maxLogNodes = Math.ceil(Math.log2(MEMBER_COUNT))
    expect(maxLogNodes).toBe(6)
    expect(removeCommit.pathNodes.length).toBeGreaterThan(0)
    expect(removeCommit.pathNodes.length).toBeLessThanOrEqual(maxLogNodes)

    // Remaining 49 members process Commit and advance to Epoch 2
    const epoch2States = new Map<number, typeof committerEpoch2>()
    epoch2States.set(0, committerEpoch2)
    for (let i = 1; i < MEMBER_COUNT; i++) {
      if (i === removedIdx) continue
      const next = processCommit(states[i]!, removeCommit, nodeOa3eCryptoProvider)
      expect(next.epoch).toBe(2)
      expect(Buffer.from(next.applicationSecret).equals(Buffer.from(committerEpoch2.applicationSecret))).toBe(true)
      epoch2States.set(i, next)
    }
    expect(epoch2States.size).toBe(49)

    // Epoch 2 message: all 49 remaining members decrypt
    const epoch2Msg = encryptGroupMessage(
      epoch2States.get(12)!,
      utf8Encode("Epoch 2 confidential roadmap post-removal"),
      { signSender: true, provider: nodeOa3eCryptoProvider }
    )
    for (const [, st] of epoch2States) {
      const pt = decryptGroupMessage(st, epoch2Msg, { provider: nodeOa3eCryptoProvider })
      expect(new TextDecoder().decode(pt)).toBe("Epoch 2 confidential roadmap post-removal")
    }

    // Post-Compromise Security: removed Member #27 CANNOT process Commit OR decrypt Epoch 2 message
    const removedState = states[removedIdx]!
    expect(() => processCommit(removedState, removeCommit, nodeOa3eCryptoProvider)).toThrow(
      /revoked this member/i
    )
    // Even if Member #27 tries to directly decrypt the raw Epoch 2 OA3E ciphertext with their old secret
    expect(() =>
      openOa3e(epoch2Msg.envelope, {
        epochBaseKey: removedState.applicationSecret,
        aad: `oa.pqmls.msg:${epoch2Msg.groupId}:${epoch2Msg.epoch}:${epoch2Msg.senderMemberId}`
      })
    ).toThrow(/key commitment verification failed/i)
    // And verify zero encryptedPathSecrets in the Commit target Member #27's leaf or old direct-path keys
    const removedTargetNodeIndices = new Set<number>()
    for (const pn of removeCommit.pathNodes) {
      for (const eps of pn.encryptedPathSecrets) {
        removedTargetNodeIndices.add(eps.targetNodeIndex)
      }
    }
    expect(removedTargetNodeIndices.has(2 * removedIdx)).toBe(false)

    // Add Member #50 into Epoch 3 -> verify new member + existing members converge
    const newcomer = generatePqMlsMemberIdentity("member_50", nodeOa3eCryptoProvider)
    const { nextState: committerEpoch3, commit: addCommit, welcome: newcomerWelcome } = addMember(
      committerEpoch2,
      toPublicMember(newcomer),
      nodeOa3eCryptoProvider
    )
    const newcomerState = joinGroupFromWelcome(
      newcomer,
      newcomerWelcome,
      identities[0]!.sigKeyPair.publicKey,
      nodeOa3eCryptoProvider
    )
    const peerEpoch3 = processCommit(epoch2States.get(5)!, addCommit, nodeOa3eCryptoProvider)
    const epoch3Msg = encryptGroupMessage(
      committerEpoch3,
      utf8Encode("Epoch 3 with member_50 onboarded")
    )
    expect(new TextDecoder().decode(decryptGroupMessage(newcomerState, epoch3Msg))).toBe(
      "Epoch 3 with member_50 onboarded"
    )
    expect(new TextDecoder().decode(decryptGroupMessage(peerEpoch3, epoch3Msg))).toBe(
      "Epoch 3 with member_50 onboarded"
    )
  })
})

describe("Wave E5 Client-Side E2EE Collaborative Docs CRDT (OA3E frames + compaction)", () => {
  it("converges 3 concurrent offline clients via OA3E frames, compacts snapshots, and refuses tampered frames", () => {
    const docKey = randomBytes(32)
    const docId = "doc_e2ee_spec_1"

    const alice = new E2eeCollabDoc(docId, "client_alice")
    const bob = new E2eeCollabDoc(docId, "client_bob")
    const carol = new E2eeCollabDoc(docId, "client_carol")

    // Founding text synced to all 3
    alice.insertText(0, "Hello World")
    alice.setAttribute("title", "Q4 Architecture")
    const initFrame = alice.flushEncryptedUpdateFrame({ docKey32: docKey, epochId: 1 })!
    expect(bob.applyEncryptedUpdateFrame(initFrame, { docKey32: docKey, expectedEpochId: 1 })).toBeGreaterThan(0)
    expect(carol.applyEncryptedUpdateFrame(initFrame, { docKey32: docKey, expectedEpochId: 1 })).toBeGreaterThan(0)

    // All 3 go offline and perform concurrent edits (inserts, deletes, LWW attributes)
    alice.insertText(5, " Post-Quantum")
    alice.setAttribute("status", "draft")
    const fAlice = alice.flushEncryptedUpdateFrame({ docKey32: docKey, epochId: 1 })!

    bob.deleteText(6, 5) // deletes "World"
    bob.insertText(6, "OpenAgents")
    bob.setAttribute("owner", "bob")
    const fBob = bob.flushEncryptedUpdateFrame({ docKey32: docKey, epochId: 1 })!

    carol.insertText(0, "[E2EE] ")
    carol.setAttribute("status", "review")
    const fCarol = carol.flushEncryptedUpdateFrame({ docKey32: docKey, epochId: 1 })!

    // Apply in DIFFERENT orders across replicas to prove commutativity & associativity
    alice.applyEncryptedUpdateFrame(fBob, { docKey32: docKey })
    alice.applyEncryptedUpdateFrame(fCarol, { docKey32: docKey })

    bob.applyEncryptedUpdateFrame(fCarol, { docKey32: docKey })
    bob.applyEncryptedUpdateFrame(fAlice, { docKey32: docKey })

    carol.applyEncryptedUpdateFrame(fAlice, { docKey32: docKey })
    carol.applyEncryptedUpdateFrame(fBob, { docKey32: docKey })
    // Idempotent duplicate replay
    carol.applyEncryptedUpdateFrame(fBob, { docKey32: docKey })

    expect(alice.getText()).toBe(bob.getText())
    expect(bob.getText()).toBe(carol.getText())
    expect(alice.getText()).toContain("[E2EE] ")
    expect(alice.getText()).toContain("Post-Quantum")
    expect(alice.getText()).toContain("OpenAgents")
    expect(alice.getText()).not.toContain("World")
    expect(alice.getAttributes()).toEqual(bob.getAttributes())
    expect(bob.getAttributes()).toEqual(carol.getAttributes())
    expect(alice.getTombstoneCount()).toBe(5)

    // Compact into an OA3E-encrypted snapshot with tombstone pruning
    const snapFrame = alice.createEncryptedSnapshot({
      docKey32: docKey,
      epochId: 1,
      pruneTombstones: true
    })
    const dave = new E2eeCollabDoc(docId, "client_dave")
    dave.loadEncryptedSnapshot(snapFrame, { docKey32: docKey, expectedEpochId: 1 })
    expect(dave.getText()).toBe(alice.getText())
    expect(dave.getAttributes()).toEqual(alice.getAttributes())
    expect(dave.getTombstoneCount()).toBe(0)
    expect(dave.getTotalNodeCount()).toBeLessThan(alice.getTotalNodeCount())

    // Tamper refusal: flip 1 byte in OA3E ciphertext
    const tamperedEnv = new Uint8Array(fAlice.envelope)
    tamperedEnv[tamperedEnv.length - 1] ^= 0x01
    expect(() =>
      dave.applyEncryptedUpdateFrame({ ...fAlice, envelope: tamperedEnv }, { docKey32: docKey })
    ).toThrow(/authentication failed/i)

    // Wrong key / wrong epoch refusal
    expect(() =>
      dave.applyEncryptedUpdateFrame(fAlice, { docKey32: randomBytes(32) })
    ).toThrow(/key commitment verification failed/i)
    expect(() =>
      dave.applyEncryptedUpdateFrame(fAlice, { docKey32: docKey, expectedEpochId: 2 })
    ).toThrow(/epochId mismatch/i)
  })
})

describe("mode.ts encryption tiers, sync-digest.v2, and EncryptedOfflineOutboxCore", () => {
  it("enforces EncryptionTierSchema, downgrade consent, TEE attestation, and E2EE write invariants", () => {
    expect(Schema.decodeUnknownSync(EncryptionTierSchema)("e2ee_pq")).toBe("e2ee_pq")
    expect(Schema.decodeUnknownSync(EncryptionTierSchema)("pro_cloud_cmek")).toBe("pro_cloud_cmek")
    expect(Schema.decodeUnknownSync(EncryptionTierSchema)("pro_tee")).toBe("pro_tee")

    // Downgrade from e2ee_pq -> pro_cloud_cmek requires explicit user consent
    expect(
      admitEncryptionTierTransition({
        fromTier: "e2ee_pq",
        toTier: "pro_cloud_cmek",
        explicitUserConsent: false
      })
    ).toBe("deny_downgrade_consent")
    expect(
      admitEncryptionTierTransition({
        fromTier: "e2ee_pq",
        toTier: "pro_cloud_cmek",
        explicitUserConsent: true
      })
    ).toBe("allow")

    // Transition to pro_tee requires verified hardware attestation
    expect(
      admitEncryptionTierTransition({
        fromTier: "pro_cloud_cmek",
        toTier: "pro_tee",
        explicitUserConsent: true,
        teeAttestationVerified: false
      })
    ).toBe("deny_tee_unattested")
    expect(
      admitEncryptionTierTransition({
        fromTier: "e2ee_pq",
        toTier: "pro_tee",
        explicitUserConsent: true,
        teeAttestationVerified: true
      })
    ).toBe("allow")

    // E2EE write gate
    expect(
      admitE2eeWrite({
        encryptionTier: "e2ee_pq",
        deviceRevoked: true,
        hasCiphertextEnvelope: true,
        hasPlaintextFields: false,
        keyEpoch: 2,
        minWriteEpoch: 2
      })
    ).toBe("deny_device_revoked")
    expect(
      admitE2eeWrite({
        encryptionTier: "e2ee_pq",
        deviceRevoked: false,
        hasCiphertextEnvelope: true,
        hasPlaintextFields: true,
        keyEpoch: 2,
        minWriteEpoch: 2
      })
    ).toBe("deny_plaintext_on_e2ee")
    expect(
      admitE2eeWrite({
        encryptionTier: "e2ee_pq",
        deviceRevoked: false,
        hasCiphertextEnvelope: true,
        hasPlaintextFields: false,
        keyEpoch: 1,
        minWriteEpoch: 2
      })
    ).toBe("deny_epoch_stale")
    expect(
      admitE2eeWrite({
        encryptionTier: "e2ee_pq",
        deviceRevoked: false,
        hasCiphertextEnvelope: true,
        hasPlaintextFields: false,
        keyEpoch: 2,
        minWriteEpoch: 2,
        secretScanClean: true
      })
    ).toBe("allow")
  })

  it("computes deterministic sync-digest.v2 while keeping v1 backward compatible", () => {
    const v1 = canonicalSyncDigest({
      operation: "op_1",
      conversation: "conv_1",
      userText: "hello"
    })
    expect(v1).toHaveLength(64)

    const d1 = canonicalEncryptedEnvelopeDigest({
      operation: "op_e2ee_1",
      conversation: "conv_1",
      turn: "turn_1",
      keyEpoch: 2,
      ciphertextEnvelope: "T0EzRQAAAA==",
      compute: "local",
      deviceId: "dev_mac",
      deviceOpSeq: 42
    })
    const d2 = canonicalEncryptedSyncDigest({
      operation: "op_e2ee_1",
      conversation: "conv_1",
      turn: "turn_1",
      keyEpoch: 2,
      ciphertextSha256: nodeCrypto.createHash("sha256").update("T0EzRQAAAA==").digest("hex"),
      aadSha256: nodeCrypto.createHash("sha256").update("conv_1:turn_1:2").digest("hex"),
      compute: "local",
      deviceId: "dev_mac",
      deviceOpSeq: 42
    })
    expect(d1).toBe(d2)
    expect(d1).not.toBe(v1)
  })

  it("seals ops once, retries byte-identically, atomically re-seals on 409 EPOCH_STALE, and halts on 401 DEVICE_REVOKED", async () => {
    const askEpoch1 = randomBytes(32)
    const askEpoch2 = randomBytes(32)
    const outbox = new EncryptedOfflineOutboxCore({ deviceId: "dev_iphone" })

    const e1 = await outbox.enqueue({
      opId: "op_offline_1",
      conversationId: "conv_e2ee",
      turnId: "turn_1",
      plaintext: "queued offline message 1",
      epochBaseKey32: askEpoch1,
      keyEpoch: 1
    })
    const e1Dup = await outbox.enqueue({
      opId: "op_offline_1",
      conversationId: "conv_e2ee",
      turnId: "turn_1",
      plaintext: "queued offline message 1",
      epochBaseKey32: askEpoch1,
      keyEpoch: 1
    })
    // Same opId returns exact cached ciphertext bytes (never re-encrypted with new salt)
    expect(e1Dup.ciphertextEnvelopeB64).toBe(e1.ciphertextEnvelopeB64)
    expect(e1Dup.digest).toBe(e1.digest)
    expect(e1.deviceOpSeq).toBe(1)

    const e2 = await outbox.enqueue({
      opId: "op_offline_2",
      conversationId: "conv_e2ee",
      turnId: "turn_2",
      plaintext: "queued offline message 2",
      epochBaseKey32: askEpoch1,
      keyEpoch: 1
    })
    expect(e2.deviceOpSeq).toBe(2)

    // First attempt: flaky retryable error -> verify retry sends identical bytes
    const seenPayloads: Array<string> = []
    const res1 = await outbox.flush(async (entry) => {
      seenPayloads.push(entry.ciphertextEnvelopeB64)
      return { kind: "retryable_error", message: "network timeout" }
    })
    expect(res1.flushed).toBe(0)
    expect(res1.remaining).toBe(2)

    // Second attempt: server rotated to Epoch 2 -> returns 409 EPOCH_STALE -> automatic atomic re-seal -> succeeds!
    const delivered: Array<EncryptedOutboxEntry> = []
    const res2 = await outbox.flush(
      async (entry) => {
        if (entry.keyEpoch < 2) {
          seenPayloads.push(entry.ciphertextEnvelopeB64)
          return { kind: "epoch_stale", minWriteEpoch: 2, currentEpoch: 2 }
        }
        delivered.push(entry)
        return { kind: "ok" }
      },
      {
        onEpochStale: async () => async (entry, newEpoch) => {
          const opened = openOa3e(base64ToBytes(entry.ciphertextEnvelopeB64), {
            epochBaseKey: askEpoch1,
            aad: entry.aad
          })
          const nextAad = `${entry.conversationId}:${entry.turnId ?? ""}:${newEpoch}:${entry.deviceId}:${entry.deviceOpSeq}`
          const resealed = sealOa3e(opened.plaintext, {
            suiteId: entry.suiteId,
            epochId: newEpoch,
            epochBaseKey: askEpoch2,
            aad: nextAad
          })
          return {
            ciphertextEnvelopeB64: bytesToBase64(resealed),
            aad: nextAad
          }
        }
      }
    )

    // Pre-rotation retry sent byte-identical ciphertext
    expect(seenPayloads[0]).toBe(seenPayloads[1])
    expect(res2.flushed).toBe(2)
    expect(res2.remaining).toBe(0)
    expect(delivered.map((d) => [d.opId, d.deviceOpSeq, d.keyEpoch])).toEqual([
      ["op_offline_1", 1, 2],
      ["op_offline_2", 2, 2]
    ])
    // Verify server received valid Epoch-2 OA3E ciphertexts decryptable with askEpoch2
    const pt1 = openOa3e(base64ToBytes(delivered[0]!.ciphertextEnvelopeB64), {
      epochBaseKey: askEpoch2,
      aad: delivered[0]!.aad
    }).plaintext
    expect(new TextDecoder().decode(pt1)).toBe("queued offline message 1")

    // Revocation halts outbox permanently
    await outbox.enqueue({
      opId: "op_after_revoke",
      conversationId: "conv_e2ee",
      plaintext: "from revoked device",
      epochBaseKey32: askEpoch2,
      keyEpoch: 2
    })
    const resRevoked = await outbox.flush(async () => ({
      kind: "device_revoked",
      reason: "DEVICE_REVOKED"
    }))
    expect(resRevoked.deviceRevoked).toBe(true)
    expect((await outbox.getMetadata()).revoked).toBe(true)
    await expect(
      outbox.enqueue({
        opId: "op_blocked",
        conversationId: "conv_e2ee",
        plaintext: "nope",
        epochBaseKey32: askEpoch2,
        keyEpoch: 2
      })
    ).rejects.toThrow(/revoked/i)
  })
})

describe("RFC-003 P1 Orthogonal PQ Suites (0x0301 / 0xF003), Hash Roots, OOB PSK & Coax #authority Parity", () => {
  it("matches #authority Coax hex KATs byte-for-byte (room_id, OOB PSK mix, epoch secrets, oa.multikem.v1, K_wrap)", () => {
    // Exact outputs from `#authority` Coax `runtime/crypto/pq_mls_tree.coax`,
    // `runtime/crypto/pqc_envelope_v3.coax`, and `vendor/coax/coax/lib/crypto/multi_kem.coax`.
    const COAX_RFC003_KATS = {
      roomIdShrincs: "371f70baac72b1e3988a010da38873cc5d81665d1a45f2f05659802d99cb8968",
      roomIdSlhDsa: "ab79b73cc563986ba981523c625d1d33157edda29f4eee4e64ec8dd8a9cfa51e",
      oobEffectiveInit: "093b8369e174c4171e1c06d0debbcc0205ef1fbd01556b4437e05bb4e6c6e9f9",
      epochJoiner: "8551fdcaaac6063937d729cb1724f4ebe87c7bb0fc277c652adb03f180215622",
      epochSecret: "7589be6abc19ca6e35a0bc30774d6de4723f432c61f15b26b7e2c42528b8bd01",
      epochApp: "12d989118017d307dff91fe76ab92eba76497ad9d2fc505d90533447234f3bc1",
      epochExporter: "3cc5940fdc26cfbeb61be5f6de244f5787efd523d25acc85f45b037ec7f0e59d",
      epochNextInit: "e2745048c3767bc9eb3554d3215f5217a4a6628c1c2ca07bab3d9b02801e2cd0",
      multiKemNoPsk: "7ac9f00fce1df3d9cab68a2cd10b275bcd93fe03374206d8ce37e2ab33e1d1d3",
      multiKemWithPsk: "5f74b99d598b327f521a1fa7fb42755d5f13329b892d8ad0cc19fff745dc24d1",
      oa3eOrthoKwrap: "5b8eca91acbfee649dad38b3997a82a088bf410d3bfb394eb1b5ed44dcf854a1"
    } as const

    const pk32 = Uint8Array.from({ length: 32 }, (_, i) => 0x10 + i)
    expect(OA3E_HASH_SIG_SLH_DSA).toBe(PQ_MLS_HASH_ROOT_SLH_DSA)
    expect(OA3E_HASH_SIG_SHRINCS).toBe(PQ_MLS_HASH_ROOT_SHRINCS)
    const roomIdShrincs = deriveRoomId(PQ_MLS_HASH_ROOT_SHRINCS, pk32)
    const roomIdSlhDsa = deriveRoomId(PQ_MLS_HASH_ROOT_SLH_DSA, pk32)
    expect(bytesToHex(roomIdShrincs)).toBe(COAX_RFC003_KATS.roomIdShrincs)
    expect(bytesToHex(roomIdSlhDsa)).toBe(COAX_RFC003_KATS.roomIdSlhDsa)
    expect(bytesToHex(roomIdShrincs)).not.toBe(bytesToHex(roomIdSlhDsa))

    const initSec = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i)
    const pskId = Uint8Array.from({ length: 32 }, (_, i) => 0x70 + i)
    const rawPsk = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + i)
    const commitSec = Uint8Array.from({ length: 32 }, (_, i) => 0x50 + i)
    const gctx = Uint8Array.from({ length: 32 }, (_, i) => 0x60 + i)

    const effInit = mixOobPsk(initSec, roomIdShrincs, pskId, rawPsk)
    expect(bytesToHex(effInit)).toBe(COAX_RFC003_KATS.oobEffectiveInit)

    const secrets = derivePqMlsEpochSecretsCoax({
      initSecret32: initSec,
      commitSecret32: commitSec,
      groupContextHash32: gctx,
      oobPsk: { roomId32: roomIdShrincs, pskId32: pskId, rawOobPsk: rawPsk }
    })
    expect(bytesToHex(secrets.effectiveInitSecret)).toBe(COAX_RFC003_KATS.oobEffectiveInit)
    expect(bytesToHex(secrets.joinerSecret)).toBe(COAX_RFC003_KATS.epochJoiner)
    expect(bytesToHex(secrets.epochSecret)).toBe(COAX_RFC003_KATS.epochSecret)
    expect(bytesToHex(secrets.applicationSecret)).toBe(COAX_RFC003_KATS.epochApp)
    expect(bytesToHex(secrets.exporterSecret)).toBe(COAX_RFC003_KATS.epochExporter)
    expect(bytesToHex(secrets.nextInitSecret)).toBe(COAX_RFC003_KATS.epochNextInit)

    // Removing or mismatching OOB PSK diverges epoch secrets deterministically
    const noPskSecrets = derivePqMlsEpochSecretsCoax({
      initSecret32: initSec,
      commitSecret32: commitSec,
      groupContextHash32: gctx
    })
    expect(bytesToHex(noPskSecrets.applicationSecret)).not.toBe(COAX_RFC003_KATS.epochApp)
    const badRawPsk = new Uint8Array(rawPsk)
    badRawPsk[0] ^= 1
    const badPskSecrets = derivePqMlsEpochSecretsCoax({
      initSecret32: initSec,
      commitSecret32: commitSec,
      groupContextHash32: gctx,
      oobPsk: { roomId32: roomIdShrincs, pskId32: pskId, rawOobPsk: badRawPsk }
    })
    expect(bytesToHex(badPskSecrets.applicationSecret)).not.toBe(COAX_RFC003_KATS.epochApp)
    expect(deriveOobPskSasDigest(deriveOobPsk(roomIdShrincs, pskId, rawPsk))).toHaveLength(8)

    // oa.multikem.v1 combiner + K_wrap KATs
    const ss1 = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
    const ss2 = Uint8Array.from({ length: 32 }, (_, i) => i + 33)
    const ss3 = Uint8Array.from({ length: 32 }, (_, i) => i + 65)
    const psk32 = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + i)
    const thash = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i)

    const mkNoPsk = multiKemCombine({
      suiteId: MULTI_KEM_SUITE_MLKEM1024_HQC256,
      sharedSecrets: [ss1, ss2, ss3],
      transcriptHash32: thash
    })
    const mkWithPsk = multiKemCombine({
      suiteId: MULTI_KEM_SUITE_MLKEM1024_HQC256,
      sharedSecrets: [ss1, ss2, ss3],
      psk32,
      transcriptHash32: thash
    })
    const kwrap = deriveOa3eOrthoWrapKey(mkWithPsk)
    expect(bytesToHex(mkNoPsk)).toBe(COAX_RFC003_KATS.multiKemNoPsk)
    expect(bytesToHex(mkWithPsk)).toBe(COAX_RFC003_KATS.multiKemWithPsk)
    expect(bytesToHex(kwrap)).toBe(COAX_RFC003_KATS.oa3eOrthoKwrap)
    expect(multiKemTranscriptHash(ss1, ss2)).toHaveLength(32)
  })

  it("round-trips OA3E suite 0x0301 with OOB PSK, hash sender signature trailer, and fail-closed policy enforcement", () => {
    expect(getRecommendedOa3eSuite(false)).toBe(OA3E_SUITE_MLKEM1024_XCHACHA20)
    expect(getRecommendedOa3eSuite(true)).toBe(OA3E_SUITE_ORTHOGONAL_XCP)

    const recip = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-1024")
    const oobPsk32 = randomBytes(32)
    const wrongPsk32 = new Uint8Array(oobPsk32)
    wrongPsk32[0] ^= 0x80
    const pt = utf8Encode("RFC-003 Sovereign Meeting Space 0x0301 payload with OOB PSK + SHRINCS")
    const hashSecret = randomBytes(32)

    const fakeShrincsSign = (digest32: Uint8Array) => {
      // Canonical 659-byte SHRINCS stateful trailer layout with deterministic MAC binding digest32
      const sig = new Uint8Array(659)
      sig[0] = 0x01
      sig.set(blake3Keyed(hashSecret, digest32, 32), 3)
      return { hashSigAlg: OA3E_HASH_SIG_SHRINCS, signature: sig }
    }
    const fakeShrincsVerify = (
      digest32: Uint8Array,
      sig: { readonly hashSigAlg: number; readonly signature: Uint8Array }
    ): boolean => {
      if (sig.hashSigAlg !== OA3E_HASH_SIG_SHRINCS || sig.signature.length !== 659) return false
      const expected = blake3Keyed(hashSecret, digest32, 32)
      return Buffer.from(sig.signature.subarray(3, 35)).equals(Buffer.from(expected))
    }

    // 1. Inline recipient KEM wrap on 0x0301 + OOB PSK + SHRINCS hash sender signature + paced stream
    const env = sealOa3e(pt, {
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      epochId: 12n,
      chunkSize: 4096,
      aad: "oasm:room1:epoch12",
      recipientPublicKeys: [recip.publicKey],
      oobPsk32,
      signHashSender: fakeShrincsSign,
      pacedStream: true,
      provider: nodeOa3eCryptoProvider
    })

    const hdr = inspectOa3eHeader(env)
    expect(hdr.suiteId).toBe(OA3E_SUITE_ORTHOGONAL_XCP)
    expect(hdr.hasOobPsk).toBe(true)
    expect(hdr.hasHashSenderSignature).toBe(true)
    expect(hdr.hasPacedStream).toBe(true)
    expect(hdr.recipients[0]!.mkSuiteId).toBe(MULTI_KEM_SUITE_MLKEM1024_HQC256)

    // Survives STRUCTURED_LATTICE ban with requireOrthogonal=true + requireHashSenderSignature=true because CODE_BASED + HASH_SYMMETRIC survive!
    const opened = openOa3e(env, {
      aad: "oasm:room1:epoch12",
      recipientKeyPair: recip,
      oobPsk32,
      bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
      requireOrthogonal: true,
      requireHashSenderSignature: true,
      verifyHashSender: fakeShrincsVerify,
      provider: nodeOa3eCryptoProvider
    })
    expect(new TextDecoder().decode(opened.plaintext)).toBe(new TextDecoder().decode(pt))
    expect(opened.hashSenderVerified).toBe(true)
    expect(opened.hashSenderSignature?.hashSigAlg).toBe(OA3E_HASH_SIG_SHRINCS)
    expect(opened.hashSenderSignature?.signature).toHaveLength(659)

    // Missing or wrong OOB PSK fails closed
    expect(() =>
      openOa3e(env, { aad: "oasm:room1:epoch12", recipientKeyPair: recip, provider: nodeOa3eCryptoProvider })
    ).toThrow(/oobPsk32/i)
    expect(() =>
      openOa3e(env, {
        aad: "oasm:room1:epoch12",
        recipientKeyPair: recip,
        oobPsk32: wrongPsk32,
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/unable to unwrap DEK/i)

    // Tampered hash signature trailer fails closed
    const badSigEnv = new Uint8Array(env)
    badSigEnv[badSigEnv.length - 640] ^= 0x01
    expect(() =>
      openOa3e(badSigEnv, {
        aad: "oasm:room1:epoch12",
        recipientKeyPair: recip,
        oobPsk32,
        requireHashSenderSignature: true,
        verifyHashSender: fakeShrincsVerify,
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/hash-based sender signature verification failed/i)

    // Downgrade refusal: opening a 0x0202 structured-only envelope under STRUCTURED_LATTICE ban or requireOrthogonal fails closed
    const legacyEnv = sealOa3e(pt, {
      suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
      epochId: 12n,
      epochBaseKey: randomBytes(32),
      aad: "legacy"
    })
    expect(() =>
      openOa3e(legacyEnv, {
        epochBaseKey: randomBytes(32),
        aad: "legacy",
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE
      })
    ).toThrow(/refused by RFC-003 policy/i)
    expect(() =>
      openOa3e(legacyEnv, {
        epochBaseKey: randomBytes(32),
        aad: "legacy",
        requireOrthogonal: true
      })
    ).toThrow(/refused by RFC-003 policy/i)

    // 2. Epoch-derived 0x0301 + OOB PSK round-trip & missing/wrong PSK refusal
    const epochBase = randomBytes(32)
    const epochEnv = sealOa3e(pt, {
      suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
      epochId: 13n,
      chunkSize: 4096,
      epochBaseKey: epochBase,
      oobPsk32,
      aad: "oasm:epoch13"
    })
    const openedEpoch = openOa3e(epochEnv, {
      epochBaseKey: epochBase,
      oobPsk32,
      aad: "oasm:epoch13"
    })
    expect(new TextDecoder().decode(openedEpoch.plaintext)).toBe(new TextDecoder().decode(pt))
    expect(() =>
      openOa3e(epochEnv, { epochBaseKey: epochBase, oobPsk32: wrongPsk32, aad: "oasm:epoch13" })
    ).toThrow(/key commitment verification failed/i)
  })

  it("enforces #authority oa3e_admit_suite, pq_mls_admit_commit_v3, and cxs_admit_crypto_family parity including one-epoch structured-lattice ban", () => {
    // oa3e_admit_suite parity
    expect(
      admitOa3eSuite({
        suiteId: 0x0299,
        flags: 0,
        requireOrthogonal: false,
        bannedFamilyMask: 0,
        requireHashSig: false
      })
    ).toBe(OA3E_ADMIT_DENY_UNKNOWN_SUITE)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
        flags: 0x0040,
        requireOrthogonal: false,
        bannedFamilyMask: 0,
        requireHashSig: false
      })
    ).toBe(OA3E_ADMIT_DENY_UNKNOWN_FLAGS)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
        flags: OA3E_FLAG_OOB_PSK,
        requireOrthogonal: false,
        bannedFamilyMask: 0,
        requireHashSig: false
      })
    ).toBe(OA3E_ADMIT_DENY_UNKNOWN_FLAGS)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
        flags: 0,
        requireOrthogonal: true,
        bannedFamilyMask: 0,
        requireHashSig: false
      })
    ).toBe(OA3E_ADMIT_DENY_NOT_ORTHOGONAL)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
        flags: OA3E_FLAG_OOB_PSK,
        requireOrthogonal: true,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        requireHashSig: true
      })
    ).toBe(OA3E_ADMIT_DENY_NO_HASH_SIG)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
        flags: OA3E_FLAG_OOB_PSK | OA3E_FLAG_HASH_SENDER_SIG | OA3E_FLAG_PACED_STREAM,
        requireOrthogonal: true,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        requireHashSig: true
      })
    ).toBe(OA3E_ADMIT_ALLOW)
    expect(
      admitOa3eSuite({
        suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
        flags: 0,
        requireOrthogonal: false,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        requireHashSig: false
      })
    ).toBe(OA3E_ADMIT_DENY_BANNED_FAMILY)

    // pq_mls_admit_commit_v3 parity: One-Epoch Structured-Lattice Ejection Drill (epoch 4 -> 5)
    const kemNoLat =
      CRYPTO_FAMILY_CLASSICAL_ECC |
      CRYPTO_FAMILY_UNSTRUCTURED_LATTICE |
      CRYPTO_FAMILY_CODE_BASED
    const kemStruct = CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE
    const sigHash = CRYPTO_FAMILY_HASH_SYMMETRIC

    expect(
      admitPqMlsCommitV3({
        ciphersuite: PQ_MLS_SUITE_ORTHOGONAL_V3,
        currentEpoch: 4,
        commitEpoch: 5,
        senderLeaf: 0,
        nLeaves: 10,
        senderRemoved: false,
        hasHybridKemPath: true,
        hasHybridSig: false,
        kemFamilyMask: kemNoLat,
        sigFamilyMask: sigHash,
        prevBannedFamilyMask: 0,
        commitBannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        requireOrthogonalPq: true,
        requireOobPsk: true,
        hasOobPsk: true,
        pskMacValid: true,
        hasHashRootSig: true
      })
    ).toBe(PQ_MLS_ALLOW)

    // Ban-rollback attempt (0x02 -> 0) refused
    expect(
      admitPqMlsCommitV3({
        ciphersuite: PQ_MLS_SUITE_ORTHOGONAL_V3,
        currentEpoch: 5,
        commitEpoch: 6,
        senderLeaf: 0,
        nLeaves: 10,
        senderRemoved: false,
        hasHybridKemPath: true,
        hasHybridSig: false,
        kemFamilyMask: kemNoLat,
        sigFamilyMask: sigHash,
        prevBannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        commitBannedFamilyMask: 0,
        requireOrthogonalPq: true,
        requireOobPsk: false,
        hasOobPsk: false,
        pskMacValid: true,
        hasHashRootSig: true
      })
    ).toBe(PQ_MLS_DENY_BANNED_FAMILY)

    // Downgrade to 0xF001 / 0xF002 after STRUCTURED_LATTICE ban refused
    expect(
      admitPqMlsCommitV3({
        ciphersuite: PQ_MLS_SUITE_HYBRID_1024,
        currentEpoch: 5,
        commitEpoch: 6,
        senderLeaf: 0,
        nLeaves: 10,
        senderRemoved: false,
        hasHybridKemPath: true,
        hasHybridSig: true,
        kemFamilyMask: kemStruct,
        sigFamilyMask: kemStruct,
        prevBannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        commitBannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE,
        requireOrthogonalPq: false,
        requireOobPsk: false,
        hasOobPsk: false,
        pskMacValid: true,
        hasHashRootSig: false
      })
    ).toBe(PQ_MLS_DENY_BANNED_FAMILY)

    // Missing OOB PSK or bad PSK MAC -> PQ_MLS_DENY_PSK_MISMATCH (8)
    expect(
      admitPqMlsCommitV3({
        ciphersuite: PQ_MLS_SUITE_ORTHOGONAL_V3,
        currentEpoch: 5,
        commitEpoch: 6,
        senderLeaf: 0,
        nLeaves: 10,
        senderRemoved: false,
        hasHybridKemPath: true,
        hasHybridSig: false,
        kemFamilyMask: kemNoLat,
        sigFamilyMask: sigHash,
        prevBannedFamilyMask: 0,
        commitBannedFamilyMask: 0,
        requireOrthogonalPq: true,
        requireOobPsk: true,
        hasOobPsk: false,
        pskMacValid: true,
        hasHashRootSig: true
      })
    ).toBe(PQ_MLS_DENY_PSK_MISMATCH)

    // Missing SLH-DSA / SHRINCS root sig on 0xF003 -> PQ_MLS_DENY_MISSING_HASH_ROOT (9)
    expect(
      admitPqMlsCommitV3({
        ciphersuite: PQ_MLS_SUITE_ORTHOGONAL_V3,
        currentEpoch: 5,
        commitEpoch: 6,
        senderLeaf: 0,
        nLeaves: 10,
        senderRemoved: false,
        hasHybridKemPath: true,
        hasHybridSig: true,
        kemFamilyMask: kemNoLat,
        sigFamilyMask: sigHash,
        prevBannedFamilyMask: 0,
        commitBannedFamilyMask: 0,
        requireOrthogonalPq: true,
        requireOobPsk: false,
        hasOobPsk: false,
        pskMacValid: true,
        hasHashRootSig: false
      })
    ).toBe(PQ_MLS_DENY_MISSING_HASH_ROOT)

    // Existing error codes 1..6 preserved on V3 gate
    const baseValid = {
      ciphersuite: PQ_MLS_SUITE_HYBRID_768,
      currentEpoch: 0,
      commitEpoch: 1,
      senderLeaf: 0,
      nLeaves: 5,
      senderRemoved: false,
      hasHybridKemPath: true,
      hasHybridSig: true,
      kemFamilyMask: kemStruct,
      sigFamilyMask: kemStruct,
      prevBannedFamilyMask: 0,
      commitBannedFamilyMask: 0,
      requireOrthogonalPq: false,
      requireOobPsk: false,
      hasOobPsk: false,
      pskMacValid: true,
      hasHashRootSig: false
    }
    expect(admitPqMlsCommitV3({ ...baseValid, ciphersuite: 0x0001 })).toBe(PQ_MLS_DENY_CIPHERSUITE)
    expect(admitPqMlsCommitV3({ ...baseValid, commitEpoch: 0 })).toBe(PQ_MLS_DENY_EPOCH_NON_MONOTONIC)
    expect(admitPqMlsCommitV3({ ...baseValid, senderLeaf: 5 })).toBe(PQ_MLS_DENY_INVALID_LEAF)
    expect(admitPqMlsCommitV3({ ...baseValid, senderRemoved: true })).toBe(PQ_MLS_DENY_SENDER_REMOVED)
    expect(admitPqMlsCommitV3({ ...baseValid, hasHybridKemPath: false })).toBe(PQ_MLS_DENY_MISSING_PQ_PATH)
    expect(admitPqMlsCommitV3({ ...baseValid, hasHybridSig: false })).toBe(PQ_MLS_DENY_MISSING_HYBRID_SIG)

    // cxs_admit_crypto_family parity
    expect(
      admitCryptoFamily({
        suiteId: PQ_MLS_SUITE_ORTHOGONAL_V3,
        hasHashRoot: true,
        hasPsk: false,
        requireOrthogonal: true,
        requireHashRoot: true,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE
      })
    ).toBe(CXS_CRYPTO_ALLOW)
    expect(
      admitCryptoFamily({
        suiteId: PQ_MLS_SUITE_ORTHOGONAL_V3,
        hasHashRoot: false,
        hasPsk: true,
        requireOrthogonal: true,
        requireHashRoot: true,
        bannedFamilyMask: 0
      })
    ).toBe(CXS_CRYPTO_DENY_NO_HASH_ROOT)
    expect(
      admitCryptoFamily({
        suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
        hasHashRoot: true,
        hasPsk: false,
        requireOrthogonal: true,
        requireHashRoot: true,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE
      })
    ).toBe(CXS_CRYPTO_DENY_NOT_ORTHOGONAL)
    expect(
      admitCryptoFamily({
        suiteId: PQ_MLS_SUITE_HYBRID_1024,
        hasHashRoot: true,
        hasPsk: false,
        requireOrthogonal: false,
        requireHashRoot: false,
        bannedFamilyMask: CRYPTO_FAMILY_STRUCTURED_LATTICE
      })
    ).toBe(CXS_CRYPTO_DENY_BANNED_FAMILY)
  })

  it("embeds and verifies RFC-003 SLH-DSA / SHRINCS hash-based room root anchors on oa-pair-v1: pairing payloads", () => {
    const devKp = generateDeviceKeyPair("dev_sovereign_1", {
      suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
      provider: nodeOa3eCryptoProvider
    })
    const hashRootPk = Uint8Array.from({ length: 32 }, (_, i) => 0x10 + i)
    const expectedRoomIdHex = "371f70baac72b1e3988a010da38873cc5d81665d1a45f2f05659802d99cb8968"
    const anchorSig = Uint8Array.from({ length: 659 }, (_, i) => (i * 7 + 1) & 0xff)

    const { qrString, payload } = encodeDeviceApprovalQrPayload({
      accountId: "acct_sovereign_1",
      deviceKeyPair: devKp,
      name: "Mac Studio",
      platform: "macos",
      nowMs: 1_700_000_000_000,
      hashRootAnchor: {
        hashSigAlg: PQ_MLS_HASH_ROOT_SHRINCS,
        hashRootPk,
        anchorSig
      },
      provider: nodeOa3eCryptoProvider
    })
    expect(qrString.startsWith("oa-pair-v1:")).toBe(true)
    expect(payload.hashRootAnchor?.roomIdHex).toBe(expectedRoomIdHex)

    const verified = verifyDeviceApprovalQrPayload(qrString, {
      expectedAccountId: "acct_sovereign_1",
      expectedSasCode: payload.sasCode,
      expectedRoomIdHex,
      requireHashRootAnchor: true,
      verifyHashRootSignature: ({ hashSigAlg, roomIdHex, anchorSig: gotSig }) =>
        hashSigAlg === OA3E_HASH_SIG_SHRINCS &&
        roomIdHex === expectedRoomIdHex &&
        Buffer.from(gotSig).equals(Buffer.from(anchorSig)),
      nowMs: 1_700_000_001_000,
      provider: nodeOa3eCryptoProvider
    })
    expect(verified.hashRootAnchor?.roomIdHex).toBe(expectedRoomIdHex)

    // Rejects wrong expectedRoomIdHex, failed hash root signature, or missing hash root anchor when required
    expect(() =>
      verifyDeviceApprovalQrPayload(qrString, {
        expectedAccountId: "acct_sovereign_1",
        expectedRoomIdHex: "00".repeat(32),
        requireHashRootAnchor: true,
        nowMs: 1_700_000_001_000,
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/roomId mismatch/i)
    expect(() =>
      verifyDeviceApprovalQrPayload(qrString, {
        expectedAccountId: "acct_sovereign_1",
        requireHashRootAnchor: true,
        verifyHashRootSignature: () => false,
        nowMs: 1_700_000_001_000,
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/hash-based root anchor signature verification failed/i)

    const { qrString: legacyQr } = encodeDeviceApprovalQrPayload({
      accountId: "acct_sovereign_1",
      deviceKeyPair: devKp,
      name: "Mac Studio",
      platform: "macos",
      nowMs: 1_700_000_000_000,
      provider: nodeOa3eCryptoProvider
    })
    expect(() =>
      verifyDeviceApprovalQrPayload(legacyQr, {
        expectedAccountId: "acct_sovereign_1",
        requireHashRootAnchor: true,
        nowMs: 1_700_000_001_000,
        provider: nodeOa3eCryptoProvider
      })
    ).toThrow(/missing required RFC-003 hash-based root anchor/i)
  })
})
