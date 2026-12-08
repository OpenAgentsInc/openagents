/**
 * Pure deterministic Bradley-Terry Elo solver anchored at `Real = 1000` with 95%
 * question-level bootstrap confidence intervals + USD-per-1k-replies Pareto frontier calculator
 * (§9.4 & §12.5 explicit non-goal: keep pure & synchronous).
 */

export interface PairwiseComparison {
  readonly questionId: string
  readonly candidateA: string
  readonly candidateB: string
  /** Probability/score in [0, 1] that candidateA beats candidateB (0.5 = tie). */
  readonly probA: number
}

export interface BradleyTerryOptions {
  readonly anchorCandidate?: string | undefined
  readonly anchorElo?: number | undefined
  readonly bootstrapSamples?: number | undefined
  readonly seed?: number | undefined
  readonly priorWeight?: number | undefined
  readonly maxIterations?: number | undefined
  readonly tolerance?: number | undefined
  readonly usdPer1kByCandidate?: Readonly<Record<string, number>> | undefined
}

export interface BradleyTerryRanking {
  readonly candidate_id: string
  readonly elo: number
  readonly ci_low: number
  readonly ci_high: number
  readonly win_rate_vs_real: number
  readonly matches: number
  readonly usd_per_1k_replies: number
  readonly is_pareto_optimal: boolean
}

export interface BradleyTerryReport {
  readonly anchor_candidate: string
  readonly anchor_elo: number
  readonly bootstrap_samples: number
  readonly seed: number
  readonly rankings: ReadonlyArray<BradleyTerryRanking>
  readonly cost_pareto_frontier: ReadonlyArray<string>
}

const ELO_SCALE = 400 / Math.LN10

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

const round2 = (v: number): number => Math.round(v * 100) / 100
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000

/**
 * Bidirectional position-debiasing formula from §8.3:
 * `P_judge(A > B) = 0.5 * (p_raw(A, B) + (1 - p_raw(B, A)))`
 */
export const bidirectionalDebias = (probAB: number, probBA: number): number =>
  round4(0.5 * (clamp01(probAB) + (1 - clamp01(probBA))))

/** Deterministic Mulberry32 PRNG for reproducible question-level bootstrap resampling. */
const createSeededRng = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Solves regularized Bradley-Terry MLE strengths via Hunter's MM algorithm.
 * Regularization (`priorWeight` virtual 0.5-0.5 ties against every opponent or anchor)
 * guarantees finite, unique, deterministic convergence even with 100%/0% win rates.
 */
export const solveBradleyTerryStrengths = (
  candidates: ReadonlyArray<string>,
  comparisons: ReadonlyArray<PairwiseComparison>,
  options?: {
    readonly anchorCandidate?: string | undefined
    readonly anchorElo?: number | undefined
    readonly priorWeight?: number | undefined
    readonly maxIterations?: number | undefined
    readonly tolerance?: number | undefined
  }
): Readonly<Record<string, number>> => {
  const n = candidates.length
  if (n === 0) return {}

  const anchorCandidate = options?.anchorCandidate ?? "real"
  const anchorElo = options?.anchorElo ?? 1000
  const priorWeight = options?.priorWeight ?? 0.05
  const maxIterations = options?.maxIterations ?? 400
  const tolerance = options?.tolerance ?? 1e-8

  const idxOf = new Map<string, number>()
  candidates.forEach((c, i) => idxOf.set(c, i))

  // Aggregate pairwise wins w[i][j] and total matches nMat[i][j]
  const wins: Array<Float64Array> = Array.from({ length: n }, () => new Float64Array(n))
  const total: Array<Float64Array> = Array.from({ length: n }, () => new Float64Array(n))

  for (const cmp of comparisons) {
    const i = idxOf.get(cmp.candidateA)
    const j = idxOf.get(cmp.candidateB)
    if (i === undefined || j === undefined || i === j) continue
    const p = clamp01(cmp.probA)
    wins[i]![j] = wins[i]![j]! + p
    wins[j]![i] = wins[j]![i]! + (1 - p)
    total[i]![j] = total[i]![j]! + 1
    total[j]![i] = total[j]![i]! + 1
  }

  // Symmetric weak regularization prior (virtual draws) so graph is always strongly connected
  if (priorWeight > 0) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        wins[i]![j] = wins[i]![j]! + priorWeight * 0.5
        wins[j]![i] = wins[j]![i]! + priorWeight * 0.5
        total[i]![j] = total[i]![j]! + priorWeight
        total[j]![i] = total[j]![i]! + priorWeight
      }
    }
  }

  const pi = new Float64Array(n).fill(1.0)
  const nextPi = new Float64Array(n)

  for (let iter = 0; iter < maxIterations; iter++) {
    let maxDelta = 0
    for (let i = 0; i < n; i++) {
      let winSum = 0
      let denom = 0
      for (let j = 0; j < n; j++) {
        if (i === j) continue
        const nIJ = total[i]![j]!
        if (nIJ <= 0) continue
        winSum += wins[i]![j]!
        denom += nIJ / (pi[i]! + pi[j]!)
      }
      nextPi[i] = denom > 0 ? Math.max(1e-12, winSum / denom) : 1.0
    }

    // Geometric mean normalization to prevent drift
    let logSum = 0
    for (let i = 0; i < n; i++) logSum += Math.log(nextPi[i]!)
    const scale = Math.exp(logSum / n)
    for (let i = 0; i < n; i++) {
      const normalized = nextPi[i]! / scale
      const delta = Math.abs(Math.log(normalized) - Math.log(pi[i]!))
      if (delta > maxDelta) maxDelta = delta
      pi[i] = normalized
    }
    if (maxDelta < tolerance) break
  }

  const anchorIdx = idxOf.get(anchorCandidate)
  const anchorLogStrength = anchorIdx !== undefined ? Math.log(pi[anchorIdx]!) : 0

  const elos: Record<string, number> = {}
  for (let i = 0; i < n; i++) {
    const cid = candidates[i]!
    const theta = Math.log(pi[i]!) - anchorLogStrength
    elos[cid] = cid === anchorCandidate ? anchorElo : round2(anchorElo + ELO_SCALE * theta)
  }
  return elos
}

/**
 * Computes the Cost-Quality Pareto frontier: candidates for which no other candidate
 * has BOTH strictly lower-or-equal `usd_per_1k_replies` AND strictly higher `elo`
 * (or strictly lower cost at equal-or-higher Elo).
 */
export const computeCostParetoFrontier = (
  items: ReadonlyArray<{
    readonly candidate_id: string
    readonly elo: number
    readonly usd_per_1k_replies: number
  }>
): ReadonlyArray<string> => {
  const frontier: Array<string> = []
  for (const cand of items) {
    const dominated = items.some(
      (other) =>
        other.candidate_id !== cand.candidate_id &&
        other.usd_per_1k_replies <= cand.usd_per_1k_replies &&
        other.elo >= cand.elo &&
        (other.usd_per_1k_replies < cand.usd_per_1k_replies || other.elo > cand.elo)
    )
    if (!dominated) {
      frontier.push(cand.candidate_id)
    }
  }
  return frontier
}

const quantile = (sorted: ReadonlyArray<number>, q: number): number => {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]!
  const pos = clamp01(q) * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const frac = pos - lo
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac
}

/**
 * Fits Bradley-Terry Elo anchored at `Real = 1000`, computes 95% question-level bootstrap CIs,
 * calculates direct win rate vs anchor, and identifies the USD-per-1k-replies Pareto frontier.
 */
export const fitBradleyTerryElo = (
  comparisons: ReadonlyArray<PairwiseComparison>,
  options?: BradleyTerryOptions
): BradleyTerryReport => {
  const anchorCandidate = options?.anchorCandidate ?? "real"
  const anchorElo = options?.anchorElo ?? 1000
  const bootstrapSamples = Math.max(1, Math.floor(options?.bootstrapSamples ?? 400))
  const seed = options?.seed ?? 20261208
  const usdMap = options?.usdPer1kByCandidate ?? {}

  const candidateSet = new Set<string>()
  for (const cmp of comparisons) {
    candidateSet.add(cmp.candidateA)
    candidateSet.add(cmp.candidateB)
  }
  const candidates = Array.from(candidateSet).sort()

  const pointElos = solveBradleyTerryStrengths(candidates, comparisons, {
    anchorCandidate,
    anchorElo,
    priorWeight: options?.priorWeight,
    maxIterations: options?.maxIterations,
    tolerance: options?.tolerance
  })

  // Group comparisons by questionId for question-level bootstrap resampling
  const byQuestion = new Map<string, Array<PairwiseComparison>>()
  for (const cmp of comparisons) {
    const bucket = byQuestion.get(cmp.questionId)
    if (bucket) {
      bucket.push(cmp)
    } else {
      byQuestion.set(cmp.questionId, [cmp])
    }
  }
  const questionKeys = Array.from(byQuestion.keys()).sort()

  // Direct match stats & win rate vs anchor
  const matchCounts = new Map<string, number>()
  const winsVsAnchor = new Map<string, number>()
  const gamesVsAnchor = new Map<string, number>()
  for (const c of candidates) {
    matchCounts.set(c, 0)
    winsVsAnchor.set(c, 0)
    gamesVsAnchor.set(c, 0)
  }
  for (const cmp of comparisons) {
    matchCounts.set(cmp.candidateA, (matchCounts.get(cmp.candidateA) ?? 0) + 1)
    matchCounts.set(cmp.candidateB, (matchCounts.get(cmp.candidateB) ?? 0) + 1)
    if (cmp.candidateB === anchorCandidate) {
      winsVsAnchor.set(cmp.candidateA, (winsVsAnchor.get(cmp.candidateA) ?? 0) + clamp01(cmp.probA))
      gamesVsAnchor.set(cmp.candidateA, (gamesVsAnchor.get(cmp.candidateA) ?? 0) + 1)
    } else if (cmp.candidateA === anchorCandidate) {
      winsVsAnchor.set(
        cmp.candidateB,
        (winsVsAnchor.get(cmp.candidateB) ?? 0) + (1 - clamp01(cmp.probA))
      )
      gamesVsAnchor.set(cmp.candidateB, (gamesVsAnchor.get(cmp.candidateB) ?? 0) + 1)
    }
  }

  // Run question-level bootstrap
  const bootSamplesByCand = new Map<string, Array<number>>()
  for (const c of candidates) bootSamplesByCand.set(c, [])

  const rng = createSeededRng(seed)
  if (questionKeys.length > 0) {
    for (let b = 0; b < bootstrapSamples; b++) {
      const sampled: Array<PairwiseComparison> = []
      for (let q = 0; q < questionKeys.length; q++) {
        const pickIdx = Math.floor(rng() * questionKeys.length)
        const key = questionKeys[pickIdx]!
        const qCmps = byQuestion.get(key)
        if (qCmps) {
          for (const item of qCmps) sampled.push(item)
        }
      }
      const bootElo = solveBradleyTerryStrengths(candidates, sampled, {
        anchorCandidate,
        anchorElo,
        priorWeight: options?.priorWeight,
        maxIterations: options?.maxIterations ?? 200,
        tolerance: options?.tolerance ?? 1e-6
      })
      for (const c of candidates) {
        bootSamplesByCand.get(c)!.push(bootElo[c] ?? anchorElo)
      }
    }
  }

  const rawRankings = candidates.map((cid) => {
    const elo = pointElos[cid] ?? anchorElo
    const samples = [...(bootSamplesByCand.get(cid) ?? [elo])].sort((a, b) => a - b)
    const ciLow = cid === anchorCandidate ? anchorElo : round2(quantile(samples, 0.025))
    const ciHigh = cid === anchorCandidate ? anchorElo : round2(quantile(samples, 0.975))
    const games = gamesVsAnchor.get(cid) ?? 0
    const winRateVsReal =
      cid === anchorCandidate
        ? 0.5
        : games > 0
          ? round4((winsVsAnchor.get(cid) ?? 0) / games)
          : round4(1 / (1 + Math.pow(10, (anchorElo - elo) / 400)))
    return {
      candidate_id: cid,
      elo,
      ci_low: Math.min(ciLow, elo),
      ci_high: Math.max(ciHigh, elo),
      win_rate_vs_real: winRateVsReal,
      matches: matchCounts.get(cid) ?? 0,
      usd_per_1k_replies: round4(Math.max(0, usdMap[cid] ?? 0))
    }
  })

  // Cost Pareto computed across non-human/deployable models (or all candidates if anchor has cost)
  const paretoCandidates = rawRankings.filter((r) => r.candidate_id !== anchorCandidate)
  const frontierSet = new Set(
    computeCostParetoFrontier(paretoCandidates.length > 0 ? paretoCandidates : rawRankings)
  )

  const rankings: ReadonlyArray<BradleyTerryRanking> = rawRankings
    .map((r) => ({
      ...r,
      is_pareto_optimal: frontierSet.has(r.candidate_id)
    }))
    .sort((a, b) => (b.elo !== a.elo ? b.elo - a.elo : a.candidate_id.localeCompare(b.candidate_id)))

  const costParetoFrontier = rankings
    .filter((r) => r.is_pareto_optimal)
    .sort((a, b) => a.usd_per_1k_replies - b.usd_per_1k_replies)
    .map((r) => r.candidate_id)

  return {
    anchor_candidate: anchorCandidate,
    anchor_elo: anchorElo,
    bootstrap_samples: bootstrapSamples,
    seed,
    rankings,
    cost_pareto_frontier: costParetoFrontier
  }
}
