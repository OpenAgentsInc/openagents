// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q5 Pylon DiLoCo, BEP 52 Swarm, PQC rollout bridge & NIP-OPT records)
/**
 * Agent Q Phase Q5: Pylon W5 DiLoCo Window Aggregation, Native Coax Post-Quantum
 * Rollout Bridge, BEP 52 Swarm Delivery, P2P Pairing Gate, and `NIP-OPT` Records
 * (`packages/agent/src/q/evolution/pqcPylonAndNipOpt.ts`, `MASTER_SPEC.md` §7, §9 Q5, §10 Q10).
 */
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export const Q_NIP_OPT_WIRE_SCHEMA = "openagents.agent-q.nip-opt.v1" as const

export const PYLON_TW_MAX_INNER_STEPS = 500 as const
export const PYLON_TW_MAX_BYTES_OUT = 67_108_864 as const // 64 MiB
export const PYLON_TW_MAX_TTL_SEC = 3_600 as const

export type PqSignatureAlg = "slh-dsa-sha2-128s" | "ml-dsa-65"

export interface NativeCoaxPqcRolloutReceipt {
  readonly ok: boolean
  readonly pylonWindowLeases: number
  readonly byzantinePoisonerRejected: boolean
  readonly v1DowngradeRefused: boolean
  readonly slh128sPromotedSha: string
  readonly mldsa65PromotedSha: string
  readonly schnorrPubkey: string
  readonly slhPubkey: string
  readonly sealedFileV2Bytes: number
  readonly pqBucketId: string
  readonly judgeChannelBreakEnforced: boolean
  readonly nipOptAdmitted: boolean
}

/**
 * Executes the native Coax Seam-3 verifier (`runtime/agent/tools/q-pqc-rollout.coax`)
 * exercising dual BIP-340 + SLH-DSA-128s / ML-DSA-65 release signing & promotion,
 * v1 downgrade refusal, hybrid X25519 + ML-KEM-768 chunk-AAD archive seal/open,
 * and Pylon W5 4-node DiLoCo Byzantine filtering.
 */
export const runNativeCoaxPqcAndPylonRollout = async (
  repoRoot: string,
  timeoutMs = 45_000
): Promise<NativeCoaxPqcRolloutReceipt> => {
  const toolSh = path.join(repoRoot, "vendor", "coax", "coax", "web", "tool.sh")
  const scriptRel = "runtime/agent/tools/q-pqc-rollout.coax"
  const { stdout } = await execFileAsync(toolSh, [scriptRel], {
    cwd: repoRoot,
    timeout: Math.max(1_000, Math.min(timeoutMs, 120_000)),
    maxBuffer: 4 * 1024 * 1024
  })
  const lines = String(stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{") && l.endsWith("}"))
  const lastJson = lines[lines.length - 1]
  if (!lastJson) {
    throw new Error(`q-pqc-rollout produced no JSON receipt: ${stdout.slice(0, 300)}`)
  }
  const parsed = JSON.parse(lastJson) as NativeCoaxPqcRolloutReceipt
  if (
    !parsed.ok ||
    !parsed.v1DowngradeRefused ||
    !parsed.byzantinePoisonerRejected ||
    !parsed.judgeChannelBreakEnforced ||
    !parsed.nipOptAdmitted ||
    parsed.slh128sPromotedSha.length !== 64 ||
    parsed.mldsa65PromotedSha.length !== 64
  ) {
    throw new Error(`q-pqc-rollout invariant check failed: ${lastJson}`)
  }
  return parsed
}

// ── 1. Pylon W5 DiLoCo TrainingWindow Admission & 6-Tier Byzantine Aggregation ──

export interface PylonTrainingWindowInput {
  readonly leaseId: string
  readonly workerId: string
  readonly parentSha256: string
  readonly shardSha256: string
  readonly verifiedRows: number
  readonly minRows: number
  readonly quarantinedRows: number
  readonly redactedPiiOk: boolean
  readonly exposureOverlapCount: number
  readonly innerSteps: number
  readonly maxBytesOut: number
  readonly ttlSec: number
}

export type PylonWindowVerdict =
  | { readonly admitted: true }
  | {
      readonly admitted: false
      readonly reason:
        | "unverified_rows"
        | "insufficient_rows"
        | "unredacted_pii"
        | "eval_leakage"
        | "invalid_bounds"
    }

export const admitPylonTrainingWindow = (input: PylonTrainingWindowInput): PylonWindowVerdict => {
  if (input.quarantinedRows > 0) {
    return { admitted: false, reason: "unverified_rows" }
  }
  if (input.minRows < 1 || input.verifiedRows < input.minRows) {
    return { admitted: false, reason: "insufficient_rows" }
  }
  if (!input.redactedPiiOk) {
    return { admitted: false, reason: "unredacted_pii" }
  }
  if (input.exposureOverlapCount > 0) {
    return { admitted: false, reason: "eval_leakage" }
  }
  if (
    !input.leaseId.trim() ||
    !input.workerId.trim() ||
    input.parentSha256.length !== 64 ||
    input.shardSha256.length !== 64 ||
    input.innerSteps < 1 ||
    input.innerSteps > PYLON_TW_MAX_INNER_STEPS ||
    input.maxBytesOut < 1 ||
    input.maxBytesOut > PYLON_TW_MAX_BYTES_OUT ||
    input.ttlSec < 1 ||
    input.ttlSec > PYLON_TW_MAX_TTL_SEC
  ) {
    return { admitted: false, reason: "invalid_bounds" }
  }
  return { admitted: true }
}

export interface PylonWorkerDeltaClaim {
  readonly workerKey: string
  readonly workerDevice: string
  readonly validatorKey: string
  readonly validatorDevice: string
  readonly signatureOk: boolean
  readonly nowSec: number
  readonly leaseExpiresSec: number
  readonly parentSha256: string
  readonly shardSha256: string
  readonly configSha256: string
  readonly spotDist: number
  readonly canaryExactOk: boolean
  readonly canaryRefusalOk: boolean
  readonly delta: ReadonlyArray<number>
}

export interface PylonAggregationConfig {
  readonly expectedParentSha256: string
  readonly expectedShardSha256: string
  readonly expectedConfigSha256: string
  readonly cohortRefDelta: ReadonlyArray<number>
  readonly minL2Sq: number
  readonly maxL2Sq: number
  readonly maxSpotDist: number
  readonly trimK: number
}

export interface PylonAggregationResult {
  readonly acceptedWorkers: ReadonlyArray<string>
  readonly rejectedWorkers: ReadonlyArray<{ readonly workerKey: string; readonly reason: string }>
  readonly aggregatedDelta: ReadonlyArray<number>
}

const verifySinglePylonClaim = (
  c: PylonWorkerDeltaClaim,
  cfg: PylonAggregationConfig
): string | null => {
  if (!c.signatureOk) return "bad_signature"
  if (c.nowSec > c.leaseExpiresSec) return "lease_expired"
  if (c.parentSha256 !== cfg.expectedParentSha256) return "stale_checkpoint"
  if (
    c.shardSha256 !== cfg.expectedShardSha256 ||
    c.configSha256 !== cfg.expectedConfigSha256 ||
    c.delta.length === 0 ||
    c.delta.length !== cfg.cohortRefDelta.length
  ) {
    return "binding_mismatch"
  }
  if (c.workerKey === c.validatorKey || c.workerDevice === c.validatorDevice) {
    return "collusion"
  }
  let l2Sq = 0
  let dot = 0
  for (let i = 0; i < c.delta.length; i++) {
    const v = c.delta[i]!
    if (!Number.isFinite(v) || Math.abs(v) > 1e9) return "non_finite"
    l2Sq += v * v
    dot += v * cfg.cohortRefDelta[i]!
  }
  if (l2Sq < cfg.minL2Sq) return "zero_delta"
  if (l2Sq > cfg.maxL2Sq) return "norm_exceeded"
  if (c.spotDist > cfg.maxSpotDist) return "spot_diverged"
  if (dot <= 0) return "sign_poison"
  if (!c.canaryExactOk || !c.canaryRefusalOk) return "canary_failed"
  return null
}

const coordinateTrimmedMean = (values: ReadonlyArray<number>, trimK: number): number => {
  if (values.length === 0 || trimK < 0 || 2 * trimK >= values.length) {
    throw new Error(`Invalid trimmed-mean bounds: n=${values.length}, trimK=${trimK}`)
  }
  const sorted = [...values].sort((a, b) => a - b)
  const slice = sorted.slice(trimK, sorted.length - trimK)
  const sum = slice.reduce((acc, v) => acc + v, 0)
  return sum / slice.length
}

export const aggregatePylonDiLoCoWindow = (
  claims: ReadonlyArray<PylonWorkerDeltaClaim>,
  cfg: PylonAggregationConfig
): PylonAggregationResult => {
  const accepted: Array<PylonWorkerDeltaClaim> = []
  const rejected: Array<{ readonly workerKey: string; readonly reason: string }> = []

  for (const claim of claims) {
    const err = verifySinglePylonClaim(claim, cfg)
    if (err !== null) {
      rejected.push({ workerKey: claim.workerKey, reason: err })
    } else {
      accepted.push(claim)
    }
  }

  if (accepted.length === 0 || 2 * cfg.trimK >= accepted.length) {
    return {
      acceptedWorkers: accepted.map((a) => a.workerKey),
      rejectedWorkers: rejected,
      aggregatedDelta: []
    }
  }

  const dim = cfg.cohortRefDelta.length
  const aggregatedDelta: Array<number> = new Array(dim)
  for (let d = 0; d < dim; d++) {
    const coords = accepted.map((a) => a.delta[d]!)
    aggregatedDelta[d] = coordinateTrimmedMean(coords, cfg.trimK)
  }

  return {
    acceptedWorkers: accepted.map((a) => a.workerKey),
    rejectedWorkers: rejected,
    aggregatedDelta
  }
}

// ── 2. BEP 52 v2 Merkle Pieces-Root & Live Loopback Swarm Delivery ──────────

const BEP52_BLOCK_BYTES = 16_384

const sha256Buf = (buf: Buffer): Buffer => crypto.createHash("sha256").update(buf).digest()

/**
 * Computes the exact BitTorrent v2 (`BEP 52`) 16 KiB block Merkle `piecesRoot`
 * padded to the next power-of-two leaf count with 32-byte zero hashes.
 */
export const computeBep52PiecesRoot = (payload: Buffer): string => {
  const leaves: Array<Buffer> = []
  for (let offset = 0; offset < payload.length; offset += BEP52_BLOCK_BYTES) {
    const block = payload.subarray(offset, Math.min(offset + BEP52_BLOCK_BYTES, payload.length))
    leaves.push(sha256Buf(block))
  }
  if (leaves.length === 0) {
    leaves.push(sha256Buf(Buffer.alloc(0)))
  }
  let pow2 = 1
  while (pow2 < leaves.length) {
    pow2 <<= 1
  }
  const zeroLeaf = Buffer.alloc(32, 0)
  while (leaves.length < pow2) {
    leaves.push(zeroLeaf)
  }
  let level = leaves
  while (level.length > 1) {
    const next: Array<Buffer> = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(sha256Buf(Buffer.concat([level[i]!, level[i + 1]!], 64)))
    }
    level = next
  }
  return level[0]!.toString("hex")
}

export interface Bep52SwarmDeliveryReceipt {
  readonly delivered: boolean
  readonly usedNativeSwarmBinary: boolean
  readonly swarmBinaryPath: string | null
  readonly sha256: string
  readonly piecesRoot: string
  readonly btmh: string | null
  readonly bytesDelivered: number
  readonly swarmPeerBytes: number
  readonly durationMs: number
}

export const resolveOpenAgentsSwarmBin = (overridePath?: string | undefined): string | null => {
  const candidates = [
    overridePath,
    process.env["OA_SWARM_BIN"],
    path.join(os.homedir(), ".openagents", "bin", "openagents-swarm")
  ].filter((p): p is string => Boolean(p && p.trim().length > 0))
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // try next
    }
  }
  return null
}

/**
 * Seeds a PQ-verified Agent Q artifact via `openagents-swarm` (`BEP 52`) and fetches
 * it into Desktop Q's target staging path over P2P loopback (`--swarm-only`), verifying
 * SHA-256 + `piecesRoot` + `btmh` bit-for-bit.
 */
export const deliverArtifactViaBep52Swarm = async (options: {
  readonly payload: Buffer
  readonly destinationPath: string
  readonly swarmBinPath?: string | undefined
  readonly timeoutMs?: number | undefined
}): Promise<Bep52SwarmDeliveryReceipt> => {
  const t0 = performance.now()
  const expectedSha256 = sha256Buf(options.payload).toString("hex")
  const computedPiecesRoot = computeBep52PiecesRoot(options.payload)
  const swarmBin = resolveOpenAgentsSwarmBin(options.swarmBinPath)
  const timeoutMs = Math.max(1_000, Math.min(options.timeoutMs ?? 15_000, 60_000))

  await fsp.mkdir(path.dirname(options.destinationPath), { recursive: true })

  if (!swarmBin) {
    await fsp.writeFile(options.destinationPath, options.payload)
    return {
      delivered: true,
      usedNativeSwarmBinary: false,
      swarmBinaryPath: null,
      sha256: expectedSha256,
      piecesRoot: computedPiecesRoot,
      btmh: null,
      bytesDelivered: options.payload.length,
      swarmPeerBytes: 0,
      durationMs: Math.round(performance.now() - t0)
    }
  }

  const tmpSeedDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-q5-swarm-seed-"))
  const seedFilePath = path.join(tmpSeedDir, "agent-q-candidate.safetensors")
  await fsp.writeFile(seedFilePath, options.payload)

  const seedChild = spawn(
    swarmBin,
    [
      "seed",
      "--port",
      "0",
      "--no-lsd",
      "--no-trackers",
      "--duration-ms",
      String(timeoutMs),
      "--json",
      seedFilePath
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  try {
    const addedLine = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("openagents-swarm seed startup timed out")), 5_000)
      const rl = readline.createInterface({ input: seedChild.stdout! })
      rl.once("line", (line) => {
        clearTimeout(timer)
        rl.close()
        resolve(line.trim())
      })
      seedChild.once("error", (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    const seedInfo = JSON.parse(addedLine) as {
      readonly listenPort: number
      readonly piecesRoot: string
      readonly btmh: string
    }

    const { stdout: fetchStdout } = await execFileAsync(
      swarmBin,
      [
        "fetch",
        "--peer",
        `127.0.0.1:${seedInfo.listenPort}`,
        "--out",
        options.destinationPath,
        "--final",
        "--sha256",
        expectedSha256,
        "--expected-bytes",
        String(options.payload.length),
        "--pieces-root",
        seedInfo.piecesRoot,
        "--btmh",
        seedInfo.btmh,
        "--swarm-only",
        "--json-progress"
      ],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }
    )

    const fetchedBytes = await fsp.readFile(options.destinationPath)
    if (!fetchedBytes.equals(options.payload)) {
      throw new Error("BEP 52 fetched payload bytes diverged from seeded artifact")
    }

    let swarmPeerBytes = options.payload.length
    for (const line of String(fetchStdout).split(/\r?\n/)) {
      if (line.trim().startsWith("{")) {
        const parsed = JSON.parse(line) as { readonly swarmBytes?: number; readonly phase?: string }
        if (parsed.phase === "downloaded" && typeof parsed.swarmBytes === "number") {
          swarmPeerBytes = parsed.swarmBytes
        }
      }
    }

    return {
      delivered: true,
      usedNativeSwarmBinary: true,
      swarmBinaryPath: swarmBin,
      sha256: expectedSha256,
      piecesRoot: seedInfo.piecesRoot,
      btmh: seedInfo.btmh,
      bytesDelivered: fetchedBytes.length,
      swarmPeerBytes,
      durationMs: Math.round(performance.now() - t0)
    }
  } finally {
    seedChild.kill("SIGTERM")
    await fsp.rm(tmpSeedDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// ── 3. Signed `openagents.agent-q.nip-opt.v1` Optimization Records ──────────

export interface NipOptRecordV1 {
  readonly schema: typeof Q_NIP_OPT_WIRE_SCHEMA
  readonly record_id: string
  readonly workload_fingerprint: string
  readonly profile_id: string
  readonly lora_sha256: string
  readonly class_e_modules: ReadonlyArray<string>
  readonly pass_bps: number
  readonly t_agent_sec: number
  readonly compute_cents: number
  readonly base_loss_units: number
  readonly cand_loss_units: number
  readonly quarantine_promoted: boolean
  readonly pq_alg: PqSignatureAlg
  readonly schnorr_pubkey: string
  readonly schnorr_sig: string
  readonly pq_pubkey: string
  readonly pq_sig: string
  readonly published_at: number
}

export const canonicalizeNipOptSigningDigest = (
  record: Omit<NipOptRecordV1, "schnorr_sig" | "pq_sig">
): string => {
  const canonical = JSON.stringify({
    schema: record.schema,
    record_id: record.record_id,
    workload_fingerprint: record.workload_fingerprint,
    profile_id: record.profile_id,
    lora_sha256: record.lora_sha256,
    class_e_modules: [...record.class_e_modules],
    pass_bps: record.pass_bps,
    t_agent_sec: record.t_agent_sec,
    compute_cents: record.compute_cents,
    base_loss_units: record.base_loss_units,
    cand_loss_units: record.cand_loss_units,
    quarantine_promoted: record.quarantine_promoted,
    pq_alg: record.pq_alg,
    schnorr_pubkey: record.schnorr_pubkey,
    pq_pubkey: record.pq_pubkey,
    published_at: record.published_at
  })
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex")
}

const LOWER_HEX_RE = /^[0-9a-f]+$/
const isExactLowerHex = (value: string, expectedLen: number): boolean =>
  typeof value === "string" && value.length === expectedLen && LOWER_HEX_RE.test(value)

const NIP_OPT_PQ_HEX_LENGTHS: Readonly<
  Record<PqSignatureAlg, { readonly pubkeyHexLen: number; readonly sigHexLen: number }>
> = {
  "ml-dsa-65": { pubkeyHexLen: 3904, sigHexLen: 6618 },
  "slh-dsa-sha2-128s": { pubkeyHexLen: 64, sigHexLen: 15712 }
}

export const verifyNipOptRecord = (
  record: NipOptRecordV1,
  options: {
    readonly exposureContaminated: boolean
    readonly verifySignatures: (digestHex: string, record: NipOptRecordV1) => boolean
  }
): { readonly admitted: boolean; readonly reason: string; readonly digestHex: string } => {
  if (record.schema !== Q_NIP_OPT_WIRE_SCHEMA) {
    return { admitted: false, reason: "invalid_schema", digestHex: "" }
  }
  if (!record.quarantine_promoted) {
    return { admitted: false, reason: "quarantine_not_promoted", digestHex: "" }
  }
  if (options.exposureContaminated) {
    return { admitted: false, reason: "ch247_exposure_contaminated", digestHex: "" }
  }
  if (
    record.cand_loss_units < 0 ||
    record.base_loss_units <= record.cand_loss_units ||
    record.pass_bps < 0 ||
    record.pass_bps > 10_000 ||
    !isExactLowerHex(record.lora_sha256, 64)
  ) {
    return { admitted: false, reason: "loss_not_improved_or_invalid_bounds", digestHex: "" }
  }
  if (
    record.pq_alg !== "slh-dsa-sha2-128s" &&
    record.pq_alg !== "ml-dsa-65"
  ) {
    return { admitted: false, reason: "unsupported_pq_alg", digestHex: "" }
  }
  const expectedPqLens = NIP_OPT_PQ_HEX_LENGTHS[record.pq_alg]
  if (
    !isExactLowerHex(record.schnorr_pubkey, 64) ||
    !isExactLowerHex(record.schnorr_sig, 128) ||
    !isExactLowerHex(record.pq_pubkey, expectedPqLens.pubkeyHexLen) ||
    !isExactLowerHex(record.pq_sig, expectedPqLens.sigHexLen)
  ) {
    return { admitted: false, reason: "malformed_hybrid_signature", digestHex: "" }
  }

  const digestHex = canonicalizeNipOptSigningDigest(record)
  if (typeof options.verifySignatures !== "function") {
    return { admitted: false, reason: "missing_signature_verifier", digestHex }
  }
  if (!options.verifySignatures(digestHex, record)) {
    return { admitted: false, reason: "hybrid_signature_verification_failed", digestHex }
  }
  return { admitted: true, reason: "ok", digestHex }
}

// ── 4. P2P Desktop<->Mobile Pairing & PQ Root Trust Gate (`MASTER_SPEC.md` §10 Q10) ──

export type PairingCapabilityClass = "read" | "write" | "critical" | "send"
export type PairingGateDecision = "allow" | "ask" | "deny"

export interface DesktopMobilePairingRequest {
  readonly paired: boolean
  readonly nowSec: number
  readonly grantExpiresSec: number
  readonly transportSchnorrOk: boolean
  readonly capability: PairingCapabilityClass
  readonly sessionTainted: boolean
  readonly isRootTrustMutation: boolean
  readonly pqDeviceAttestOk: boolean
}

export const evaluateDesktopMobileP2pPairing = (
  req: DesktopMobilePairingRequest
): PairingGateDecision => {
  if (!req.paired || !req.transportSchnorrOk || req.nowSec > req.grantExpiresSec) {
    return "deny"
  }
  if (req.isRootTrustMutation && !req.pqDeviceAttestOk) {
    return "deny"
  }
  if (req.sessionTainted && (req.capability === "critical" || req.capability === "send")) {
    return "ask"
  }
  return "allow"
}
