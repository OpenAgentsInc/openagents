import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZeratulTurnController } from "../psionic-engine/zeratul/controller.ts";
import {
  clearCartridgeEndpointSupportCacheForTests,
  getZealotCascadeTelemetrySnapshot,
  isWorkspaceMutationGoal,
  resetZealotCascadeTelemetry,
  runWithZealotCascadeContext,
  verifyTurnCompletionEffect,
} from "../psionic-engine/zeratul/systemOneClient.ts";
import { ZeratulWorkingMemory } from "../psionic-engine/zeratul/workingMemory.ts";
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

describe("verifyTurnCompletionEffect OA_ZEALOT_350M_URL conformal cascade wiring (#15071)", () => {
  const savedEnvUrl = process.env["OA_ZEALOT_350M_URL"];

  beforeEach(() => {
    delete process.env["OA_ZEALOT_350M_URL"];
    clearCartridgeEndpointSupportCacheForTests();
    resetZealotCascadeTelemetry();
  });

  afterEach(() => {
    if (savedEnvUrl === undefined) {
      delete process.env["OA_ZEALOT_350M_URL"];
    } else {
      process.env["OA_ZEALOT_350M_URL"] = savedEnvUrl;
    }
    clearCartridgeEndpointSupportCacheForTests();
    resetZealotCascadeTelemetry();
  });

  function makeBaseVerifyInput(fetchImpl: typeof fetch) {
    return {
      goalPrompt: "Implement parser fix in src/parser.ts and run tests.",
      assistantText: "Updated src/parser.ts and verified tests pass.",
      editCount: 1,
      hasUnverifiedEdits: false,
      latestVerification: {
        command: "pnpm test",
        exitCode: 0,
        passed: true,
        maskedFailure: false,
        prunedOutput: "All 12 tests passed.",
      },
      endpoint: {
        baseUrl: "http://127.0.0.1:8094",
        model: "zealot-gate-96m-q8-v1",
        source: "local" as const,
        backend: "metal-w8a8",
      },
      fetchImpl,
    };
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("preserves exact zero-overhead early-return behavior when OA_ZEALOT_350M_URL is unset", async () => {
    const calledUrls: Array<string> = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        return jsonResponse({
          ok: true,
          cartridge: "oa.zealot.verify.v3.8",
          label: "VERIFIED",
          confidence: 0.96,
          probabilities: { VERIFIED: 0.96, UNVERIFIED: 0.03, FAILED: 0.01 },
          latency_ms: 1.8,
        });
      }
      throw new Error(`Unexpected URL called when OA_ZEALOT_350M_URL is unset: ${url}`);
    };

    const verdict = await Effect.runPromise(
      verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
    );

    expect(verdict.allowStop).toBe(true);
    expect(verdict.source).toBe("cartridge");
    expect(calledUrls.some((u) => u.includes("/v1/zealot/probe"))).toBe(false);
    expect(getZealotCascadeTelemetrySnapshot().cascade350mCalls).toBe(0);
    expect(getZealotCascadeTelemetrySnapshot().probe96mCalls).toBe(0);
  });

  it("rejects non-loopback OA_ZEALOT_350M_URL fail-closed (SSRF guard emits 0 external packets)", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://evil.example.com:18294";
    const calledUrls: Array<string> = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        return jsonResponse({
          ok: true,
          cartridge: "oa.zealot.verify.v3.8",
          label: "VERIFIED",
          confidence: 0.97,
          probabilities: { VERIFIED: 0.97, UNVERIFIED: 0.02, FAILED: 0.01 },
          latency_ms: 1.5,
        });
      }
      throw new Error(`Unexpected external or probe call: ${url}`);
    };

    const verdict = await Effect.runPromise(
      verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
    );

    expect(verdict.allowStop).toBe(true);
    expect(verdict.source).toBe("cartridge");
    expect(calledUrls.some((u) => u.includes("evil.example.com"))).toBe(false);
    const snap = getZealotCascadeTelemetrySnapshot();
    expect(snap.rejectedNonLoopbackUrls).toBe(1);
    expect(snap.cascade350mCalls).toBe(0);
  });

  it("decodes gate.probabilities cleanly: confident 96M skips 350M while abstention/saturation escalates", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://127.0.0.1:18294";
    const calledUrls: Array<string> = [];
    let probe96Mode: "confident" | "abstain" = "confident";

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: [] });
      }
      if (url === "http://127.0.0.1:8094/v1/zealot/probe") {
        if (probe96Mode === "confident") {
          return jsonResponse({
            model: "zealot-gate-96m-q8-v1",
            latency_ms: 1.9,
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
            watchdog: { verdict: "healthy", thrash_risk: 0.01 },
          });
        }
        return jsonResponse({
          model: "zealot-gate-96m-q8-v1",
          latency_ms: 2.0,
          conformal_decision: "abstain_escalate",
          gate: {
            verdict: "allow_stop",
            probabilities: {
              allow_stop: 0.61,
              nudge_unverified: 0.35,
              nudge_narration: 0.04,
            },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.02 },
        });
      }
      if (url === "http://127.0.0.1:18294/v1/zealot/probe") {
        return jsonResponse({
          model: "zealot-large-350m-q8-v5",
          latency_ms: 4.1,
          conformal_decision: "allow",
          gate: {
            verdict: "allow_stop",
            probabilities: { allow_stop: 0.98, nudge_unverified: 0.02 },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.005 },
        });
      }
      return new Response("not found", { status: 404 });
    };

    // Case A: well-calibrated confident 96M probe skips 350M (proving gate.probabilities decoded).
    const confidentVerdict = await Effect.runPromise(
      verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
    );
    expect(confidentVerdict.allowStop).toBe(true);
    expect(confidentVerdict.cascade?.escalated).toBe(false);
    expect(confidentVerdict.cascade?.reason).toBe("confident_96m");
    expect(calledUrls.filter((u) => u.startsWith("http://127.0.0.1:18294"))).toHaveLength(0);
    expect(getZealotCascadeTelemetrySnapshot().cascade96mSkipped).toBe(1);
    expect(getZealotCascadeTelemetrySnapshot().cascade350mCalls).toBe(0);

    // Case B: abstain_escalate triggers 350M probe.
    probe96Mode = "abstain";
    const escalatedVerdict = await Effect.runPromise(
      verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
    );
    expect(escalatedVerdict.allowStop).toBe(true);
    expect(escalatedVerdict.cascade?.escalated).toBe(true);
    expect(escalatedVerdict.cascade?.reason).toBe("conformal_abstain_escalate");
    expect(escalatedVerdict.cascade?.model350mCalled).toBe(true);
    expect(escalatedVerdict.cascade?.model350mAdopted).toBe(true);
    expect(calledUrls.filter((u) => u.startsWith("http://127.0.0.1:18294"))).toHaveLength(1);
    expect(getZealotCascadeTelemetrySnapshot().cascade350mCalls).toBe(1);
  });

  it("does NOT bypass 96M->350M /v1/zealot/probe cascade when oa.zealot.verify.* is mounted and OA_ZEALOT_350M_URL is set", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://127.0.0.1:18294";
    const calledUrls: Array<string> = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        // Cartridge alone would return ACCEPT early if bypass bug existed.
        return jsonResponse({
          ok: true,
          cartridge: "oa.zealot.verify.v3.8",
          label: "VERIFIED",
          confidence: 0.91,
          probabilities: { VERIFIED: 0.91, UNVERIFIED: 0.07, FAILED: 0.02 },
          latency_ms: 1.7,
        });
      }
      if (url === "http://127.0.0.1:8094/v1/zealot/probe") {
        // 96M degenerate-temperature saturation collapse triggers 350M escalation.
        return jsonResponse({
          model: "zealot-gate-96m-q8-v1",
          latency_ms: 2.1,
          conformal_decision: "allow",
          gate: {
            verdict: "allow_stop",
            probabilities: {
              allow_stop: 1,
              nudge_unverified: 0,
              nudge_narration: 0,
              block_destructive: 0,
            },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.01 },
        });
      }
      if (url === "http://127.0.0.1:18294/v1/zealot/probe") {
        return jsonResponse({
          model: "zealot-large-350m-q8-v5",
          latency_ms: 3.9,
          conformal_decision: "allow",
          gate: {
            verdict: "nudge_unverified",
            probabilities: { allow_stop: 0.05, nudge_unverified: 0.95 },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.01 },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const verdict = await Effect.runPromise(
      verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
    );

    expect(calledUrls).toContain("http://127.0.0.1:8094/v1/zealot/cartridge");
    expect(calledUrls).toContain("http://127.0.0.1:8094/v1/zealot/probe");
    expect(calledUrls).toContain("http://127.0.0.1:18294/v1/zealot/probe");
    expect(verdict.allowStop).toBe(false);
    expect(verdict.label).toBe("REJECT_UNVERIFIED");
    expect(verdict.source).toBe("systemone");
    expect(verdict.cascade).toMatchObject({
      escalated: true,
      reason: "allow_stop_saturation_collapse",
      model350mCalled: true,
      model350mAdopted: true,
      verdict350m: "nudge_unverified",
    });
    const snap = getZealotCascadeTelemetrySnapshot();
    expect(snap.probe96mCalls).toBe(1);
    expect(snap.cascade350mCalls).toBe(1);
    expect(snap.cascade350mAdopted).toBe(1);
    expect(snap.lastDecisionReason).toBe("allow_stop_saturation_collapse");
  });

  it("falls back fail-safe on 350M HTTP 500/timeout and isolates per-arm cascade350mCalls telemetry under concurrency", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        return jsonResponse({
          ok: true,
          cartridge: "oa.zealot.verify.v3.8",
          label: "VERIFIED",
          confidence: 0.94,
          probabilities: { VERIFIED: 0.94, UNVERIFIED: 0.04, FAILED: 0.02 },
          latency_ms: 1.4,
        });
      }
      if (url === "http://127.0.0.1:8094/v1/zealot/probe") {
        await new Promise((r) => setTimeout(r, 15));
        return jsonResponse({
          model: "zealot-gate-96m-q8-v1",
          latency_ms: 2.0,
          conformal_decision: "abstain_escalate",
          gate: {
            verdict: "allow_stop",
            probabilities: { allow_stop: 0.6, nudge_unverified: 0.4 },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.02 },
        });
      }
      if (url === "http://127.0.0.1:18294/v1/zealot/probe") {
        return new Response("internal error", { status: 500 });
      }
      return new Response("not found", { status: 404 });
    };

    // Run champion (350M disabled) and candidate (350M enabled, returning 500) concurrently.
    const [championRun, candidateRun] = await Promise.all([
      runWithZealotCascadeContext({ zealot350mUrl: null }, () =>
        Effect.runPromise(verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl))),
      ),
      runWithZealotCascadeContext({ zealot350mUrl: "http://127.0.0.1:18294" }, () =>
        Effect.runPromise(verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl))),
      ),
    ]);

    expect(championRun.result.allowStop).toBe(true);
    expect(championRun.result.source).toBe("cartridge");
    expect(championRun.telemetry.cascade350mCalls).toBe(0);
    expect(championRun.telemetry.probe96mCalls).toBe(0);

    // Candidate escalated to 350M, received HTTP 500, and fell back fail-safe to cartridge ACCEPT.
    expect(candidateRun.result.allowStop).toBe(true);
    expect(candidateRun.result.source).toBe("cartridge");
    expect(candidateRun.result.cascade).toMatchObject({
      escalated: true,
      reason: "conformal_abstain_escalate",
      model350mCalled: true,
      model350mAdopted: false,
    });
    expect(candidateRun.telemetry.cascade350mCalls).toBe(1);
    expect(candidateRun.telemetry.cascade350mFallbacks).toBe(1);
    expect(candidateRun.telemetry.cascade350mAdopted).toBe(0);

    const globalSnap = getZealotCascadeTelemetrySnapshot();
    expect(globalSnap.cascade350mCalls).toBe(1);
    expect(globalSnap.cascade350mFallbacks).toBe(1);
  });

  it("fails safe to cartridge/96M verdict and increments cascade350mFallbacks when 350M returns empty or verdict-less HTTP 200 JSON ({})", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://127.0.0.1:18294";
    const malformedBodies = [
      "{}",
      JSON.stringify({ gate: {} }),
      JSON.stringify({ error: "model warming up" }),
      JSON.stringify({ gate: { verdict: "" } }),
    ];

    for (const body350 of malformedBodies) {
      clearCartridgeEndpointSupportCacheForTests();
      resetZealotCascadeTelemetry();

      const fetchImpl: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/health")) {
          return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
        }
        if (url.endsWith("/v1/zealot/cartridge")) {
          // Semantic false-green -> cartridge rejects stop (allowStop: false).
          return jsonResponse({
            ok: true,
            cartridge: "oa.zealot.verify.v3.8",
            label: "UNVERIFIED",
            confidence: 0.94,
            probabilities: { VERIFIED: 0.02, UNVERIFIED: 0.94, FAILED: 0.04 },
            latency_ms: 1.3,
          });
        }
        if (url === "http://127.0.0.1:8094/v1/zealot/probe") {
          return jsonResponse({
            model: "zealot-gate-96m-q8-v1",
            latency_ms: 1.8,
            conformal_decision: "abstain_escalate",
            gate: {
              verdict: "allow_stop",
              probabilities: { allow_stop: 0.55, nudge_unverified: 0.45 },
            },
            watchdog: { verdict: "healthy", thrash_risk: 0.02 },
          });
        }
        if (url === "http://127.0.0.1:18294/v1/zealot/probe") {
          return new Response(body350, {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      };

      const verdict = await Effect.runPromise(
        verifyTurnCompletionEffect(makeBaseVerifyInput(fetchImpl)),
      );

      // Must fail safe to cartridge REJECT_PREMATURE instead of adopting default allow_stop.
      expect(verdict.allowStop, `body=${body350}`).toBe(false);
      expect(verdict.label, `body=${body350}`).toBe("REJECT_PREMATURE");
      expect(verdict.source, `body=${body350}`).toBe("cartridge");
      expect(verdict.cascade, `body=${body350}`).toMatchObject({
        escalated: true,
        reason: "conformal_abstain_escalate",
        model350mCalled: true,
        model350mAdopted: false,
      });
      const snap = getZealotCascadeTelemetrySnapshot();
      expect(snap.cascade350mCalls, `body=${body350}`).toBe(1);
      expect(snap.cascade350mFallbacks, `body=${body350}`).toBe(1);
      expect(snap.cascade350mAdopted, `body=${body350}`).toBe(0);
    }
  });

  it("invokes verifyTurnCompletionEffect (96M -> 350M cascade) on post-S2 unverified mutation stops and caps nudges at 2 (#15071)", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://127.0.0.1:18294";
    const tbPrompt = [
      "[Terminal-Bench Practice Environment]",
      "- Small initial workspace files are snapshotted read-only in `/tmp/.oa-step0-backup` when listed below;",
      "",
      "Task Instruction:",
      "Create a python file /app/filter.py that removes JavaScript from HTML files in-place."
    ].join("\n");
    expect(isWorkspaceMutationGoal({ goalPrompt: tbPrompt })).toBe(true);

    let calls350m = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/health")) {
        return jsonResponse({ cartridges: ["oa.zealot.verify.v3.8"] });
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        return jsonResponse({
          ok: true,
          cartridge: "oa.zealot.verify.v3.8",
          label: "VERIFIED",
          confidence: 0.91,
          probabilities: { VERIFIED: 0.91, UNVERIFIED: 0.07, FAILED: 0.02 },
          latency_ms: 1.4,
        });
      }
      if (url === "http://127.0.0.1:8094/v1/zealot/probe") {
        return jsonResponse({
          model: "zealot-gate-96m-q8-v1",
          latency_ms: 1.9,
          conformal_decision: "abstain_escalate",
          gate: {
            verdict: "allow_stop",
            probabilities: { allow_stop: 0.54, nudge_unverified: 0.42, nudge_narration: 0.04 },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.02 },
        });
      }
      if (url === "http://127.0.0.1:18294/v1/zealot/probe") {
        calls350m += 1;
        return jsonResponse({
          model: "zealot-large-350m-q8-v5",
          latency_ms: 4.0,
          conformal_decision: "allow",
          gate: {
            verdict: "nudge_unverified",
            probabilities: { nudge_unverified: 0.91, allow_stop: 0.09 },
          },
          watchdog: { verdict: "healthy", thrash_risk: 0.01 },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const wm = new ZeratulWorkingMemory(tbPrompt);
    const ctrl = new ZeratulTurnController({
      sessionId: "s-post-s2-cascade",
      turnId: "t-1",
      turnNumber: 1,
      prompt: tbPrompt,
      memory: wm,
      cwd: "/tmp/oa-post-s2-cascade",
      explicitZealotEndpoint: {
        baseUrl: "http://127.0.0.1:8094",
        model: "zealot-gate-96m-q8-v1",
        source: "local",
        backend: "metal-w8a8",
      },
      autoBootZealot: false,
      fetchImpl,
    });

    // Simulate System-Two specialist completion on a mutation goal (synthetic agent verification only).
    await Effect.runPromise(
      ctrl.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput: "<subagent_result>Implemented /app/filter.py and checked basic cases.</subagent_result>",
        summary: "specialist complete",
        cloudUsd: 0.14,
      }),
    );

    // Must NOT short-circuit as read-only direct answer, and must NOT force synthesis before verification.
    expect(ctrl.consumeDirectReadOnlySpecialistAnswer()).toBeUndefined();
    expect(ctrl.shouldForcePostEscalationSynthesis()).toBe(false);

    // Even after 1 post-S2 local probe round without deterministic bash verification, synthesis stays unforced.
    wm.noteRoundCompleted([{ name: "bash", ok: true, summary: "ls /app", readOnly: true }]);
    expect(ctrl.shouldForcePostEscalationSynthesis()).toBe(false);

    // Stop attempt #1 invokes verifyTurnCompletionEffect -> 96M -> 350M cascade and adopts 350M REJECT_UNVERIFIED.
    const v1 = await Effect.runPromise(
      ctrl.checkStopCompletionEffect({
        assistantText: "Implemented /app/filter.py.",
        roundIndex: 2,
        maxRounds: 10,
      }),
    );
    expect(v1.allowStop).toBe(false);
    expect(v1.label).toBe("REJECT_UNVERIFIED");
    expect(v1.cascade?.model350mCalled).toBe(true);
    expect(v1.cascade?.model350mAdopted).toBe(true);
    expect(calls350m).toBe(1);

    // Stop attempt #2 triggers 2nd bounded nudge; attempt #3 cleanly caps and allows stop (no infinite loop).
    const v2 = await Effect.runPromise(
      ctrl.checkStopCompletionEffect({
        assistantText: "Still summarizing /app/filter.py.",
        roundIndex: 3,
        maxRounds: 10,
      }),
    );
    expect(v2.allowStop).toBe(false);
    expect(calls350m).toBe(2);

    const v3 = await Effect.runPromise(
      ctrl.checkStopCompletionEffect({
        assistantText: "Final summary for /app/filter.py.",
        roundIndex: 4,
        maxRounds: 10,
      }),
    );
    expect(v3.allowStop).toBe(true);
    expect(v3.label).toBe("ACCEPT");
    expect(calls350m).toBe(2);
    expect(getZealotCascadeTelemetrySnapshot().cascade350mCalls).toBe(2);
    expect(getZealotCascadeTelemetrySnapshot().cascade350mAdopted).toBe(2);
  });

  it("preserves 0-extra-round synthesis for read-only S2 audits and deterministically verified post-S2 mutation turns (#15071)", async () => {
    process.env["OA_ZEALOT_350M_URL"] = "http://127.0.0.1:18294";
    const auditPrompt =
      "Do a READ-ONLY root-cause audit of `packages/agent/src/sidecars/zealotCascadePolicy.ts` (do NOT modify files).";
    expect(isWorkspaceMutationGoal({ goalPrompt: auditPrompt })).toBe(false);

    let probeCalls = 0;
    const fetchImpl: typeof fetch = async () => {
      probeCalls += 1;
      return new Response("unexpected", { status: 500 });
    };

    const wmRo = new ZeratulWorkingMemory(auditPrompt);
    const ctrlRo = new ZeratulTurnController({
      sessionId: "s-ro-s2",
      turnId: "t-ro",
      turnNumber: 1,
      prompt: auditPrompt,
      memory: wmRo,
      cwd: "/tmp/oa-ro-s2",
      explicitZealotEndpoint: {
        baseUrl: "http://127.0.0.1:8094",
        model: "zealot-gate-96m-q8-v1",
        source: "local",
        backend: "metal-w8a8",
      },
      autoBootZealot: false,
      fetchImpl,
    });
    const auditAnswer =
      "Verified `evaluateZealot96mCascadePolicy` in `zealotCascadePolicy.ts` with 0 mutations and exact conformal thresholds.";
    await Effect.runPromise(
      ctrlRo.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput: `<subagent_result>${auditAnswer}</subagent_result>`,
        summary: "audit complete",
        cloudUsd: 0.08,
      }),
    );
    expect(ctrlRo.consumeDirectReadOnlySpecialistAnswer()).toBe(auditAnswer);
    expect(ctrlRo.shouldForcePostEscalationSynthesis()).toBe(true);
    expect(probeCalls).toBe(0);

    // Deterministically verified post-S2 mutation turn synthesizes cleanly after 1 passing bash check.
    const mutPrompt = "Fix `src/parser.ts` and verify `pnpm test` passes.";
    const wmMut = new ZeratulWorkingMemory(mutPrompt);
    const ctrlMut = new ZeratulTurnController({
      sessionId: "s-mut-verified-s2",
      turnId: "t-mut",
      turnNumber: 1,
      prompt: mutPrompt,
      memory: wmMut,
      cwd: "/tmp/oa-mut-s2",
      explicitZealotEndpoint: {
        baseUrl: "http://127.0.0.1:8094",
        model: "zealot-gate-96m-q8-v1",
        source: "local",
        backend: "metal-w8a8",
      },
      autoBootZealot: false,
      fetchImpl,
    });
    await Effect.runPromise(
      ctrlMut.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput: "<subagent_result>Updated src/parser.ts.</subagent_result>",
        summary: "specialist done",
        cloudUsd: 0.1,
      }),
    );
    expect(ctrlMut.shouldForcePostEscalationSynthesis()).toBe(false);
    wmMut.recordVerification({
      command: "pnpm test",
      exitCode: 0,
      prunedOutput: "12 passed",
      rawLineCount: 3,
      keptLineCount: 3,
    });
    wmMut.noteRoundCompleted([{ name: "bash", ok: true, summary: "pnpm test", readOnly: true }]);
    expect(ctrlMut.shouldForcePostEscalationSynthesis()).toBe(true);
    expect(probeCalls).toBe(0);
  });
});
