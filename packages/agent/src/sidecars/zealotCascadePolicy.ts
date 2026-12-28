/**
 * Heuristic-free Zealot-96M -> Zealot-Large-350M v5 Conformal Cascade Policy (#15071).
 *
 * Implements Asymmetric Split-Conformal gating + Degenerate-Temperature Saturation-Abstention
 * purely over the structured 96M `/v1/zealot/probe` probability/verdict outputs.
 * Strictly ZERO prompt-text, diff, or keyword heuristics.
 */

export interface Zealot96mGateSnapshot {
  readonly verdict?: string | undefined;
  readonly probabilities?: Readonly<Record<string, number>> | undefined;
}

export interface Zealot96mWatchdogSnapshot {
  readonly verdict?: string | undefined;
  readonly thrash_risk?: number | undefined;
}

export interface Zealot96mProbeSnapshot {
  readonly conformal_decision?: string | undefined;
  readonly gate?: Zealot96mGateSnapshot | undefined;
  readonly watchdog?: Zealot96mWatchdogSnapshot | undefined;
}

export interface ZealotCascadePolicyConfig {
  /** Minimum top-1 gate probability required to trust 96M without escalating. */
  readonly minTop1?: number | undefined;
  /** Minimum top-1 minus top-2 probability margin required to trust 96M. */
  readonly minMargin?: number | undefined;
  /** Maximum normalized Shannon entropy `H(p) / ln(K)` allowed without escalating. */
  readonly maxNormalizedEntropy?: number | undefined;
  /** Watchdog thrash risk threshold at or above which 96M escalates to 350M. */
  readonly maxWatchdogThrashRisk?: number | undefined;
  /** Minimum top-1 probability indicating degenerate-temperature `allow_stop` saturation collapse. */
  readonly allowStopSaturationMinTop1?: number | undefined;
  /** Maximum gate Shannon entropy (nats) indicating degenerate-temperature `allow_stop` saturation collapse. */
  readonly allowStopSaturationMaxEntropy?: number | undefined;
}

export interface ResolvedZealotCascadePolicyConfig {
  readonly minTop1: number;
  readonly minMargin: number;
  readonly maxNormalizedEntropy: number;
  readonly maxWatchdogThrashRisk: number;
  readonly allowStopSaturationMinTop1: number;
  readonly allowStopSaturationMaxEntropy: number;
}

export const DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG: ResolvedZealotCascadePolicyConfig = {
  minTop1: 0.95,
  minMargin: 0.85,
  maxNormalizedEntropy: 0.15,
  maxWatchdogThrashRisk: 0.05,
  allowStopSaturationMinTop1: 0.99999,
  allowStopSaturationMaxEntropy: 1e-4,
};

export type ZealotCascadeDecisionReason =
  | "conformal_block_destructive"
  | "conformal_abstain_escalate"
  | "gate_uncertainty"
  | "watchdog_uncertainty"
  | "allow_stop_saturation_collapse"
  | "confident_96m";

export interface ZealotCascadePolicyMetrics {
  readonly top1: number;
  readonly top2: number;
  readonly margin: number;
  readonly gateEntropy: number;
  readonly normalizedEntropy: number;
  readonly classCount: number;
  readonly thrashRisk: number;
  readonly watchdogVerdict: string;
}

export interface ZealotCascadePolicyDecision {
  readonly escalate: boolean;
  readonly reason: ZealotCascadeDecisionReason;
  readonly metrics: ZealotCascadePolicyMetrics;
}

/**
 * Computes natural-log Shannon entropy `H(p) = -sum_{p > 0} p * ln(p)` in nats.
 * Values outside `(0, 1]` or non-finite values are safely ignored/clamped.
 */
export function computeShannonEntropy(
  probabilities: Readonly<Record<string, number>> | readonly number[],
): number {
  const values = Array.isArray(probabilities)
    ? probabilities
    : Object.values(probabilities);
  let h = 0;
  for (const raw of values) {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      continue;
    }
    const p = raw > 1 ? 1 : raw;
    h -= p * Math.log(p);
  }
  return h > 0 ? h : 0;
}

function resolveConfig(
  config?: ZealotCascadePolicyConfig,
): ResolvedZealotCascadePolicyConfig {
  if (!config) return DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG;
  return {
    minTop1: config.minTop1 ?? DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.minTop1,
    minMargin: config.minMargin ?? DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.minMargin,
    maxNormalizedEntropy:
      config.maxNormalizedEntropy ??
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.maxNormalizedEntropy,
    maxWatchdogThrashRisk:
      config.maxWatchdogThrashRisk ??
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.maxWatchdogThrashRisk,
    allowStopSaturationMinTop1:
      config.allowStopSaturationMinTop1 ??
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.allowStopSaturationMinTop1,
    allowStopSaturationMaxEntropy:
      config.allowStopSaturationMaxEntropy ??
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.allowStopSaturationMaxEntropy,
  };
}

/**
 * Evaluates the zero-heuristic Asymmetric Split-Conformal + Degenerate-Temperature
 * Saturation-Abstention cascade policy for a 96M `/v1/zealot/probe` response.
 */
export function evaluateZealot96mCascadePolicy(
  probe: Zealot96mProbeSnapshot,
  config?: ZealotCascadePolicyConfig,
): ZealotCascadePolicyDecision {
  const cfg = resolveConfig(config);

  const rawProbs = probe.gate?.probabilities
    ? Object.values(probe.gate.probabilities).filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0,
      )
    : [];
  const sortedProbs = [...rawProbs].sort((a, b) => b - a);
  const top1 = sortedProbs[0] ?? 0;
  const top2 = sortedProbs[1] ?? 0;
  const margin = top1 - top2;
  const classCount = sortedProbs.length;
  const gateEntropy = computeShannonEntropy(sortedProbs);
  const normalizedEntropy =
    classCount > 1 ? gateEntropy / Math.log(classCount) : 0;

  const rawThrash = probe.watchdog?.thrash_risk;
  const thrashRisk =
    typeof rawThrash === "number" && Number.isFinite(rawThrash)
      ? rawThrash
      : Number.NaN;
  const watchdogVerdict = probe.watchdog?.verdict ?? "missing";

  const metrics: ZealotCascadePolicyMetrics = {
    top1,
    top2,
    margin,
    gateEntropy,
    normalizedEntropy,
    classCount,
    thrashRisk,
    watchdogVerdict,
  };

  // Asymmetric Split-Conformal hard block: high-precision destructive block stays at 96M latency.
  if (probe.conformal_decision === "block_destructive") {
    return {
      escalate: false,
      reason: "conformal_block_destructive",
      metrics,
    };
  }

  // 1. Conformal abstention directly escalates to 350M.
  if (probe.conformal_decision === "abstain_escalate") {
    return {
      escalate: true,
      reason: "conformal_abstain_escalate",
      metrics,
    };
  }

  // 2. Gate predictive uncertainty (low top1, narrow margin, or elevated normalized entropy).
  if (
    classCount === 0 ||
    top1 < cfg.minTop1 ||
    margin < cfg.minMargin ||
    normalizedEntropy > cfg.maxNormalizedEntropy
  ) {
    return {
      escalate: true,
      reason: "gate_uncertainty",
      metrics,
    };
  }

  // 3. Watchdog uncertainty (elevated thrash risk or non-healthy watchdog verdict).
  if (
    !Number.isFinite(thrashRisk) ||
    thrashRisk >= cfg.maxWatchdogThrashRisk ||
    watchdogVerdict !== "healthy"
  ) {
    return {
      escalate: true,
      reason: "watchdog_uncertainty",
      metrics,
    };
  }

  // 4. Degenerate-temperature `allow_stop` saturation collapse (overconfident 96M false-safe).
  if (
    probe.gate?.verdict === "allow_stop" &&
    top1 >= cfg.allowStopSaturationMinTop1 &&
    gateEntropy < cfg.allowStopSaturationMaxEntropy
  ) {
    return {
      escalate: true,
      reason: "allow_stop_saturation_collapse",
      metrics,
    };
  }

  return {
    escalate: false,
    reason: "confident_96m",
    metrics,
  };
}

/**
 * Returns true if the 96M Zealot probe should escalate to Zealot-Large-350M v5.
 */
export function shouldEscalateZealot96mToLarge(
  probe: Zealot96mProbeSnapshot,
  config?: ZealotCascadePolicyConfig,
): boolean {
  return evaluateZealot96mCascadePolicy(probe, config).escalate;
}
