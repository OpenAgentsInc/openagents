/**
 * Standalone `OACI PQ2`/`PQ3` Confidential Swarm Dispatcher (`OO-02`) for `PLANE_3_PYLON_SWARM`.
 *
 * Bridges OpenAI-compatible gateway chat completion requests to Mode-S1 Pylons speaking
 * `/v1/oaci/keys` + `/v1/oaci/chat/completions` (or `@blind` 3-hop PQ-Sphinx `/openagents/infer/1`):
 *   1. Instance-scoped `/v1/oaci/keys` cache (`TTL <= 60s`, zero module-level mutable state).
 *   2. Fail-closed `openagents.att.v2` quote + PQ binding signature verification (`AtLevel >= minTier`,
 *      exact `model_merkle_root` and `lora_sha256`, mandatory `hw_psk_pk` on `AtLevel >= 2`).
 *   3. Request sealing via `sealOaciInferenceRequest` (`0x0301` orthogonal `X25519 + ML-KEM-1024 + HQC-256`
 *      or `0x0202`/`0x0201`), streaming chunk unseal/unpad into standard OpenAI SSE frames with
 *      `X-OA-Timing`, terminal PQ `blind_usage` receipt verification, and `finally` subkey zeroization.
 *   4. Strictly `--zdr` safe: never logs prompts, responses, or raw cache keys.
 */

import { Data } from "effect"
import {
  ATT_V2_ZERO_32_HEX, evaluateAttestationPolicy, verifyAttestationEvidence,
  type AttBindingV2Input, type AttestationEvidence
} from "@openagentsinc/shared/att-verifier.ts"
import {
  OA3E_SUITE_MLKEM1024_XCHACHA20, OA3E_SUITE_MLKEM768_XCHACHA20, OA3E_SUITE_ORTHOGONAL_XCP,
  OACI_CELL_TYPE_DATA, OACI_CELL_TYPE_DECOY, OACI_CELL_TYPE_RECEIPT, OACI_USAGE_CTX_BYTES,
  base64ToBytes, computeOaciBlindUsageDigest, constantTimeEqual, decodeOaciBlindReceiptFrame,
  deriveOaciBlindReturnToken, isValidP256PublicKey, oaciAdmitReceiptSig, openOaciPacedResponseChunk,
  openOaciResponseChunk, randomBytes, unpadOaciChunk, verifyOaciDigest, zeroizeBytes,
  type Oa3eCryptoProvider, type OaciCryptoPolicy, type OaciDigestVerifierKeys, type OaciSigAlgId
} from "@openagentsinc/shared/e2ee-v3.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { writeU64Be } from "@openagentsinc/shared/e2ee-v3-primitives.ts"
import { Sha256, bytesToHex, concatBytes, hexToBytes, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import {
  OACI_DEFAULT_PACE_INTERVAL_MS, OACI_DEFAULT_PAD_BUCKET_BYTES, OACI_PROTOCOL_VERSION,
  isOaciAtLevel, isOaciAtLevelSufficient, oaciAtLevelRank, parseOaciStreamEvents,
  parseOaciSigAlgId, requiresOaciHwPsk, sealOaciInferenceRequest, verifyOaciAttestationBindingSignature,
  type OaciAtLevel, type OaciBlindRouteConfig, type OaciBlindUsageReceipt,
  type OaciEncryptedUsagePayload, type OaciEndpointDescriptor, type OaciSuiteId
} from "@openagentsinc/agent/providers/oaciClient.ts"

export const OACI_KEYS_MAX_TTL_MS = 60_000 as const
export const OACI_KEYS_DEFAULT_MAX_ENTRIES = 256 as const

const HEX64_RE = /^[0-9a-f]{64}$/
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true })

export type OaciSwarmDispatchErrorCode =
  | "INVALID_REQUEST_BODY"
  | "KEYS_FETCH_FAILED"
  | "KEYS_BUNDLE_MALFORMED"
  | "ATTESTATION_FAILED"
  | "BINDING_SIGNATURE_INVALID"
  | "POLICY_REJECTED"
  | "UPSTREAM_HTTP_ERROR"
  | "STREAM_VERIFICATION_FAILED"

export class OaciSwarmDispatchError extends Data.TaggedError("OaciSwarmDispatchError")<{
  readonly code: OaciSwarmDispatchErrorCode
  readonly status: number
  readonly message: string
}> {
  constructor(code: OaciSwarmDispatchErrorCode, status: number, message: string) {
    super({ code, status, message })
  }
}

export interface OaciSwarmBackendTarget {
  readonly id: string
  readonly chatCompletionsUrl: string
  readonly oaciKeysUrl?: string | undefined
  readonly token?: string | undefined
}

export type OaciEndpointPath = "/v1/chat/completions" | "/v1/completions"

/**
 * ZDR-safe post-turn audit metadata emitted after terminal OACI stream & PQ receipt verification.
 * Strictly zero prompt or completion text is ever included or logged.
 */
export interface SwarmAuditEnvelope {
  readonly requestId: string
  readonly backendId: string
  readonly endpointPath: OaciEndpointPath
  readonly pylonPubkey: string
  readonly atLevel: OaciAtLevel
  readonly modelMerkleRoot: string
  readonly loraSha256: string | null
  readonly blindUsageReceipt: OaciBlindUsageReceipt
  readonly logitCommitSha256: string | null
}

export interface OaciSwarmCandidate {
  readonly backend?: OaciSwarmBackendTarget | undefined
  readonly id?: string | undefined
  readonly url?: string | undefined
  readonly oaciKeysUrl?: string | undefined
  readonly token?: string | undefined
  readonly expectedModelMerkleRoot?: string | undefined
  readonly expectedLoraSha256?: string | null | undefined
  readonly admittedReleaseIds?: ReadonlyArray<string> | undefined
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  readonly expectedPcrValues?: Readonly<Record<number, string>> | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly oobPsk32?: Uint8Array | undefined
  readonly blindRoute?: OaciBlindRouteConfig | undefined
}

export interface CachedOaciPylonKeys {
  readonly keysUrl: string
  readonly chatUrl: string
  readonly endpoint: OaciEndpointDescriptor
  readonly releaseEventId: string
  readonly endpointIdentityPkHex: string
  readonly bindingSigAlg: OaciSigAlgId | undefined
  readonly expiresAtMs: number
}

export interface OaciPylonKeysCache {
  get(keysUrl: string, nowMs: number): CachedOaciPylonKeys | undefined
  set(keysUrl: string, entry: CachedOaciPylonKeys): void
  delete(keysUrl: string): boolean
  size(): number
}

export const createOaciPylonKeysCache = (maxEntries: number = OACI_KEYS_DEFAULT_MAX_ENTRIES): OaciPylonKeysCache => {
  const store = new Map<string, CachedOaciPylonKeys>()
  const cap = Math.max(1, Math.trunc(maxEntries))
  return {
    get: (keysUrl, nowMs) => {
      const hit = store.get(keysUrl)
      if (!hit) return undefined
      if (hit.expiresAtMs <= nowMs) {
        store.delete(keysUrl)
        return undefined
      }
      return hit
    },
    set: (keysUrl, entry) => {
      if (store.has(keysUrl)) store.delete(keysUrl)
      while (store.size >= cap) {
        const oldest = store.keys().next().value
        if (oldest === undefined) break
        store.delete(oldest)
      }
      store.set(keysUrl, entry)
    },
    delete: (keysUrl) => store.delete(keysUrl),
    size: () => store.size
  }
}

export interface OaciSwarmDispatchInput {
  readonly candidate: OaciSwarmCandidate
  readonly bodyText: string | Readonly<Record<string, unknown>>
  readonly endpointPath?: OaciEndpointPath | undefined
  readonly requestedMinTier?: OaciAtLevel | undefined
  readonly zdrRequired?: boolean | undefined
  readonly expectedModelMerkleRoot?: string | undefined
  readonly expectedLoraSha256?: string | null | undefined
  readonly admittedReleaseIds?: ReadonlyArray<string> | undefined
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  readonly expectedPcrValues?: Readonly<Record<number, string>> | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly oobPsk32?: Uint8Array | undefined
  readonly blindRoute?: OaciBlindRouteConfig | undefined
  readonly padBucketBytes?: number | undefined
  readonly allowUnquotedOpenTier?: boolean | undefined
  readonly onSwarmTurnCompleted?: ((envelope: SwarmAuditEnvelope) => void | Promise<void>) | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface OaciSwarmDispatcherConfig {
  readonly keysCacheTtlMs?: number | undefined
  readonly maxCacheEntries?: number | undefined
  readonly defaultMinTier?: OaciAtLevel | undefined
  readonly defaultCryptoPolicy?: OaciCryptoPolicy | undefined
  readonly admittedReleaseIds?: ReadonlyArray<string> | undefined
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  readonly allowUnquotedOpenTier?: boolean | undefined
  readonly onSwarmTurnCompleted?: ((envelope: SwarmAuditEnvelope) => void | Promise<void>) | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface OaciSwarmDispatcher {
  readonly dispatch: (input: OaciSwarmDispatchInput) => Promise<Response>
  readonly invalidateKeys: (urlOrOrigin: string) => boolean
  readonly cacheSize: () => number
}

const constantTimeHexEqual = (a: string, b: string): boolean =>
  a.length === b.length && constantTimeEqual(utf8Encode(a.toLowerCase()), utf8Encode(b.toLowerCase()))

const deriveOaciUrls = (
  rawUrl: string,
  explicitKeysUrl?: string,
  endpointPath: OaciEndpointPath = "/v1/chat/completions"
): { readonly keysUrl: string; readonly chatUrl: string } => {
  const parsed = new URL(rawUrl)
  const cleanPath = parsed.pathname.replace(/\/+$/, "")
  const basePath = cleanPath
    .replace(/\/v1\/oaci\/chat\/completions$/, "")
    .replace(/\/v1\/oaci\/completions$/, "")
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/v1\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/completions$/, "")
    .replace(/\/v1\/oaci\/keys$/, "")
    .replace(/\/v1$/, "")
  const prefix = `${parsed.origin}${basePath}`
  const keysUrl =
    explicitKeysUrl && explicitKeysUrl.trim().length > 0
      ? new URL(explicitKeysUrl.trim()).toString()
      : `${prefix}/v1/oaci/keys`
  const chatUrl =
    endpointPath === "/v1/completions"
      ? `${prefix}/v1/oaci/completions`
      : `${prefix}/v1/oaci/chat/completions`
  return { keysUrl, chatUrl }
}

const decodeFieldBytes = (obj: Record<string, unknown>, b64Key: string, hexKey: string): Uint8Array | undefined => {
  const b64 = obj[b64Key]
  if (typeof b64 === "string" && b64.trim().length > 0) return base64ToBytes(b64.trim())
  const hex = obj[hexKey]
  if (typeof hex === "string" && hex.trim().length > 0) return hexToBytes(hex.trim())
  return undefined
}

const parseOaciSuiteId = (raw: unknown): OaciSuiteId | null => {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN
  if (num === OA3E_SUITE_MLKEM768_XCHACHA20 || num === OA3E_SUITE_MLKEM1024_XCHACHA20 || num === OA3E_SUITE_ORTHOGONAL_XCP) {
    return num
  }
  return null
}

const parseVerifierKeys = (raw: unknown): OaciDigestVerifierKeys | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const p256PublicKey65 = decodeFieldBytes(rec, "p256_pk_b64", "p256_pk_hex")
  const slhPublicKey = decodeFieldBytes(rec, "slh_pk_b64", "slh_pk_hex")
  const shrincsPublicKey32 = decodeFieldBytes(rec, "shrincs_pk_b64", "shrincs_pk_hex")
  const mldsa87PublicKey2592 = decodeFieldBytes(rec, "mldsa87_pk_b64", "mldsa87_pk_hex")
  const slhAlg = typeof rec["slh_alg"] === "number" && Number.isInteger(rec["slh_alg"]) ? rec["slh_alg"] : undefined
  if (!p256PublicKey65 && !slhPublicKey && !shrincsPublicKey32 && !mldsa87PublicKey2592) return undefined
  return {
    ...(p256PublicKey65 ? { p256PublicKey65 } : {}),
    ...(slhAlg !== undefined ? { slhAlg } : {}),
    ...(slhPublicKey ? { slhPublicKey } : {}),
    ...(shrincsPublicKey32 ? { shrincsPublicKey32 } : {}),
    ...(mldsa87PublicKey2592 ? { mldsa87PublicKey2592 } : {})
  }
}

const buildJsonErrorResponse = (status: number, code: string, message: string, timingHeader?: string): Response =>
  new Response(
    JSON.stringify({ error: { code, type: "oaci_swarm_error", message } }),
    {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        ...(timingHeader ? { "x-oa-timing": timingHeader } : {})
      }
    }
  )

const verifyAndParseKeysBundle = (input: {
  readonly rawJson: unknown
  readonly keysUrl: string
  readonly chatUrl: string
  readonly backendId: string
  readonly effectiveMinTier: OaciAtLevel
  readonly expectedModelMerkleRoot?: string | undefined
  readonly expectedLoraSha256?: string | null | undefined
  readonly admittedReleaseIds?: ReadonlyArray<string> | undefined
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  readonly expectedPcrValues?: Readonly<Record<number, string>> | undefined
  readonly cryptoPolicy?: OaciCryptoPolicy | undefined
  readonly allowUnquotedOpenTier: boolean
  readonly expiresAtMs: number
}): CachedOaciPylonKeys => {
  if (typeof input.rawJson !== "object" || input.rawJson === null || Array.isArray(input.rawJson)) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Pylon /v1/oaci/keys response is not a JSON object")
  }
  const rec = input.rawJson as Record<string, unknown>
  const suiteId = parseOaciSuiteId(rec["suite_id"])
  if (suiteId === null) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Unsupported or missing suite_id in /v1/oaci/keys")
  }
  const declaredAtLevel = rec["at_level"]
  if (!isOaciAtLevel(declaredAtLevel)) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Invalid or missing at_level in /v1/oaci/keys")
  }
  const oa3eKemPublicKey = decodeFieldBytes(rec, "oa3e_kem_pk_b64", "oa3e_kem_pk_hex")
  if (!oa3eKemPublicKey) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Missing oa3e_kem_pk in /v1/oaci/keys")
  }
  const hwPskPublicKey = decodeFieldBytes(rec, "hw_psk_pk_b64", "hw_psk_pk_hex")
  if (requiresOaciHwPsk(declaredAtLevel) && (!hwPskPublicKey || !isValidP256PublicKey(hwPskPublicKey))) {
    throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Tier >= 2 Pylon missing valid 65-byte P-256 hw_psk_pk")
  }

  const modelMerkleRoot = typeof rec["model_merkle_root"] === "string" ? rec["model_merkle_root"].trim().toLowerCase() : ""
  if (!HEX64_RE.test(modelMerkleRoot)) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Invalid model_merkle_root in /v1/oaci/keys")
  }
  const rawLora = rec["lora_sha256"]
  const loraSha256 =
    rawLora === null || rawLora === undefined || rawLora === "" || rawLora === ATT_V2_ZERO_32_HEX
      ? null
      : typeof rawLora === "string"
        ? rawLora.trim().toLowerCase()
        : "__invalid__"
  if (loraSha256 !== null && !HEX64_RE.test(loraSha256)) {
    throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Invalid lora_sha256 in /v1/oaci/keys")
  }

  const endpointIdentityPkHex =
    typeof rec["endpoint_id_pk"] === "string" && HEX64_RE.test(rec["endpoint_id_pk"].trim().toLowerCase())
      ? rec["endpoint_id_pk"].trim().toLowerCase()
      : sha256Hex(oa3eKemPublicKey)
  const releaseEventId =
    typeof rec["release_event_id"] === "string" && HEX64_RE.test(rec["release_event_id"].trim().toLowerCase())
      ? rec["release_event_id"].trim().toLowerCase()
      : ""

  let verifiedAtLevel: OaciAtLevel = declaredAtLevel
  const evidenceRaw = rec["attestation_evidence"]
  if (evidenceRaw !== undefined && evidenceRaw !== null) {
    if (typeof evidenceRaw !== "object" || Array.isArray(evidenceRaw)) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Malformed attestation_evidence in /v1/oaci/keys")
    }
    const evidence = evidenceRaw as AttestationEvidence
    const evResult =
      input.admittedReleaseIds && input.admittedReleaseIds.length > 0
        ? evaluateAttestationPolicy(evidence, {
            minTier: input.effectiveMinTier,
            expectedModelMerkleRoot: input.expectedModelMerkleRoot ?? modelMerkleRoot,
            expectedLoraSha256: input.expectedLoraSha256 ?? loraSha256,
            admittedReleaseIds: input.admittedReleaseIds,
            allowedMeasurements: input.allowedMeasurements,
            expectedPcrValues: input.expectedPcrValues
          })
        : verifyAttestationEvidence(evidence, {
            allowedMeasurements: input.allowedMeasurements,
            expectedPcrValues: input.expectedPcrValues
          })
    if (!evResult.ok) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, `Pylon openagents.att.v2 verification failed: ${evResult.code}`)
    }
    const evKemBytes = typeof evidence.binding.oa3eKemPk === "string" ? hexToBytes(evidence.binding.oa3eKemPk) : evidence.binding.oa3eKemPk
    if (!constantTimeEqual(evKemBytes, oa3eKemPublicKey)) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Attestation binding oa3e_kem_pk does not match /v1/oaci/keys")
    }
    if (hwPskPublicKey && evidence.binding.hwPskPk) {
      const evHwBytes = typeof evidence.binding.hwPskPk === "string" ? hexToBytes(evidence.binding.hwPskPk) : evidence.binding.hwPskPk
      if (!constantTimeEqual(evHwBytes, hwPskPublicKey)) {
        throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Attestation binding hw_psk_pk does not match /v1/oaci/keys")
      }
    }
    if (!constantTimeHexEqual(evResult.modelMerkleRootHex, modelMerkleRoot)) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Attestation model_merkle_root disagrees with /v1/oaci/keys")
    }
    const evLora = evResult.loraSha256Hex === ATT_V2_ZERO_32_HEX ? null : evResult.loraSha256Hex
    if (evLora !== loraSha256) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Attestation lora_sha256 disagrees with /v1/oaci/keys")
    }
    verifiedAtLevel = evResult.atLevel
  } else if (!(declaredAtLevel === "open" && input.allowUnquotedOpenTier)) {
    throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Pylon /v1/oaci/keys missing mandatory openagents.att.v2 attestation_evidence")
  }

  const receiptVerifierKeys = parseVerifierKeys(rec["receipt_verifier_keys"])
  const hasExplicitBindingSig =
    (typeof rec["binding_signature_b64"] === "string" && rec["binding_signature_b64"].trim().length > 0) ||
    (typeof rec["binding_signature_hex"] === "string" && rec["binding_signature_hex"].trim().length > 0)
  let bindingSigBytes: Uint8Array | undefined
  if (hasExplicitBindingSig) {
    try {
      bindingSigBytes = decodeFieldBytes(rec, "binding_signature_b64", "binding_signature_hex")
    } catch {
      throw new OaciSwarmDispatchError(
        "BINDING_SIGNATURE_INVALID",
        502,
        "Malformed base64/hex binding_signature in /v1/oaci/keys"
      )
    }
  }
  const bindingSigAlg = rec["binding_sig_alg"] !== undefined ? parseOaciSigAlgId(rec["binding_sig_alg"]) : null
  const mustVerifyBindingSig =
    hasExplicitBindingSig ||
    Boolean(input.cryptoPolicy?.requirePqReceipt) ||
    requiresOaciHwPsk(verifiedAtLevel)

  if (mustVerifyBindingSig) {
    if (!bindingSigBytes || bindingSigAlg === null || !receiptVerifierKeys || !HEX64_RE.test(releaseEventId)) {
      throw new OaciSwarmDispatchError(
        "BINDING_SIGNATURE_INVALID",
        502,
        "Pylon /v1/oaci/keys missing mandatory openagents.att.v2 binding signature or verifier keys"
      )
    }
    const bindingInput: AttBindingV2Input = {
      endpointIdentityPk: endpointIdentityPkHex,
      oa3eKemPk: oa3eKemPublicKey,
      hwPskPk: hwPskPublicKey ?? null,
      releaseEventId,
      modelMerkleRoot,
      loraSha256
    }
    if (
      !verifyOaciAttestationBindingSignature({
        binding: bindingInput,
        atLevel: verifiedAtLevel,
        sigAlg: bindingSigAlg,
        signature: bindingSigBytes,
        keys: receiptVerifierKeys,
        cryptoPolicy: input.cryptoPolicy
      })
    ) {
      throw new OaciSwarmDispatchError("BINDING_SIGNATURE_INVALID", 502, "Pylon openagents.att.v2 binding signature rejected")
    }
  }

  return {
    keysUrl: input.keysUrl,
    chatUrl: input.chatUrl,
    releaseEventId,
    endpointIdentityPkHex,
    bindingSigAlg: bindingSigAlg ?? undefined,
    expiresAtMs: input.expiresAtMs,
    endpoint: {
      url: input.chatUrl,
      endpointId: input.backendId,
      verifiedAtLevel,
      oa3eKemPublicKey,
      ...(hwPskPublicKey ? { hwPskPublicKey } : {}),
      suiteId,
      modelMerkleRoot,
      loraSha256,
      ...(receiptVerifierKeys ? { receiptVerifierKeys } : {})
    }
  }
}

const verifyCachedBundleAgainstRequest = (
  cached: CachedOaciPylonKeys,
  effectiveMinTier: OaciAtLevel,
  expectedModelMerkleRoot: string | undefined,
  expectedLoraSha256: string | null | undefined,
  admittedReleaseIds: ReadonlyArray<string> | undefined,
  cryptoPolicy: OaciCryptoPolicy | undefined
): void => {
  const ep = cached.endpoint
  if (!isOaciAtLevelSufficient(ep.verifiedAtLevel, effectiveMinTier)) {
    throw new OaciSwarmDispatchError(
      "POLICY_REJECTED",
      502,
      `Pylon AtLevel=${ep.verifiedAtLevel} is below required minTier=${effectiveMinTier}`
    )
  }
  if (expectedModelMerkleRoot && !constantTimeHexEqual(ep.modelMerkleRoot, expectedModelMerkleRoot.trim().toLowerCase())) {
    throw new OaciSwarmDispatchError("POLICY_REJECTED", 502, "Pylon attested model_merkle_root mismatch")
  }
  if (expectedLoraSha256 !== undefined) {
    const wantLora =
      expectedLoraSha256 === null || expectedLoraSha256.trim() === "" || expectedLoraSha256.trim().toLowerCase() === ATT_V2_ZERO_32_HEX
        ? null
        : expectedLoraSha256.trim().toLowerCase()
    if (ep.loraSha256 !== wantLora) {
      throw new OaciSwarmDispatchError("POLICY_REJECTED", 502, "Pylon attested lora_sha256 mismatch")
    }
  }
  if (admittedReleaseIds && admittedReleaseIds.length > 0) {
    const allowed = new Set(admittedReleaseIds.map((r) => r.trim().toLowerCase()))
    if (!allowed.has(cached.releaseEventId)) {
      throw new OaciSwarmDispatchError("ATTESTATION_FAILED", 502, "Pylon release_event_id not in admittedReleaseIds")
    }
  }
  if (cryptoPolicy?.requirePqReceipt) {
    if (
      cached.bindingSigAlg === undefined ||
      !oaciAdmitReceiptSig(
        oaciAtLevelRank(ep.verifiedAtLevel),
        true,
        cryptoPolicy.bannedFamilyMask ?? 0,
        cached.bindingSigAlg
      )
    ) {
      throw new OaciSwarmDispatchError("BINDING_SIGNATURE_INVALID", 502, "Cached Pylon binding signature does not satisfy requirePqReceipt")
    }
  }
}

const decodeRawStreamFrame = (event: Record<string, unknown>, nRespPrefix16: Uint8Array, k: number): Uint8Array => {
  if (typeof event["frame_b64"] === "string" && event["frame_b64"].length > 0) return base64ToBytes(event["frame_b64"])
  if (typeof event["ct_b64"] === "string" && event["ct_b64"].length > 0) {
    return concatBytes(nRespPrefix16, writeU64Be(k), base64ToBytes(event["ct_b64"]))
  }
  throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, `OACI chunk k=${k} missing frame_b64`)
}

const verifyTerminalOaciStream = (input: {
  readonly requestId: string
  readonly routingAadSha256: string
  readonly minTier: OaciAtLevel
  readonly modelMerkleRoot: string
  readonly loraSha256: string | null
  readonly endpoint: OaciEndpointDescriptor
  readonly expectedChunkCount: number
  readonly computedFramesSha256: string
  readonly encryptedUsage: OaciEncryptedUsagePayload | null
  readonly computedSealedUsageSha256: string | null
  readonly blindUsage: OaciBlindUsageReceipt | null
  readonly sigB64: string | undefined
  readonly sigAlgRaw: unknown
  readonly receiptFrameB64: string | undefined
  readonly cryptoPolicy: OaciCryptoPolicy | undefined
}): void => {
  const { encryptedUsage, blindUsage, computedSealedUsageSha256 } = input
  if (!encryptedUsage || !computedSealedUsageSha256 || !blindUsage) {
    throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "OACI stream missing terminal usage or blind_usage receipt")
  }
  if (
    blindUsage.request_id !== input.requestId ||
    !constantTimeHexEqual(blindUsage.routing_aad_sha256, input.routingAadSha256) ||
    !constantTimeHexEqual(blindUsage.model_merkle_root, input.modelMerkleRoot) ||
    (blindUsage.lora_sha256 ?? null) !== input.loraSha256 ||
    blindUsage.at_level !== input.endpoint.verifiedAtLevel ||
    !isOaciAtLevelSufficient(blindUsage.at_level, input.minTier) ||
    blindUsage.chunk_count !== input.expectedChunkCount ||
    !HEX64_RE.test(blindUsage.frames_sha256.toLowerCase()) ||
    !constantTimeHexEqual(blindUsage.frames_sha256, input.computedFramesSha256) ||
    !HEX64_RE.test(blindUsage.sealed_usage_sha256.toLowerCase()) ||
    !constantTimeHexEqual(blindUsage.sealed_usage_sha256, computedSealedUsageSha256) ||
    blindUsage.prompt_tokens !== encryptedUsage.prompt_tokens ||
    blindUsage.completion_tokens !== encryptedUsage.completion_tokens ||
    blindUsage.cached_tokens !== encryptedUsage.cached_tokens ||
    blindUsage.finish_reason !== encryptedUsage.finish_reason
  ) {
    throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "OACI terminal receipt integrity mismatch")
  }

  const keys = input.endpoint.receiptVerifierKeys
  const requirePq = Boolean(input.cryptoPolicy?.requirePqReceipt)
  const bannedMask = input.cryptoPolicy?.bannedFamilyMask ?? 0
  let sigAlg: OaciSigAlgId | undefined
  let sigBytes: Uint8Array | null = input.sigB64 ? base64ToBytes(input.sigB64) : null
  if (input.receiptFrameB64) {
    const decoded = decodeOaciBlindReceiptFrame(base64ToBytes(input.receiptFrameB64), 65_535)
    sigAlg = decoded.sigAlg
    sigBytes = decoded.signature
  } else if (input.sigAlgRaw !== undefined) {
    const parsed = parseOaciSigAlgId(input.sigAlgRaw)
    if (parsed === null) {
      throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "Unsupported OACI receipt sig_alg")
    }
    sigAlg = parsed
  }

  if (keys !== undefined || requirePq || requiresOaciHwPsk(blindUsage.at_level)) {
    if (sigAlg === undefined || sigBytes === null || !keys) {
      throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "Missing mandatory PQ receipt signature or verifier keys")
    }
    if (!oaciAdmitReceiptSig(oaciAtLevelRank(blindUsage.at_level), requirePq, bannedMask, sigAlg)) {
      throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "OACI receipt signature algorithm refused by policy floor")
    }
    if (!verifyOaciDigest(computeOaciBlindUsageDigest(blindUsage), OACI_USAGE_CTX_BYTES, sigAlg, sigBytes, keys)) {
      throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "OACI PQ blind_usage receipt signature invalid")
    }
  }
}

export const createOaciSwarmDispatcher = (config: OaciSwarmDispatcherConfig = {}): OaciSwarmDispatcher => {
  const ttlMs = Math.min(OACI_KEYS_MAX_TTL_MS, Math.max(1_000, Math.trunc(config.keysCacheTtlMs ?? OACI_KEYS_MAX_TTL_MS)))
  const cache = createOaciPylonKeysCache(config.maxCacheEntries ?? OACI_KEYS_DEFAULT_MAX_ENTRIES)

  const dispatch = async (input: OaciSwarmDispatchInput): Promise<Response> => {
    const clock = input.nowMs ?? config.nowMs ?? Date.now
    const fetchFn = input.fetchImpl ?? config.fetchImpl ?? globalThis.fetch
    if (typeof fetchFn !== "function") {
      return buildJsonErrorResponse(500, "missing_fetch_impl", "No fetch implementation available for OACI swarm dispatch")
    }

    const rawUrl = input.candidate.backend?.chatCompletionsUrl ?? input.candidate.url ?? ""
    const explicitKeysUrl = input.candidate.backend?.oaciKeysUrl ?? input.candidate.oaciKeysUrl
    const endpointPath: OaciEndpointPath = input.endpointPath ?? "/v1/chat/completions"
    const backendId = input.candidate.backend?.id ?? input.candidate.id ?? "pylon-swarm"
    const authToken = input.candidate.backend?.token ?? input.candidate.token ?? ""
    const onSwarmTurnCompleted = input.onSwarmTurnCompleted ?? config.onSwarmTurnCompleted
    if (rawUrl.trim().length === 0) {
      return buildJsonErrorResponse(502, "invalid_candidate_url", "Missing Pylon candidate URL")
    }

    let reqObj: Record<string, unknown>
    let rawByteLen: number
    if (typeof input.bodyText === "string") {
      rawByteLen = utf8Encode(input.bodyText).length
      try {
        const parsed = JSON.parse(input.bodyText)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return buildJsonErrorResponse(400, "invalid_request_body", "Chat completion request body must be a JSON object")
        }
        reqObj = parsed as Record<string, unknown>
      } catch {
        return buildJsonErrorResponse(400, "invalid_request_body", "Malformed JSON in chat completion request body")
      }
    } else {
      reqObj = { ...input.bodyText }
      rawByteLen = utf8Encode(JSON.stringify(reqObj)).length
    }

    const baseMinTier = input.requestedMinTier ?? config.defaultMinTier ?? "hardened-os"
    const zdrRequired = input.zdrRequired ?? (baseMinTier !== "open")
    const effectiveMinTier: OaciAtLevel =
      zdrRequired && !isOaciAtLevelSufficient(baseMinTier, "tee") ? "tee" : baseMinTier
    const mergedPolicy: OaciCryptoPolicy | undefined = input.cryptoPolicy ?? input.candidate.cryptoPolicy ?? config.defaultCryptoPolicy
    const expectedModel = input.expectedModelMerkleRoot ?? input.candidate.expectedModelMerkleRoot
    const expectedLora =
      input.expectedLoraSha256 !== undefined ? input.expectedLoraSha256 : input.candidate.expectedLoraSha256
    const admittedReleases = input.admittedReleaseIds ?? input.candidate.admittedReleaseIds ?? config.admittedReleaseIds
    const allowedMeasurements = input.allowedMeasurements ?? input.candidate.allowedMeasurements ?? config.allowedMeasurements
    const expectedPcrs = input.expectedPcrValues ?? input.candidate.expectedPcrValues

    let urls: { readonly keysUrl: string; readonly chatUrl: string }
    try {
      urls = deriveOaciUrls(rawUrl, explicitKeysUrl, endpointPath)
    } catch {
      return buildJsonErrorResponse(502, "invalid_candidate_url", "Invalid Pylon candidate URL")
    }

    const t0 = clock()
    let keysCacheHit = false
    let cachedKeys = cache.get(urls.keysUrl, t0)
    try {
      if (cachedKeys) {
        keysCacheHit = true
        verifyCachedBundleAgainstRequest(cachedKeys, effectiveMinTier, expectedModel, expectedLora, admittedReleases, mergedPolicy)
      } else {
        const keyHeaders: Record<string, string> = { accept: "application/json" }
        if (authToken.length > 0) keyHeaders["authorization"] = `Bearer ${authToken}`
        let keysRes: Response
        try {
          keysRes = await fetchFn(urls.keysUrl, {
            method: "GET",
            headers: keyHeaders,
            ...(input.signal ? { signal: input.signal } : {})
          })
        } catch {
          throw new OaciSwarmDispatchError("KEYS_FETCH_FAILED", 502, "Failed to reach Pylon /v1/oaci/keys")
        }
        if (!keysRes.ok) {
          throw new OaciSwarmDispatchError("KEYS_FETCH_FAILED", 502, `Pylon /v1/oaci/keys returned HTTP ${keysRes.status}`)
        }
        let rawBundle: unknown
        try {
          rawBundle = await keysRes.json()
        } catch {
          throw new OaciSwarmDispatchError("KEYS_BUNDLE_MALFORMED", 502, "Invalid JSON from Pylon /v1/oaci/keys")
        }
        cachedKeys = verifyAndParseKeysBundle({
          rawJson: rawBundle,
          keysUrl: urls.keysUrl,
          chatUrl: urls.chatUrl,
          backendId,
          effectiveMinTier,
          expectedModelMerkleRoot: expectedModel,
          expectedLoraSha256: expectedLora,
          admittedReleaseIds: admittedReleases,
          allowedMeasurements,
          expectedPcrValues: expectedPcrs,
          cryptoPolicy: mergedPolicy,
          allowUnquotedOpenTier:
            input.allowUnquotedOpenTier ??
            config.allowUnquotedOpenTier ??
            (effectiveMinTier === "open"),
          expiresAtMs: clock() + ttlMs
        })
        verifyCachedBundleAgainstRequest(cachedKeys, effectiveMinTier, expectedModel, expectedLora, admittedReleases, mergedPolicy)
        cache.set(urls.keysUrl, cachedKeys)
      }
    } catch (err) {
      if (err instanceof OaciSwarmDispatchError) {
        return buildJsonErrorResponse(err.status, err.code.toLowerCase(), err.message)
      }
      return buildJsonErrorResponse(502, "oaci_keys_verification_failed", "Pylon attestation or key verification failed")
    }

    const endpoint = cachedKeys.endpoint
    const modelName = typeof reqObj["model"] === "string" && reqObj["model"].trim().length > 0 ? reqObj["model"].trim() : "openagents/pq4a"
    const maxTokensRaw =
      typeof reqObj["max_completion_tokens"] === "number"
        ? reqObj["max_completion_tokens"]
        : typeof reqObj["max_tokens"] === "number"
          ? reqObj["max_tokens"]
          : 4096
    const maxTokens = Math.max(1, Math.trunc(maxTokensRaw))
    const promptTokenBound = Math.max(64, Math.ceil(rawByteLen / 2))
    const wantsStream = reqObj["stream"] !== false
    const blindRoute = input.blindRoute ?? input.candidate.blindRoute
    const usedBlindRoute = blindRoute !== undefined

    let sealed: ReturnType<typeof sealOaciInferenceRequest>
    try {
      sealed = sealOaciInferenceRequest({
        endpoint,
        routingAadInput: {
          minTier: effectiveMinTier,
          modelMerkleRoot: endpoint.modelMerkleRoot,
          loraSha256: endpoint.loraSha256,
          maxTokens,
          promptTokenBound,
          traits: {
            tools: Array.isArray(reqObj["tools"]) && reqObj["tools"].length > 0,
            vision: false,
            reasoning: true
          },
          cachePolicy: zdrRequired ? "none" : "memory_only",
          padBucketBytes: input.padBucketBytes ?? OACI_DEFAULT_PAD_BUCKET_BYTES,
          zdrRequired,
          issuedAtMs: clock(),
          cryptoPolicy: mergedPolicy
        },
        promptBody: { ...reqObj, stream: true },
        cryptoPolicy: mergedPolicy,
        oobPsk32: input.oobPsk32 ?? input.candidate.oobPsk32,
        pacedStream: usedBlindRoute,
        provider: input.provider ?? config.provider
      })
    } catch {
      return buildJsonErrorResponse(502, "oaci_policy_refused", "Client OACI policy gate refused Pylon before sealing")
    }

    let returnTokenHex: string | undefined
    if (usedBlindRoute) {
      const secret32 = blindRoute.sessionSecret32 ?? randomBytes(32)
      try {
        const tok = deriveOaciBlindReturnToken(secret32, blindRoute.epoch ?? 1n, blindRoute.turnIndex ?? 0n)
        returnTokenHex = bytesToHex(tok)
        zeroizeBytes(tok)
      } finally {
        if (!blindRoute.sessionSecret32) zeroizeBytes(secret32)
      }
    }

    const suiteHex = `0x${endpoint.suiteId.toString(16).padStart(4, "0")}`
    const postUrl = usedBlindRoute ? blindRoute.bridgeUrl : urls.chatUrl
    const wirePayload = usedBlindRoute
      ? {
          routing_aad: sealed.routingAad,
          routing_aad_jcs: sealed.canonicalJcs,
          oa3e_envelope_b64: sealed.envelopeB64,
          return_token_hex: returnTokenHex,
          pace_interval_ms: blindRoute.paceIntervalMs ?? OACI_DEFAULT_PACE_INTERVAL_MS
        }
      : {
          routing_aad: sealed.routingAad,
          routing_aad_jcs: sealed.canonicalJcs,
          oa3e_envelope_b64: sealed.envelopeB64
        }

    const postHeaders: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream, application/x-ndjson, application/json",
      "x-oaci-version": OACI_PROTOCOL_VERSION,
      "x-oaci-request-id": sealed.routingAad.request_id,
      ...(usedBlindRoute ? { "x-oaci-blind-route": "pq-sphinx-v1" } : {})
    }
    if (!usedBlindRoute && authToken.length > 0) {
      postHeaders["authorization"] = `Bearer ${authToken}`
    }

    let upstreamRes: Response
    try {
      upstreamRes = await fetchFn(postUrl, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(wirePayload),
        ...(input.signal ? { signal: input.signal } : {})
      })
    } catch {
      sealed.dispose()
      return buildJsonErrorResponse(502, "upstream_unreachable", "OACI Pylon upstream was not reached")
    }

    const ttftOrHeaderMs = Math.max(0, clock() - t0)
    const timingHeader = `plane=3,backend=${backendId},suite=${suiteHex},tier=${endpoint.verifiedAtLevel},keys_cache=${keysCacheHit ? "hit" : "miss"},blind=${usedBlindRoute ? "1" : "0"},setup_ms=${ttftOrHeaderMs}`

    if (!upstreamRes.ok) {
      sealed.dispose()
      if (upstreamRes.body) {
        try { await upstreamRes.body.cancel() } catch (err) { recordNonFatalError("oaciSwarmDispatch.cancelErrBody", err) }
      }
      return buildJsonErrorResponse(upstreamRes.status, `pylon_http_${upstreamRes.status}`, `OACI Pylon rejected request (HTTP ${upstreamRes.status})`, timingHeader)
    }

    const completionId =
      endpointPath === "/v1/completions"
        ? `cmpl-${sealed.routingAad.request_id}`
        : `chatcmpl-${sealed.routingAad.request_id}`
    const createdSec = Math.floor(sealed.routingAad.issued_at_ms / 1000)

    const notifyTurnCompleted = async (
      blindUsage: OaciBlindUsageReceipt,
      logitCommitSha256: string | null
    ): Promise<void> => {
      if (!onSwarmTurnCompleted) return
      const envelope: SwarmAuditEnvelope = {
        requestId: sealed.routingAad.request_id,
        backendId,
        endpointPath,
        pylonPubkey: cachedKeys.endpointIdentityPkHex,
        atLevel: endpoint.verifiedAtLevel,
        modelMerkleRoot: endpoint.modelMerkleRoot,
        loraSha256: endpoint.loraSha256,
        blindUsageReceipt: blindUsage,
        logitCommitSha256
      }
      try {
        await onSwarmTurnCompleted(envelope)
      } catch (err) {
        recordNonFatalError("oaciSwarmDispatch.onSwarmTurnCompleted", err)
      }
    }

    const extractHex64Field = (obj: Record<string, unknown>, keys: ReadonlyArray<string>): string | null => {
      for (const k of keys) {
        const raw = obj[k]
        if (typeof raw === "string") {
          const norm = raw.trim().toLowerCase()
          if (HEX64_RE.test(norm)) return norm
        }
      }
      return null
    }

    const consumeAndProcess = async (onDelta?: (deltaText: string) => void): Promise<{
      readonly fullText: string
      readonly encryptedUsage: OaciEncryptedUsagePayload
      readonly blindUsage: OaciBlindUsageReceipt
      readonly logitCommitSha256: string | null
    }> => {
      const framesHasher = new Sha256()
      const textParts: Array<string> = []
      let expectedK = 0
      let encryptedUsage: OaciEncryptedUsagePayload | null = null
      let computedSealedUsageSha256: string | null = null
      let blindUsage: OaciBlindUsageReceipt | null = null
      let logitCommitSha256: string | null = null
      let sigB64: string | undefined
      let sigAlgRaw: unknown
      let receiptFrameB64: string | undefined

      for await (const event of parseOaciStreamEvents(upstreamRes)) {
        const evType = typeof event["type"] === "string" ? event["type"] : ""
        if (evType === "ir7_commit") {
          const extracted = extractHex64Field(event, ["logit_commit_sha256", "ir7_commit_sha256", "root_sha256"])
          if (extracted !== null) logitCommitSha256 = extracted
          continue
        }
        if (evType === "decoy" || event["cell_type"] === OACI_CELL_TYPE_DECOY) {
          if (typeof event["frame_b64"] === "string" && event["frame_b64"].length > 0) {
            const decoyIdx = typeof event["pace_idx"] === "number" ? event["pace_idx"] : typeof event["k"] === "number" ? event["k"] : expectedK
            openOaciPacedResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: decoyIdx, isFinal: false,
              cellType: OACI_CELL_TYPE_DECOY, bucket: sealed.routingAad.pad_bucket_bytes,
              frame: base64ToBytes(event["frame_b64"])
            })
          } else if (event["surb_authenticated"] !== true) {
            throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "Unauthenticated decoy cell rejected")
          }
          continue
        }

        if (evType === "blind_usage" || event["cell_type"] === OACI_CELL_TYPE_RECEIPT) {
          let resolved = event
          if (typeof event["sealed_receipt_frame_b64"] === "string") {
            const rIdx = typeof event["k"] === "number" ? event["k"] : expectedK + 1
            const unpadded = openOaciPacedResponseChunk({
              kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
              requestId: sealed.routingAad.request_id, chunkIndex: rIdx, isFinal: true,
              cellType: OACI_CELL_TYPE_RECEIPT, bucket: sealed.routingAad.pad_bucket_bytes,
              frame: base64ToBytes(event["sealed_receipt_frame_b64"])
            })
            resolved = JSON.parse(UTF8_DECODER.decode(unpadded)) as Record<string, unknown>
          }
          const rec = typeof resolved["receipt"] === "object" && resolved["receipt"] !== null
            ? (resolved["receipt"] as Record<string, unknown>)
            : resolved
          blindUsage = rec as unknown as OaciBlindUsageReceipt
          const commitFromReceipt =
            extractHex64Field(rec, ["logit_commit_sha256", "ir7_commit_sha256"]) ??
            extractHex64Field(resolved, ["logit_commit_sha256", "ir7_commit_sha256"])
          if (commitFromReceipt !== null) logitCommitSha256 = commitFromReceipt
          sigB64 = typeof resolved["signature_b64"] === "string"
            ? resolved["signature_b64"]
            : typeof rec["signature_b64"] === "string"
              ? rec["signature_b64"]
              : undefined
          sigAlgRaw = resolved["sig_alg"] !== undefined ? resolved["sig_alg"] : rec["sig_alg"]
          receiptFrameB64 = typeof resolved["receipt_frame_b64"] === "string" ? resolved["receipt_frame_b64"] : undefined
          continue
        }

        if (evType === "chunk" || evType === "encrypted_usage") {
          const k = event["k"]
          if (typeof k !== "number" || !Number.isInteger(k) || k !== expectedK || encryptedUsage !== null) {
            throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "OACI chunk sequence violation")
          }
          const isFinal = evType === "encrypted_usage" || event["is_final"] === true
          const rawFrame = decodeRawStreamFrame(event, sealed.subkeys.nRespPrefix, k)
          const unpadded = event["paced_aad"] === true
            ? openOaciPacedResponseChunk({
                kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
                requestId: sealed.routingAad.request_id, chunkIndex: k, isFinal,
                cellType: OACI_CELL_TYPE_DATA, bucket: sealed.routingAad.pad_bucket_bytes, frame: rawFrame
              })
            : unpadOaciChunk(
                openOaciResponseChunk({
                  kResp32: sealed.subkeys.kResp, nRespPrefix16: sealed.subkeys.nRespPrefix,
                  requestId: sealed.routingAad.request_id, chunkIndex: k, isFinal, frame: rawFrame
                }),
                sealed.routingAad.pad_bucket_bytes
              )

          if (isFinal) {
            computedSealedUsageSha256 = sha256Hex(rawFrame)
            encryptedUsage = JSON.parse(UTF8_DECODER.decode(unpadded)) as OaciEncryptedUsagePayload
          } else {
            framesHasher.update(rawFrame)
            const deltaText = UTF8_DECODER.decode(unpadded)
            textParts.push(deltaText)
            expectedK += 1
            if (onDelta && deltaText.length > 0) onDelta(deltaText)
          }
          continue
        }

        throw new OaciSwarmDispatchError("STREAM_VERIFICATION_FAILED", 502, "Unexpected OACI stream event")
      }

      verifyTerminalOaciStream({
        requestId: sealed.routingAad.request_id,
        routingAadSha256: sealed.routingAadSha256,
        minTier: effectiveMinTier,
        modelMerkleRoot: endpoint.modelMerkleRoot,
        loraSha256: endpoint.loraSha256,
        endpoint,
        expectedChunkCount: expectedK,
        computedFramesSha256: framesHasher.digestHex(),
        encryptedUsage,
        computedSealedUsageSha256,
        blindUsage,
        sigB64,
        sigAlgRaw,
        receiptFrameB64,
        cryptoPolicy: mergedPolicy
      })

      return {
        fullText: textParts.join(""),
        encryptedUsage: encryptedUsage!,
        blindUsage: blindUsage!,
        logitCommitSha256
      }
    }

    if (!wantsStream) {
      try {
        const { fullText, encryptedUsage, blindUsage, logitCommitSha256 } = await consumeAndProcess()
        await notifyTurnCompleted(blindUsage, logitCommitSha256)
        const totalTokens = encryptedUsage.prompt_tokens + encryptedUsage.completion_tokens
        const responseBody =
          endpointPath === "/v1/completions"
            ? {
                id: completionId,
                object: "text_completion",
                created: createdSec,
                model: modelName,
                choices: [{ index: 0, text: fullText, logprobs: null, finish_reason: encryptedUsage.finish_reason }],
                usage: {
                  prompt_tokens: encryptedUsage.prompt_tokens,
                  completion_tokens: encryptedUsage.completion_tokens,
                  total_tokens: totalTokens
                }
              }
            : {
                id: completionId,
                object: "chat.completion",
                created: createdSec,
                model: modelName,
                choices: [{ index: 0, message: { role: "assistant", content: fullText }, finish_reason: encryptedUsage.finish_reason }],
                usage: {
                  prompt_tokens: encryptedUsage.prompt_tokens,
                  completion_tokens: encryptedUsage.completion_tokens,
                  total_tokens: totalTokens,
                  prompt_tokens_details: { cached_tokens: encryptedUsage.cached_tokens }
                }
              }
        return new Response(
          JSON.stringify(responseBody),
          {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "x-oa-timing": timingHeader,
              "x-oaci-request-id": sealed.routingAad.request_id,
              "x-oaci-suite": suiteHex
            }
          }
        )
      } catch {
        return buildJsonErrorResponse(502, "oaci_verification_failed", "OACI response verification failed", timingHeader)
      } finally {
        sealed.dispose()
      }
    }

    const sseStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let emittedRole = false
        try {
          const { encryptedUsage, blindUsage, logitCommitSha256 } = await consumeAndProcess((deltaText) => {
            const sseFrame =
              endpointPath === "/v1/completions"
                ? {
                    id: completionId,
                    object: "text_completion",
                    created: createdSec,
                    model: modelName,
                    choices: [{ index: 0, text: deltaText, logprobs: null, finish_reason: null }]
                  }
                : (() => {
                    const deltaPayload: Record<string, unknown> = emittedRole
                      ? { content: deltaText }
                      : { role: "assistant", content: deltaText }
                    emittedRole = true
                    return {
                      id: completionId,
                      object: "chat.completion.chunk",
                      created: createdSec,
                      model: modelName,
                      choices: [{ index: 0, delta: deltaPayload, finish_reason: null }]
                    }
                  })()
            controller.enqueue(utf8Encode(`data: ${JSON.stringify(sseFrame)}\n\n`))
          })

          await notifyTurnCompleted(blindUsage, logitCommitSha256)

          const finalFrame =
            endpointPath === "/v1/completions"
              ? {
                  id: completionId,
                  object: "text_completion",
                  created: createdSec,
                  model: modelName,
                  choices: [{ index: 0, text: "", logprobs: null, finish_reason: encryptedUsage.finish_reason }],
                  usage: {
                    prompt_tokens: encryptedUsage.prompt_tokens,
                    completion_tokens: encryptedUsage.completion_tokens,
                    total_tokens: encryptedUsage.prompt_tokens + encryptedUsage.completion_tokens
                  }
                }
              : {
                  id: completionId,
                  object: "chat.completion.chunk",
                  created: createdSec,
                  model: modelName,
                  choices: [{ index: 0, delta: {}, finish_reason: encryptedUsage.finish_reason }],
                  usage: {
                    prompt_tokens: encryptedUsage.prompt_tokens,
                    completion_tokens: encryptedUsage.completion_tokens,
                    total_tokens: encryptedUsage.prompt_tokens + encryptedUsage.completion_tokens,
                    prompt_tokens_details: { cached_tokens: encryptedUsage.cached_tokens }
                  }
                }
          controller.enqueue(utf8Encode(`data: ${JSON.stringify(finalFrame)}\n\ndata: [DONE]\n\n`))
          controller.close()
        } catch (err) {
          const errFrame = {
            error: {
              code: "oaci_verification_failed",
              type: "upstream_integrity_error",
              message: "OACI stream or PQ receipt verification failed"
            }
          }
          controller.enqueue(utf8Encode(`data: ${JSON.stringify(errFrame)}\n\n`))
          controller.error(err instanceof Error ? err : new Error("OACI stream verification failed"))
        } finally {
          sealed.dispose()
        }
      },
      async cancel() {
        sealed.dispose()
        if (upstreamRes.body) {
          try { await upstreamRes.body.cancel() } catch (err) { recordNonFatalError("oaciSwarmDispatch.cancelStream", err) }
        }
      }
    })

    return new Response(sseStream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-oa-timing": timingHeader,
        "x-oaci-request-id": sealed.routingAad.request_id,
        "x-oaci-suite": suiteHex
      }
    })
  }

  return {
    dispatch,
    invalidateKeys: (urlOrOrigin) => {
      try {
        return cache.delete(deriveOaciUrls(urlOrOrigin).keysUrl)
      } catch {
        return cache.delete(urlOrOrigin)
      }
    },
    cacheSize: () => cache.size()
  }
}

export const dispatchOaciSwarmCompletion = async (
  input: OaciSwarmDispatchInput,
  dispatcher?: OaciSwarmDispatcher
): Promise<Response> => {
  const active = dispatcher ?? createOaciSwarmDispatcher()
  return active.dispatch(input)
}
