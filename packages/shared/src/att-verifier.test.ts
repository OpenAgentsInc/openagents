import { describe, expect, it } from "vitest"
import attV2Fixture from "../../../protocols/proto/fixtures/att-v2-vectors.json" with { type: "json" }
import {
  ATT_V2_ZERO_32_HEX,
  atLevelMeetsFloor,
  atLevelRank,
  computeAttBindingV2Hex,
  decodeDerEcdsaP256Signature,
  evaluateAttestationPolicy,
  isValidP256Sec1PublicKey,
  verifyAttestationEvidence,
  verifyP256EcdsaDigest,
  type AttestationEvidence,
  type AttestationPolicy
} from "./att-verifier.ts"
import { hexToBytes } from "./sha256.ts"

interface KatVector {
  readonly id: string
  readonly kind: AttestationEvidence["kind"]
  readonly binding: AttestationEvidence["binding"]
  readonly declaredBinding?: string
  readonly attestationObject?: string
  readonly clientDataHash?: string
  readonly expectedRootCertSha256?: string
  readonly posture?: {
    readonly sipEnabled: boolean
    readonly hardenedRuntime: boolean
    readonly denyAttach: boolean
    readonly getTaskAllow: boolean
  }
  readonly tpmsAttest?: string
  readonly pcrValues?: Readonly<Record<string, string>>
  readonly profile?: string
  readonly akPublicKeySec1?: string
  readonly quoteSignature?: string
  readonly quote?: string
  readonly report?: string
  readonly nvidiaCcBundle?: string
  readonly cloudProvenanceVerified?: boolean
  readonly policy: AttestationPolicy
  readonly expected: {
    readonly ok: boolean
    readonly atLevel?: string
    readonly bindingV2Hex?: string
    readonly pcrDigestHex?: string
    readonly measurementHex?: string
    readonly code?: string
  }
}

interface KatFixture {
  readonly schema: string
  readonly common: Readonly<Record<string, string>>
  readonly bindings: Readonly<Record<string, string>>
  readonly vectors: ReadonlyArray<KatVector>
}

const loadFixture = (): KatFixture => attV2Fixture as unknown as KatFixture

const toEvidence = (v: KatVector): AttestationEvidence => {
  switch (v.kind) {
    case "open":
      return {
        kind: "open",
        binding: v.binding,
        ...(v.declaredBinding ? { declaredBinding: v.declaredBinding } : {})
      }
    case "apple-app-attest-v3":
      return {
        kind: "apple-app-attest-v3",
        binding: v.binding,
        attestationObject: v.attestationObject!,
        clientDataHash: v.clientDataHash!,
        posture: v.posture!,
        ...(v.expectedRootCertSha256 ? { expectedRootCertSha256: v.expectedRootCertSha256 } : {})
      }
    case "tpm2-quote": {
      const pcrValues: Record<number, string> = {}
      for (const [k, val] of Object.entries(v.pcrValues ?? {})) {
        pcrValues[Number(k)] = val
      }
      return {
        kind: "tpm2-quote",
        binding: v.binding,
        tpmsAttest: v.tpmsAttest!,
        pcrValues,
        profile: v.profile!,
        ...(v.akPublicKeySec1 ? { akPublicKeySec1: v.akPublicKeySec1 } : {}),
        ...(v.quoteSignature ? { quoteSignature: v.quoteSignature } : {})
      }
    }
    case "tdx-v4":
      return {
        kind: "tdx-v4",
        binding: v.binding,
        quote: v.quote!,
        ...(v.nvidiaCcBundle ? { nvidiaCcBundle: v.nvidiaCcBundle } : {}),
        ...(v.cloudProvenanceVerified !== undefined
          ? { cloudProvenanceVerified: v.cloudProvenanceVerified }
          : {})
      }
    case "sev-snp-v2":
      return {
        kind: "sev-snp-v2",
        binding: v.binding,
        report: v.report!,
        ...(v.nvidiaCcBundle ? { nvidiaCcBundle: v.nvidiaCcBundle } : {}),
        ...(v.cloudProvenanceVerified !== undefined
          ? { cloudProvenanceVerified: v.cloudProvenanceVerified }
          : {})
      }
    case "nvidia-cc":
      return {
        kind: "nvidia-cc",
        binding: v.binding,
        bundle: v.nvidiaCcBundle!,
        ...(v.cloudProvenanceVerified !== undefined
          ? { cloudProvenanceVerified: v.cloudProvenanceVerified }
          : {})
      }
  }
}

describe("RFC-002 Zero-.wasm Client Attestation Verifier (att-verifier.ts, #14556)", () => {
  it("verifies RFC 6979 A.2.5 ECDSA-P256 KATs (raw 64B & DER) and rejects tampered keys/sigs", () => {
    const pk = hexToBytes(
      "04" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    )
    expect(isValidP256Sec1PublicKey(pk)).toBe(true)

    const sampleHash = hexToBytes("af2bdbe1aa9b6ec1e2ade1d694f41fc71a831d0268e9891562113d8a62add1bf")
    const sampleSig = hexToBytes(
      "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    )
    expect(verifyP256EcdsaDigest(sampleHash, pk, sampleSig)).toBe(true)

    // Tampered hash & tampered pubkey fail closed
    const badHash = new Uint8Array(sampleHash)
    badHash[31]! ^= 1
    expect(verifyP256EcdsaDigest(badHash, pk, sampleSig)).toBe(false)
    const offCurve = new Uint8Array(pk)
    offCurve[64]! ^= 1
    expect(isValidP256Sec1PublicKey(offCurve)).toBe(false)
    expect(verifyP256EcdsaDigest(sampleHash, offCurve, sampleSig)).toBe(false)

    // Strict DER decoding
    const der = hexToBytes(
      "3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    )
    expect(decodeDerEcdsaP256Signature(der)).not.toBeNull()
    expect(verifyP256EcdsaDigest(sampleHash, pk, der)).toBe(true)
    expect(decodeDerEcdsaP256Signature(hexToBytes("3006020181020102"))).toBeNull()
  })

  it("matches every frozen differential KAT vector in protocols/proto/fixtures/att-v2-vectors.json bit-for-bit", () => {
    const fixture = loadFixture()
    expect(fixture.schema).toBe("openagents.att-v2-vectors.v1")
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(13)

    // Verify canonical binding_v2 digests directly
    const t1 = computeAttBindingV2Hex({
      endpointIdentityPk: fixture.common["endpoint_identity_pk"]!,
      oa3eKemPk: fixture.common["oa3e_kem_pk"]!,
      hwPskPk: "",
      releaseEventId: fixture.common["release_event_id"]!,
      modelMerkleRoot: fixture.common["model_merkle_root"]!,
      loraSha256: null
    })
    expect(t1).toBe(fixture.bindings["tier1_no_psk_no_lora"])

    const t2 = computeAttBindingV2Hex({
      endpointIdentityPk: fixture.common["endpoint_identity_pk"]!,
      oa3eKemPk: fixture.common["oa3e_kem_pk"]!,
      hwPskPk: fixture.common["hw_psk_pk"]!,
      releaseEventId: fixture.common["release_event_id"]!,
      modelMerkleRoot: fixture.common["model_merkle_root"]!,
      loraSha256: fixture.common["lora_sha256"]!
    })
    expect(t2).toBe(fixture.bindings["tier2_with_psk_and_lora"])

    for (const vec of fixture.vectors) {
      const ev = toEvidence(vec)
      const res = evaluateAttestationPolicy(ev, vec.policy)
      expect(res.ok, `vector ${vec.id}`).toBe(vec.expected.ok)
      if (vec.expected.ok) {
        if (!res.ok) throw new Error(`Expected ok for ${vec.id}`)
        expect(res.atLevel, `vector ${vec.id} atLevel`).toBe(vec.expected.atLevel)
        if (vec.expected.bindingV2Hex) {
          expect(res.bindingV2Hex, `vector ${vec.id} bindingV2Hex`).toBe(vec.expected.bindingV2Hex)
        }
        if (vec.expected.pcrDigestHex) {
          expect(res.pcrDigestHex, `vector ${vec.id} pcrDigestHex`).toBe(vec.expected.pcrDigestHex)
        }
        if (vec.expected.measurementHex) {
          expect(res.measurementHex, `vector ${vec.id} measurementHex`).toBe(vec.expected.measurementHex)
        }
      } else {
        if (res.ok) throw new Error(`Expected rejection for ${vec.id}`)
        expect(res.code, `vector ${vec.id} error code`).toBe(vec.expected.code)
        if (vec.expected.atLevel) {
          expect(res.atLevel, `vector ${vec.id} atLevel`).toBe(vec.expected.atLevel)
        }
      }
    }
  })

  it("enforces monotonic tier ordering and fail-closed quote tampering across all 4 tiers", () => {
    expect(atLevelRank("open")).toBe(0)
    expect(atLevelRank("hardened-os")).toBe(1)
    expect(atLevelRank("measured-bare-metal")).toBe(2)
    expect(atLevelRank("tee")).toBe(3)
    expect(atLevelRank("tee-gpu")).toBe(4)
    expect(atLevelRank("tee-cloud")).toBe(5)
    expect(atLevelMeetsFloor("tee-gpu", "measured-bare-metal")).toBe(true)
    expect(atLevelMeetsFloor("hardened-os", "measured-bare-metal")).toBe(false)

    const fixture = loadFixture()
    const appVec = fixture.vectors.find((v) => v.id === "tier2-app-attest-v3-valid")!
    const appEv = toEvidence(appVec)
    if (appEv.kind !== "apple-app-attest-v3") throw new Error("unexpected kind")

    // Posture failure -> posture_insufficient
    const badPosture = evaluateAttestationPolicy(
      { ...appEv, posture: { ...appEv.posture, getTaskAllow: true } },
      appVec.policy
    )
    expect(badPosture.ok).toBe(false)
    if (!badPosture.ok) expect(badPosture.code).toBe("posture_insufficient")

    // Wrong root cert SHA-256 -> invalid_cert_chain
    const badRoot = evaluateAttestationPolicy(
      { ...appEv, expectedRootCertSha256: ATT_V2_ZERO_32_HEX },
      appVec.policy
    )
    expect(badRoot.ok).toBe(false)
    if (!badRoot.ok) expect(badRoot.code).toBe("invalid_cert_chain")

    // TPM 2.0 zero PCR value -> zero_pcr_value; tampered PCR value -> invalid_pcr_digest; bad sig -> invalid_signature
    const tpmVec = fixture.vectors.find((v) => v.id === "tier3-tpm2-bare-valid")!
    const tpmEv = toEvidence(tpmVec)
    if (tpmEv.kind !== "tpm2-quote") throw new Error("unexpected kind")

    const zeroPcr = verifyAttestationEvidence({
      ...tpmEv,
      pcrValues: { ...tpmEv.pcrValues, 7: ATT_V2_ZERO_32_HEX }
    })
    expect(zeroPcr.ok).toBe(false)
    if (!zeroPcr.ok) expect(zeroPcr.code).toBe("zero_pcr_value")

    const tamperedPcr = verifyAttestationEvidence({
      ...tpmEv,
      pcrValues: { ...tpmEv.pcrValues, 4: "ff".repeat(32) }
    })
    expect(tamperedPcr.ok).toBe(false)
    if (!tamperedPcr.ok) expect(tamperedPcr.code).toBe("invalid_pcr_digest")

    const badSigHex =
      (tpmVec.quoteSignature!.startsWith("0") ? "f" : "0") + tpmVec.quoteSignature!.slice(1)
    const badTpmSig = verifyAttestationEvidence({ ...tpmEv, quoteSignature: badSigHex })
    expect(badTpmSig.ok).toBe(false)
    if (!badTpmSig.ok) expect(badTpmSig.code).toBe("invalid_signature")

    const badProfile = verifyAttestationEvidence({ ...tpmEv, profile: "ubuntu-24.04" })
    expect(badProfile.ok).toBe(false)
    if (!badProfile.ok) expect(badProfile.code).toBe("unsupported_profile")

    // Intel TDX tampered signature -> invalid_signature; disallowed measurement -> measurement_not_allowed
    const tdxVec = fixture.vectors.find((v) => v.id === "tier4-tdx-v4-valid")!
    const tdxEv = toEvidence(tdxVec)
    if (tdxEv.kind !== "tdx-v4") throw new Error("unexpected kind")
    const qBytes = hexToBytes(tdxVec.quote!)
    qBytes[640]! ^= 0xff // flip signature byte
    const badTdxSig = evaluateAttestationPolicy({ ...tdxEv, quote: qBytes }, tdxVec.policy)
    expect(badTdxSig.ok).toBe(false)
    if (!badTdxSig.ok) expect(badTdxSig.code).toBe("invalid_signature")

    const badTdxMeas = evaluateAttestationPolicy(tdxEv, {
      ...tdxVec.policy,
      allowedMeasurements: ["00".repeat(48)]
    })
    expect(badTdxMeas.ok).toBe(false)
    if (!badTdxMeas.ok) expect(badTdxMeas.code).toBe("measurement_not_allowed")
  })
})
