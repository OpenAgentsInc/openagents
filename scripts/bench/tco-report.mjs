#!/usr/bin/env node
// Weekly Inference TCO, Margin & Scale Gate Report Generator (IE-16, openagents#14650).
//
// Joins psionic-bench JSON receipts and/or rolling 7-day fleet telemetry
// (input_cached, input_uncached, output tokens, USD credits billed, GPU/TPU
// hours, and dual-mode M2 training step credits) against canonical GCP hourly
// SKU rates to emit reproducible Markdown + JSON unit economics leaderboards
// and Ch. 5.4 / 5.5 Scale Gate trigger evaluations (TP/EP, xPyD, G4 KV).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateRooflineGates } from "./psionic-bench.mjs";

export const HARDWARE_SKUS = {
  "h100-sxm-80gb-cc": {
    label: "Confidential H100 SXM5 80GB (a3-highgpu-1g Flex TDX+CC)",
    hourly_usd: 5.23,
    tee: true,
    vram_gib: 80,
  },
  "rtx-pro-6000-96gb-sev": {
    label: "Confidential RTX PRO 6000 Blackwell 96GB (g4-standard-48 Flex SEV+CC)",
    hourly_usd: 2.55,
    tee: true,
    vram_gib: 96,
  },
  "tpu-v5litepod-8": {
    label: "Cloud TPU v5litepod-8 (oa-serve-us, TP=8, 128GiB HBM)",
    hourly_usd: 11.33,
    tee: false,
    vram_gib: 128,
  },
  "tpu-v6e-8": {
    label: "Cloud TPU v6e-8 Trillium (oa-serve-asia, TP=8, 256GiB HBM)",
    hourly_usd: 25.92,
    tee: false,
    vram_gib: 256,
  },
  "tpu-v5p-8": {
    label: "Cloud TPU v5p-8 (oa-serve-deepseek, TP=4/EP=4, 380GiB HBM2e)",
    hourly_usd: 16.8,
    tee: false,
    vram_gib: 380,
  },
  "tpu-v6e-16": {
    label: "Cloud TPU v6e-16 Trillium (oa-serve-deepseek, TP=8/EP=16, 512GiB HBM)",
    hourly_usd: 25.92,
    tee: false,
    vram_gib: 512,
  },
  "tpu-v5litepod-64": {
    label: "Cloud TPU v5litepod-64 (oa-serve-deepseek, TP=4/EP=64, 1024GiB HBM)",
    hourly_usd: 23.04,
    tee: false,
    vram_gib: 1024,
  },
  "tpu-v7x-4": {
    label: "Cloud TPU v7x-4 Ironwood (oa-serve-deepseek, TP=8/EP=8, 768GiB HBM3E)",
    hourly_usd: 18.0,
    tee: false,
    vram_gib: 768,
  },
  "l4-24gb": {
    label: "NVIDIA L4 24GB (g2-standard-8 Voice/Embeddings)",
    hourly_usd: 0.7,
    tee: false,
    vram_gib: 24,
  },
};

export function computeNodeUnitEconomics(entry) {
  const skuInfo = HARDWARE_SKUS[entry.hardware_sku] || {
    label: entry.hardware_sku || "Custom SKU",
    hourly_usd: Number(entry.hourly_usd || 5.23),
    tee: Boolean(entry.tee),
  };
  const hourlyUsd = Number(entry.hourly_usd ?? skuInfo.hourly_usd);
  const peakOutTps = Math.max(0.01, Number(entry.sustained_output_tps || 1));
  const peakPrefillTps = Math.max(1, Number(entry.sustained_prefill_tps || peakOutTps * 8));
  const g1CachedRestoreTps = Math.max(peakPrefillTps, Number(entry.cached_restore_tps || 120000));
  const dutyCycle = Math.min(1.0, Math.max(0.05, Number(entry.weekly_utilization ?? 0.42)));

  // 100% saturation ceiling $/1M
  const ceilingOutUsdPer1M = hourlyUsd / ((peakOutTps * 3600) / 1e6);
  const ceilingInUsdPer1M = hourlyUsd / ((peakPrefillTps * 3600) / 1e6);
  const ceilingCachedUsdPer1M = hourlyUsd / ((g1CachedRestoreTps * 3600) / 1e6);

  // Real 7-day diurnal effective $/1M (accounting for non-100% utilization & M2 spare-capacity training offset)
  const weeklyHours = Number(entry.weekly_hours ?? 168);
  const grossWeeklySpendUsd = hourlyUsd * weeklyHours;
  const m2TrainingCreditUsd = Number(entry.m2_training_offset_usd ?? 0);
  const netInferenceSpendUsd = Math.max(0, grossWeeklySpendUsd - m2TrainingCreditUsd);
  const effectiveFactor = netInferenceSpendUsd / Math.max(0.01, grossWeeklySpendUsd * dutyCycle);

  const effectiveOutUsdPer1M = ceilingOutUsdPer1M * effectiveFactor;
  const effectiveInUsdPer1M = ceilingInUsdPer1M * effectiveFactor;
  const effectiveCachedUsdPer1M = ceilingCachedUsdPer1M * effectiveFactor;

  const ttftP95Ms = Number(entry.ttft_p95_ms ?? 0);
  const itlP99Ms = Number(entry.itl_p99_ms ?? 0);
  const slaTtftPass = ttftP95Ms <= Number(entry.sla_max_ttft_p95_ms ?? 2000);
  const slaItlPass = itlP99Ms <= Number(entry.sla_max_itl_p99_ms ?? 35);
  const roofline = evaluateRooflineGates({
    hardware_sku: entry.hardware_sku,
    t1_decode_tps: entry.t1_decode_tps ?? entry.sustained_output_tps,
    pp4096_prefill_tps: entry.pp4096_prefill_tps ?? entry.sustained_prefill_tps,
    dram_bw_utilization_pct: entry.dram_bw_utilization_pct,
    cc_dram_bw_gbps: entry.cc_dram_bw_gbps,
    active_bytes_per_token: entry.active_bytes_per_token,
  });

  return {
    node_id: entry.node_id || entry.hardware_sku,
    hardware_sku: entry.hardware_sku,
    label: skuInfo.label,
    tee: skuInfo.tee,
    hourly_usd: hourlyUsd,
    sustained_output_tps: Number(peakOutTps.toFixed(2)),
    sustained_prefill_tps: Number(peakPrefillTps.toFixed(2)),
    weekly_utilization_pct: Number((dutyCycle * 100).toFixed(1)),
    gross_weekly_spend_usd: Number(grossWeeklySpendUsd.toFixed(2)),
    m2_training_offset_usd: Number(m2TrainingCreditUsd.toFixed(2)),
    net_weekly_inference_spend_usd: Number(netInferenceSpendUsd.toFixed(2)),
    ceiling_usd_per_1m: {
      input_uncached: Number(ceilingInUsdPer1M.toFixed(4)),
      input_cached: Number(ceilingCachedUsdPer1M.toFixed(4)),
      output: Number(ceilingOutUsdPer1M.toFixed(4)),
    },
    effective_7d_usd_per_1m: {
      input_uncached: Number(effectiveInUsdPer1M.toFixed(4)),
      input_cached: Number(effectiveCachedUsdPer1M.toFixed(4)),
      output: Number(effectiveOutUsdPer1M.toFixed(4)),
    },
    sla: {
      ttft_p95_ms: ttftP95Ms,
      itl_p99_ms: itlP99Ms,
      ttft_pass: slaTtftPass,
      itl_pass: slaItlPass,
      overall_pass: slaTtftPass && slaItlPass,
    },
    roofline,
  };
}

export function evaluateScaleGates(fleetWindow) {
  const dailyTokens = Number(fleetWindow.daily_total_tokens || 0);
  const largestModelParamsB = Number(fleetWindow.largest_model_params_b || 35);
  const uncached32kTtftP99Ms = Number(fleetWindow.uncached_32k_ttft_p99_ms || 1200);
  const prefillTokenShare = Number(fleetWindow.prefill_token_share ?? 0.72);
  const activeGpuReplicas = Number(fleetWindow.active_gpu_replicas || 1);
  const crossReplicaMissRate = Number(fleetWindow.cross_replica_prefix_miss_rate ?? 0.05);

  const triggerGpuTpEp = largestModelParamsB >= 70;
  const xpydCondVolume = dailyTokens > 100_000_000;
  const xpydCondLatencyOrSize = largestModelParamsB >= 100 || uncached32kTtftP99Ms > 2000;
  const xpydCondPrefillDom = prefillTokenShare >= 0.65;
  const triggerXpyd = xpydCondVolume && xpydCondLatencyOrSize && xpydCondPrefillDom;
  const triggerG4NetworkKv = activeGpuReplicas >= 8 && crossReplicaMissRate >= 0.2;

  return {
    daily_tokens: dailyTokens,
    daily_tokens_vs_100m_pct: Number(((dailyTokens / 100_000_000) * 100).toFixed(2)),
    gpu_tp_ep: {
      triggered: triggerGpuTpEp,
      status: triggerGpuTpEp ? "TRIGGERED" : "DEFERRED (1x GPU horizontal replicas optimal for 35B-A3B)",
    },
    xpyd_disaggregation: {
      triggered: triggerXpyd,
      conditions: {
        gt_100m_daily_tokens: xpydCondVolume,
        ge_100b_or_32k_ttft_gt_2s: xpydCondLatencyOrSize,
        prefill_dominated: xpydCondPrefillDom,
      },
      status: triggerXpyd ? "TRIGGERED" : "DEFERRED (keep unified P+D replicas)",
    },
    g4_networked_kv: {
      triggered: triggerG4NetworkKv,
      status: triggerG4NetworkKv ? "TRIGGERED" : "DEFERRED (sticky G1/G2 routing sufficient)",
    },
  };
}

export function generateTcoReport({ benchReceipts = [], fleetSummary = null, assertRoofline = false } = {}) {
  const nodeEntries = [];

  for (const r of benchReceipts) {
    const profE = r.profiles?.find((p) => p.profile === "E");
    const profD = r.profiles?.find((p) => p.profile === "D");
    const profB = r.profiles?.find((p) => p.profile === "B");
    const peakOut = Math.max(
      ...(r.profiles || []).map((p) => Number(p.aggregate_out_tps || 0)),
      Number(profE?.aggregate_out_tps || 1),
    );
    const peakPrefill = Math.max(
      ...(r.profiles || []).map((p) => Number(p.aggregate_prefill_tps || 0)),
      peakOut * 6,
    );
    const rg = r.roofline_gate || evaluateRooflineGates(r);
    nodeEntries.push({
      node_id: r.node_id || r.target_url || r.hardware_sku,
      hardware_sku: r.hardware_sku || "h100-sxm-80gb-cc",
      sustained_output_tps: peakOut,
      sustained_prefill_tps: peakPrefill,
      t1_decode_tps: rg.t1_decode_tps,
      pp4096_prefill_tps: rg.pp4096_prefill_tps,
      dram_bw_utilization_pct: rg.decode_bw_pct,
      weekly_utilization: r.weekly_utilization ?? 0.45,
      m2_training_offset_usd: r.m2_training_offset_usd ?? 0,
      ttft_p95_ms: Number(profB?.ttft_ms?.p95 ?? profE?.ttft_ms?.p95 ?? 450),
      itl_p99_ms: Number(profD?.decode_only_itl_ms?.p99 ?? profD?.itl_ms?.p99 ?? 18),
    });
  }

  if (Array.isArray(fleetSummary?.nodes)) {
    for (const n of fleetSummary.nodes) nodeEntries.push(n);
  }

  const leaderboard = nodeEntries
    .map((e) => computeNodeUnitEconomics(e))
    .sort((a, b) => a.ceiling_usd_per_1m.output - b.ceiling_usd_per_1m.output);

  const totalNetSpendUsd = leaderboard.reduce((s, n) => s + n.net_weekly_inference_spend_usd, 0);
  const billedCreditsUsd = Number(fleetSummary?.weekly_credits_billed_usd ?? totalNetSpendUsd * 1.55);
  const grossMarginPct =
    billedCreditsUsd > 0 ? Number((((billedCreditsUsd - totalNetSpendUsd) / billedCreditsUsd) * 100).toFixed(2)) : 0;

  const scaleGates = evaluateScaleGates(fleetSummary?.scale_window || {});
  const failedRooflineNodes = leaderboard
    .filter((row) => !row.roofline.overall_pass)
    .map((row) => ({
      node_id: row.node_id,
      hardware_sku: row.hardware_sku,
      failures: row.roofline.failures,
    }));
  const rooflineGates = {
    all_pass: failedRooflineNodes.length === 0,
    failed_count: failedRooflineNodes.length,
    failed_nodes: failedRooflineNodes,
  };

  const report = {
    report_kind: "weekly-inference-tco-report",
    version: 1,
    generated_at: new Date().toISOString(),
    window_days: 7,
    totals: {
      net_weekly_inference_spend_usd: Number(totalNetSpendUsd.toFixed(2)),
      weekly_credits_billed_usd: Number(billedCreditsUsd.toFixed(2)),
      gross_margin_pct: grossMarginPct,
      weekly_input_uncached_tokens: Number(fleetSummary?.weekly_input_uncached_tokens || 0),
      weekly_input_cached_tokens: Number(fleetSummary?.weekly_input_cached_tokens || 0),
      weekly_output_tokens: Number(fleetSummary?.weekly_output_tokens || 0),
    },
    leaderboard,
    scale_gates: scaleGates,
    roofline_gates: rooflineGates,
  };

  const mdLines = [
    "# Weekly Inference TCO, Unit Economics & Scale Gate Report",
    "",
    `- **Window:** Rolling \`7 days\` (generated \`${report.generated_at}\`)`,
    `- **Net Fleet Inference Spend:** \`$${report.totals.net_weekly_inference_spend_usd.toFixed(2)}\` · **USD Credits Billed:** \`$${report.totals.weekly_credits_billed_usd.toFixed(2)}\` · **Gross Margin:** \`${report.totals.gross_margin_pct}%\``,
    "",
    "## 1. Fleet Unit Economics Leaderboard (`$/1M` Tokens & SLA)",
    "",
    "| Node / SKU | TEE | Rate (`$/hr`) | Peak Out (`tok/s`) | Ceiling Out (`$/1M`) | 7d Effective In / Cached / Out (`$/1M`) | P95 TTFT / P99 ITL | SLA |",
    "|---|---|---:|---:|---:|---:|---:|---|",
  ];

  for (const row of leaderboard) {
    mdLines.push(
      `| \`${row.node_id}\` (${row.hardware_sku}) | \`${row.tee ? "YES" : "NO"}\` | \`$${row.hourly_usd.toFixed(2)}\` | \`${row.sustained_output_tps}\` | \`$${row.ceiling_usd_per_1m.output.toFixed(2)}\` | \`$${row.effective_7d_usd_per_1m.input_uncached.toFixed(2)}\` / \`$${row.effective_7d_usd_per_1m.input_cached.toFixed(3)}\` / \`$${row.effective_7d_usd_per_1m.output.toFixed(2)}\` | \`${row.sla.ttft_p95_ms} ms\` / \`${row.sla.itl_p99_ms} ms\` | \`${row.sla.overall_pass ? "PASS" : "FAIL"}\` |`,
    );
  }

  mdLines.push(
    "",
    "## 2. Scale Gate Indicators (Ch. 5.4 `TP`/`EP` & Ch. 5.5 `xPyD`)",
    "",
    `- **Daily Token Volume vs. \`100M\` Threshold:** \`${scaleGates.daily_tokens.toLocaleString("en-US")}\` (\`${scaleGates.daily_tokens_vs_100m_pct}%\`)`,
    `- **Multi-GPU \`TP\` / \`EP\`:** \`${scaleGates.gpu_tp_ep.status}\``,
    `- **Conditional \`xPyD\` Disaggregation:** \`${scaleGates.xpyd_disaggregation.status}\``,
    `- **\`G4\` Networked KV Tier:** \`${scaleGates.g4_networked_kv.status}\``,
    "",
    "## 3. Silicon Roofline Floor Gates (`--assert-roofline`)",
    "",
    "| Node / SKU | Arch | `T=1` DRAM BW (`>= 60%` CC) | `pp4096` Prefill (`tok/s` / Floor) | Roofline Gate |",
    "|---|---|---:|---:|---|",
  );
  for (const row of leaderboard) {
    const rg = row.roofline;
    mdLines.push(
      `| \`${row.node_id}\` (${row.hardware_sku}) | \`${rg.arch}\` | \`${rg.decode_bw_pct}%\` (\`${rg.achieved_dram_bw_gbps}/${rg.cc_dram_bw_gbps} GB/s\`) | \`${rg.pp4096_prefill_tps}\` / \`${rg.pp4096_floor_tps}\` | \`${rg.overall_pass ? "PASS" : "FAIL"}\` |`,
    );
  }
  mdLines.push("");

  if (assertRoofline && !rooflineGates.all_pass) {
    const detail = failedRooflineNodes
      .map((n) => `${n.node_id} (${n.hardware_sku}): ${n.failures.join("; ")}`)
      .join(" | ");
    const err = new Error(`TCO report silicon roofline gate failed: ${detail}`);
    err.report = report;
    throw err;
  }

  return { report, markdown: mdLines.join("\n") };
}

export function buildVerified20261211FleetSummary() {
  // Grounded in verified 2026-12-10 / 2026-12-11 hardware receipts:
  // - oa-serve-us (v5litepod-8 @ $11.33/hr): 1,920 steady / 1,696 HTTP tok/s ($1.64 / $1.86 per 1M)
  // - oa-serve-asia (v6e-8 @ $25.92/hr): 3,239 tok/s ($2.22/1M), dual-mode M2 7.76s/step LoRA train
  // - oa-conf-h100-us-1 (a3-highgpu-1g Flex @ $5.23/hr): 221.0 tok/s base ($6.57/1M) / 208.4 tok/s v11a
  // - oa-conf-g4-pro6000 (g4-standard-48 Flex @ $2.55/hr): 420 tok/s target Tier 0-1
  return {
    weekly_credits_billed_usd: 4680.0,
    weekly_input_uncached_tokens: 410_000_000,
    weekly_input_cached_tokens: 1_850_000_000,
    weekly_output_tokens: 295_000_000,
    nodes: [
      {
        node_id: "oa-serve-us",
        hardware_sku: "tpu-v5litepod-8",
        sustained_output_tps: 1920.0,
        sustained_prefill_tps: 18500.0,
        weekly_utilization: 0.58,
        m2_training_offset_usd: 340.0,
        ttft_p95_ms: 420.0,
        itl_p99_ms: 19.4,
      },
      {
        node_id: "oa-serve-asia",
        hardware_sku: "tpu-v6e-8",
        sustained_output_tps: 3239.0,
        sustained_prefill_tps: 34000.0,
        weekly_utilization: 0.25,
        m2_training_offset_usd: 3180.0,
        ttft_p95_ms: 310.0,
        itl_p99_ms: 14.2,
      },
      {
        node_id: "oa-conf-h100-us-1",
        hardware_sku: "h100-sxm-80gb-cc",
        sustained_output_tps: 221.0,
        sustained_prefill_tps: 1273.0,
        weekly_utilization: 0.46,
        m2_training_offset_usd: 0.0,
        ttft_p95_ms: 1710.0,
        itl_p99_ms: 28.5,
      },
    ],
    scale_window: {
      daily_total_tokens: Math.round(365_000_000 / 7),
      largest_model_params_b: 35,
      uncached_32k_ttft_p99_ms: 1850,
      prefill_token_share: 0.88,
      active_gpu_replicas: 2,
      cross_replica_prefix_miss_rate: 0.06,
    },
  };
}

function parseCliArgs(argv) {
  const out = { benchFiles: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--bench-json" && argv[i + 1]) {
      out.benchFiles.push(argv[i + 1]);
      i += 1;
    } else if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) out[k] = true;
      else {
        out[k] = next;
        i += 1;
      }
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  const benchReceipts = args.benchFiles.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
  const fleetSummary = args["fleet-json"]
    ? JSON.parse(fs.readFileSync(String(args["fleet-json"]), "utf8"))
    : benchReceipts.length === 0
      ? buildVerified20261211FleetSummary()
      : null;

  try {
    const { report, markdown } = generateTcoReport({
      benchReceipts,
      fleetSummary,
      assertRoofline: Boolean(args["assert-roofline"]),
    });
    if (args["out-json"]) {
      fs.mkdirSync(path.dirname(String(args["out-json"])), { recursive: true });
      fs.writeFileSync(String(args["out-json"]), `${JSON.stringify(report, null, 2)}\n`);
    }
    if (args["out-md"]) {
      fs.mkdirSync(path.dirname(String(args["out-md"])), { recursive: true });
      fs.writeFileSync(String(args["out-md"]), markdown);
    }
    console.log(markdown);
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}
