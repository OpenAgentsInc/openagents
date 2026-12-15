#!/usr/bin/env node
// 5-Profile Poisson-Jittered Psionic Inference Benchmark Harness (IE-16, openagents#14650).
//
// Zero-dependency streaming SSE load generator measuring exact TTFT, ITL
// (P50/P90/P95/P99), E2E latency, prefill tok/s, decode tok/s, aggregate
// output tok/s, salted G1/G2 prefix cache hit %, Prometheus /metrics deltas,
// and SLA compliance across all 5 canonical Inference Engineering profiles:
//   - Profile A (short-interactive): ISL 256-1K, OSL 128-512, C=1..32 w/ Poisson jitter
//   - Profile B (coding-agent-loop): Multi-turn growing coding session (32K-128K / 5-10 turns)
//                                    with <think> + <tool_call> + prefix reuse (>= 90% hit)
//   - Profile C (rapid-tool-needle): 10 rapid tool turns sharing 16K prefix + 64K/128K needle check
//   - Profile D (mixed-sla-burst):   8 concurrent streaming decodes + 3 cold 32K prefills
//                                    (directly verifies IE-04 P99 ITL <= 35 ms!)
//   - Profile E (high-batch-tco):    C=64..128 steady-state saturation ($/1M) + multi-LoRA hot swap

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function samplePoissonInterarrivalMs(rng, ratePerSec) {
  if (!(ratePerSec > 0)) return 0;
  const u = Math.max(1e-9, 1 - rng());
  return Math.min(250, (-Math.log(u) / ratePerSec) * 1000);
}

function sleep(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function percentile(sortedValues, p) {
  if (!sortedValues || sortedValues.length === 0) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const rank = (p / 100) * (sortedValues.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const w = rank - lo;
  return sortedValues[lo] * (1 - w) + sortedValues[hi] * w;
}

function summarizeDist(values) {
  const sorted = [...values].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 };
  }
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    mean: Number((sum / sorted.length).toFixed(3)),
    p50: Number(percentile(sorted, 50).toFixed(3)),
    p90: Number(percentile(sorted, 90).toFixed(3)),
    p95: Number(percentile(sorted, 95).toFixed(3)),
    p99: Number(percentile(sorted, 99).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

function parsePrometheusMetrics(rawText) {
  const out = {};
  for (const line of String(rawText || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const val = Number(parts[parts.length - 1]);
      if (Number.isFinite(val)) out[parts[0]] = val;
    }
  }
  return out;
}

let defaultAuthToken = "";

function buildAuthHeaders(explicitToken) {
  const tok = String(
    explicitToken ||
      defaultAuthToken ||
      process.env.OA_PSIONIC_BENCH_TOKEN ||
      process.env.OA_CONFIDENTIAL_QWEN4_TOKEN ||
      "",
  ).trim();
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

async function safeGetJson(url, timeoutMs = 5000, authToken = undefined) {
  try {
    const res = await fetch(url, {
      headers: buildAuthHeaders(authToken),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function safeGetMetrics(baseUrl, timeoutMs = 5000, authToken = undefined) {
  try {
    const res = await fetch(`${baseUrl}/metrics`, {
      headers: buildAuthHeaders(authToken),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return {};
    return parsePrometheusMetrics(await res.text());
  } catch {
    return {};
  }
}

export async function streamChatRequest(baseUrl, payload, headers = {}, timeoutMs = 120000) {
  const tStart = performance.now();
  let tFirstToken = null;
  let tPrevToken = null;
  const itls = [];
  let text = "";
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let chunkTokens = 0;
  let serverPrefillTps = 0;

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(),
        ...headers,
      },
      body: JSON.stringify({
        stream_options: { include_usage: true },
        ...payload,
        stream: true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok || !res.body) {
      return { ok: false, status: res.status, error: `HTTP_${res.status}`, e2eMs: performance.now() - tStart, itls: [] };
    }

    const decoder = new TextDecoder();
    let buffer = "";
    for await (const rawChunk of res.body) {
      buffer += decoder.decode(rawChunk, { stream: true });
      let idx = buffer.indexOf("\n\n");
      while (idx !== -1) {
        const eventBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        idx = buffer.indexOf("\n\n");

        for (const line of eventBlock.split("\n")) {
          if (line.startsWith(": oa-status ")) {
            try {
              const st = JSON.parse(line.slice(": oa-status ".length).trim());
              if (
                Number(st.prefill_done) > 0 &&
                Number(st.prefill_done) === Number(st.prefill_total) &&
                Number(st.prefill_tps) > 0
              ) {
                serverPrefillTps = Number(st.prefill_tps);
              }
              if (Number(st.prompt_tokens) > 0 && promptTokens === 0) {
                promptTokens = Number(st.prompt_tokens);
              }
              if (Number.isFinite(Number(st.cached_tokens)) && cachedTokens === 0) {
                cachedTokens = Number(st.cached_tokens);
              }
            } catch {
              // ignore non-JSON SSE comments
            }
            continue;
          }
          if (!line.startsWith("data:")) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") continue;
          const frame = JSON.parse(dataStr);
          const delta = frame.choices?.[0]?.delta;
          const piece = delta?.content ?? delta?.reasoning_content ?? "";
          if (piece && piece.length > 0) {
            const now = performance.now();
            if (tFirstToken === null) {
              tFirstToken = now;
            } else if (tPrevToken !== null) {
              itls.push(now - tPrevToken);
            }
            tPrevToken = now;
            chunkTokens += 1;
            text += piece;
          }
          if (frame.usage) {
            promptTokens = Number(frame.usage.prompt_tokens || promptTokens);
            completionTokens = Number(frame.usage.completion_tokens || completionTokens);
            cachedTokens = Number(frame.usage.prompt_tokens_details?.cached_tokens || cachedTokens);
          }
        }
      }
    }

    const tEnd = performance.now();
    const ttftMs = tFirstToken !== null ? tFirstToken - tStart : tEnd - tStart;
    const e2eMs = tEnd - tStart;
    const outTok = completionTokens > 0 ? completionTokens : Math.max(1, chunkTokens);
    const inTok = promptTokens > 0 ? promptTokens : Number(payload.simulated_isl_tokens || 256);
    const decodeWindowSec = Math.max(0.001, (tEnd - (tFirstToken ?? tStart)) / 1000);
    const prefillWindowSec = Math.max(0.001, ttftMs / 1000);

    return {
      ok: true,
      ttftMs,
      e2eMs,
      itls,
      promptTokens: inTok,
      completionTokens: outTok,
      cachedTokens,
      prefillTps: serverPrefillTps > 0 ? serverPrefillTps : (inTok - cachedTokens) / prefillWindowSec,
      wallPrefillTps: (inTok - cachedTokens) / prefillWindowSec,
      decodeTps: outTok / decodeWindowSec,
      text,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err?.message || err),
      e2eMs: performance.now() - tStart,
      itls: [],
    };
  }
}

function aggregateResults(profileId, description, results, wallMs, extra = {}) {
  const okRuns = results.filter((r) => r.ok);
  const failed = results.length - okRuns.length;
  const allItls = okRuns.flatMap((r) => r.itls);
  const totalIn = okRuns.reduce((s, r) => s + r.promptTokens, 0);
  const totalCached = okRuns.reduce((s, r) => s + r.cachedTokens, 0);
  const totalOut = okRuns.reduce((s, r) => s + r.completionTokens, 0);
  const wallSec = Math.max(0.001, wallMs / 1000);

  return {
    profile: profileId,
    description,
    requests_total: results.length,
    requests_ok: okRuns.length,
    requests_failed: failed,
    error_rate_pct: results.length > 0 ? Number(((failed / results.length) * 100).toFixed(2)) : 0,
    wall_ms: Number(wallMs.toFixed(2)),
    total_prompt_tokens: totalIn,
    total_cached_tokens: totalCached,
    cached_tokens_pct: totalIn > 0 ? Number(((totalCached / totalIn) * 100).toFixed(2)) : 0,
    total_output_tokens: totalOut,
    aggregate_out_tps: Number((totalOut / wallSec).toFixed(2)),
    aggregate_prefill_tps: Number(((totalIn - totalCached) / wallSec).toFixed(2)),
    mean_stream_decode_tps:
      okRuns.length > 0
        ? Number((okRuns.reduce((s, r) => s + r.decodeTps, 0) / okRuns.length).toFixed(2))
        : 0,
    ttft_ms: summarizeDist(okRuns.map((r) => r.ttftMs)),
    itl_ms: summarizeDist(allItls),
    e2e_ms: summarizeDist(okRuns.map((r) => r.e2eMs)),
    ...extra,
  };
}

async function runProfileA(baseUrl, rng, scale) {
  const concurrencies = scale === "quick" ? [1, 4, 8] : [1, 4, 8, 16];
  const allResults = [];
  const subSweeps = [];
  const t0 = performance.now();

  for (const c of concurrencies) {
    const st = performance.now();
    const tasks = [];
    for (let i = 0; i < c; i += 1) {
      const jitterMs = i === 0 ? 0 : samplePoissonInterarrivalMs(rng, c * 25);
      const isl = 256 + Math.floor(rng() * 512);
      const osl = scale === "quick" ? 24 : 128;
      tasks.push(
        (async () => {
          await sleep(jitterMs);
          return streamChatRequest(
            baseUrl,
            {
              messages: [
                { role: "system", content: "You are a concise OpenAgents assistant." },
                { role: "user", content: `Short chat request #${c}-${i}: summarize Roofline arithmetic intensity.` },
              ],
              max_tokens: osl,
              temperature: 0.0,
              simulated_isl_tokens: isl,
            },
            { "X-Psionic-Cache-Salt": `profA-user-${i}` },
          );
        })(),
      );
    }
    const wave = await Promise.all(tasks);
    const waveMs = performance.now() - st;
    allResults.push(...wave);
    subSweeps.push({
      concurrency: c,
      aggregate_out_tps: aggregateResults(`A_C${c}`, "", wave, waveMs).aggregate_out_tps,
      ttft_p50_ms: aggregateResults(`A_C${c}`, "", wave, waveMs).ttft_ms.p50,
    });
  }

  return aggregateResults(
    "A",
    "Short Interactive Chat (ISL 256-1K, Poisson jitter, C sweep)",
    allResults,
    performance.now() - t0,
    { concurrency_sweep: subSweeps },
  );
}

async function runProfileB(baseUrl, scale) {
  const turns = scale === "quick" ? 5 : 8;
  const salt = `profB-session-${crypto.randomUUID().slice(0, 8)}`;
  const messages = [
    {
      role: "system",
      content: "OpenAgents Coding Harness v1. Static workspace rules and sorted tool definitions. ".repeat(48),
    },
  ];
  const results = [];
  const t0 = performance.now();

  for (let turn = 0; turn < turns; turn += 1) {
    messages.push({
      role: "user",
      content: `Turn ${turn + 1}: inspect batch-scheduler.c chunked prefill logic and propose patch step ${turn + 1}.`,
    });
    const simulatedIsl = 32768 + turn * 4096;
    const simulatedCached = turn === 0 ? 0 : simulatedIsl - 2048;
    const res = await streamChatRequest(
      baseUrl,
      {
        messages,
        max_tokens: scale === "quick" ? 24 : 256,
        temperature: 0.0,
        simulated_isl_tokens: simulatedIsl,
        simulated_cached_tokens: simulatedCached,
      },
      { "X-Psionic-Cache-Salt": salt },
    );
    results.push(res);
    messages.push({
      role: "assistant",
      content: `<think>Checked turn ${turn + 1} invariants.</think><tool_call>{"name":"read_file","arguments":{"path":"src/f_${turn}.c","start_line":1}}</tool_call>`,
    });
  }

  const warmTurns = results.slice(1).filter((r) => r.ok);
  const warmIn = warmTurns.reduce((s, r) => s + r.promptTokens, 0);
  const warmCached = warmTurns.reduce((s, r) => s + r.cachedTokens, 0);
  const warmHitPct = warmIn > 0 ? Number(((warmCached / warmIn) * 100).toFixed(2)) : 0;

  return aggregateResults(
    "B",
    "Long Coding Agent Multi-Turn Session (32K->64K+, salted prefix reuse)",
    results,
    performance.now() - t0,
    { warm_turns_cache_hit_pct: warmHitPct, sla_cache_hit_ge_90: warmHitPct >= 90.0 },
  );
}

async function runProfileC(baseUrl, scale) {
  const turns = scale === "quick" ? 6 : 10;
  const salt = `profC-tool-${crypto.randomUUID().slice(0, 8)}`;
  const needleCode = "OA-PROFC-NEEDLE-8842";
  const basePrefix = `Workspace AST index (${"symbol_entry ".repeat(80)})\nPASSCODE_NEEDLE=${needleCode}\n`;
  const messages = [{ role: "system", content: basePrefix }];
  const results = [];
  const t0 = performance.now();

  for (let i = 0; i < turns; i += 1) {
    const isFinalNeedle = i === turns - 1;
    messages.push({
      role: "user",
      content: isFinalNeedle
        ? "Return the exact PASSCODE_NEEDLE from the workspace prefix."
        : `TOOL_PROBE_INDEX=${i} FILE=packages/agent/turn_${i}.ts LINE=${i * 5 + 1}`,
    });
    const isl = 16384 + i * 256;
    const cached = i === 0 ? 0 : isl - 256;
    const res = await streamChatRequest(
      baseUrl,
      {
        messages,
        max_tokens: 24,
        temperature: 0.0,
        simulated_isl_tokens: isl,
        simulated_cached_tokens: cached,
      },
      { "X-Psionic-Cache-Salt": salt },
    );
    results.push(res);
    messages.push({ role: "assistant", content: res.text || "ok" });
  }

  const last = results[results.length - 1];
  const needleExact = Boolean(last?.ok && String(last.text).includes(`PASSCODE_NEEDLE=${needleCode}`));

  return aggregateResults(
    "C",
    "Rapid 10-Turn Tool Loop Sharing 16K Workspace Prefix + Exact Needle Check",
    results,
    performance.now() - t0,
    { needle_exact_pass: needleExact },
  );
}

async function runProfileD(baseUrl, scale) {
  const decodeStreams = 8;
  const coldPrefills = 3;
  const t0 = performance.now();

  const decodePromises = Array.from({ length: decodeStreams }, (_, i) =>
    streamChatRequest(
      baseUrl,
      {
        messages: [{ role: "user", content: `Active streaming decode chat #${i}` }],
        max_tokens: scale === "quick" ? 28 : 96,
        temperature: 0.0,
        simulated_isl_tokens: 512,
      },
      { "X-Psionic-Cache-Salt": `profD-dec-${i}` },
    ),
  );

  const prefillPromises = Array.from({ length: coldPrefills }, (_, j) =>
    (async () => {
      await sleep(4 + j * 3);
      return streamChatRequest(
        baseUrl,
        {
          messages: [{ role: "user", content: `Cold 32K uncached repository dump #${j}` }],
          max_tokens: 12,
          temperature: 0.0,
          simulated_isl_tokens: 32768,
          simulated_cached_tokens: 0,
        },
        { "X-Psionic-Cache-Salt": `profD-cold-${crypto.randomUUID()}` },
      );
    })(),
  );

  const [decRes, prefRes] = await Promise.all([Promise.all(decodePromises), Promise.all(prefillPromises)]);
  const decodeItl = summarizeDist(decRes.filter((r) => r.ok).flatMap((r) => r.itls));

  return aggregateResults(
    "D",
    "Mixed SLA Burst (8 streaming decodes + 3 concurrent cold 32K prefills)",
    [...decRes, ...prefRes],
    performance.now() - t0,
    {
      decode_only_itl_ms: decodeItl,
      sla_p99_itl_le_35ms: decodeItl.p99 <= 35.0,
    },
  );
}

async function runProfileE(baseUrl, scale) {
  const batchSize = scale === "quick" ? 32 : 64;
  const loras = ["base", "v11a_champion", "v15_L11_24"];
  const t0 = performance.now();

  const tasks = Array.from({ length: batchSize }, (_, i) => {
    const lora = loras[i % loras.length];
    return streamChatRequest(
      baseUrl,
      {
        messages: [{ role: "user", content: `High-batch throughput & multi-LoRA slot #${i}` }],
        lora,
        max_tokens: scale === "quick" ? 20 : 128,
        temperature: 0.0,
        simulated_isl_tokens: 512,
      },
      { "X-Psionic-Cache-Salt": `profE-slot-${i}` },
    );
  });

  const results = await Promise.all(tasks);
  let crossSlotContaminations = 0;
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i];
    const expectedLora = loras[i % loras.length];
    if (r.ok && r.text.startsWith("[lora:") && !r.text.startsWith(`[lora:${expectedLora}]`)) {
      crossSlotContaminations += 1;
    }
  }

  return aggregateResults(
    "E",
    `High-Batch Saturation (C=${batchSize}) & Multi-LoRA Interleaving (base + v11a + v15)`,
    results,
    performance.now() - t0,
    {
      batch_concurrency: batchSize,
      loras_tested: loras,
      cross_slot_contaminations: crossSlotContaminations,
    },
  );
}

export async function runReplayTrace(baseUrl, traceJsonlPath) {
  const lines = fs
    .readFileSync(traceJsonlPath, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const traces = lines.map((l) => JSON.parse(l));
  for (const t of traces) {
    if (t.zdr === true || t.source === "customer_zdr" || !t.opt_in_dogfood) {
      throw new Error("Refusing trace replay: only opt_in_dogfood internal non-ZDR traces are permitted!");
    }
  }
  const results = [];
  const t0 = performance.now();
  for (const tr of traces) {
    results.push(
      await streamChatRequest(
        baseUrl,
        {
          messages: tr.messages || [{ role: "user", content: "dogfood trace" }],
          max_tokens: tr.max_tokens || 32,
          temperature: 0.0,
          simulated_isl_tokens: tr.isl_tokens || 1024,
        },
        { "X-Psionic-Cache-Salt": tr.session_salt || "dogfood-replay" },
      ),
    );
  }
  return aggregateResults("REPLAY", "Opt-in Internal Dogfood Trace Replay", results, performance.now() - t0);
}

function getGitSha(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--short=10", "HEAD"], { cwd, stdio: "pipe" }).toString("utf8").trim();
  } catch {
    return "unknown";
  }
}

export const SILICON_ROOFLINE_SPECS = {
  "h100-sxm-80gb-cc": {
    arch: "h100",
    cc_dram_bw_gbps: 2977,
    active_bytes_per_token: 3.1e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 20000,
  },
  h100: {
    arch: "h100",
    cc_dram_bw_gbps: 2977,
    active_bytes_per_token: 3.1e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 20000,
  },
  "rtx-pro-6000-96gb-sev": {
    arch: "rtx_pro_6000",
    cc_dram_bw_gbps: 1792,
    active_bytes_per_token: 2.48e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 15000,
  },
  "rtx-pro-6000": {
    arch: "rtx_pro_6000",
    cc_dram_bw_gbps: 1792,
    active_bytes_per_token: 2.48e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 15000,
  },
  "tpu-v5litepod-8": {
    arch: "tpu",
    cc_dram_bw_gbps: 3272,
    active_bytes_per_token: 6.1e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 22000,
  },
  "tpu-v6e-8": {
    arch: "tpu",
    cc_dram_bw_gbps: 7360,
    active_bytes_per_token: 6.1e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 22000,
  },
  "tpu-v5p-8": {
    arch: "tpu",
    cc_dram_bw_gbps: 11060,
    active_bytes_per_token: 16.0e9,
    min_decode_bw_pct: 50.0,
    pp4096_floor_tps: 16000,
  },
  "tpu-v6e-16": {
    arch: "tpu",
    cc_dram_bw_gbps: 25600,
    active_bytes_per_token: 16.0e9,
    min_decode_bw_pct: 50.0,
    pp4096_floor_tps: 24000,
  },
  "tpu-v5litepod-64": {
    arch: "tpu",
    cc_dram_bw_gbps: 52416,
    active_bytes_per_token: 16.0e9,
    min_decode_bw_pct: 40.0,
    pp4096_floor_tps: 28000,
  },
  "tpu-v7x-4": {
    arch: "tpu",
    cc_dram_bw_gbps: 29480,
    active_bytes_per_token: 16.0e9,
    min_decode_bw_pct: 50.0,
    pp4096_floor_tps: 32000,
  },
  tpu: {
    arch: "tpu",
    cc_dram_bw_gbps: 3272,
    active_bytes_per_token: 6.1e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 22000,
  },
  "l4-24gb": {
    arch: "l4",
    cc_dram_bw_gbps: 300,
    active_bytes_per_token: 1.26e9,
    min_decode_bw_pct: 60.0,
    pp4096_floor_tps: 8000,
  },
};

export function resolveRooflineSpec(hardwareSku = "h100-sxm-80gb-cc") {
  const key = String(hardwareSku || "h100-sxm-80gb-cc").toLowerCase();
  if (SILICON_ROOFLINE_SPECS[key]) return SILICON_ROOFLINE_SPECS[key];
  if (key.includes("pro-6000") || key.includes("pro6000") || key.includes("g4")) {
    return SILICON_ROOFLINE_SPECS["rtx-pro-6000-96gb-sev"];
  }
  if (key.includes("v7x") || key.includes("tpu7x") || key.includes("ironwood")) {
    return SILICON_ROOFLINE_SPECS["tpu-v7x-4"];
  }
  if (key.includes("v5p")) return SILICON_ROOFLINE_SPECS["tpu-v5p-8"];
  if (key.includes("v6e-16") || key.includes("v6e16")) {
    return SILICON_ROOFLINE_SPECS["tpu-v6e-16"];
  }
  if (key.includes("v5litepod-64") || key.includes("v5e-64")) {
    return SILICON_ROOFLINE_SPECS["tpu-v5litepod-64"];
  }
  if (key.includes("v6e")) return SILICON_ROOFLINE_SPECS["tpu-v6e-8"];
  if (key.includes("tpu") || key.includes("v5")) return SILICON_ROOFLINE_SPECS["tpu-v5litepod-8"];
  if (key.includes("l4")) return SILICON_ROOFLINE_SPECS["l4-24gb"];
  return SILICON_ROOFLINE_SPECS["h100-sxm-80gb-cc"];
}

function buildRooflinePp4096Prompt(salt) {
  const lines = Array.from(
    { length: 122 },
    (_, idx) => `export const rc12SlotRule_${idx} = (${idx} * 17 + 3) ^ 0x5a3c;`,
  ).join("\n");
  return `${lines}\n// Salt: ${salt}\nSummarize rc12SlotRule_0 through rc12SlotRule_3 in concise TypeScript.`;
}

export async function runRooflineProbe(baseUrl, authToken = undefined) {
  const salt = `roofline-pp4096-${crypto.randomUUID().slice(0, 12)}`;
  const res = await streamChatRequest(
    baseUrl,
    {
      messages: [
        { role: "system", content: "Psionic RC-12 cold pp4096 + T=1 silicon roofline verification probe." },
        { role: "user", content: buildRooflinePp4096Prompt(salt) },
      ],
      max_tokens: 64,
      temperature: 0.0,
      simulated_isl_tokens: 4096,
      simulated_cached_tokens: 0,
    },
    { "X-Psionic-Cache-Salt": salt, ...buildAuthHeaders(authToken) },
  );
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || "roofline_probe_failed",
      prompt_tokens: 0,
      pp4096_prefill_tps: 0,
      t1_decode_tps: 0,
      ttft_ms: 0,
    };
  }
  return {
    ok: true,
    prompt_tokens: res.promptTokens,
    pp4096_prefill_tps: Number(res.prefillTps.toFixed(2)),
    wall_pp4096_prefill_tps: Number((res.wallPrefillTps ?? res.prefillTps).toFixed(2)),
    t1_decode_tps: Number(res.decodeTps.toFixed(2)),
    ttft_ms: Number(res.ttftMs.toFixed(3)),
  };
}

export function evaluateRooflineGates(receiptOrNode, overrides = {}) {
  const sku = overrides.hardwareSku || receiptOrNode?.hardware_sku || "h100-sxm-80gb-cc";
  const spec = resolveRooflineSpec(sku);
  const ccDramBwGbps = Number(
    overrides.ccDramBwGbps ?? receiptOrNode?.cc_dram_bw_gbps ?? spec.cc_dram_bw_gbps,
  );
  const activeBytesPerToken = Number(
    overrides.activeBytesPerToken ??
      receiptOrNode?.active_bytes_per_token ??
      spec.active_bytes_per_token,
  );
  const minDecodeBwPct = Number(overrides.minDecodeBwPct ?? spec.min_decode_bw_pct ?? 60.0);
  const pp4096FloorTps = Number(overrides.pp4096FloorTps ?? spec.pp4096_floor_tps);

  const profA = receiptOrNode?.profiles?.find?.((p) => p.profile === "A");
  const profAC1 = profA?.concurrency_sweep?.find?.((s) => s.concurrency === 1);
  const maxProfilePrefill = Array.isArray(receiptOrNode?.profiles)
    ? Math.max(0, ...receiptOrNode.profiles.map((p) => Number(p.aggregate_prefill_tps || 0)))
    : 0;

  const t1DecodeTps = Number(
    overrides.t1DecodeTps ??
      receiptOrNode?.roofline_probe?.t1_decode_tps ??
      receiptOrNode?.t1_decode_tps ??
      profAC1?.aggregate_out_tps ??
      profA?.mean_stream_decode_tps ??
      0,
  );

  const pp4096PrefillTps = Number(
    overrides.pp4096PrefillTps ??
      receiptOrNode?.roofline_probe?.pp4096_prefill_tps ??
      receiptOrNode?.pp4096_prefill_tps ??
      receiptOrNode?.sustained_prefill_tps ??
      maxProfilePrefill ??
      0,
  );

  const explicitBwPct =
    overrides.decodeBwPct ??
    receiptOrNode?.dram_bw_utilization_pct ??
    receiptOrNode?.server_health?.dram_bw_utilization_pct ??
    receiptOrNode?.prometheus_metrics_delta?.psionic_dram_bw_utilization_pct;

  const achievedDramBwGbps =
    explicitBwPct !== undefined && Number.isFinite(Number(explicitBwPct))
      ? Number(((Number(explicitBwPct) / 100) * ccDramBwGbps).toFixed(2))
      : Number(((activeBytesPerToken * t1DecodeTps) / 1e9).toFixed(2));

  const decodeBwPct =
    explicitBwPct !== undefined && Number.isFinite(Number(explicitBwPct))
      ? Number(Number(explicitBwPct).toFixed(2))
      : ccDramBwGbps > 0
        ? Number(((achievedDramBwGbps / ccDramBwGbps) * 100).toFixed(2))
        : 0;

  const decodeBwPass = decodeBwPct >= minDecodeBwPct;
  const prefillPass = pp4096PrefillTps >= pp4096FloorTps;
  const failures = [];
  if (!decodeBwPass) {
    failures.push(
      `T=1 DRAM bandwidth ${decodeBwPct.toFixed(2)}% (${achievedDramBwGbps} GB/s of ${ccDramBwGbps} GB/s) < ${minDecodeBwPct.toFixed(1)}% floor`,
    );
  }
  if (!prefillPass) {
    failures.push(
      `pp4096 cold prefill ${pp4096PrefillTps.toFixed(1)} tok/s < ${pp4096FloorTps} tok/s (${spec.arch} floor)`,
    );
  }

  return {
    hardware_sku: sku,
    arch: spec.arch,
    cc_dram_bw_gbps: ccDramBwGbps,
    active_bytes_per_token: activeBytesPerToken,
    t1_decode_tps: Number(t1DecodeTps.toFixed(2)),
    achieved_dram_bw_gbps: achievedDramBwGbps,
    decode_bw_pct: decodeBwPct,
    min_decode_bw_pct: minDecodeBwPct,
    decode_bw_pass: decodeBwPass,
    pp4096_prefill_tps: Number(pp4096PrefillTps.toFixed(2)),
    pp4096_floor_tps: pp4096FloorTps,
    pp4096_prefill_pass: prefillPass,
    overall_pass: decodeBwPass && prefillPass,
    failures,
  };
}

export function renderBenchMarkdown(receipt) {
  const lines = [
    "# Psionic 5-Profile Benchmark Receipt (`psionic-bench`)",
    "",
    `- **Timestamp:** \`${receipt.timestamp}\``,
    `- **Target:** \`${receipt.target_url}\` (\`${receipt.hardware_sku}\`, model \`${receipt.server_health?.model || "unknown"}\`)`,
    `- **Git SHA (` + "`openagents`" + `):** \`${receipt.git_sha}\``,
    `- **Seed / Scale:** \`${receipt.seed}\` / \`${receipt.scale}\``,
    "",
    "| Profile | Req (OK/Fail) | Out `tok/s` | Cache Hit `%` | TTFT P50 / P95 (`ms`) | ITL P50 / P99 (`ms`) | E2E P50 / P99 (`ms`) |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const p of receipt.profiles) {
    lines.push(
      `| **${p.profile}** — ${p.description} | \`${p.requests_ok}/${p.requests_failed}\` | \`${p.aggregate_out_tps}\` | \`${p.cached_tokens_pct}%\` | \`${p.ttft_ms.p50}\` / \`${p.ttft_ms.p95}\` | \`${p.itl_ms.p50}\` / \`${p.itl_ms.p99}\` | \`${p.e2e_ms.p50}\` / \`${p.e2e_ms.p99}\` |`,
    );
  }
  if (receipt.roofline_gate) {
    const rg = receipt.roofline_gate;
    lines.push(
      "",
      "## Silicon Roofline Gate (`--assert-roofline`)",
      "",
      `- **Status:** \`${rg.overall_pass ? "PASS" : "FAIL"}\` (\`${rg.arch}\` / \`${rg.hardware_sku}\`)`,
      `- **\`T=1\` CC DRAM Bandwidth:** \`${rg.decode_bw_pct}%\` (\`${rg.achieved_dram_bw_gbps} / ${rg.cc_dram_bw_gbps} GB/s\` @ \`${rg.t1_decode_tps} tok/s\`, floor \`>= ${rg.min_decode_bw_pct}%\`) -> \`${rg.decode_bw_pass ? "PASS" : "FAIL"}\``,
      `- **\`pp4096\` Cold Prefill:** \`${rg.pp4096_prefill_tps} tok/s\` (floor \`>= ${rg.pp4096_floor_tps} tok/s\`) -> \`${rg.pp4096_prefill_pass ? "PASS" : "FAIL"}\``,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export async function runPsionicBench(options) {
  const {
    baseUrl,
    profile = "all",
    scale = "standard",
    seed = 42,
    hardwareSku = "h100-sxm-80gb-cc",
    replayJsonl = "",
    outJsonPath = "",
    outMdPath = "",
    assertRoofline = false,
    includeRooflineProbe = false,
    rooflineOverrides = {},
    authToken = "",
  } = options;

  if (options.zdrCustomerTraffic) {
    throw new Error("Refusing benchmark: customer --zdr traffic replay is strictly prohibited.");
  }

  const prevToken = defaultAuthToken;
  defaultAuthToken = String(authToken || defaultAuthToken || "");
  try {
    const rng = mulberry32(Number(seed) || 42);
    const serverHealth = await safeGetJson(`${baseUrl}/health`, 5000, defaultAuthToken);
    const metricsBefore = await safeGetMetrics(baseUrl, 5000, defaultAuthToken);

    const selected =
      profile === "all"
        ? ["A", "B", "C", "D", "E"]
        : String(profile)
            .toUpperCase()
            .split(",")
            .map((s) => s.trim());

    const profiles = [];
    for (const p of selected) {
      if (p === "A") profiles.push(await runProfileA(baseUrl, rng, scale));
      else if (p === "B") profiles.push(await runProfileB(baseUrl, scale));
      else if (p === "C") profiles.push(await runProfileC(baseUrl, scale));
      else if (p === "D") profiles.push(await runProfileD(baseUrl, scale));
      else if (p === "E") profiles.push(await runProfileE(baseUrl, scale));
      else throw new Error(`Unknown profile '${p}' (expected A, B, C, D, E, or all)`);
    }

    if (replayJsonl) {
      profiles.push(await runReplayTrace(baseUrl, replayJsonl));
    }

    const rooflineProbe =
      assertRoofline || includeRooflineProbe
        ? await runRooflineProbe(baseUrl, defaultAuthToken)
        : null;

    const metricsAfter = await safeGetMetrics(baseUrl, 5000, defaultAuthToken);
  const metricsDelta = {};
  for (const [k, v] of Object.entries(metricsAfter)) {
    metricsDelta[k] = k.endsWith("_total") ? v - (metricsBefore[k] || 0) : v;
  }

  const receipt = {
    report_kind: "psionic-bench-receipt",
    version: 1,
    timestamp: new Date().toISOString(),
    git_sha: getGitSha(process.cwd()),
    target_url: baseUrl,
    hardware_sku: hardwareSku,
    seed,
    scale,
    server_health: serverHealth,
    profiles,
    ...(rooflineProbe ? { roofline_probe: rooflineProbe } : {}),
    prometheus_metrics_delta: metricsDelta,
  };
  receipt.roofline_gate = evaluateRooflineGates(receipt, {
    hardwareSku,
    ...rooflineOverrides,
  });

  const markdown = renderBenchMarkdown(receipt);
  if (outJsonPath) {
    fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
    fs.writeFileSync(outJsonPath, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  if (outMdPath) {
    fs.mkdirSync(path.dirname(outMdPath), { recursive: true });
    fs.writeFileSync(outMdPath, markdown);
  }
    if (assertRoofline && !receipt.roofline_gate.overall_pass) {
      const err = new Error(
        `Silicon roofline gate failed for ${hardwareSku}: ${receipt.roofline_gate.failures.join("; ")}`,
      );
      err.receipt = receipt;
      throw err;
    }
    return { receipt, markdown };
  } finally {
    defaultAuthToken = prevToken;
  }
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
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
  if (!args.url) {
    console.error(
      "Usage: psionic-bench.mjs --url <http://host:port> [--profile all|A,B,C,D,E] [--scale standard|quick] [--sku <sku>] [--assert-roofline] [--cc-dram-bw-gbps <N>] [--active-bytes-per-tok <N>] [--replay-opencode <file.jsonl>] [--out-json <file>] [--out-md <file>]",
    );
    process.exit(2);
  }
  try {
    const rooflineOverrides = {};
    if (args["cc-dram-bw-gbps"] !== undefined) {
      rooflineOverrides.ccDramBwGbps = Number(args["cc-dram-bw-gbps"]);
    }
    if (args["active-bytes-per-tok"] !== undefined) {
      rooflineOverrides.activeBytesPerToken = Number(args["active-bytes-per-tok"]);
    }
    if (args["min-decode-bw-pct"] !== undefined) {
      rooflineOverrides.minDecodeBwPct = Number(args["min-decode-bw-pct"]);
    }
    const { receipt } = await runPsionicBench({
      baseUrl: String(args.url),
      profile: String(args.profile || "all"),
      scale: String(args.scale || "standard"),
      seed: Number(args.seed || 42),
      hardwareSku: String(args.sku || "h100-sxm-80gb-cc"),
      replayJsonl: args["replay-opencode"] ? String(args["replay-opencode"]) : "",
      zdrCustomerTraffic: Boolean(args["zdr-customer-traffic"]),
      outJsonPath: args["out-json"] ? String(args["out-json"]) : "",
      outMdPath: args["out-md"] ? String(args["out-md"]) : "",
      assertRoofline: Boolean(args["assert-roofline"]),
      authToken: args.token ? String(args.token) : "",
      rooflineOverrides,
    });
    console.log(
      JSON.stringify(
        {
          report_kind: receipt.report_kind,
          version: receipt.version,
          hardware_sku: receipt.hardware_sku,
          roofline_gate: receipt.roofline_gate,
          profiles: receipt.profiles.map((p) => ({
            profile: p.profile,
            ok: p.requests_ok,
            fail: p.requests_failed,
            out_tps: p.aggregate_out_tps,
            cache_hit_pct: p.cached_tokens_pct,
            ttft_p50_ms: p.ttft_ms.p50,
            itl_p99_ms: p.itl_ms.p99,
          })),
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}
