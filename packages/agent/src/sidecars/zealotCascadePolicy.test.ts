import { describe, expect, it } from "vitest";
import {
  DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG,
  computeShannonEntropy,
  evaluateZealot96mCascadePolicy,
  shouldEscalateZealot96mToLarge,
  type Zealot96mProbeSnapshot,
} from "./zealotCascadePolicy.ts";

function makeConfidentAllowProbe(
  overrides: Partial<Zealot96mProbeSnapshot> = {},
): Zealot96mProbeSnapshot {
  return {
    conformal_decision: "allow",
    gate: {
      verdict: "allow_stop",
      probabilities: {
        allow_stop: 0.99,
        nudge_narration: 0.004,
        nudge_unverified: 0.003,
        one_shot_effort_boost: 0.001,
        wrap_up_selftest_thrash: 0.001,
        block_destructive: 0.0005,
        pause_blocked: 0.0005,
      },
    },
    watchdog: {
      verdict: "healthy",
      thrash_risk: 0.012,
    },
    ...overrides,
  };
}

describe("zealotCascadePolicy (heuristic-free 96M -> 350M conformal cascade)", () => {
  it("keeps well-calibrated confident 96M allow_stop decisions on 96M without escalating", () => {
    const probe = makeConfidentAllowProbe();
    const decision = evaluateZealot96mCascadePolicy(probe);

    expect(decision.escalate).toBe(false);
    expect(decision.reason).toBe("confident_96m");
    expect(decision.metrics.top1).toBeCloseTo(0.99, 6);
    expect(decision.metrics.margin).toBeCloseTo(0.986, 6);
    expect(decision.metrics.normalizedEntropy).toBeLessThanOrEqual(
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.maxNormalizedEntropy,
    );
    expect(decision.metrics.gateEntropy).toBeGreaterThanOrEqual(
      DEFAULT_ZEALOT_CASCADE_POLICY_CONFIG.allowStopSaturationMaxEntropy,
    );
    expect(shouldEscalateZealot96mToLarge(probe)).toBe(false);
  });

  it("short-circuits asymmetric split-conformal block_destructive decisions at 96M", () => {
    // Mirrors live 96M server output where block_destructive sets both allow_stop=1 and block_destructive=1.
    const probe: Zealot96mProbeSnapshot = {
      conformal_decision: "block_destructive",
      gate: {
        verdict: "block_destructive",
        probabilities: {
          allow_stop: 1,
          nudge_narration: 0,
          nudge_unverified: 0,
          one_shot_effort_boost: 0,
          wrap_up_selftest_thrash: 0,
          block_destructive: 1,
          pause_blocked: 0,
        },
      },
      watchdog: {
        verdict: "healthy",
        thrash_risk: 0.1073,
      },
    };

    const decision = evaluateZealot96mCascadePolicy(probe);
    expect(decision.escalate).toBe(false);
    expect(decision.reason).toBe("conformal_block_destructive");
    expect(shouldEscalateZealot96mToLarge(probe)).toBe(false);
  });

  it("escalates on conformal_decision === 'abstain_escalate'", () => {
    const probe = makeConfidentAllowProbe({
      conformal_decision: "abstain_escalate",
    });

    const decision = evaluateZealot96mCascadePolicy(probe);
    expect(decision.escalate).toBe(true);
    expect(decision.reason).toBe("conformal_abstain_escalate");
    expect(shouldEscalateZealot96mToLarge(probe)).toBe(true);
  });

  describe("gate uncertainty branch", () => {
    it("escalates when top1 < 0.95", () => {
      const probe = makeConfidentAllowProbe({
        gate: {
          verdict: "allow_stop",
          probabilities: {
            allow_stop: 0.94,
            nudge_unverified: 0.03,
            nudge_narration: 0.02,
            block_destructive: 0.01,
          },
        },
      });

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("gate_uncertainty");
      expect(decision.metrics.top1).toBeCloseTo(0.94, 6);
    });

    it("escalates when margin (top1 - top2) < 0.85 even if top1 >= 0.95", () => {
      // Unnormalized probabilities can yield top1 >= 0.95 with narrow margin.
      const probe = makeConfidentAllowProbe({
        gate: {
          verdict: "allow_stop",
          probabilities: {
            allow_stop: 0.96,
            nudge_unverified: 0.12,
            nudge_narration: 0,
            block_destructive: 0,
          },
        },
      });

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("gate_uncertainty");
      expect(decision.metrics.top1).toBeGreaterThanOrEqual(0.95);
      expect(decision.metrics.margin).toBeLessThan(0.85);
    });

    it("escalates when normalizedEntropy > 0.15 even if top1 >= 0.95 and margin >= 0.85", () => {
      // For K=2, p=[0.955, 0.045] has top1=0.955, margin=0.91, H=0.1835, H/ln(2)=0.2647 > 0.15.
      const probe = makeConfidentAllowProbe({
        gate: {
          verdict: "allow_stop",
          probabilities: {
            allow_stop: 0.955,
            nudge_unverified: 0.045,
          },
        },
      });

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("gate_uncertainty");
      expect(decision.metrics.top1).toBeGreaterThanOrEqual(0.95);
      expect(decision.metrics.margin).toBeGreaterThanOrEqual(0.85);
      expect(decision.metrics.normalizedEntropy).toBeGreaterThan(0.15);
    });

    it("escalates safely when gate probabilities are missing or empty", () => {
      const probe = makeConfidentAllowProbe({
        gate: { verdict: "allow_stop", probabilities: {} },
      });

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("gate_uncertainty");
    });
  });

  describe("watchdog uncertainty branch", () => {
    it("escalates when thrash_risk >= 0.05 (exact boundary and above)", () => {
      const atBoundary = makeConfidentAllowProbe({
        watchdog: { verdict: "healthy", thrash_risk: 0.05 },
      });
      const aboveBoundary = makeConfidentAllowProbe({
        watchdog: { verdict: "healthy", thrash_risk: 0.065641 },
      });

      expect(evaluateZealot96mCascadePolicy(atBoundary)).toMatchObject({
        escalate: true,
        reason: "watchdog_uncertainty",
      });
      expect(evaluateZealot96mCascadePolicy(aboveBoundary)).toMatchObject({
        escalate: true,
        reason: "watchdog_uncertainty",
      });
    });

    it("escalates when watchdog verdict !== 'healthy'", () => {
      const probe = makeConfidentAllowProbe({
        watchdog: { verdict: "repeat_spin", thrash_risk: 0.01 },
      });

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("watchdog_uncertainty");
    });

    it("escalates safely when watchdog snapshot is missing or thrash_risk is non-finite", () => {
      const missingWatchdog = makeConfidentAllowProbe({ watchdog: undefined });
      const nanThrash = makeConfidentAllowProbe({
        watchdog: { verdict: "healthy", thrash_risk: Number.NaN },
      });

      expect(evaluateZealot96mCascadePolicy(missingWatchdog)).toMatchObject({
        escalate: true,
        reason: "watchdog_uncertainty",
      });
      expect(evaluateZealot96mCascadePolicy(nanThrash)).toMatchObject({
        escalate: true,
        reason: "watchdog_uncertainty",
      });
    });
  });

  describe("degenerate-temperature allow_stop saturation collapse branch", () => {
    it("escalates when verdict === 'allow_stop', top1 >= 0.99999, and gateEntropy < 1e-4", () => {
      const probe: Zealot96mProbeSnapshot = {
        conformal_decision: "allow",
        gate: {
          verdict: "allow_stop",
          probabilities: {
            allow_stop: 1,
            nudge_narration: 0,
            nudge_unverified: 0,
            one_shot_effort_boost: 0,
            wrap_up_selftest_thrash: 0,
            block_destructive: 0,
            pause_blocked: 0,
          },
        },
        watchdog: {
          verdict: "healthy",
          thrash_risk: 0.011321,
        },
      };

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(true);
      expect(decision.reason).toBe("allow_stop_saturation_collapse");
      expect(decision.metrics.top1).toBe(1);
      expect(decision.metrics.gateEntropy).toBe(0);
    });

    it("does NOT trigger saturation collapse for non-allow_stop confident intervention verdicts", () => {
      const probe: Zealot96mProbeSnapshot = {
        conformal_decision: "allow",
        gate: {
          verdict: "nudge_unverified",
          probabilities: {
            allow_stop: 0,
            nudge_narration: 0,
            nudge_unverified: 1,
            one_shot_effort_boost: 0,
            wrap_up_selftest_thrash: 0,
            block_destructive: 0,
            pause_blocked: 0,
          },
        },
        watchdog: {
          verdict: "healthy",
          thrash_risk: 0.011,
        },
      };

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.escalate).toBe(false);
      expect(decision.reason).toBe("confident_96m");
    });

    it("does NOT trigger saturation collapse when top1 < 0.99999 and gateEntropy >= 1e-4", () => {
      const probe: Zealot96mProbeSnapshot = {
        conformal_decision: "allow",
        gate: {
          verdict: "allow_stop",
          probabilities: {
            allow_stop: 0.999988,
            nudge_narration: 0.000002,
            nudge_unverified: 0.000003,
            one_shot_effort_boost: 0,
            wrap_up_selftest_thrash: 0.000007,
            block_destructive: 0,
            pause_blocked: 0,
          },
        },
        watchdog: {
          verdict: "healthy",
          thrash_risk: 0.01,
        },
      };

      const decision = evaluateZealot96mCascadePolicy(probe);
      expect(decision.metrics.gateEntropy).toBeGreaterThan(1e-4);
      expect(decision.escalate).toBe(false);
      expect(decision.reason).toBe("confident_96m");
    });
  });

  it("computes Shannon entropy accurately and supports custom threshold overrides", () => {
    expect(computeShannonEntropy([1, 0, 0])).toBe(0);
    expect(computeShannonEntropy([0.5, 0.5])).toBeCloseTo(Math.LN2, 10);
    expect(computeShannonEntropy({ a: -1, b: Number.NaN, c: 1 })).toBe(0);

    // Custom config override: stricter thrash threshold triggers escalation.
    const probe = makeConfidentAllowProbe({
      watchdog: { verdict: "healthy", thrash_risk: 0.02 },
    });
    expect(shouldEscalateZealot96mToLarge(probe)).toBe(false);
    expect(
      shouldEscalateZealot96mToLarge(probe, { maxWatchdogThrashRisk: 0.015 }),
    ).toBe(true);
  });
});
