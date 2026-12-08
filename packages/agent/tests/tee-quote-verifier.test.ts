import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import type { QCloudTunnelInvite } from "@openagentsinc/shared/agent-q-routing.ts"
import {
  computeAttestationReportDataSha256,
  parseHostTelemetry
} from "../src/q/remoteTunnelAttestation.ts"
import {
  verifyHardwareTeeQuote,
  verifyHardwareTeeQuoteDetailed
} from "../src/q/teeQuoteVerifier.ts"

const tmpDirs: Array<string> = []

afterAll(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface GeneratedCertChain {
  readonly rootCertPem: string
  readonly interCertPem: string
  readonly leafCertPem: string
  readonly leafKeyPem: string
  readonly leafPrivateKey: crypto.KeyObject
  readonly fullChainPem: string
}

/**
 * Generates a real 3-level RFC 5280 X.509 v3 certificate chain (Root CA -> Intermediate CA -> Leaf)
 * using OpenSSL on either ECDSA P-256 (`prime256v1`) or ECDSA P-384 (`secp384r1`).
 */
const generateEcCertChain = (
  curve: "prime256v1" | "secp384r1",
  cnPrefix: string
): GeneratedCertChain => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-tee-ca-${cnPrefix}-`))
  tmpDirs.push(dir)
  const hashFlag = curve === "prime256v1" ? "-sha256" : "-sha384"

  const rootKey = path.join(dir, "root.key")
  const rootCert = path.join(dir, "root.pem")
  const interKey = path.join(dir, "inter.key")
  const interCsr = path.join(dir, "inter.csr")
  const interCert = path.join(dir, "inter.pem")
  const leafKey = path.join(dir, "leaf.key")
  const leafCsr = path.join(dir, "leaf.csr")
  const leafCert = path.join(dir, "leaf.pem")
  const caExt = path.join(dir, "ca.ext")
  const leafExt = path.join(dir, "leaf.ext")

  fs.writeFileSync(
    caExt,
    "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n",
    "utf8"
  )
  fs.writeFileSync(
    leafExt,
    "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n",
    "utf8"
  )

  // 1. Self-signed Root CA
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      `ec_paramgen_curve:${curve}`,
      "-nodes",
      "-keyout",
      rootKey,
      "-out",
      rootCert,
      "-days",
      "30",
      hashFlag,
      "-subj",
      `/CN=${cnPrefix} Root CA`,
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign"
    ],
    { stdio: "pipe" }
  )

  // 2. Intermediate CA signed by Root CA
  execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      `ec_paramgen_curve:${curve}`,
      "-nodes",
      "-keyout",
      interKey,
      "-out",
      interCsr,
      "-subj",
      `/CN=${cnPrefix} Intermediate CA`
    ],
    { stdio: "pipe" }
  )
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      interCsr,
      "-CA",
      rootCert,
      "-CAkey",
      rootKey,
      "-CAcreateserial",
      "-out",
      interCert,
      "-days",
      "30",
      hashFlag,
      "-extfile",
      caExt
    ],
    { stdio: "pipe" }
  )

  // 3. Leaf certificate signed by Intermediate CA
  execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      `ec_paramgen_curve:${curve}`,
      "-nodes",
      "-keyout",
      leafKey,
      "-out",
      leafCsr,
      "-subj",
      `/CN=${cnPrefix} Leaf`
    ],
    { stdio: "pipe" }
  )
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      leafCsr,
      "-CA",
      interCert,
      "-CAkey",
      interKey,
      "-CAcreateserial",
      "-out",
      leafCert,
      "-days",
      "30",
      hashFlag,
      "-extfile",
      leafExt
    ],
    { stdio: "pipe" }
  )

  const rootCertPem = fs.readFileSync(rootCert, "utf8")
  const interCertPem = fs.readFileSync(interCert, "utf8")
  const leafCertPem = fs.readFileSync(leafCert, "utf8")
  const leafKeyPem = fs.readFileSync(leafKey, "utf8")
  const leafPrivateKey = crypto.createPrivateKey(leafKeyPem)

  return {
    rootCertPem,
    interCertPem,
    leafCertPem,
    leafKeyPem,
    leafPrivateKey,
    fullChainPem: `${leafCertPem}\n${interCertPem}\n${rootCertPem}`
  }
}

const makeTestInvite = (): {
  readonly invite: QCloudTunnelInvite
  readonly reportDataSha256: string
} => {
  const hostPkHex = crypto.randomBytes(32).toString("hex")
  const sidHex = crypto.randomBytes(16).toString("hex")
  const claimSecretHex = crypto.randomBytes(32).toString("hex")
  const mlkemEk = crypto.randomBytes(1184)
  const pq = mlkemEk.toString("base64url")
  const invite: QCloudTunnelInvite = {
    v: 1,
    r: "https://tunnel.openagents.com",
    s: sidHex,
    h: hostPkHex,
    k: claimSecretHex,
    exp: Date.now() + 300_000,
    zdr: true,
    pq,
    pqRequired: true
  }
  const reportDataSha256 = computeAttestationReportDataSha256(invite.h, invite.s, invite.pq)
  return { invite, reportDataSha256 }
}

/**
 * Builds a properly structured binary Intel TDX DCAP Quote v4 (header + TD10 body +
 * ECDSA-P256 attestation key signature + QE report body bound to att_pk||qe_auth_data +
 * PCK leaf ECDSA-P256 signature + PCK X.509 PEM chain).
 */
const buildTdxQuoteV4 = (params: {
  readonly pckChain: GeneratedCertChain
  readonly mrTd: Buffer
  readonly reportDataSha256Hex: string
  readonly version?: number
  readonly teeType?: number
}): Buffer => {
  // 1. Quote Header (48 bytes)
  const header = Buffer.alloc(48)
  header.writeUInt16LE(params.version ?? 4, 0) // version = 4
  header.writeUInt16LE(2, 2) // att_key_type = ECDSA-256-with-P-256
  header.writeUInt32LE(params.teeType ?? 0x0000_0081, 4) // tee_type = TDX
  Buffer.from("939a7233f79c4ca9940a0db3957f0607", "hex").copy(header, 12) // Intel QE vendor ID

  // 2. TD10 Report Body (584 bytes)
  const body = Buffer.alloc(584)
  params.mrTd.copy(body, 136) // mr_td (48 bytes at offset 184 from start of quote)
  Buffer.from(params.reportDataSha256Hex, "hex").copy(body, 520) // report_data[0..32] at offset 568

  const signedQuoteRegion = Buffer.concat([header, body]) // 632 bytes

  // 3. Ephemeral ECDSA-P256 Attestation Key signs Header + TD10 Body
  const attPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const attJwk = attPair.publicKey.export({ format: "jwk" }) as { x: string; y: string }
  const attPubRaw64 = Buffer.concat([
    Buffer.from(attJwk.x, "base64url"),
    Buffer.from(attJwk.y, "base64url")
  ])
  const quoteSig64 = crypto.sign(
    "sha256",
    signedQuoteRegion,
    { key: attPair.privateKey, dsaEncoding: "ieee-p1363" }
  )

  // 4. QE Report Body (384 bytes) binds SHA-256(att_pub_key || qe_auth_data) in report_data[0..32]
  const qeAuthData = Buffer.from("oa-tdx-qe-auth-data-v4", "utf8")
  const qeReportBody = Buffer.alloc(384)
  crypto
    .createHash("sha256")
    .update(attPubRaw64)
    .update(qeAuthData)
    .digest()
    .copy(qeReportBody, 320)
  const qeReportSig64 = crypto.sign(
    "sha256",
    qeReportBody,
    { key: params.pckChain.leafPrivateKey, dsaEncoding: "ieee-p1363" }
  )

  // 5. Nested PCK Cert Chain (type = 5)
  const pckChainBuf = Buffer.from(params.pckChain.fullChainPem, "utf8")
  const pckCertHdr = Buffer.alloc(6)
  pckCertHdr.writeUInt16LE(5, 0)
  pckCertHdr.writeUInt32LE(pckChainBuf.length, 2)

  const qeAuthLenBuf = Buffer.alloc(2)
  qeAuthLenBuf.writeUInt16LE(qeAuthData.length, 0)

  const qeCertDataPayload = Buffer.concat([
    qeReportBody,
    qeReportSig64,
    qeAuthLenBuf,
    qeAuthData,
    pckCertHdr,
    pckChainBuf
  ])
  const qeCertHdr = Buffer.alloc(6)
  qeCertHdr.writeUInt16LE(6, 0) // QE Report Certification Data
  qeCertHdr.writeUInt32LE(qeCertDataPayload.length, 2)

  const sigData = Buffer.concat([quoteSig64, attPubRaw64, qeCertHdr, qeCertDataPayload])
  const sigDataLenBuf = Buffer.alloc(4)
  sigDataLenBuf.writeUInt32LE(sigData.length, 0)

  return Buffer.concat([signedQuoteRegion, sigDataLenBuf, sigData])
}

/**
 * Builds a properly structured binary AMD SEV-SNP Attestation Report v2 (1184 bytes)
 * signed over bytes `0x000..0x29F` with ECDSA-P384-SHA384 (72B LE r, 72B LE s) + VCEK/ASK/ARK PEM chain.
 */
const buildSevSnpReportV2 = (params: {
  readonly vcekChain: GeneratedCertChain
  readonly measurement: Buffer
  readonly reportDataSha256Hex: string
  readonly version?: number
}): Buffer => {
  const report = Buffer.alloc(0x4a0) // 1184 bytes
  report.writeUInt32LE(params.version ?? 2, 0x000) // version = 2
  report.writeUInt32LE(1, 0x004) // guest_svn
  report.writeUInt32LE(1, 0x034) // signature_algo = 1 (ECDSA P-384 with SHA-384)
  Buffer.from(params.reportDataSha256Hex, "hex").copy(report, 0x050) // report_data[0..32]
  params.measurement.copy(report, 0x090) // measurement (48 bytes)

  const signedRegion = report.subarray(0, 0x2a0) // 0x000..0x29F inclusive (672 bytes)
  const sigP1363 = crypto.sign(
    "sha384",
    signedRegion,
    { key: params.vcekChain.leafPrivateKey, dsaEncoding: "ieee-p1363" }
  )
  // Convert 48B BE r, s -> 72B LE zero-padded fields at 0x2A0 and 0x2E8
  const rLe48 = Buffer.from(sigP1363.subarray(0, 48)).reverse()
  const sLe48 = Buffer.from(sigP1363.subarray(48, 96)).reverse()
  rLe48.copy(report, 0x2a0)
  sLe48.copy(report, 0x2e8)

  return Buffer.concat([report, Buffer.from(params.vcekChain.fullChainPem, "utf8")])
}

/**
 * Builds a properly structured NVIDIA Confidential Computing RIM/SPDM attestation bundle
 * signed with ECDSA-P384-SHA384 over an SPDM transcript binding the PQ nonce & RIM measurement.
 */
const buildNvidiaCcBundle = (params: {
  readonly gpuChain: GeneratedCertChain
  readonly measurement: Buffer
  readonly reportDataSha256Hex: string
}): Buffer => {
  const nonceBytes = Buffer.from(params.reportDataSha256Hex, "hex")
  const spdmTranscript = Buffer.concat([
    Buffer.from("SPDM1.2-MEASUREMENTS-NVIDIA-CC:", "ascii"),
    nonceBytes,
    Buffer.from(":RIM-SHA384:", "ascii"),
    params.measurement
  ])
  const sig = crypto.sign(
    "sha384",
    spdmTranscript,
    { key: params.gpuChain.leafPrivateKey, dsaEncoding: "ieee-p1363" }
  )
  return Buffer.from(
    JSON.stringify({
      format: "nvidia-cc-spdm-rim-v1",
      spdmVersion: "1.2",
      nonceHex: params.reportDataSha256Hex,
      measurementHex: params.measurement.toString("hex"),
      spdmTranscriptBase64: spdmTranscript.toString("base64"),
      signatureBase64: sig.toString("base64"),
      certChainPem: params.gpuChain.fullChainPem
    }),
    "utf8"
  )
}

describe("Wave E5-TEE: Hardware TEE Quote Verification Engine (TDX v4, SEV-SNP v2, NVIDIA CC)", () => {
  const tdxChain = generateEcCertChain("prime256v1", "Intel-TDX-PCK")
  const rogueP256Chain = generateEcCertChain("prime256v1", "Rogue-P256")
  const sevChain = generateEcCertChain("secp384r1", "AMD-SEV-SNP-VCEK")
  const nvidiaChain = generateEcCertChain("secp384r1", "NVIDIA-CC-GPU")
  const rogueP384Chain = generateEcCertChain("secp384r1", "Rogue-P384")

  it("verifies valid Intel TDX DCAP Quote v4 and rejects 1-byte sig tamper, swapped mlkem_ek, wrong mr_td, and untrusted root CA", () => {
    const { invite, reportDataSha256 } = makeTestInvite()
    const mrTd = crypto.randomBytes(48)
    const mrTdHex = mrTd.toString("hex")
    const quoteBytes = buildTdxQuoteV4({
      pckChain: tdxChain,
      mrTd,
      reportDataSha256Hex: reportDataSha256
    })

    // 1. Valid TDX v4 quote passes full structural + cryptographic + CA chain verification
    const ok = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.kind).toBe("tdx")
      expect(ok.version).toBe(4)
      expect(ok.measurementHex).toBe(mrTdHex)
      expect(ok.reportDataSha256Hex).toBe(reportDataSha256)
      expect(ok.certChainSubjects.length).toBe(3)
    }

    // Wired default verifier in parseHostTelemetry succeeds when given trustedRootCaPems + allowlist
    const telemetry = parseHostTelemetry(
      {
        zdr: true,
        attestationKind: "tdx",
        attestation: {
          kind: "tdx",
          reportDataSha256,
          quoteBase64: quoteBytes.toString("base64")
        }
      },
      invite,
      undefined,
      true,
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(telemetry.attestationVerified).toBe(true)
    expect(telemetry.attestationKind).toBe("tdx")
    expect(telemetry.attestationMeasurementHex).toBe(mrTdHex)

    // 2. 1-byte tamper on ECDSA-P256 attestation signature MUST fail closed
    const tamperedSig = Buffer.from(quoteBytes)
    tamperedSig[636] ^= 0x01
    const badSig = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes: tamperedSig },
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(badSig.ok).toBe(false)
    if (!badSig.ok) expect(badSig.code).toBe("invalid_signature")

    // 3. 1-byte tamper on PCK signature over QE Report Body MUST fail closed
    const tamperedQeSig = Buffer.from(quoteBytes)
    // QE report sig sits at 636 + 128 + 6 + 384 = 1154
    tamperedQeSig[1154] ^= 0x80
    const badQeSig = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes: tamperedQeSig },
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(badQeSig.ok).toBe(false)
    if (!badQeSig.ok) expect(badQeSig.code).toBe("invalid_signature")

    // 4. Swapped ML-KEM-768 encapsulation key (`invite.pq`) MUST fail closed
    const swappedEk = Buffer.from(invite.pq!, "base64url")
    swappedEk[0] ^= 0x01
    const swappedInvite: QCloudTunnelInvite = { ...invite, pq: swappedEk.toString("base64url") }
    const swappedDigest = computeAttestationReportDataSha256(
      swappedInvite.h,
      swappedInvite.s,
      swappedInvite.pq
    )
    const badDigest = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256: swappedDigest, quoteBytes },
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(badDigest.ok).toBe(false)
    if (!badDigest.ok) expect(badDigest.code).toBe("report_data_mismatch")
    expect(() =>
      parseHostTelemetry(
        {
          zdr: true,
          attestationKind: "tdx",
          attestation: {
            kind: "tdx",
            reportDataSha256,
            quoteBase64: quoteBytes.toString("base64")
          }
        },
        swappedInvite,
        undefined,
        true,
        { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: [mrTdHex] }
      )
    ).toThrow(/report_data mismatch/i)

    // 5. Wrong / disallowed `mr_td` measurement MUST fail closed
    const wrongAllowlist = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [tdxChain.rootCertPem], allowedMeasurements: ["ab".repeat(48)] }
    )
    expect(wrongAllowlist.ok).toBe(false)
    if (!wrongAllowlist.ok) expect(wrongAllowlist.code).toBe("measurement_not_allowed")

    // 6. Untrusted Root CA MUST fail closed (and missing trusted roots MUST fail closed)
    const untrusted = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [rogueP256Chain.rootCertPem], allowedMeasurements: [mrTdHex] }
    )
    expect(untrusted.ok).toBe(false)
    if (!untrusted.ok) expect(untrusted.code).toBe("untrusted_cert_chain")

    const noRoots = verifyHardwareTeeQuoteDetailed({ kind: "tdx", reportDataSha256, quoteBytes })
    expect(noRoots.ok).toBe(false)
    if (!noRoots.ok) expect(noRoots.code).toBe("missing_trusted_roots")

    // 7. Invalid tee_type or version rejected
    const badTeeTypeQuote = buildTdxQuoteV4({
      pckChain: tdxChain,
      mrTd,
      reportDataSha256Hex: reportDataSha256,
      teeType: 0x0000_0000 // SGX instead of TDX 0x81
    })
    const badTeeType = verifyHardwareTeeQuoteDetailed(
      { kind: "tdx", reportDataSha256, quoteBytes: badTeeTypeQuote },
      { trustedRootCaPems: [tdxChain.rootCertPem] }
    )
    expect(badTeeType.ok).toBe(false)
    if (!badTeeType.ok) expect(badTeeType.code).toBe("invalid_tee_type")
  })

  it("verifies valid AMD SEV-SNP Attestation Report v2 and rejects 1-byte sig tamper, swapped mlkem_ek, wrong measurement, and untrusted ARK", () => {
    const { invite, reportDataSha256 } = makeTestInvite()
    const measurement = crypto.randomBytes(48)
    const measurementHex = measurement.toString("hex")
    const quoteBytes = buildSevSnpReportV2({
      vcekChain: sevChain,
      measurement,
      reportDataSha256Hex: reportDataSha256
    })

    // 1. Valid SEV-SNP v2 report passes verification
    const ok = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.kind).toBe("sev_snp")
      expect(ok.version).toBe(2)
      expect(ok.measurementHex).toBe(measurementHex)
    }
    expect(
      verifyHardwareTeeQuote(
        { kind: "sev_snp", reportDataSha256, quoteBytes },
        { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: [measurementHex] }
      )
    ).toBe(true)

    // 2. 1-byte signature tamper at 0x2A0 (r component) MUST fail closed
    const tamperedSig = Buffer.from(quoteBytes)
    tamperedSig[0x2a0] ^= 0x01
    const badSig = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes: tamperedSig },
      { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(badSig.ok).toBe(false)
    if (!badSig.ok) expect(badSig.code).toBe("invalid_signature")

    // 3. 1-byte body tamper inside signed range 0x000..0x29F MUST fail closed
    const tamperedBody = Buffer.from(quoteBytes)
    tamperedBody[0x004] ^= 0x02 // guest_svn
    const badBody = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes: tamperedBody },
      { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(badBody.ok).toBe(false)
    if (!badBody.ok) expect(badBody.code).toBe("invalid_signature")

    // 4. Swapped `mlkem_ek` fails report_data check
    const swappedEk = Buffer.from(invite.pq!, "base64url")
    swappedEk[10] ^= 0xff
    const swappedDigest = computeAttestationReportDataSha256(
      invite.h,
      invite.s,
      swappedEk.toString("base64url")
    )
    const badDigest = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256: swappedDigest, quoteBytes },
      { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(badDigest.ok).toBe(false)
    if (!badDigest.ok) expect(badDigest.code).toBe("report_data_mismatch")

    // 5. Disallowed measurement fails closed
    const badMeas = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [sevChain.rootCertPem], allowedMeasurements: ["cd".repeat(48)] }
    )
    expect(badMeas.ok).toBe(false)
    if (!badMeas.ok) expect(badMeas.code).toBe("measurement_not_allowed")

    // 6. Untrusted ARK fails closed
    const untrusted = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [rogueP384Chain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(untrusted.ok).toBe(false)
    if (!untrusted.ok) expect(untrusted.code).toBe("untrusted_cert_chain")

    // 7. Version < 2 rejected
    const v1Quote = buildSevSnpReportV2({
      vcekChain: sevChain,
      measurement,
      reportDataSha256Hex: reportDataSha256,
      version: 1
    })
    const badVer = verifyHardwareTeeQuoteDetailed(
      { kind: "sev_snp", reportDataSha256, quoteBytes: v1Quote },
      { trustedRootCaPems: [sevChain.rootCertPem] }
    )
    expect(badVer.ok).toBe(false)
    if (!badVer.ok) expect(badVer.code).toBe("unsupported_version")
  })

  it("verifies valid NVIDIA CC RIM/SPDM attestation bundle and rejects 1-byte sig tamper, swapped mlkem_ek, wrong measurement, and untrusted root CA", () => {
    const { invite, reportDataSha256 } = makeTestInvite()
    const measurement = crypto.randomBytes(48)
    const measurementHex = measurement.toString("hex")
    const quoteBytes = buildNvidiaCcBundle({
      gpuChain: nvidiaChain,
      measurement,
      reportDataSha256Hex: reportDataSha256
    })

    // 1. Valid NVIDIA CC bundle passes verification & wired parseHostTelemetry
    const ok = verifyHardwareTeeQuoteDetailed(
      { kind: "nvidia_cc", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.kind).toBe("nvidia_cc")
      expect(ok.measurementHex).toBe(measurementHex)
    }

    const telemetry = parseHostTelemetry(
      {
        zdr: true,
        attestationKind: "nvidia_cc",
        attestation: {
          kind: "nvidia_cc",
          reportDataSha256,
          quoteBase64: quoteBytes.toString("base64")
        }
      },
      invite,
      undefined,
      true,
      { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(telemetry.attestationVerified).toBe(true)
    expect(telemetry.attestationKind).toBe("nvidia_cc")
    expect(telemetry.attestationMeasurementHex).toBe(measurementHex)

    // 2. 1-byte signature tamper MUST fail closed
    const parsedBundle = JSON.parse(quoteBytes.toString("utf8")) as Record<string, string>
    const sigBuf = Buffer.from(parsedBundle["signatureBase64"]!, "base64")
    sigBuf[0] ^= 0x01
    const tamperedQuote = Buffer.from(
      JSON.stringify({ ...parsedBundle, signatureBase64: sigBuf.toString("base64") }),
      "utf8"
    )
    const badSig = verifyHardwareTeeQuoteDetailed(
      { kind: "nvidia_cc", reportDataSha256, quoteBytes: tamperedQuote },
      { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(badSig.ok).toBe(false)
    if (!badSig.ok) expect(badSig.code).toBe("invalid_signature")

    // Default parseHostTelemetry fails closed on tampered quote!
    expect(() =>
      parseHostTelemetry(
        {
          zdr: true,
          attestationKind: "nvidia_cc",
          attestation: {
            kind: "nvidia_cc",
            reportDataSha256,
            quoteBase64: tamperedQuote.toString("base64")
          }
        },
        invite,
        undefined,
        false,
        { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: [measurementHex] }
      )
    ).toThrow(/invalid_signature/i)

    // 3. Swapped `mlkem_ek` fails closed
    const swappedEk = Buffer.from(invite.pq!, "base64url")
    swappedEk[5] ^= 0x04
    const swappedDigest = computeAttestationReportDataSha256(
      invite.h,
      invite.s,
      swappedEk.toString("base64url")
    )
    const badDigest = verifyHardwareTeeQuoteDetailed(
      { kind: "nvidia_cc", reportDataSha256: swappedDigest, quoteBytes },
      { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(badDigest.ok).toBe(false)
    if (!badDigest.ok) expect(badDigest.code).toBe("report_data_mismatch")

    // 4. Disallowed measurement fails closed
    const badMeas = verifyHardwareTeeQuoteDetailed(
      { kind: "nvidia_cc", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [nvidiaChain.rootCertPem], allowedMeasurements: ["ef".repeat(48)] }
    )
    expect(badMeas.ok).toBe(false)
    if (!badMeas.ok) expect(badMeas.code).toBe("measurement_not_allowed")

    // 5. Untrusted Root CA fails closed
    const untrusted = verifyHardwareTeeQuoteDetailed(
      { kind: "nvidia_cc", reportDataSha256, quoteBytes },
      { trustedRootCaPems: [rogueP384Chain.rootCertPem], allowedMeasurements: [measurementHex] }
    )
    expect(untrusted.ok).toBe(false)
    if (!untrusted.ok) expect(untrusted.code).toBe("untrusted_cert_chain")
  })
})
