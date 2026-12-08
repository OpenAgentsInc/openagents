// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — client E2EE cloud GPU tunnel transport #14412 Wave C2)
/**
 * Host telemetry parsing and Confidential Computing attestation `report_data` binding for the
 * client E2EE inference tunnel (`remoteTunnelTransport.ts`).
 */
import crypto from "node:crypto"
import {
  admitCloudAttestation,
  type QCloudAttestationKind,
  type QCloudTunnelInvite
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  verifyHardwareTeeQuoteDetailed,
  type VerifyHardwareTeeQuoteOptions
} from "./teeQuoteVerifier.ts"

/** Optional hardware root-CA quote verifier (Intel TDX / AMD SEV-SNP / NVIDIA CC). */
export type RemoteTunnelAttestationQuoteVerifier = (claim: {
  readonly kind: "tdx" | "sev_snp" | "nvidia_cc"
  readonly reportDataSha256: string
  readonly quoteBytes: Buffer
}) => boolean

/**
 * Computes canonical Confidential Computing TEE `report_data` binding (#14414 Wave C4, PQ v2):
 *   - When `pqEkBase64Url` is present (default hybrid X25519 + ML-KEM-768):
 *     `lower_hex(SHA-256("oa-infer-tunnel-v2:tee:" || host_pk_bytes(32) || sid_ascii_bytes(32) || SHA-256(host_mlkem_ek)(32)))`
 *     Byte-compatible with `apps/daemon/host-tunnel.coax::htun_attestation_report_data_pq_sha256`.
 *   - Legacy classical v1 (`--allow-classical-v1 --no-pqc`, no `pqEkBase64Url`):
 *     `lower_hex(SHA-256(host_pk_bytes(32) || sid_ascii_bytes(32)))`
 *     Byte-compatible with `apps/daemon/host-tunnel.coax::htun_attestation_report_data_sha256`.
 */
export const computeAttestationReportDataSha256 = (
  hostPkHex: string,
  sidHex: string,
  pqEkBase64Url?: string | undefined
): string => {
  const hostPk = Buffer.from(hostPkHex.trim().toLowerCase(), "hex")
  const sidBytes = Buffer.from(sidHex.trim().toLowerCase(), "ascii")
  if (hostPk.length !== 32 || sidBytes.length !== 32) {
    throw new Error("Invalid host_pk or sid length for attestation report_data computation.")
  }
  if (typeof pqEkBase64Url === "string" && pqEkBase64Url.trim().length > 0) {
    const ekRaw = Buffer.from(pqEkBase64Url.trim(), "base64url")
    if (ekRaw.length !== 1184) {
      throw new Error(
        `Invalid ML-KEM-768 encapsulation key length for attestation report_data (${ekRaw.length}).`
      )
    }
    const ekSha256 = crypto.createHash("sha256").update(ekRaw).digest()
    return crypto
      .createHash("sha256")
      .update(
        Buffer.concat([
          Buffer.from("oa-infer-tunnel-v2:tee:", "ascii"),
          hostPk,
          sidBytes,
          ekSha256
        ])
      )
      .digest("hex")
  }
  return crypto.createHash("sha256").update(Buffer.concat([hostPk, sidBytes])).digest("hex")
}

export interface RemoteTunnelHostTelemetry {
  readonly hostId: string
  readonly label: string
  readonly state: string
  readonly backend: "cuda" | "metal" | "unknown"
  readonly gpuName?: string | undefined
  readonly vramTotalGb?: number | undefined
  readonly vramFreeGb?: number | undefined
  readonly contextTokens?: number | undefined
  readonly mtpReady?: boolean | undefined
  readonly visionReady?: boolean | undefined
  readonly zdr: boolean
  readonly attestationKind: QCloudAttestationKind
  readonly attestationVerified: boolean
  readonly attestationClaimedKind?: QCloudAttestationKind | undefined
  readonly attestationReportDataSha256?: string | undefined
  readonly attestationMeasurementHex?: string | undefined
  readonly raw: Record<string, unknown>
}

export const parseHostTelemetry = (
  rawJson: Record<string, unknown>,
  invite: QCloudTunnelInvite,
  verifyAttestationQuote?: RemoteTunnelAttestationQuoteVerifier | undefined,
  requireHardwareAttestation?: boolean,
  teeVerificationOptions?: VerifyHardwareTeeQuoteOptions | undefined
): RemoteTunnelHostTelemetry => {
  const backendRaw = typeof rawJson["backend"] === "string" ? rawJson["backend"].toLowerCase() : ""
  const backend: "cuda" | "metal" | "unknown" =
    backendRaw === "cuda" ? "cuda" : backendRaw === "metal" ? "metal" : "unknown"
  const models = Array.isArray(rawJson["models"]) ? rawJson["models"] : []
  const firstModel =
    models.length > 0 && typeof models[0] === "object" && models[0] !== null
      ? (models[0] as Record<string, unknown>)
      : null
  const zdr = typeof rawJson["zdr"] === "boolean" ? rawJson["zdr"] : invite.zdr === true

  // Strict Confidential Computing attestation report_data verification (#14414 Wave C4)
  const attObj =
    typeof rawJson["attestation"] === "object" && rawJson["attestation"] !== null
      ? (rawJson["attestation"] as Record<string, unknown>)
      : null
  const rawAttKind =
    typeof attObj?.["kind"] === "string"
      ? attObj["kind"]
      : typeof rawJson["attestationKind"] === "string"
        ? rawJson["attestationKind"]
        : invite.att ?? "none"
  const claimedKind: QCloudAttestationKind =
    rawAttKind === "tdx" || rawAttKind === "sev_snp" || rawAttKind === "nvidia_cc"
      ? rawAttKind
      : "none"

  let attestationKind: QCloudAttestationKind = "none"
  let attestationVerified = false
  let attestationReportDataSha256: string | undefined = undefined
  let attestationMeasurementHex: string | undefined = undefined

  if (claimedKind !== "none" || attObj !== null) {
    if (claimedKind === "none") {
      throw new Error("Cloud GPU sent unexpected attestation quote with attestationKind=none.")
    }
    const quoteB64 = typeof attObj?.["quoteBase64"] === "string" ? attObj["quoteBase64"].trim() : ""
    const reportDataHex =
      typeof attObj?.["reportDataSha256"] === "string"
        ? attObj["reportDataSha256"].trim().toLowerCase()
        : ""
    const quoteBytes = quoteB64.length > 0 ? Buffer.from(quoteB64, "base64") : Buffer.alloc(0)
    const expectedReportData = computeAttestationReportDataSha256(invite.h, invite.s, invite.pq)
    const reportDataBound =
      /^[0-9a-f]{64}$/.test(reportDataHex) &&
      crypto.timingSafeEqual(Buffer.from(reportDataHex, "hex"), Buffer.from(expectedReportData, "hex"))
    if (quoteBytes.length === 0 || !reportDataBound) {
      throw new Error(
        `Cloud GPU ${claimedKind} attestation refused: missing quote or report_data mismatch (expected ${expectedReportData}).`
      )
    }
    let hwSigVerified = false
    let failureDetail = ""
    if (verifyAttestationQuote) {
      hwSigVerified =
        verifyAttestationQuote({
          kind: claimedKind,
          reportDataSha256: reportDataHex,
          quoteBytes
        }) === true
    } else {
      const verdict = verifyHardwareTeeQuoteDetailed(
        {
          kind: claimedKind,
          reportDataSha256: reportDataHex,
          quoteBytes
        },
        teeVerificationOptions
      )
      if (verdict.ok) {
        hwSigVerified = true
        attestationMeasurementHex = verdict.measurementHex
      } else {
        hwSigVerified = false
        failureDetail = ` (${verdict.code}: ${verdict.message})`
      }
    }
    const admitted = admitCloudAttestation({
      attKind: claimedKind,
      quotePresent: quoteBytes.length > 0,
      reportDataBoundToHostSid: reportDataBound,
      hwSigVerified,
      zdrVerified: zdr
    })
    if (admitted === "confidential_cloud") {
      attestationKind = claimedKind
      attestationVerified = true
      attestationReportDataSha256 = reportDataHex
    } else {
      // Fail closed whenever a host claims Confidential Computing attestation but fails
      // cryptographic hardware quote verification, CA trust anchoring, measurement allowlist, or ZDR.
      throw new Error(
        `Cloud GPU ${claimedKind} attestation failed verification (hwSigVerified=${String(hwSigVerified)}, zdr=${String(zdr)})${failureDetail}.`
      )
    }
  } else if (requireHardwareAttestation) {
    throw new Error("Cloud GPU did not supply a required Confidential Computing attestation quote.")
  }

  return {
    hostId: typeof rawJson["hostId"] === "string" && rawJson["hostId"].length > 0 ? rawJson["hostId"] : invite.h,
    label:
      typeof rawJson["label"] === "string" && rawJson["label"].length > 0
        ? rawJson["label"]
        : invite.label ?? "Cloud GPU",
    state: typeof rawJson["state"] === "string" ? rawJson["state"] : "ready",
    backend,
    ...(typeof rawJson["gpuName"] === "string" && rawJson["gpuName"].length > 0
      ? { gpuName: rawJson["gpuName"] }
      : {}),
    ...(typeof rawJson["vramTotalGb"] === "number" ? { vramTotalGb: rawJson["vramTotalGb"] } : {}),
    ...(typeof rawJson["vramFreeGb"] === "number" ? { vramFreeGb: rawJson["vramFreeGb"] } : {}),
    ...(typeof firstModel?.["contextTokens"] === "number"
      ? { contextTokens: firstModel["contextTokens"] as number }
      : {}),
    ...(typeof firstModel?.["mtpReady"] === "boolean" ? { mtpReady: firstModel["mtpReady"] as boolean } : {}),
    ...(typeof firstModel?.["visionReady"] === "boolean"
      ? { visionReady: firstModel["visionReady"] as boolean }
      : {}),
    zdr,
    attestationKind,
    attestationVerified,
    ...(claimedKind !== "none" ? { attestationClaimedKind: claimedKind } : {}),
    ...(attestationReportDataSha256 ? { attestationReportDataSha256 } : {}),
    ...(attestationMeasurementHex ? { attestationMeasurementHex } : {}),
    raw: rawJson
  }
}
