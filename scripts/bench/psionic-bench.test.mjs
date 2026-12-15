import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockPsionicServer } from "../../evals/inference-bench/mock-psionic-server.mjs";
import { evaluateRooflineGates, runPsionicBench, runReplayTrace } from "./psionic-bench.mjs";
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

test("RC-12 --assert-roofline enforces >= 60% CC DRAM T=1 bandwidth and pp4096 prefill floors (H100 20K, PRO 6000 15K, TPU 22K)", async (t) => {
  const servers = [];
  t.after(async () => {
    for (const s of servers) await s.close();
  });

  // 1. Exact hardware roofline boundary checks across H100, RTX PRO 6000, and TPU
  const h100Pass = evaluateRooflineGates({
    hardware_sku: "h100-sxm-80gb-cc",
    t1_decode_tps: 600, // 600 * 3.10 GB = 1860 GB/s = 62.48% of 2977 GB/s CC DRAM
    pp4096_prefill_tps: 20_500,
  });
  assert.equal(h100Pass.overall_pass, true);
  assert.ok(h100Pass.decode_bw_pct >= 60.0);

  const h100FailPrefill = evaluateRooflineGates({
    hardware_sku: "h100-sxm-80gb-cc",
    t1_decode_tps: 620,
    pp4096_prefill_tps: 19_999,
  });
  assert.equal(h100FailPrefill.overall_pass, false);
  assert.equal(h100FailPrefill.pp4096_prefill_pass, false);

  const pro6000Pass = evaluateRooflineGates({
    hardware_sku: "rtx-pro-6000-96gb-sev",
    t1_decode_tps: 450, // 450 * 2.48 GB = 1116 GB/s = 62.28% of 1792 GB/s GDDR7
    pp4096_prefill_tps: 15_200,
  });
  assert.equal(pro6000Pass.overall_pass, true);

  const pro6000FailBw = evaluateRooflineGates({
    hardware_sku: "rtx-pro-6000-96gb-sev",
    t1_decode_tps: 380, // 380 * 2.48 GB = 942.4 GB/s = 52.59% < 60%
    pp4096_prefill_tps: 18_000,
  });
  assert.equal(pro6000FailBw.overall_pass, false);
  assert.equal(pro6000FailBw.decode_bw_pass, false);

  const tpuPass = evaluateRooflineGates({
    hardware_sku: "tpu-v5litepod-8",
    dram_bw_utilization_pct: 64.5,
    pp4096_prefill_tps: 24_000,
  });
  assert.equal(tpuPass.overall_pass, true);

  const tpuFailPrefill = evaluateRooflineGates({
    hardware_sku: "tpu-v5litepod-8",
    dram_bw_utilization_pct: 68.0,
    pp4096_prefill_tps: 21_999,
  });
  assert.equal(tpuFailPrefill.overall_pass, false);
  assert.equal(tpuFailPrefill.pp4096_prefill_pass, false);

  // 2. Live loopback SSE server --assert-roofline pass (port 19826) & fail (port 19827)
  const startRooflineLoopbackServer = (port, { prefillDelayMs, itlDelayMs, bwPct }) =>
    new Promise((resolve, reject) => {
      let reqTotal = 0;
      const srv = http.createServer(async (req, res) => {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              status: "ok",
              model: "qwen4-35b-a3b-fp8",
              ...(bwPct !== undefined ? { dram_bw_utilization_pct: bwPct } : {}),
            }),
          );
          return;
        }
        if (req.url === "/metrics") {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end(`psionic_requests_total ${reqTotal}\n`);
          return;
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        reqTotal += 1;
        const inTok = Number(body.simulated_isl_tokens || 4096);
        const outTok = Math.min(24, Number(body.max_tokens || 16));
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        if (prefillDelayMs > 0) await new Promise((r) => setTimeout(r, prefillDelayMs));
        for (let i = 0; i < outTok; i += 1) {
          if (i > 0 && itlDelayMs > 0) await new Promise((r) => setTimeout(r, itlDelayMs));
          const frame = {
            choices: [{ delta: { content: "x" } }],
            ...(i === outTok - 1
              ? {
                  usage: {
                    prompt_tokens: inTok,
                    completion_tokens: outTok,
                    prompt_tokens_details: { cached_tokens: 0 },
                  },
                }
              : {}),
          };
          res.write(`data: ${JSON.stringify(frame)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
      srv.once("error", reject);
      srv.listen(port, "127.0.0.1", () => {
        resolve({
          baseUrl: `http://127.0.0.1:${port}`,
          close: () => new Promise((done) => srv.close(() => done())),
        });
      });
    });

  const fastRooflineSrv = await startRooflineLoopbackServer(19826, {
    prefillDelayMs: 5, // 4096 tokens in < 30ms -> > 100,000 tok/s prefill
    itlDelayMs: 0,
    bwPct: 68.4,
  });
  servers.push(fastRooflineSrv);

  const fastRun = await runPsionicBench({
    baseUrl: fastRooflineSrv.baseUrl,
    profile: "A",
    scale: "quick",
    hardwareSku: "h100-sxm-80gb-cc",
    assertRoofline: true,
  });
  assert.equal(fastRun.receipt.roofline_gate.overall_pass, true);
  assert.ok(fastRun.markdown.includes("Silicon Roofline Gate"));

  const slowRooflineSrv = await startRooflineLoopbackServer(19827, {
    prefillDelayMs: 260, // 4096 / 0.26s = ~15,750 tok/s (< 20,000 H100 floor)
    itlDelayMs: 9,
    bwPct: 41.2,
  });
  servers.push(slowRooflineSrv);

  await assert.rejects(
    () =>
      runPsionicBench({
        baseUrl: slowRooflineSrv.baseUrl,
        profile: "A",
        scale: "quick",
        hardwareSku: "h100-sxm-80gb-cc",
        assertRoofline: true,
      }),
    /Silicon roofline gate failed/,
  );

  // 3. CLI --assert-roofline exit code verification on tco-report.mjs
  fs.mkdirSync("/tmp/oa-rc12", { recursive: true });
  const tcoScript = path.join(__dirname, "tco-report.mjs");

  // Default 2026-12-11 pre-Round-3 baseline fails --assert-roofline (H100 @ 1,273 tok/s prefill < 20,000)
  const failCli = spawnSync(process.execPath, [tcoScript, "--assert-roofline"], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(failCli.status, 1);
  assert.match(failCli.stderr, /roofline gate failed/i);

  // Round-3 compliant fleet JSON passes --assert-roofline (exit 0)
  const compliantFleetPath = "/tmp/oa-rc12/compliant-fleet.json";
  fs.writeFileSync(
    compliantFleetPath,
    JSON.stringify(
      {
        weekly_credits_billed_usd: 5200,
        nodes: [
          {
            node_id: "oa-conf-h100-us-2",
            hardware_sku: "h100-sxm-80gb-cc",
            sustained_output_tps: 1250,
            t1_decode_tps: 610,
            pp4096_prefill_tps: 26500,
            sustained_prefill_tps: 26500,
            ttft_p95_ms: 380,
            itl_p99_ms: 14,
          },
          {
            node_id: "oa-conf-g4-us-1",
            hardware_sku: "rtx-pro-6000-96gb-sev",
            sustained_output_tps: 1120,
            t1_decode_tps: 465,
            pp4096_prefill_tps: 18400,
            sustained_prefill_tps: 18400,
            ttft_p95_ms: 410,
            itl_p99_ms: 15,
          },
          {
            node_id: "oa-serve-us",
            hardware_sku: "tpu-v5litepod-8",
            sustained_output_tps: 4800,
            dram_bw_utilization_pct: 68.5,
            pp4096_prefill_tps: 28000,
            sustained_prefill_tps: 28000,
            ttft_p95_ms: 290,
            itl_p99_ms: 12,
          },
        ],
      },
      null,
      2,
    ),
  );

  const passCli = spawnSync(
    process.execPath,
    [tcoScript, "--fleet-json", compliantFleetPath, "--assert-roofline"],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(passCli.status, 0);
  assert.match(passCli.stdout, /Silicon Roofline Floor Gates/);

  // 4. Bearer authToken + `: oa-status` silicon prefill_tps + >= 3,500-char pp4096 prompt
  let sawAuthHeader = false;
  let probeUserChars = 0;
  const authSrv = await new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      if (req.headers.authorization !== "Bearer secret-tee-tok") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      sawAuthHeader = true;
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok", dram_bw_utilization_pct: 64.0 }));
        return;
      }
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("psionic_requests_total 2\n");
        return;
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const userMsg = String(body.messages?.find((m) => m.role === "user")?.content || "");
      if (body.simulated_isl_tokens === 4096) probeUserChars = userMsg.length;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `: oa-status ${JSON.stringify({ phase: "Prefilling prompt…", prompt_tokens: 4112, cached_tokens: 0, prefill_done: 4112, prefill_total: 4112, prefill_tps: 16250.4 })}\n\n`,
      );
      await new Promise((r) => setTimeout(r, 80));
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }], usage: { prompt_tokens: 4112, completion_tokens: 16, prompt_tokens_details: { cached_tokens: 0 } } })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
    srv.once("error", reject);
    srv.listen(19828, "127.0.0.1", () =>
      resolve({
        baseUrl: "http://127.0.0.1:19828",
        close: () => new Promise((done) => srv.close(() => done())),
      }),
    );
  });
  servers.push(authSrv);

  const authRun = await runPsionicBench({
    baseUrl: authSrv.baseUrl,
    profile: "A",
    scale: "quick",
    hardwareSku: "rtx-pro-6000-96gb-sev",
    assertRoofline: true,
    authToken: "secret-tee-tok",
  });
  assert.equal(sawAuthHeader, true);
  assert.ok(probeUserChars >= 3800, `expected >= 3.8 KB pp4096 prompt, got ${probeUserChars}`);
  assert.equal(authRun.receipt.roofline_probe.pp4096_prefill_tps, 16250.4);
  assert.equal(authRun.receipt.roofline_gate.overall_pass, true);
});
