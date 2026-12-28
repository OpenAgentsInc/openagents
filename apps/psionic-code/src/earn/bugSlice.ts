/**
 * Phase E3a — Lane 4: Reproducible Bug Reports (`earn_export_bug_slice`, `psi earn bug`, `#14985`).
 *
 * Enforces (`SPEC.md` §4.F.1 & `protocols/proto/coder/bug-report-v1.json`):
 *   1.Bounded `[-3..+1]` `ATIF-v2.0` failure window extraction (`openagents.bug-report.v1`).
 *   2. Mandatory `#authority` Coax Wasm `secret-scrub.coax` + `scanAtifForSecrets` fail-closed
 *      (`httpStatus: 422`, `0` egress on any surviving secret) + Ch. 247 confirm/vault blindness.
 *   3. Canonical `(errorCode, normalizedStackTop3, subsystem)` SHA-256 fault deduplication (`0` sats on dups).
 *   4. Single-use `EarnApprovalTokenVault` (`CPL-EARN-03`) + deterministic `--network=none` sandbox
 *      reproduction gate (`0` sats unless deterministically reproduced; truthful `real_bitcoin_moved`).
 */
import os from "node:os"
import {
  computeAtifStepsDigest,
  computeSha256Hex,
  redactAtifContentWithCount,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"
import {
  BUG_REPORT_V1_SCHEMA_ID,
  type EarnApprovalTokenVault
} from "@openagentsinc/shared/earn-concierge.ts"
import { isNonZeroLowerHex64, sha256HexJcs } from "@openagentsinc/shared/plugin-vnext.ts"
import { scanSecretBytesWithCoaxWasm } from "@openagentsinc/shared/security/coaxSecretScrub.ts"
import { scrubBip39MnemonicsInText } from "@openagentsinc/wallet"
import { checkCh247Blindness } from "../systemone/stackQuarantineGate.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  getSharedEarnApprovalVault,
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnReceiptSync
} from "./earnState.ts"

export interface CanonicalFaultSignature {
  readonly errorCode: string
  readonly normalizedStackTop3: ReadonlyArray<string>
  readonly subsystem: string
  readonly signatureSha256: string
}

export interface BugReportAtifSlice {
  readonly trajectoryId: string
  readonly faultStepIndex: number
  readonly windowStartIndex: number
  readonly windowEndIndex: number
  readonly steps: ReadonlyArray<Record<string, unknown>>
  readonly stepsDigest: string
}

export interface BugReportBundleV1 {
  readonly schemaVersion: typeof BUG_REPORT_V1_SCHEMA_ID
  readonly reportId: string
  readonly createdAt: string
  readonly psionicCodeVersion: string
  readonly buildProfile: string
  readonly osGpuFingerprint: string
  readonly reproCommand: string
  readonly faultSignature: CanonicalFaultSignature
  readonly atifSlice: BugReportAtifSlice
  readonly so09Frame?: Record<string, unknown> | undefined
  readonly scrubReceiptSha256: string
  readonly coaxWasmSecretScrubClean: true
  readonly atifSecretTripwireClean: true
  readonly redactionsApplied: number
  readonly securityEscalation: boolean
}

export interface ExtractBugSliceInput {
  readonly rawAtifJsonlOrSteps: string | ReadonlyArray<Record<string, unknown>>
  readonly trajectoryId?: string | undefined
  readonly faultStepIndex?: number | undefined
  readonly errorCode: string
  readonly stackLines: ReadonlyArray<string>
  readonly subsystem: string
  readonly reproCommand: string
  readonly psionicCodeVersion?: string | undefined
  readonly buildProfile?: string | undefined
  readonly osGpuFingerprint?: string | undefined
  readonly so09Frame?: Record<string, unknown> | undefined
  readonly securityEscalation?: boolean | undefined
  readonly autoRedactBeforeTripwire?: boolean | undefined
  readonly nowIso?: string | undefined
}

export type ExtractBugSliceResult =
  | {
      readonly ok: true
      readonly httpStatus: 200
      readonly bundle: BugReportBundleV1
    }
  | {
      readonly ok: false
      readonly httpStatus: 400 | 422
      readonly code:
        | "empty_atif_steps"
        | "invalid_repro_command"
        | "ch247_blindness_blocked"
        | "so09_frame_too_large"
        | "secret_tripwire_blocked"
      readonly error: string
    }

const EPHEMERAL_PATH_RE =
  /(?:\/Users\/[^/\s:")]+|\/home\/[^/\s:")]+|\/private\/tmp\/[^/\s:")]+|\/tmp\/[^/\s:")]+|[A-Za-z]:\\Users\\[^\\\s:")]+)/g
const REPO_CHECKOUT_PREFIX_RE =
  /(^|[\s("'])(?:file:\/\/)?(?:<workspace>(?:\/[^\s:()"]*?)?|[A-Za-z]:[\\/][^\s:()"]*?|\/[^\s:()"]*?)[\\/](?=(?:packages|apps|evals|runtime|protocols|scripts|vendor|src|lib|tests)\/)/g
const EMAIL_PII_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const LINE_COL_SUFFIX_RE = /:\d+(?::\d+)?(?=\)?$)/
const HEX_ADDR_RE = /\b0x[0-9a-fA-F]{6,}\b/g

function scrubPiiOnly(raw: string): { readonly text: string; readonly count: number } {
  let count = 0
  const afterEmails = raw.replace(EMAIL_PII_RE, () => {
    count += 1
    return "[REDACTED_EMAIL]"
  })
  const afterPaths = afterEmails.replace(EPHEMERAL_PATH_RE, () => {
    count += 1
    return "<workspace>"
  })
  return { text: afterPaths, count }
}

function scrubStringPiiAndSecrets(raw: string): { readonly text: string; readonly count: number } {
  const base = redactAtifContentWithCount(raw)
  const mnemonicClean = scrubBip39MnemonicsInText(base.text)
  let count = base.count + mnemonicClean.count
  const afterEmails = mnemonicClean.text.replace(EMAIL_PII_RE, () => {
    count += 1
    return "[REDACTED_EMAIL]"
  })
  const afterPaths = afterEmails.replace(EPHEMERAL_PATH_RE, () => {
    count += 1
    return "<workspace>"
  })
  return { text: afterPaths, count }
}

function scrubJsonValuePii(val: unknown): { readonly value: unknown; readonly count: number } {
  if (typeof val === "string") {
    const r = scrubStringPiiAndSecrets(val)
    return { value: r.text, count: r.count }
  }
  if (Array.isArray(val)) {
    let c = 0
    const out = val.map((item) => {
      const r = scrubJsonValuePii(item)
      c += r.count
      return r.value
    })
    return { value: out, count: c }
  }
  if (typeof val === "object" && val !== null) {
    let c = 0
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const r = scrubJsonValuePii(v)
      c += r.count
      out[k] = r.value
    }
    return { value: out, count: c }
  }
  return { value: val, count: 0 }
}

export function normalizeStackFrameLine(rawLine: string): string {
  return rawLine
    .trim()
    .replace(/^\s*at\s+/, "")
    .replace(EPHEMERAL_PATH_RE, "<workspace>")
    .replace(/\\/g, "/")
    .replace(REPO_CHECKOUT_PREFIX_RE, "$1<repo>/")
    .replace(HEX_ADDR_RE, "0x<addr>")
    .replace(LINE_COL_SUFFIX_RE, "")
    .replace(/\s+/g, " ")
    .slice(0, 512)
}

export function computeCanonicalFaultSignature(input: {
  readonly errorCode: string
  readonly stackLines: ReadonlyArray<string>
  readonly subsystem: string
}): CanonicalFaultSignature {
  const errorCode = (input.errorCode.trim() || "UNKNOWN_FAULT").toUpperCase().slice(0, 128)
  const subsystem = (input.subsystem.trim() || "psionic-code").toLowerCase().slice(0, 128)
  const normalizedStackTop3 = input.stackLines
    .map(normalizeStackFrameLine)
    .filter((s) => s.length > 0)
    .slice(0, 3)

  const signatureSha256 = sha256HexJcs({
    domain: "openagents.bug-report.fault-sig.v1",
    errorCode,
    normalizedStackTop3,
    subsystem
  })

  return {
    errorCode,
    normalizedStackTop3,
    subsystem,
    signatureSha256
  }
}

function parseStepsFromInput(
  raw: string | ReadonlyArray<Record<string, unknown>>
): {
  readonly trajectoryId: string
  readonly envelopeLines: ReadonlyArray<string>
  readonly steps: ReadonlyArray<Record<string, unknown>>
} {
  if (typeof raw !== "string") {
    return { trajectoryId: "traj_local_bug", envelopeLines: [], steps: raw }
  }
  const lines = raw
    .split("\n")
    .map((l: string) => l.trim())
    .filter((l: string) => l.length > 0)

  let trajectoryId = "traj_local_bug"
  const envelopeLines: Array<string> = []
  const steps: Array<Record<string, unknown>> = []
  for (const line of lines) {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("ATIF JSONL line must be a JSON object.")
    }
    const obj = parsed as Record<string, unknown>
    if (typeof obj["trajectory_id"] === "string" && obj["trajectory_id"].trim()) {
      trajectoryId = obj["trajectory_id"].trim()
      envelopeLines.push(obj["trajectory_id"].trim())
    }
    if (obj["type"] === "step" && typeof obj["step"] === "object" && obj["step"] !== null && !Array.isArray(obj["step"])) {
      steps.push(obj["step"] as Record<string, unknown>)
    } else if (obj["type"] === undefined && obj["step_id"] !== undefined) {
      steps.push(obj)
    } else {
      envelopeLines.push(line)
    }
  }
  return { trajectoryId, envelopeLines, steps }
}

function detectFaultStepIndex(steps: ReadonlyArray<Record<string, unknown>>): number {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const serialized = JSON.stringify(steps[i]).toLowerCase()
    if (
      serialized.includes('"is_error":true') ||
      serialized.includes("error") ||
      serialized.includes("panic") ||
      serialized.includes("exception") ||
      serialized.includes("timeout")
    ) {
      return i
    }
  }
  return Math.max(0, steps.length - 1)
}

export function extractScrubbedAtifBugSlice(
  input: ExtractBugSliceInput
): ExtractBugSliceResult {
  const reproCommand = input.reproCommand.trim()
  if (reproCommand.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      code: "invalid_repro_command",
      error: "reproCommand must be a non-empty deterministic reproduction command."
    }
  }

  let parsedSteps: {
    readonly trajectoryId: string
    readonly envelopeLines: ReadonlyArray<string>
    readonly steps: ReadonlyArray<Record<string, unknown>>
  }
  try {
    parsedSteps = parseStepsFromInput(input.rawAtifJsonlOrSteps)
  } catch (err) {
    return {
      ok: false,
      httpStatus: 400,
      code: "empty_atif_steps",
      error: `Invalid ATIF-v2.0 input: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (parsedSteps.steps.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      code: "empty_atif_steps",
      error: "Cannot extract bug slice from an ATIF session with 0 steps."
    }
  }

  const clampedFaultIdx =
    input.faultStepIndex !== undefined && Number.isInteger(input.faultStepIndex)
      ? Math.max(0, Math.min(parsedSteps.steps.length - 1, input.faultStepIndex))
      : detectFaultStepIndex(parsedSteps.steps)

  // Exact `[-3..+1]` bounded fault window
  const windowStartIndex = Math.max(0, clampedFaultIdx - 3)
  const windowEndIndex = Math.min(parsedSteps.steps.length - 1, clampedFaultIdx + 1)
  const rawWindow = parsedSteps.steps.slice(windowStartIndex, windowEndIndex + 1)

  const autoRedact = input.autoRedactBeforeTripwire ?? true
  let redactionsApplied = 0
  const scrubbedSteps: Array<Record<string, unknown>> = []

  for (const step of rawWindow) {
    const stepJson = JSON.stringify(step)
    if (autoRedact) {
      const redacted = redactAtifContentWithCount(stepJson)
      redactionsApplied += redacted.count
      const piiScrubbed = scrubJsonValuePii(JSON.parse(redacted.text))
      redactionsApplied += piiScrubbed.count
      scrubbedSteps.push(piiScrubbed.value as Record<string, unknown>)
    } else {
      scrubbedSteps.push(step)
    }
  }

  const scrubbedCommandRes = autoRedact
    ? scrubStringPiiAndSecrets(reproCommand)
    : { text: reproCommand, count: 0 }
  redactionsApplied += scrubbedCommandRes.count

  const scrubbedStack = input.stackLines.map((line) => {
    if (!autoRedact) return line
    const r = scrubStringPiiAndSecrets(line)
    redactionsApplied += r.count
    return r.text
  })

  if (input.so09Frame !== undefined) {
    const so09Bytes = Buffer.byteLength(JSON.stringify(input.so09Frame), "utf8")
    if (so09Bytes > 4_096) {
      return {
        ok: false,
        httpStatus: 400,
        code: "so09_frame_too_large",
        error: `so09Frame (${so09Bytes} B) exceeds 4,096 B cap.`
      }
    }
  }

  const faultSignature = computeCanonicalFaultSignature({
    errorCode: input.errorCode,
    stackLines: scrubbedStack,
    subsystem: input.subsystem
  })

  const rawTrajectoryId = (input.trajectoryId ?? parsedSteps.trajectoryId).trim() || "traj_local_bug"
  const rawPsionicCodeVersion = (input.psionicCodeVersion ?? PSIONIC_CODE_VERSION).trim() || PSIONIC_CODE_VERSION
  const rawBuildProfile = (input.buildProfile ?? "cloud").trim() || "cloud"
  const rawOsGpuFingerprint =
    (input.osGpuFingerprint ?? `${process.platform}-${process.arch}`).trim() ||
    `${process.platform}-${process.arch}`
  const rawCreatedAt = (input.nowIso ?? new Date().toISOString()).trim()

  // Fail-closed envelope metadata tripwire: secrets or Ch. 247 references in trajectory_id /
  // envelope headers / version / buildProfile / osGpuFingerprint / errorCode / subsystem
  // are never auto-masked — they fail closed (422) with 0 egress.
  const rawEnvelopeMetadataText = JSON.stringify({
    trajectoryId: rawTrajectoryId,
    envelopeLines: parsedSteps.envelopeLines,
    psionicCodeVersion: rawPsionicCodeVersion,
    buildProfile: rawBuildProfile,
    osGpuFingerprint: rawOsGpuFingerprint,
    createdAt: rawCreatedAt,
    errorCode: input.errorCode,
    subsystem: input.subsystem
  })
  if (!checkCh247Blindness(rawEnvelopeMetadataText).clean) {
    return {
      ok: false,
      httpStatus: 422,
      code: "ch247_blindness_blocked",
      error: "Ch. 247 confirm/vault split reference forbidden inside bug slice envelope metadata."
    }
  }
  const envWasmScan = scanSecretBytesWithCoaxWasm(new TextEncoder().encode(rawEnvelopeMetadataText))
  const envAtifScan = scanAtifForSecrets(rawEnvelopeMetadataText)
  if (!envWasmScan.clean || !envAtifScan.ok) {
    const reason = !envWasmScan.clean ? `coax_wasm:${envWasmScan.firstKind}` : "atif:secret_tripwire"
    return {
      ok: false,
      httpStatus: 422,
      code: "secret_tripwire_blocked",
      error: `Fail-closed secret tripwire (422) blocked bug slice envelope metadata: ${reason}.`
    }
  }

  const scrubbedTrajRes = autoRedact ? scrubPiiOnly(rawTrajectoryId) : { text: rawTrajectoryId, count: 0 }
  const scrubbedVerRes = autoRedact ? scrubPiiOnly(rawPsionicCodeVersion) : { text: rawPsionicCodeVersion, count: 0 }
  const scrubbedProfRes = autoRedact ? scrubPiiOnly(rawBuildProfile) : { text: rawBuildProfile, count: 0 }
  const scrubbedGpuRes = autoRedact ? scrubPiiOnly(rawOsGpuFingerprint) : { text: rawOsGpuFingerprint, count: 0 }
  redactionsApplied +=
    scrubbedTrajRes.count + scrubbedVerRes.count + scrubbedProfRes.count + scrubbedGpuRes.count

  let scrubbedSo09Frame = input.so09Frame
  if (input.so09Frame !== undefined && autoRedact) {
    const so09Res = scrubJsonValuePii(input.so09Frame)
    redactionsApplied += so09Res.count
    scrubbedSo09Frame = so09Res.value as Record<string, unknown>
  }

  const stepsDigest = computeAtifStepsDigest(scrubbedSteps)
  const scrubReceiptSha256 = computeSha256Hex(`zp-bug-scrub-v1:${stepsDigest}:${faultSignature.signatureSha256}`)
  const reportId = `bug_${faultSignature.signatureSha256.slice(0, 16)}_${stepsDigest.slice(0, 8)}`

  const bundle: BugReportBundleV1 = {
    schemaVersion: BUG_REPORT_V1_SCHEMA_ID,
    reportId,
    createdAt: rawCreatedAt,
    psionicCodeVersion: scrubbedVerRes.text,
    buildProfile: scrubbedProfRes.text,
    osGpuFingerprint: scrubbedGpuRes.text,
    reproCommand: scrubbedCommandRes.text,
    faultSignature,
    atifSlice: {
      trajectoryId: scrubbedTrajRes.text,
      faultStepIndex: clampedFaultIdx,
      windowStartIndex,
      windowEndIndex,
      steps: scrubbedSteps,
      stepsDigest
    },
    ...(scrubbedSo09Frame !== undefined ? { so09Frame: scrubbedSo09Frame } : {}),
    scrubReceiptSha256,
    coaxWasmSecretScrubClean: true,
    atifSecretTripwireClean: true,
    redactionsApplied,
    securityEscalation: input.securityEscalation === true
  }

  // Mandatory fail-closed verification on the FINAL serialized `BugReportBundleV1` (`422` on ANY leak!)
  const finalBundleJson = JSON.stringify(bundle)
  if (!checkCh247Blindness(finalBundleJson).clean) {
    return {
      ok: false,
      httpStatus: 422,
      code: "ch247_blindness_blocked",
      error: "Ch. 247 confirm/vault split reference forbidden inside exported bug slice."
    }
  }
  const wasmScan = scanSecretBytesWithCoaxWasm(new TextEncoder().encode(finalBundleJson))
  const atifScan = scanAtifForSecrets(finalBundleJson)
  if (!wasmScan.clean || !atifScan.ok) {
    const reason = !wasmScan.clean ? `coax_wasm:${wasmScan.firstKind}` : "atif:secret_tripwire"
    return {
      ok: false,
      httpStatus: 422,
      code: "secret_tripwire_blocked",
      error: `Fail-closed secret tripwire (422) blocked bug slice export: ${reason}.`
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    bundle
  }
}

export interface SandboxReproVerdict {
  readonly reproduced: boolean
  readonly deterministicExitMatch: boolean
  readonly exitCode: number
  readonly detail: string
}

export interface SparkBugBountySettlementResult {
  readonly realBitcoinMoved: boolean
  readonly settledAt: number
  readonly settlementCommitment: string
}

export interface SubmitBugSliceOptions {
  readonly bundle: BugReportBundleV1
  readonly homeDir?: string | undefined
  readonly approvalVault?: EarnApprovalTokenVault | undefined
  readonly userApprovalToken?: string | undefined
  readonly nowMs?: number | undefined
  readonly baseBountySats?: number | undefined
  readonly securityBountySats?: number | undefined
  readonly sandboxReproducer: (bundle: BugReportBundleV1) => SandboxReproVerdict | Promise<SandboxReproVerdict>
  readonly sparkSettlementDriver?:
    | ((req: {
        readonly reportId: string
        readonly signatureSha256: string
        readonly amountSats: number
      }) => SparkBugBountySettlementResult | Promise<SparkBugBountySettlementResult>)
    | undefined
}

export interface BugSliceSubmissionOutcome {
  readonly ok: boolean
  readonly code:
    | "verified_reproduced"
    | "earn_mode_disabled"
    | "lane_not_opted_in"
    | "approval_rejected"
    | "ch247_blindness_blocked"
    | "secret_tripwire_blocked"
    | "duplicate_fault_signature"
    | "sandbox_reproduction_failed"
    | "untruthful_settlement_commitment"
  readonly reportId: string
  readonly signatureSha256: string
  readonly duplicate: boolean
  readonly reproduced: boolean
  readonly escalatedToCarol: boolean
  readonly eligiblePayoutSats: number
  readonly settledSats: number
  readonly real_bitcoin_moved: boolean
  readonly settled_at: number
  readonly settlement_commitment: string
  readonly detail: string
}

export class BugReportDedupeAndReproRegistry {
  private readonly seenSignatures = new Set<string>()

  hasSeenSignature(signatureSha256: string): boolean {
    return this.seenSignatures.has(signatureSha256.trim().toLowerCase())
  }

  async submitBugSlice(options: SubmitBugSliceOptions): Promise<BugSliceSubmissionOutcome> {
    const homeDir = options.homeDir ?? os.homedir()
    const nowMs = options.nowMs ?? Date.now()
    const state = readEarnModeStateSync(homeDir)
    const sig = options.bundle.faultSignature.signatureSha256.toLowerCase()
    const baseSats = options.bundle.securityEscalation
      ? (options.securityBountySats ?? 2_500)
      : (options.baseBountySats ?? 150)

    const reject = (
      code: Exclude<BugSliceSubmissionOutcome["code"], "verified_reproduced">,
      detail: string,
      extra?: { readonly duplicate?: boolean; readonly reproduced?: boolean }
    ): BugSliceSubmissionOutcome => ({
      ok: false,
      code,
      reportId: options.bundle.reportId,
      signatureSha256: sig,
      duplicate: extra?.duplicate ?? false,
      reproduced: extra?.reproduced ?? false,
      escalatedToCarol: false,
      eligiblePayoutSats: 0,
      settledSats: 0,
      real_bitcoin_moved: false,
      settled_at: 0,
      settlement_commitment: "",
      detail
    })

    if (!state.enabled) {
      return reject("earn_mode_disabled", "Earn Mode is paused in earn.json.")
    }
    if (!state.lanes.bugReports.optInWhenLive) {
      return reject("lane_not_opted_in", "Bug Reports lane optInWhenLive is false in earn.json.")
    }

    // Re-verify Ch. 247 blindness & secret-scrub tripwire on wire bundle before any external submission
    const serializedBundle = JSON.stringify(options.bundle)
    if (!checkCh247Blindness(serializedBundle).clean) {
      return reject(
        "ch247_blindness_blocked",
        "Fail-closed (422): bundle contains forbidden Ch. 247 confirm/vault split reference."
      )
    }
    const bundleBytes = new TextEncoder().encode(serializedBundle)
    const wasmScan = scanSecretBytesWithCoaxWasm(bundleBytes)
    const tsScan = scanAtifForSecrets(serializedBundle)
    if (!wasmScan.clean || !tsScan.ok) {
      return reject("secret_tripwire_blocked", "Fail-closed (422): bundle failed secret-scrub re-check.")
    }

    // Enforce CPL-EARN-03 single-use human approval token
    const vault = options.approvalVault ?? getSharedEarnApprovalVault()
    const approval = vault.consumeActionApprovalToken(
      options.userApprovalToken,
      {
        lane: "bug_reports",
        actionId: options.bundle.reportId,
        targetDigest: sig,
        expectedPayoutSats: baseSats
      },
      nowMs
    )
    if (!approval.ok) {
      return reject("approval_rejected", approval.message)
    }

    // Canonical fault-signature deduplication BEFORE sandbox spend or payout
    if (this.seenSignatures.has(sig)) {
      return reject(
        "duplicate_fault_signature",
        `Fault signature ${sig.slice(0, 16)}… already recorded (0 sats duplicate payout).`,
        { duplicate: true }
      )
    }

    // Deterministic `--network=none` sandbox reproduction gate
    const repro = await options.sandboxReproducer(options.bundle)
    if (!repro.reproduced || !repro.deterministicExitMatch) {
      return reject(
        "sandbox_reproduction_failed",
        `Sandbox failed to reproduce fault deterministically (${repro.detail}); 0 sats paid.`,
        { reproduced: false }
      )
    }

    this.seenSignatures.add(sig)

    let realBitcoinMoved = false
    let settledAt = 0
    let commitment = ""
    let settledSats = 0

    if (options.sparkSettlementDriver) {
      const driverRes = await options.sparkSettlementDriver({
        reportId: options.bundle.reportId,
        signatureSha256: sig,
        amountSats: baseSats
      })
      if (driverRes.realBitcoinMoved) {
        if (
          !Number.isInteger(driverRes.settledAt) ||
          driverRes.settledAt <= 0 ||
          !isNonZeroLowerHex64(driverRes.settlementCommitment)
        ) {
          this.seenSignatures.delete(sig)
          return reject(
            "untruthful_settlement_commitment",
            "Refused lying real_bitcoin_moved=true without verified 64-hex Spark commitment."
          )
        }
        realBitcoinMoved = true
        settledAt = driverRes.settledAt
        commitment = driverRes.settlementCommitment.toLowerCase()
        settledSats = baseSats

        recordEarnReceiptSync(
          {
            purchaseId: `bug_${options.bundle.reportId}`,
            quoteId: sig.slice(0, 32),
            lane: "bug_reports",
            kind: "sale",
            visibility: "private",
            acceptedCount: 1,
            settledSats,
            agreementEventId: commitment,
            sparkTransferId: commitment,
            buyerLabel: options.bundle.securityEscalation
              ? "Carol (Sovereign Security Auditor)"
              : "OpenAgents Bug Reproducer",
            settledAtMs: settledAt * 1_000
          },
          homeDir
        )
        notifyEarnStateChanged()
      }
    }

    return {
      ok: true,
      code: "verified_reproduced",
      reportId: options.bundle.reportId,
      signatureSha256: sig,
      duplicate: false,
      reproduced: true,
      escalatedToCarol: options.bundle.securityEscalation,
      eligiblePayoutSats: baseSats,
      settledSats,
      real_bitcoin_moved: realBitcoinMoved,
      settled_at: settledAt,
      settlement_commitment: commitment,
      detail: realBitcoinMoved
        ? `Reproduced & settled +${settledSats} sats over Spark L2.`
        : `Reproduced in clean sandbox (+${baseSats} sats eligible; awaiting mainnet Spark L2 settlement).`
    }
  }
}

const defaultBugRegistry = new BugReportDedupeAndReproRegistry()

export function getSharedBugReportRegistry(): BugReportDedupeAndReproRegistry {
  return defaultBugRegistry
}
