// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — hardware TEE quote verification Wave E5-TEE)
/**
 * Real Structural + Cryptographic Hardware TEE Quote Verification Engine (`teeQuoteVerifier.ts`).
 *
 * Verifies real binary hardware quotes and X.509 certificate chains for:
 *   1. Intel TDX DCAP Quote v4 (`version == 4`, `tee_type == 0x00000081`, 48-byte `mr_td`,
 *      64-byte `report_data` prefix bound to PQ-hybrid tunnel digest, ECDSA-P256 attestation key
 *      signature over quote header + TD10 report body, QE report `report_data` binding, PCK leaf
 *      ECDSA-P256 signature over QE report body, and PCK X.509 chain validation).
 *   2. AMD SEV-SNP Attestation Report v2+ (`version >= 2`, `signature_algo == 1`, 48-byte
 *      `measurement`, 64-byte `report_data` prefix bound to PQ-hybrid tunnel digest, ECDSA-P384
 *      signature over bytes `0x000..0x29F` against VCEK -> ASK -> ARK certificate chain).
 *   3. NVIDIA Confidential Computing (CC) RIM/SPDM Attestation Bundle (SPDM 1.1+ transcript
 *      binding 32-byte PQ `report_data` nonce + GPU RIM measurement, ECDSA-P384 signature over
 *      transcript, and GPU attestation leaf -> intermediate -> NVIDIA Root CA X.509 chain).
 *
 * Strictly fail-closed: refuses malformed quotes, tampered signatures, mismatched `report_data`
 * (including swapped ML-KEM-768 `invite.pq`), untrusted or expired CA chains, missing trusted
 * root CAs, or disallowed enclave/GPU measurements.
 */
import crypto from "node:crypto"

export type TeeQuoteKind = "tdx" | "sev_snp" | "nvidia_cc"

export interface TeeQuoteClaim {
  readonly kind: TeeQuoteKind
  readonly reportDataSha256: string
  readonly quoteBytes: Buffer
}

export interface VerifyHardwareTeeQuoteOptions {
  /** Trusted root CA PEM(s) or DER(s) for verifying the X.509 certificate chain. */
  readonly trustedRootCaPems?: ReadonlyArray<string | Buffer> | undefined
  /** Optional allowlist of expected measurements (lowercase hex: 96-hex 48B mr_td/SEV-SNP, or 64/96-hex NVIDIA RIM). */
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  /** Clock override in milliseconds for X.509 certificate validity checks (defaults to `Date.now()`). */
  readonly nowMs?: number | undefined
  /** Enforce certificate `notBefore`/`notAfter` validity window checks (default: `true`). */
  readonly checkCertValidity?: boolean | undefined
  /** Optional environment map override for reading configured trusted root CAs / measurement allowlists. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export type TeeQuoteErrorCode =
  | "malformed_quote"
  | "unsupported_version"
  | "invalid_tee_type"
  | "report_data_mismatch"
  | "measurement_not_allowed"
  | "invalid_signature"
  | "untrusted_cert_chain"
  | "cert_expired"
  | "missing_trusted_roots"

export interface VerifiedTeeQuoteResult {
  readonly ok: true
  readonly kind: TeeQuoteKind
  readonly version: number
  readonly measurementHex: string
  readonly reportDataHex: string
  readonly reportDataSha256Hex: string
  readonly certChainSubjects: ReadonlyArray<string>
}

export interface RejectedTeeQuoteResult {
  readonly ok: false
  readonly kind: TeeQuoteKind
  readonly code: TeeQuoteErrorCode
  readonly message: string
}

export type TeeQuoteVerificationResult = VerifiedTeeQuoteResult | RejectedTeeQuoteResult

const PEM_CERT_BLOCK_RE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
const HEX_64_RE = /^[0-9a-f]{64}$/i
const HEX_64_OR_96_RE = /^(?:[0-9a-f]{64}|[0-9a-f]{96})$/i

// Intel TDX DCAP Quote v4 constants
const TDX_QUOTE_HEADER_LEN = 48
const TDX_TD10_REPORT_BODY_LEN = 584
const TDX_SIGNED_QUOTE_LEN = TDX_QUOTE_HEADER_LEN + TDX_TD10_REPORT_BODY_LEN // 632
const TDX_QUOTE_VERSION_4 = 4
const TDX_ATT_KEY_TYPE_ECDSA_P256 = 2
const TDX_TEE_TYPE = 0x0000_0081
const TDX_MR_TD_OFFSET = TDX_QUOTE_HEADER_LEN + 136 // 184
const TDX_MR_TD_LEN = 48
const TDX_REPORT_DATA_OFFSET = TDX_QUOTE_HEADER_LEN + 520 // 568
const TDX_REPORT_DATA_LEN = 64
const TDX_CERT_DATA_TYPE_PCK_CHAIN_PEM = 5
const TDX_CERT_DATA_TYPE_QE_REPORT_DATA = 6
const SGX_QE_REPORT_BODY_LEN = 384
const SGX_QE_REPORT_DATA_OFFSET = 320

// AMD SEV-SNP Attestation Report v2 constants
const SEV_SNP_REPORT_LEN = 0x4a0 // 1184 bytes
const SEV_SNP_SIGNED_LEN = 0x2a0 // 672 bytes (0x000..0x29F inclusive)
const SEV_SNP_SIG_ALGO_ECDSA_P384_SHA384 = 1
const SEV_SNP_REPORT_DATA_OFFSET = 0x050
const SEV_SNP_REPORT_DATA_LEN = 64
const SEV_SNP_MEASUREMENT_OFFSET = 0x090
const SEV_SNP_MEASUREMENT_LEN = 48
const SEV_SNP_SIG_R_OFFSET = 0x2a0
const SEV_SNP_SIG_S_OFFSET = 0x2e8
const SEV_SNP_SIG_COMPONENT_LEN = 72
const SEV_SNP_P384_SCALAR_LEN = 48

// Built-in trusted root CA registry (populated via explicit vendor roots or environment config;
// intentionally empty by default so unconfigured deployments fail closed rather than trusting synthetic CAs).
export const BUILTIN_TEE_TRUSTED_ROOTS: Readonly<Record<TeeQuoteKind, ReadonlyArray<string>>> = {
  tdx: [],
  sev_snp: [],
  nvidia_cc: []
}

const rejectQuote = (
  kind: TeeQuoteKind,
  code: TeeQuoteErrorCode,
  message: string
): RejectedTeeQuoteResult => ({
  ok: false,
  kind,
  code,
  message
})

const extractPemBlocks = (raw: string): Array<string> => {
  const matches = raw.match(PEM_CERT_BLOCK_RE)
  return matches ? [...matches] : []
}

const parseX509Inputs = (inputs: ReadonlyArray<string | Buffer>): Array<crypto.X509Certificate> => {
  const certs: Array<crypto.X509Certificate> = []
  for (const item of inputs) {
    if (typeof item === "string") {
      const blocks = extractPemBlocks(item)
      for (const block of blocks) {
        certs.push(new crypto.X509Certificate(block))
      }
    } else if (Buffer.isBuffer(item) && item.length > 0) {
      const asText = item.toString("utf8")
      if (asText.includes("-----BEGIN CERTIFICATE-----")) {
        for (const block of extractPemBlocks(asText)) {
          certs.push(new crypto.X509Certificate(block))
        }
      } else {
        certs.push(new crypto.X509Certificate(item))
      }
    }
  }
  return certs
}

const resolveTrustedRoots = (
  kind: TeeQuoteKind,
  opts?: VerifyHardwareTeeQuoteOptions
): Array<crypto.X509Certificate> => {
  if (opts?.trustedRootCaPems && opts.trustedRootCaPems.length > 0) {
    return parseX509Inputs(opts.trustedRootCaPems)
  }
  const env = opts?.env ?? process.env
  const envSpecificKey =
    kind === "tdx"
      ? "OA_TEE_TDX_ROOT_CA_PEM"
      : kind === "sev_snp"
        ? "OA_TEE_SEV_SNP_ARK_PEM"
        : "OA_TEE_NVIDIA_CC_ROOT_CA_PEM"
  const rawSources: Array<string> = [...BUILTIN_TEE_TRUSTED_ROOTS[kind]]
  const specific = (env[envSpecificKey] ?? "").trim()
  if (specific.length > 0) rawSources.push(specific.replace(/\\n/g, "\n"))
  const shared = (env["OA_TEE_TRUSTED_ROOT_CA_PEMS"] ?? "").trim()
  if (shared.length > 0) rawSources.push(shared.replace(/\\n/g, "\n"))
  return parseX509Inputs(rawSources)
}

const resolveAllowedMeasurements = (
  opts?: VerifyHardwareTeeQuoteOptions
): ReadonlySet<string> | null => {
  if (opts?.allowedMeasurements && opts.allowedMeasurements.length > 0) {
    return new Set(opts.allowedMeasurements.map((m) => m.trim().toLowerCase()).filter(Boolean))
  }
  const env = opts?.env ?? process.env
  const raw = (env["OA_TEE_ALLOWED_MEASUREMENTS"] ?? "").trim()
  if (raw.length === 0) return null
  const items = raw
    .split(",")
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean)
  return items.length > 0 ? new Set(items) : null
}

const isCertValidAt = (cert: crypto.X509Certificate, nowMs: number): boolean => {
  const notBefore = cert.validFromDate.getTime()
  const notAfter = cert.validToDate.getTime()
  return Number.isFinite(notBefore) && Number.isFinite(notAfter) && nowMs >= notBefore && nowMs <= notAfter
}

const verifyX509CertificateChain = (
  kind: TeeQuoteKind,
  pemChain: string,
  trustedRoots: ReadonlyArray<crypto.X509Certificate>,
  opts?: VerifyHardwareTeeQuoteOptions
):
  | { readonly ok: true; readonly leafCert: crypto.X509Certificate; readonly subjects: ReadonlyArray<string> }
  | RejectedTeeQuoteResult => {
  if (trustedRoots.length === 0) {
    return rejectQuote(
      kind,
      "missing_trusted_roots",
      `No trusted root CA certificates configured for ${kind} TEE verification.`
    )
  }
  const pemBlocks = extractPemBlocks(pemChain)
  if (pemBlocks.length === 0 || pemBlocks.length > 8) {
    return rejectQuote(
      kind,
      "untrusted_cert_chain",
      `Invalid ${kind} X.509 certificate chain length (${pemBlocks.length}).`
    )
  }

  let chain: Array<crypto.X509Certificate>
  try {
    chain = pemBlocks.map((pem) => new crypto.X509Certificate(pem))
  } catch (err) {
    return rejectQuote(
      kind,
      "untrusted_cert_chain",
      `Failed to parse ${kind} X.509 certificate chain: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  const checkValidity = opts?.checkCertValidity !== false
  const nowMs = opts?.nowMs ?? Date.now()

  for (const cert of chain) {
    if (checkValidity && !isCertValidAt(cert, nowMs)) {
      return rejectQuote(
        kind,
        "cert_expired",
        `TEE certificate '${cert.subject}' is outside its validity window.`
      )
    }
  }

  // Verify every child -> parent signature link in the presented chain
  for (let i = 0; i < chain.length - 1; i++) {
    const child = chain[i]!
    const issuer = chain[i + 1]!
    if (!issuer.ca) {
      return rejectQuote(
        kind,
        "untrusted_cert_chain",
        `Intermediate certificate '${issuer.subject}' is not marked as a CA.`
      )
    }
    if (child.issuer !== issuer.subject) {
      return rejectQuote(
        kind,
        "untrusted_cert_chain",
        `Certificate chain subject/issuer mismatch between '${child.subject}' and '${issuer.subject}'.`
      )
    }
    let linkValid = false
    try {
      linkValid = child.verify(issuer.publicKey)
    } catch {
      linkValid = false
    }
    if (!linkValid) {
      return rejectQuote(
        kind,
        "untrusted_cert_chain",
        `Certificate '${child.subject}' failed signature verification against '${issuer.subject}'.`
      )
    }
  }

  // Anchor top certificate against trusted root CAs
  const top = chain[chain.length - 1]!
  let anchored = false
  for (const root of trustedRoots) {
    if (!root.ca) continue
    if (checkValidity && !isCertValidAt(root, nowMs)) continue
    try {
      if (top.raw.equals(root.raw)) {
        if (top.verify(root.publicKey)) {
          anchored = true
          break
        }
      } else if (top.issuer === root.subject && top.verify(root.publicKey)) {
        anchored = true
        break
      }
    } catch {
      // continue trying remaining trusted roots
    }
  }

  if (!anchored) {
    return rejectQuote(
      kind,
      "untrusted_cert_chain",
      `TEE certificate chain top '${top.subject}' does not anchor to any trusted root CA.`
    )
  }

  return {
    ok: true,
    leafCert: chain[0]!,
    subjects: chain.map((c) => c.subject)
  }
}

const isEcCurve = (key: crypto.KeyObject, expectedCurve: "prime256v1" | "secp384r1"): boolean => {
  if (key.asymmetricKeyType !== "ec") return false
  const details = key.asymmetricKeyDetails
  return details?.namedCurve === expectedCurve
}

const checkReportDataBinding = (
  kind: TeeQuoteKind,
  reportData64: Buffer,
  expectedReportDataSha256Hex: string
): { readonly ok: true; readonly reportDataHex: string } | RejectedTeeQuoteResult => {
  if (reportData64.length !== 64) {
    return rejectQuote(kind, "malformed_quote", `Expected 64-byte report_data, got ${reportData64.length}.`)
  }
  if (!HEX_64_RE.test(expectedReportDataSha256Hex)) {
    return rejectQuote(kind, "report_data_mismatch", "Expected reportDataSha256 must be 64 hex chars.")
  }
  const expected32 = Buffer.from(expectedReportDataSha256Hex.toLowerCase(), "hex")
  const actualPrefix32 = reportData64.subarray(0, 32)
  if (!crypto.timingSafeEqual(actualPrefix32, expected32)) {
    return rejectQuote(
      kind,
      "report_data_mismatch",
      `Hardware ${kind} quote report_data prefix does not match expected PQ-bound tunnel digest.`
    )
  }
  return { ok: true, reportDataHex: reportData64.toString("hex") }
}

const checkMeasurementAllowlist = (
  kind: TeeQuoteKind,
  measurementHex: string,
  allowed: ReadonlySet<string> | null
): RejectedTeeQuoteResult | null => {
  if (allowed !== null && !allowed.has(measurementHex.toLowerCase())) {
    return rejectQuote(
      kind,
      "measurement_not_allowed",
      `Hardware ${kind} measurement ${measurementHex} is not in the trusted measurement allowlist.`
    )
  }
  return null
}

/**
 * Verifies an Intel TDX DCAP Quote v4 binary blob.
 */
const verifyTdxQuoteV4 = (
  quoteBytes: Buffer,
  expectedReportDataSha256: string,
  trustedRoots: ReadonlyArray<crypto.X509Certificate>,
  allowedMeasurements: ReadonlySet<string> | null,
  opts?: VerifyHardwareTeeQuoteOptions
): TeeQuoteVerificationResult => {
  const kind: TeeQuoteKind = "tdx"
  if (quoteBytes.length < TDX_SIGNED_QUOTE_LEN + 4 + 134) {
    return rejectQuote(
      kind,
      "malformed_quote",
      `Intel TDX DCAP Quote v4 truncated (${quoteBytes.length} bytes).`
    )
  }

  const version = quoteBytes.readUInt16LE(0)
  if (version !== TDX_QUOTE_VERSION_4) {
    return rejectQuote(
      kind,
      "unsupported_version",
      `Unsupported Intel TDX quote version ${version} (expected 4).`
    )
  }
  const attKeyType = quoteBytes.readUInt16LE(2)
  if (attKeyType !== TDX_ATT_KEY_TYPE_ECDSA_P256) {
    return rejectQuote(
      kind,
      "malformed_quote",
      `Unsupported Intel TDX attestation key type ${attKeyType} (expected 2 = ECDSA-P256).`
    )
  }
  const teeType = quoteBytes.readUInt32LE(4)
  if (teeType !== TDX_TEE_TYPE) {
    return rejectQuote(
      kind,
      "invalid_tee_type",
      `Invalid Intel TDX tee_type 0x${teeType.toString(16)} (expected 0x00000081).`
    )
  }

  const mrTdHex = quoteBytes.subarray(TDX_MR_TD_OFFSET, TDX_MR_TD_OFFSET + TDX_MR_TD_LEN).toString("hex")
  const measurementErr = checkMeasurementAllowlist(kind, mrTdHex, allowedMeasurements)
  if (measurementErr) return measurementErr

  const reportDataCheck = checkReportDataBinding(
    kind,
    quoteBytes.subarray(TDX_REPORT_DATA_OFFSET, TDX_REPORT_DATA_OFFSET + TDX_REPORT_DATA_LEN),
    expectedReportDataSha256
  )
  if (!reportDataCheck.ok) return reportDataCheck

  const sigDataLen = quoteBytes.readUInt32LE(TDX_SIGNED_QUOTE_LEN)
  const sigDataStart = TDX_SIGNED_QUOTE_LEN + 4
  if (sigDataLen < 134 || sigDataStart + sigDataLen > quoteBytes.length) {
    return rejectQuote(
      kind,
      "malformed_quote",
      `Invalid Intel TDX quote_signature_data_len (${sigDataLen}).`
    )
  }
  const sigData = quoteBytes.subarray(sigDataStart, sigDataStart + sigDataLen)
  const quoteSigRaw64 = sigData.subarray(0, 64)
  const attPubKeyRaw64 = sigData.subarray(64, 128)

  let attPubKey: crypto.KeyObject
  try {
    attPubKey = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: attPubKeyRaw64.subarray(0, 32).toString("base64url"),
        y: attPubKeyRaw64.subarray(32, 64).toString("base64url")
      },
      format: "jwk"
    })
  } catch {
    return rejectQuote(kind, "malformed_quote", "Invalid ECDSA-P256 attestation public key in TDX quote.")
  }

  // 1. Verify ECDSA-P256 attestation key signature over Quote Header (48B) + TD10 Report Body (584B)
  const signedQuoteRegion = quoteBytes.subarray(0, TDX_SIGNED_QUOTE_LEN)
  let quoteSigValid = false
  try {
    quoteSigValid = crypto.verify(
      "sha256",
      signedQuoteRegion,
      { key: attPubKey, dsaEncoding: "ieee-p1363" },
      quoteSigRaw64
    )
  } catch {
    quoteSigValid = false
  }
  if (!quoteSigValid) {
    return rejectQuote(
      kind,
      "invalid_signature",
      "Intel TDX Quote v4 ECDSA-P256 attestation signature verification failed."
    )
  }

  // 2. Parse QE Certification Data & verify PCK certificate chain
  const qeCertDataType = sigData.readUInt16LE(128)
  const qeCertDataSize = sigData.readUInt32LE(130)
  if (134 + qeCertDataSize > sigData.length) {
    return rejectQuote(kind, "malformed_quote", "Intel TDX QE certification data length exceeds signature data.")
  }
  const qeCertData = sigData.subarray(134, 134 + qeCertDataSize)

  if (qeCertDataType === TDX_CERT_DATA_TYPE_QE_REPORT_DATA) {
    // Standard Intel DCAP v4 QE Report Certification Data (type 6):
    //   qe_report_body(384) || qe_report_sig(64) || qe_auth_data_size(2) || qe_auth_data || pck_cert_data
    const minQeLen = SGX_QE_REPORT_BODY_LEN + 64 + 2 + 6
    if (qeCertData.length < minQeLen) {
      return rejectQuote(kind, "malformed_quote", "Intel TDX QE Report certification data is truncated.")
    }
    const qeReportBody = qeCertData.subarray(0, SGX_QE_REPORT_BODY_LEN)
    const qeReportSigRaw64 = qeCertData.subarray(SGX_QE_REPORT_BODY_LEN, SGX_QE_REPORT_BODY_LEN + 64)
    const qeAuthDataSize = qeCertData.readUInt16LE(SGX_QE_REPORT_BODY_LEN + 64)
    const authStart = SGX_QE_REPORT_BODY_LEN + 66
    const afterAuth = authStart + qeAuthDataSize
    if (afterAuth + 6 > qeCertData.length) {
      return rejectQuote(kind, "malformed_quote", "Intel TDX QE authentication data length out of bounds.")
    }
    const qeAuthData = qeCertData.subarray(authStart, afterAuth)

    // Bind attestation_pub_key || qe_auth_data to QE Report Body's report_data[0..32]
    const expectedQeDigest = crypto
      .createHash("sha256")
      .update(attPubKeyRaw64)
      .update(qeAuthData)
      .digest()
    const actualQeDigest = qeReportBody.subarray(
      SGX_QE_REPORT_DATA_OFFSET,
      SGX_QE_REPORT_DATA_OFFSET + 32
    )
    if (!crypto.timingSafeEqual(actualQeDigest, expectedQeDigest)) {
      return rejectQuote(
        kind,
        "invalid_signature",
        "Intel TDX QE report_data does not match SHA-256(attestation_pub_key || qe_auth_data)."
      )
    }

    const pckCertDataType = qeCertData.readUInt16LE(afterAuth)
    const pckCertDataSize = qeCertData.readUInt32LE(afterAuth + 2)
    if (
      pckCertDataType !== TDX_CERT_DATA_TYPE_PCK_CHAIN_PEM ||
      afterAuth + 6 + pckCertDataSize > qeCertData.length
    ) {
      return rejectQuote(
        kind,
        "malformed_quote",
        `Expected Intel TDX nested PCK PEM cert chain (type 5), got type ${pckCertDataType}.`
      )
    }
    const pckChainPem = qeCertData
      .subarray(afterAuth + 6, afterAuth + 6 + pckCertDataSize)
      .toString("utf8")
    const chainRes = verifyX509CertificateChain(kind, pckChainPem, trustedRoots, opts)
    if (!chainRes.ok) return chainRes

    if (!isEcCurve(chainRes.leafCert.publicKey, "prime256v1")) {
      return rejectQuote(
        kind,
        "untrusted_cert_chain",
        "Intel TDX PCK leaf certificate must use an ECDSA P-256 public key."
      )
    }
    let qeSigValid = false
    try {
      qeSigValid = crypto.verify(
        "sha256",
        qeReportBody,
        { key: chainRes.leafCert.publicKey, dsaEncoding: "ieee-p1363" },
        qeReportSigRaw64
      )
    } catch {
      qeSigValid = false
    }
    if (!qeSigValid) {
      return rejectQuote(
        kind,
        "invalid_signature",
        "Intel TDX PCK leaf certificate signature over QE report body failed verification."
      )
    }

    return {
      ok: true,
      kind,
      version,
      measurementHex: mrTdHex,
      reportDataHex: reportDataCheck.reportDataHex,
      reportDataSha256Hex: expectedReportDataSha256.toLowerCase(),
      certChainSubjects: chainRes.subjects
    }
  }

  if (qeCertDataType === TDX_CERT_DATA_TYPE_PCK_CHAIN_PEM) {
    const pckChainPem = qeCertData.toString("utf8")
    const chainRes = verifyX509CertificateChain(kind, pckChainPem, trustedRoots, opts)
    if (!chainRes.ok) return chainRes
    const leafSpki = chainRes.leafCert.publicKey.export({ format: "der", type: "spki" })
    const attSpki = attPubKey.export({ format: "der", type: "spki" })
    if (!leafSpki.equals(attSpki)) {
      return rejectQuote(
        kind,
        "invalid_signature",
        "Intel TDX direct PCK leaf public key does not match quote attestation public key."
      )
    }
    return {
      ok: true,
      kind,
      version,
      measurementHex: mrTdHex,
      reportDataHex: reportDataCheck.reportDataHex,
      reportDataSha256Hex: expectedReportDataSha256.toLowerCase(),
      certChainSubjects: chainRes.subjects
    }
  }

  return rejectQuote(
    kind,
    "malformed_quote",
    `Unsupported Intel TDX certification data type ${qeCertDataType}.`
  )
}

/**
 * Verifies an AMD SEV-SNP Attestation Report v2+ binary blob + VCEK/ASK/ARK PEM chain.
 */
const verifySevSnpReportV2 = (
  quoteBytes: Buffer,
  expectedReportDataSha256: string,
  trustedRoots: ReadonlyArray<crypto.X509Certificate>,
  allowedMeasurements: ReadonlySet<string> | null,
  opts?: VerifyHardwareTeeQuoteOptions
): TeeQuoteVerificationResult => {
  const kind: TeeQuoteKind = "sev_snp"
  if (quoteBytes.length <= SEV_SNP_REPORT_LEN) {
    return rejectQuote(
      kind,
      "malformed_quote",
      `AMD SEV-SNP attestation report missing or lacks VCEK/ASK/ARK certificate chain (${quoteBytes.length} bytes).`
    )
  }

  const version = quoteBytes.readUInt32LE(0x000)
  if (version < 2) {
    return rejectQuote(
      kind,
      "unsupported_version",
      `Unsupported AMD SEV-SNP report version ${version} (expected >= 2).`
    )
  }

  const sigAlgo = quoteBytes.readUInt32LE(0x034)
  if (sigAlgo !== SEV_SNP_SIG_ALGO_ECDSA_P384_SHA384) {
    return rejectQuote(
      kind,
      "malformed_quote",
      `Unsupported AMD SEV-SNP signature_algo ${sigAlgo} (expected 1 = ECDSA-P384-SHA384).`
    )
  }

  const measurementHex = quoteBytes
    .subarray(SEV_SNP_MEASUREMENT_OFFSET, SEV_SNP_MEASUREMENT_OFFSET + SEV_SNP_MEASUREMENT_LEN)
    .toString("hex")
  const measurementErr = checkMeasurementAllowlist(kind, measurementHex, allowedMeasurements)
  if (measurementErr) return measurementErr

  const reportDataCheck = checkReportDataBinding(
    kind,
    quoteBytes.subarray(SEV_SNP_REPORT_DATA_OFFSET, SEV_SNP_REPORT_DATA_OFFSET + SEV_SNP_REPORT_DATA_LEN),
    expectedReportDataSha256
  )
  if (!reportDataCheck.ok) return reportDataCheck

  // Decode AMD SEV-SNP signature: 72-byte little-endian r + 72-byte little-endian s (upper 24 bytes zero)
  const rLe72 = quoteBytes.subarray(SEV_SNP_SIG_R_OFFSET, SEV_SNP_SIG_R_OFFSET + SEV_SNP_SIG_COMPONENT_LEN)
  const sLe72 = quoteBytes.subarray(SEV_SNP_SIG_S_OFFSET, SEV_SNP_SIG_S_OFFSET + SEV_SNP_SIG_COMPONENT_LEN)
  for (let i = SEV_SNP_P384_SCALAR_LEN; i < SEV_SNP_SIG_COMPONENT_LEN; i++) {
    if (rLe72[i] !== 0 || sLe72[i] !== 0) {
      return rejectQuote(kind, "invalid_signature", "Non-zero padding bytes in AMD SEV-SNP P-384 signature.")
    }
  }
  const rBe48 = Buffer.from(rLe72.subarray(0, SEV_SNP_P384_SCALAR_LEN)).reverse()
  const sBe48 = Buffer.from(sLe72.subarray(0, SEV_SNP_P384_SCALAR_LEN)).reverse()
  const sigP1363 = Buffer.concat([rBe48, sBe48])

  // Parse trailing VCEK -> ASK -> ARK PEM certificate chain (raw PEM or uint32-LE length-prefixed PEM)
  const trailing = quoteBytes.subarray(SEV_SNP_REPORT_LEN)
  let certChainPem = trailing.toString("utf8")
  if (!certChainPem.includes("-----BEGIN CERTIFICATE-----") && trailing.length > 4) {
    const prefixedLen = trailing.readUInt32LE(0)
    if (4 + prefixedLen <= trailing.length) {
      certChainPem = trailing.subarray(4, 4 + prefixedLen).toString("utf8")
    }
  }

  const chainRes = verifyX509CertificateChain(kind, certChainPem, trustedRoots, opts)
  if (!chainRes.ok) return chainRes

  if (!isEcCurve(chainRes.leafCert.publicKey, "secp384r1")) {
    return rejectQuote(
      kind,
      "untrusted_cert_chain",
      "AMD SEV-SNP VCEK leaf certificate must use an ECDSA P-384 public key."
    )
  }

  // Verify ECDSA-P384-SHA384 signature over report bytes 0x000..0x29F (672 bytes)
  const signedRegion = quoteBytes.subarray(0, SEV_SNP_SIGNED_LEN)
  let sigValid = false
  try {
    sigValid = crypto.verify(
      "sha384",
      signedRegion,
      { key: chainRes.leafCert.publicKey, dsaEncoding: "ieee-p1363" },
      sigP1363
    )
  } catch {
    sigValid = false
  }
  if (!sigValid) {
    return rejectQuote(
      kind,
      "invalid_signature",
      "AMD SEV-SNP Report v2 ECDSA-P384 signature verification over bytes 0x000..0x29F failed."
    )
  }

  return {
    ok: true,
    kind,
    version,
    measurementHex,
    reportDataHex: reportDataCheck.reportDataHex,
    reportDataSha256Hex: expectedReportDataSha256.toLowerCase(),
    certChainSubjects: chainRes.subjects
  }
}

/**
 * Verifies an NVIDIA Confidential Computing (CC) RIM/SPDM attestation bundle.
 */
const verifyNvidiaCcBundle = (
  quoteBytes: Buffer,
  expectedReportDataSha256: string,
  trustedRoots: ReadonlyArray<crypto.X509Certificate>,
  allowedMeasurements: ReadonlySet<string> | null,
  opts?: VerifyHardwareTeeQuoteOptions
): TeeQuoteVerificationResult => {
  const kind: TeeQuoteKind = "nvidia_cc"
  let parsed: unknown
  try {
    parsed = JSON.parse(quoteBytes.toString("utf8"))
  } catch {
    return rejectQuote(kind, "malformed_quote", "NVIDIA CC attestation bundle is not valid JSON.")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return rejectQuote(kind, "malformed_quote", "NVIDIA CC attestation bundle must be a JSON object.")
  }
  const obj = parsed as Record<string, unknown>
  if (obj["format"] !== "nvidia-cc-spdm-rim-v1") {
    return rejectQuote(
      kind,
      "unsupported_version",
      `Unsupported NVIDIA CC attestation format '${String(obj["format"] ?? "missing")}'.`
    )
  }
  const spdmVersion = typeof obj["spdmVersion"] === "string" ? obj["spdmVersion"].trim() : ""
  if (spdmVersion !== "1.1" && spdmVersion !== "1.2" && spdmVersion !== "1.3") {
    return rejectQuote(
      kind,
      "unsupported_version",
      `Unsupported NVIDIA CC SPDM version '${spdmVersion}'.`
    )
  }
  const nonceHex = typeof obj["nonceHex"] === "string" ? obj["nonceHex"].trim().toLowerCase() : ""
  const measurementHex =
    typeof obj["measurementHex"] === "string" ? obj["measurementHex"].trim().toLowerCase() : ""
  const transcriptB64 =
    typeof obj["spdmTranscriptBase64"] === "string" ? obj["spdmTranscriptBase64"].trim() : ""
  const signatureB64 =
    typeof obj["signatureBase64"] === "string" ? obj["signatureBase64"].trim() : ""
  const certChainPem = typeof obj["certChainPem"] === "string" ? obj["certChainPem"] : ""

  if (!HEX_64_RE.test(nonceHex) || !HEX_64_RE.test(expectedReportDataSha256)) {
    return rejectQuote(kind, "report_data_mismatch", "NVIDIA CC bundle missing valid 32-byte nonceHex.")
  }
  if (!HEX_64_OR_96_RE.test(measurementHex)) {
    return rejectQuote(
      kind,
      "malformed_quote",
      "NVIDIA CC bundle missing valid 32-byte or 48-byte RIM measurementHex."
    )
  }

  const nonceBytes = Buffer.from(nonceHex, "hex")
  const expected32 = Buffer.from(expectedReportDataSha256.toLowerCase(), "hex")
  if (!crypto.timingSafeEqual(nonceBytes, expected32)) {
    return rejectQuote(
      kind,
      "report_data_mismatch",
      "NVIDIA CC attestation nonce does not match expected PQ-bound tunnel report_data."
    )
  }

  const measurementErr = checkMeasurementAllowlist(kind, measurementHex, allowedMeasurements)
  if (measurementErr) return measurementErr

  const spdmTranscript = transcriptB64.length > 0 ? Buffer.from(transcriptB64, "base64") : Buffer.alloc(0)
  const signature = signatureB64.length > 0 ? Buffer.from(signatureB64, "base64") : Buffer.alloc(0)
  if (spdmTranscript.length < 64 || signature.length < 64) {
    return rejectQuote(kind, "malformed_quote", "NVIDIA CC bundle missing SPDM transcript or signature.")
  }

  // Cryptographically verify that BOTH the PQ-bound 32-byte nonce AND the GPU measurement
  // are actually embedded inside the signed SPDM transcript (prevents metadata spoofing!).
  const measurementBytes = Buffer.from(measurementHex, "hex")
  if (spdmTranscript.indexOf(nonceBytes) < 0) {
    return rejectQuote(
      kind,
      "report_data_mismatch",
      "NVIDIA CC SPDM transcript does not bind the expected PQ report_data nonce."
    )
  }
  if (spdmTranscript.indexOf(measurementBytes) < 0) {
    return rejectQuote(
      kind,
      "malformed_quote",
      "NVIDIA CC SPDM transcript does not contain the declared RIM measurement digest."
    )
  }

  const chainRes = verifyX509CertificateChain(kind, certChainPem, trustedRoots, opts)
  if (!chainRes.ok) return chainRes

  if (!isEcCurve(chainRes.leafCert.publicKey, "secp384r1")) {
    return rejectQuote(
      kind,
      "untrusted_cert_chain",
      "NVIDIA CC GPU attestation leaf certificate must use an ECDSA P-384 public key."
    )
  }

  // Verify ECDSA-P384-SHA384 signature (accepts 96-byte IEEE P1363 or ASN.1 DER encoding)
  const dsaEncoding: "ieee-p1363" | "der" = signature.length === 96 ? "ieee-p1363" : "der"
  let sigValid = false
  try {
    sigValid = crypto.verify(
      "sha384",
      spdmTranscript,
      { key: chainRes.leafCert.publicKey, dsaEncoding },
      signature
    )
  } catch {
    sigValid = false
  }
  if (!sigValid) {
    return rejectQuote(
      kind,
      "invalid_signature",
      "NVIDIA CC SPDM/RIM ECDSA-P384 signature verification failed."
    )
  }

  return {
    ok: true,
    kind,
    version: spdmVersion === "1.3" ? 13 : spdmVersion === "1.2" ? 12 : 11,
    measurementHex,
    reportDataHex: Buffer.concat([nonceBytes, Buffer.alloc(32)]).toString("hex"),
    reportDataSha256Hex: expectedReportDataSha256.toLowerCase(),
    certChainSubjects: chainRes.subjects
  }
}

/**
 * Performs real structural + cryptographic hardware TEE quote verification and returns
 * a detailed structured verdict (`ok: true` with verified measurement & cert subjects,
 * or `ok: false` with exact fail-closed error code and diagnostic message).
 */
export const verifyHardwareTeeQuoteDetailed = (
  claim: TeeQuoteClaim,
  opts?: VerifyHardwareTeeQuoteOptions
): TeeQuoteVerificationResult => {
  const trustedRoots = resolveTrustedRoots(claim.kind, opts)
  const allowedMeasurements = resolveAllowedMeasurements(opts)
  if (claim.kind === "tdx") {
    return verifyTdxQuoteV4(
      claim.quoteBytes,
      claim.reportDataSha256,
      trustedRoots,
      allowedMeasurements,
      opts
    )
  }
  if (claim.kind === "sev_snp") {
    return verifySevSnpReportV2(
      claim.quoteBytes,
      claim.reportDataSha256,
      trustedRoots,
      allowedMeasurements,
      opts
    )
  }
  return verifyNvidiaCcBundle(
    claim.quoteBytes,
    claim.reportDataSha256,
    trustedRoots,
    allowedMeasurements,
    opts
  )
}

/**
 * Boolean hardware TEE quote verifier compatible with `RemoteTunnelAttestationQuoteVerifier`.
 */
export const verifyHardwareTeeQuote = (
  claim: TeeQuoteClaim,
  opts?: VerifyHardwareTeeQuoteOptions
): boolean => verifyHardwareTeeQuoteDetailed(claim, opts).ok

/**
 * Creates a reusable `RemoteTunnelAttestationQuoteVerifier` pinned to specific trusted
 * root CAs and/or measurement allowlists.
 */
export const createHardwareTeeQuoteVerifier =
  (opts?: VerifyHardwareTeeQuoteOptions) =>
  (claim: TeeQuoteClaim): boolean =>
    verifyHardwareTeeQuote(claim, opts)
