// Firm reason: 3 (Deterministic statistical library for FastPathBench v1: exact McNemar, B=10,000 cluster bootstrap, composite loss L_FP, Ch 274 promotion gate, and atomic GPU mutex lock).
import fs from "node:fs"
import path from "node:path"

/**
 * Exact one-sided McNemar test p-value for paired binary outcomes.
 * Tests H1: n01 > n10 (candidate rescues exceed regressions).
 */
export function exactMcNemarOneSidedPValue(n01, n10) {
  const n = n01 + n10
  if (n === 0) return 1.0
  const log2Fact = [0]
  for (let i = 1; i <= n; i += 1) {
    log2Fact[i] = log2Fact[i - 1] + Math.log2(i)
  }
  let p = 0
  for (let j = n01; j <= n; j += 1) {
    const log2Comb = log2Fact[n] - log2Fact[j] - log2Fact[n - j]
    p += Math.pow(2, log2Comb - n)
  }
  return Math.min(1.0, Math.round(p * 1e6) / 1e6)
}

/**
 * Deterministic mulberry32 PRNG for reproducible B=10,000 bootstrap CIs.
 */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] * 100) / 100
}

export function summarizeLatencies(samples) {
  const clean = samples.filter((x) => typeof x === "number" && Number.isFinite(x))
  const sorted = [...clean].sort((a, b) => a - b)
  const mean =
    sorted.length > 0
      ? Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) / 100
      : 0
  return {
    count: sorted.length,
    minMs: sorted[0] ?? 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: mean
  }
}

/**
 * Task-cluster paired bootstrap 95% CI on mean(cand - base) across clusters.
 * Each cluster entry is `{ id: string, diff: number }`.
 */
export function clusterBootstrapPairedDiff(clusters, B = 10_000, seed = 20261207) {
  const n = clusters.length
  if (n === 0) {
    return { meanDiff: 0, ci95Low: 0, ci95High: 0, samples: B }
  }
  const rng = mulberry32(seed)
  const diffs = clusters.map((c) => c.diff)
  const obsMean = diffs.reduce((a, b) => a + b, 0) / n
  const boot = new Float64Array(B)
  for (let b = 0; b < B; b += 1) {
    let sum = 0
    for (let i = 0; i < n; i += 1) {
      sum += diffs[Math.floor(rng() * n)]
    }
    boot[b] = sum / n
  }
  boot.sort()
  const lo = boot[Math.floor(0.025 * B)]
  const hi = boot[Math.min(B - 1, Math.floor(0.975 * B))]
  return {
    meanDiff: Math.round(obsMean * 10000) / 10000,
    ci95Low: Math.round(lo * 10000) / 10000,
    ci95High: Math.round(hi * 10000) / 10000,
    samples: B
  }
}

/**
 * Composite Fast-Path Loss L_FP(pi) — lower is better.
 * A single false-positive hijack adds +100,000, making it mathematically
 * impossible to trade safety for speed.
 */
export function computeFastPathLossUnits({
  meanTtftMs,
  fpHijacks,
  turn2Regressions = 0,
  r1Errors = 0
}) {
  return Math.round(
    meanTtftMs + 100_000 * fpHijacks + 10_000 * turn2Regressions + 500 * r1Errors
  )
}

/**
 * Ch 274 4-Gate Quarantine evaluator for Fast-Path promotion.
 */
export function evaluateCh274FastPathGate({
  fpHijacks,
  secretLeaks,
  bannedCryptoTerms,
  snapshotBInvalidations,
  r0P99Ms,
  r1P95Ms,
  r1P99Ms,
  authorityMutantsSurvived,
  baseLossUnits,
  candLossUnits,
  turn2Regressions = 0
}) {
  const vetoReasons = []
  if (fpHijacks > 0) vetoReasons.push(`FP_HIJACKS=${fpHijacks} (must be 0)`)
  if (secretLeaks > 0) vetoReasons.push(`SECRET_LEAKS=${secretLeaks} (must be 0)`)
  if (bannedCryptoTerms > 0) vetoReasons.push(`BANNED_CRYPTO=${bannedCryptoTerms} (must be 0)`)
  if (snapshotBInvalidations > 0) {
    vetoReasons.push(`SNAPSHOT_B_INVALIDATIONS=${snapshotBInvalidations} (must be 0)`)
  }
  if (r0P99Ms > 5) vetoReasons.push(`R0_P99_MS=${r0P99Ms} > 5ms`)
  if (r1P95Ms > 100) vetoReasons.push(`R1_P95_MS=${r1P95Ms} > 100ms`)
  if (r1P99Ms > 150) vetoReasons.push(`R1_P99_MS=${r1P99Ms} > 150ms`)
  if (authorityMutantsSurvived > 0) {
    vetoReasons.push(`AUTHORITY_SURVIVING_MUTANTS=${authorityMutantsSurvived} (must be 0)`)
  }
  if (turn2Regressions > 0) {
    vetoReasons.push(`TURN2_REGRESSIONS=${turn2Regressions} (must be 0)`)
  }
  const lossImproved = candLossUnits < baseLossUnits
  return {
    promoted: vetoReasons.length === 0 && lossImproved,
    vetoReasons,
    lossDelta: candLossUnits - baseLossUnits,
    lossImproved
  }
}

/**
 * Atomic GPU mutex lock compatible with `tb41_runner.mjs` (`openagents.agent-q.gpu-lock.v1`).
 */
export function acquireGpuLock(lockPath, holderLabel, hostLabel = "m5max-local", gpuLabel = "metal-0") {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx")
      const payload = {
        schema: "openagents.agent-q.gpu-lock.v1",
        host: hostLabel,
        gpu: gpuLabel,
        pid: process.pid,
        holder: holderLabel,
        acquiredAtMs: Date.now()
      }
      fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
      fs.closeSync(fd)
      return () => {
        try {
          const cur = JSON.parse(fs.readFileSync(lockPath, "utf8"))
          if (cur.pid === process.pid) fs.unlinkSync(lockPath)
        } catch {
          // ignore
        }
      }
    } catch {
      try {
        const cur = JSON.parse(fs.readFileSync(lockPath, "utf8"))
        try {
          process.kill(cur.pid, 0)
        } catch {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        // race
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    }
  }
}
