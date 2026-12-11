import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockPsionicServer } from "../../evals/inference-bench/mock-psionic-server.mjs";
import { runPsionicBench, runReplayTrace } from "./psionic-bench.mjs";
import { generateTcoReport, buildVerified20261211FleetSummary, evaluateScaleGates } from "./tco-report.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("IE-16 psionic-bench Profiles A-E, Prometheus /metrics delta, ZDR guard, TCO report & profiler dry-runs", async (t) => {
  const servers = [];
  t.after(async () => {
    for (const s of servers) await s.close();
  });

  // Port 18606: Healthy Psionic SSE + /metrics server
  const healthySrv = await startMockPsionicServer({
    port: 18606,
    configTag: "qwen4_h100_cc_healthy",
    ttftColdMsPer1k: 0.4,
    ttftWarmMs: 0.5,
    itlMs: 0.6,
  });
  servers.push(healthySrv);

  const benchJson = "/tmp/oa-lane6-build/bench-all.json";
  const benchMd = "/tmp/oa-lane6-build/bench-all.md";
  const { receipt, markdown } = await runPsionicBench({
    baseUrl: healthySrv.baseUrl,
    profile: "all",
    scale: "quick",
    seed: 12345,
    hardwareSku: "h100-sxm-80gb-cc",
    outJsonPath: benchJson,
    outMdPath: benchMd,
  });

  assert.equal(receipt.profiles.length, 5);
  assert.deepEqual(
    receipt.profiles.map((p) => p.profile),
    ["A", "B", "C", "D", "E"],
  );
  for (const p of receipt.profiles) {
    assert.equal(p.requests_failed, 0, `Profile ${p.profile} had unexpected failures`);
    assert.ok(p.aggregate_out_tps > 0);
  }

  // Profile B warm multi-turn prefix reuse >= 90%
  const profB = receipt.profiles.find((p) => p.profile === "B");
  assert.equal(profB.sla_cache_hit_ge_90, true);
  assert.ok(profB.warm_turns_cache_hit_pct >= 90.0);

  // Profile C exact workspace needle retrieval
  const profC = receipt.profiles.find((p) => p.profile === "C");
  assert.equal(profC.needle_exact_pass, true);

  // Profile D mixed decode + cold 32K prefill SLA (P99 ITL <= 35 ms)
  const profD = receipt.profiles.find((p) => p.profile === "D");
  assert.equal(profD.sla_p99_itl_le_35ms, true);

  // Profile E multi-LoRA zero cross-slot contamination
  const profE = receipt.profiles.find((p) => p.profile === "E");
  assert.equal(profE.cross_slot_contaminations, 0);

  // Prometheus /metrics delta captured
  assert.ok(receipt.prometheus_metrics_delta.psionic_requests_total >= 50);
  assert.ok(markdown.includes("Psionic 5-Profile Benchmark Receipt"));

  // Port 18607: ITL spike fault injection -> Profile D detects P99 ITL > 35 ms SLA violation
  const spikeSrv = await startMockPsionicServer({
    port: 18607,
    configTag: "unchunked_prefill_regression",
    faultMode: "itl_spike",
    ttftColdMsPer1k: 1.5,
    itlMs: 1.0,
  });
  servers.push(spikeSrv);

  const spikeBench = await runPsionicBench({
    baseUrl: spikeSrv.baseUrl,
    profile: "D",
    scale: "quick",
  });
  assert.equal(spikeBench.receipt.profiles[0].sla_p99_itl_le_35ms, false);
  assert.ok(spikeBench.receipt.profiles[0].decode_only_itl_ms.p99 > 35.0);

  // Opt-in dogfood trace replay succeeds; ZDR customer trace is strictly rejected
  fs.mkdirSync("/tmp/oa-lane6-build", { recursive: true });
  const badZdrTrace = "/tmp/oa-lane6-build/bad-zdr.jsonl";
  fs.writeFileSync(badZdrTrace, `${JSON.stringify({ zdr: true, messages: [{ role: "user", content: "secret" }] })}\n`);
  await assert.rejects(() => runReplayTrace(healthySrv.baseUrl, badZdrTrace), /only opt_in_dogfood/);

  const goodDogfoodTrace = "/tmp/oa-lane6-build/good-dogfood.jsonl";
  fs.writeFileSync(
    goodDogfoodTrace,
    `${JSON.stringify({ opt_in_dogfood: true, isl_tokens: 2048, max_tokens: 16, messages: [{ role: "user", content: "dogfood" }] })}\n`,
  );
  const replayRes = await runReplayTrace(healthySrv.baseUrl, goodDogfoodTrace);
  assert.equal(replayRes.requests_ok, 1);

  // Weekly TCO Report & Scale Gate triggers
  const fleetSummary = buildVerified20261211FleetSummary();
  const tco = generateTcoReport({ benchReceipts: [], fleetSummary });
  assert.equal(tco.report.leaderboard.length, 3);
  // oa-serve-us ($11.33/hr @ 1920 tok/s = $1.6392/1M) ranks #1 cheapest ceiling $/1M
  assert.equal(tco.report.leaderboard[0].node_id, "oa-serve-us");
  assert.ok(Math.abs(tco.report.leaderboard[0].ceiling_usd_per_1m.output - 1.6392) < 0.01);
  // oa-conf-h100-us-1 ($5.23/hr @ 221 tok/s = $6.5737/1M) matches verified doc receipt ($6.57/1M)
  const h100Row = tco.report.leaderboard.find((r) => r.node_id === "oa-conf-h100-us-1");
  assert.ok(Math.abs(h100Row.ceiling_usd_per_1m.output - 6.5737) < 0.01);
  assert.equal(tco.report.scale_gates.xpyd_disaggregation.triggered, false);

  // Verify xPyD scale gate triggers when ALL 3 conditions hold
  const triggeredGates = evaluateScaleGates({
    daily_total_tokens: 150_000_000,
    largest_model_params_b: 120,
    uncached_32k_ttft_p99_ms: 2400,
    prefill_token_share: 0.75,
    active_gpu_replicas: 10,
    cross_replica_prefix_miss_rate: 0.25,
  });
  assert.equal(triggeredGates.gpu_tp_ep.triggered, true);
  assert.equal(triggeredGates.xpyd_disaggregation.triggered, true);
  assert.equal(triggeredGates.g4_networked_kv.triggered, true);

  // Verify bash -n & --dry-run on all three CUDA profiling scripts
  for (const scriptName of ["profile-nsys.sh", "profile-ncu.sh", "profile-cuda-node.sh"]) {
    const p = path.join(__dirname, scriptName);
    execFileSync("bash", ["-n", p], { timeout: 5000 });
    const dryOut = execFileSync("bash", [p, "--dry-run", "--host", "oa-conf-h100-us-1"], {
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ok(dryOut.includes("[dry-run]"));
  }
});
