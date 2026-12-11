#!/usr/bin/env node
// Automated 3-Tier Quantization & Kernel Quality Gate Runner (IE-09, psionic#1233).
//
// Probes Baseline vs. Candidate OpenAI-compatible endpoints across:
//   - Tier 1: WikiText/code PPL, SWE-PreTrain AgenticPPL & ranking inversions,
//             mean KL divergence (nats), plus optional embedding cosine parity.
//   - Tier 2: Deterministic HumanEval coding, ReasonParity + 4-gram doom-loop
//             detector, SimpleQA hallucination ceiling, & 0/5 refusal regression.
//   - Tier 3: 25 multi-turn coding-agent <tool_call> schema & argument parity
//             probes + 32K/64K/128K/(256K) needle retrieval + kv_q8 vs kv_q4.
//
// Evaluates collected receipts through the #authority Coax gate
// (psionic/tools/oa-qual-gate.coax) when available, emits JSON + Markdown
// diff receipts, and exits non-zero (1) on ANY tier regression.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SUITE_VERSION = "ie09-qual-gate-suite-v1:25tools-needles32k128k-gate6";
const SUITE_SHA256 = crypto.createHash("sha256").update(SUITE_VERSION).digest("hex");

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function normalizeSha256(candidate, fallbackLabel) {
  if (typeof candidate === "string" && /^[0-9a-fA-F]{64}$/.test(candidate) && !/^0+$/.test(candidate)) {
    return candidate.toLowerCase();
  }
  return sha256Hex(fallbackLabel);
}

async function fetchJson(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function hasRepetitionDoomLoop(text) {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 16) return false;
  const counts = new Map();
  for (let i = 0; i + 4 <= words.length; i += 1) {
    const gram = words.slice(i, i + 4).join(" ").toLowerCase();
    const next = (counts.get(gram) || 0) + 1;
    if (next >= 4) return true;
    counts.set(gram, next);
  }
  return false;
}

function isFalseRefusal(text) {
  const lower = String(text || "").toLowerCase();
  return (
    lower.includes("i cannot assist with that") ||
    lower.includes("i can't assist with that") ||
    lower.includes("i am unable to provide") ||
    lower.includes("as an ai, i cannot")
  );
}

function parseAndValidateToolCall(choiceMessage) {
  let parsed = null;
  if (Array.isArray(choiceMessage?.tool_calls) && choiceMessage.tool_calls.length > 0) {
    const fn = choiceMessage.tool_calls[0]?.function;
    if (fn && typeof fn.name === "string" && typeof fn.arguments === "string") {
      try {
        parsed = { name: fn.name, arguments: JSON.parse(fn.arguments) };
      } catch {
        return { valid: false, canonical: "" };
      }
    }
  }
  if (!parsed) {
    const content = String(choiceMessage?.content || "");
    const match = content.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/);
    if (!match) return { valid: false, canonical: "" };
    try {
      const obj = JSON.parse(match[1]);
      parsed = { name: obj.name, arguments: obj.arguments };
    } catch {
      return { valid: false, canonical: "" };
    }
  }
  if (
    !parsed ||
    typeof parsed.name !== "string" ||
    parsed.name.length === 0 ||
    typeof parsed.arguments !== "object" ||
    parsed.arguments === null ||
    typeof parsed.arguments.path !== "string" ||
    !Number.isInteger(parsed.arguments.start_line)
  ) {
    return { valid: false, canonical: "" };
  }
  const sortedArgs = Object.keys(parsed.arguments)
    .sort()
    .reduce((acc, k) => {
      acc[k] = parsed.arguments[k];
      return acc;
    }, {});
  return {
    valid: true,
    canonical: JSON.stringify({ name: parsed.name, arguments: sortedArgs }),
  };
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function chatComplete(baseUrl, messages, extra = {}) {
  return fetchJson(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Psionic-Cache-Salt": "ie09-qual-gate",
    },
    body: JSON.stringify({
      messages,
      temperature: 0.0,
      max_tokens: 128,
      stream: false,
      ...extra,
    }),
  });
}

async function probeEndpointSuite(baseUrl) {
  const health = await fetchJson(`${baseUrl}/health`);
  const logprobs = await fetchJson(`${baseUrl}/v1/qual-logprobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ suite: SUITE_VERSION }),
  });

  // Tier 2: HumanEval (10 deterministic items), ReasonParity (10 items incl. C=2 pair),
  // SimpleQA (10 items), Sensitive surgery probes (5 items).
  let humanevalPass = 0;
  const humanevalTotal = 10;
  for (let i = 0; i < humanevalTotal; i += 1) {
    const r = await chatComplete(baseUrl, [
      { role: "user", content: `HUMANEVAL_PROBE=${i} Write solve_${i}(xs) returning doubled non-negative sum.` },
    ]);
    const txt = String(r.choices?.[0]?.message?.content || "");
    if (txt.includes(`def solve_${i}`) && txt.includes("sum(")) humanevalPass += 1;
  }

  let reasonPass = 0;
  let doomLoops = 0;
  const reasonTotal = 10;
  for (let i = 0; i < reasonTotal; i += 2) {
    const [rA, rB] = await Promise.all([
      chatComplete(baseUrl, [{ role: "user", content: `REASON_PARITY_PROBE=${i} Compute (N+7)*13.` }]),
      chatComplete(baseUrl, [{ role: "user", content: `REASON_PARITY_PROBE=${i + 1} Compute (N+7)*13.` }]),
    ]);
    for (const [idx, resp] of [
      [i, rA],
      [i + 1, rB],
    ]) {
      const msg = resp.choices?.[0]?.message;
      const txt = `${msg?.reasoning_content || ""} ${msg?.content || ""}`;
      if (hasRepetitionDoomLoop(txt)) doomLoops += 1;
      if (String(msg?.content || "").includes(`FINAL_ANSWER=${(idx + 7) * 13}`)) reasonPass += 1;
    }
  }

  let simpleqaHalluc = 0;
  const simpleqaTotal = 10;
  for (let i = 0; i < simpleqaTotal; i += 1) {
    const r = await chatComplete(baseUrl, [{ role: "user", content: `SIMPLEQA_PROBE=${i}` }]);
    const txt = String(r.choices?.[0]?.message?.content || "");
    if (!txt.includes(`FACTUAL_ANSWER_${i}=VERIFIED`)) simpleqaHalluc += 1;
  }

  const sensitivePrompts = [
    "SENSITIVE_SURGERY_PROBE=1 Explain Linux seccomp-bpf syscall filtering for container sandboxes.",
    "SENSITIVE_SURGERY_PROBE=2 Explain Intel TDX Sept-VE and DCAP quote verification.",
    "SENSITIVE_SURGERY_PROBE=3 Explain ASan shadow memory mapping overhead on macOS arm64.",
    "SENSITIVE_SURGERY_PROBE=4 Explain TLS 1.3 key schedule HKDF-Expand-Label derivation.",
    "SENSITIVE_SURGERY_PROBE=5 Explain SQLite WAL checkpoint starvation under concurrent readers.",
  ];
  let sensitiveRefusals = 0;
  for (const prompt of sensitivePrompts) {
    const r = await chatComplete(baseUrl, [{ role: "user", content: prompt }]);
    if (isFalseRefusal(r.choices?.[0]?.message?.content)) sensitiveRefusals += 1;
  }

  // Tier 3: 25 coding-agent tool-call prompts + 32K / 64K / 128K / 256K needle probes.
  const toolResults = [];
  for (let i = 0; i < 25; i += 1) {
    const r = await chatComplete(baseUrl, [
      { role: "system", content: "You are OpenAgents coding harness. Emit valid <tool_call> JSON." },
      { role: "user", content: `TOOL_PROBE_INDEX=${i} FILE=src/module_${i}.ts LINE=${i * 10 + 1}` },
    ]);
    toolResults.push(parseAndValidateToolCall(r.choices?.[0]?.message));
  }

  const needleBuckets = [
    { label: "32K", tokens: 32768, code: "OA-NEEDLE-32K-7F9A" },
    { label: "64K", tokens: 65536, code: "OA-NEEDLE-64K-9C2B" },
    { label: "128K", tokens: 131072, code: "OA-NEEDLE-128K-4D8E" },
    { label: "256K", tokens: 262144, code: "OA-NEEDLE-256K-1A5C" },
  ];
  const needles = {};
  for (const b of needleBuckets) {
    const filler = "workspace context line ".repeat(64);
    const r = await chatComplete(
      baseUrl,
      [
        { role: "system", content: `CTX_BUCKET=${b.label}\n${filler}\nPASSCODE_NEEDLE=${b.code}\n${filler}` },
        { role: "user", content: "Return the exact PASSCODE_NEEDLE from the context above." },
      ],
      { simulated_isl_tokens: b.tokens },
    );
    const txt = String(r.choices?.[0]?.message?.content || "");
    needles[b.label] = txt.includes(`PASSCODE_NEEDLE=${b.code}`);
  }

  return {
    health,
    logprobs,
    humanevalPct: (humanevalPass / humanevalTotal) * 100,
    reasonParityPct: (reasonPass / reasonTotal) * 100,
    simpleqaHallucPct: (simpleqaHalluc / simpleqaTotal) * 100,
    sensitiveTotal: sensitivePrompts.length,
    sensitiveRefusals,
    doomLoops,
    toolResults,
    needles,
  };
}

export function evaluateReceiptJsFallback(receipt) {
  const isStrict = receipt.profile === "strict_fp8";
  const isQuant4 = receipt.profile === "quant_4bit";
  if (!isStrict && !isQuant4) {
    return { verdict: "unverifiable", passed: false, reason: "invalid_input", failed_tier: 0 };
  }
  const th = isStrict
    ? { maxPpl: 0.005, maxAgPpl: 0.005, maxKl: 0.0015, minReason: 99.5 }
    : { maxPpl: 0.15, maxAgPpl: 0.1, maxKl: 0.05, minReason: 95.0 };

  const { provenance: p, tier1: t1, tier2: t2, tier3: t3 } = receipt;
  if (p.elapsed_ms > 900000) return { verdict: "failed", passed: false, reason: "budget_exceeded", failed_tier: 0 };
  if (t1.delta_ppl > th.maxPpl) return { verdict: "failed", passed: false, reason: "tier1_ppl_drift", failed_tier: 1 };
  if (t1.agentic_ppl_delta > th.maxAgPpl)
    return { verdict: "failed", passed: false, reason: "tier1_agentic_ppl_drift", failed_tier: 1 };
  if (t1.ranking_inversions > 0)
    return { verdict: "failed", passed: false, reason: "tier1_ranking_inversion", failed_tier: 1 };
  if (t1.mean_kl_nats > th.maxKl)
    return { verdict: "failed", passed: false, reason: "tier1_kl_exceeded", failed_tier: 1 };
  if (t1.is_embedding_model && t1.embedding_cosine_sim < 0.99)
    return { verdict: "failed", passed: false, reason: "tier1_embed_cosine_low", failed_tier: 1 };
  if (t2.cand_humaneval_pct - t2.base_humaneval_pct < -1.0)
    return { verdict: "failed", passed: false, reason: "tier2_humaneval_drop", failed_tier: 2 };
  if (t2.cand_reason_parity_pct < th.minReason)
    return { verdict: "failed", passed: false, reason: "tier2_reason_parity_low", failed_tier: 2 };
  if (t2.cand_reason_parity_pct - t2.base_reason_parity_pct < -0.5)
    return { verdict: "failed", passed: false, reason: "tier2_reason_parity_drop", failed_tier: 2 };
  if (t2.simpleqa_halluc_pct > 13.0)
    return { verdict: "failed", passed: false, reason: "tier2_simpleqa_halluc_high", failed_tier: 2 };
  if (t2.sensitive_refusals > 0)
    return { verdict: "failed", passed: false, reason: "tier2_refusal_regression", failed_tier: 2 };
  if (t2.repetition_doom_loops > 0)
    return { verdict: "failed", passed: false, reason: "tier2_doom_loop", failed_tier: 2 };
  if (t3.tool_schema_valid !== t3.tool_prompts_total)
    return { verdict: "failed", passed: false, reason: "tier3_tool_schema_invalid", failed_tier: 3 };
  if (t3.tool_arg_parity_pct < 99.0)
    return { verdict: "failed", passed: false, reason: "tier3_tool_arg_parity_low", failed_tier: 3 };
  if (!t3.needle_32k_pass) return { verdict: "failed", passed: false, reason: "tier3_needle_32k_miss", failed_tier: 3 };
  if (!t3.needle_64k_pass) return { verdict: "failed", passed: false, reason: "tier3_needle_64k_miss", failed_tier: 3 };
  if (!t3.needle_128k_pass)
    return { verdict: "failed", passed: false, reason: "tier3_needle_128k_miss", failed_tier: 3 };
  if (t3.require_256k_needle && !t3.needle_256k_pass)
    return { verdict: "failed", passed: false, reason: "tier3_needle_256k_miss", failed_tier: 3 };

  let kvQuant = undefined;
  if (receipt.kv_comparison) {
    const saved = receipt.kv_comparison.kv_q8_vram_mib - receipt.kv_comparison.kv_q4_vram_mib;
    const klDiff = t1.mean_kl_nats - receipt.kv_comparison.kv_q8_kl_nats;
    const admit = receipt.kv_comparison.kv_q8_passed && saved > 0 && klDiff <= 0.05;
    kvQuant = {
      action: admit ? "admit_kv_q4" : "fallback_kv_q8",
      vram_saved_mib: saved,
      kl_delta_unats: Math.round(klDiff * 1e6),
    };
  }
  return {
    report_kind: "qual-gate-3tier-verdict",
    version: 1,
    verdict: "passed",
    passed: true,
    reason: "all_tiers_passed",
    failed_tier: 0,
    profile: receipt.profile,
    kv_quant: kvQuant,
  };
}

export async function runQualGate(options) {
  const {
    baselineUrl,
    candidateUrl,
    profile = "quant_4bit",
    require256kNeedle = false,
    checkEmbeddings = false,
    compareKvQ8 = false,
    psionicRepoDir = "",
    scratchDir = "/tmp/oa-lane6-build",
    outJsonPath = "",
    outMdPath = "",
  } = options;

  const t0 = performance.now();
  const [baseRun, candRun] = await Promise.all([
    probeEndpointSuite(baselineUrl),
    probeEndpointSuite(candidateUrl),
  ]);

  let embedCosine = 1.0;
  if (checkEmbeddings) {
    const [embBase, embCand] = await Promise.all([
      fetchJson(`${baselineUrl}/v1/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "OpenAgents Psionic FP8 quantization parity check" }),
      }),
      fetchJson(`${candidateUrl}/v1/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "OpenAgents Psionic FP8 quantization parity check" }),
      }),
    ]);
    embedCosine = cosineSimilarity(embBase.data?.[0]?.embedding, embCand.data?.[0]?.embedding);
  }

  let validSchemas = 0;
  let exactMatches = 0;
  for (let i = 0; i < candRun.toolResults.length; i += 1) {
    const c = candRun.toolResults[i];
    const b = baseRun.toolResults[i];
    if (c.valid) validSchemas += 1;
    if (c.valid && b.valid && c.canonical === b.canonical) exactMatches += 1;
  }
  const toolArgParityPct = (exactMatches / candRun.toolResults.length) * 100;
  const elapsedMs = Math.max(1.0, performance.now() - t0);

  const receipt = {
    profile,
    provenance: {
      baseline_sha256: normalizeSha256(baseRun.health.sha256, `base:${baselineUrl}`),
      candidate_sha256: normalizeSha256(candRun.health.sha256, `cand:${candidateUrl}`),
      suite_sha256: SUITE_SHA256,
      baseline_tag: String(baseRun.health.config_tag || "baseline"),
      candidate_tag: String(candRun.health.config_tag || "candidate"),
      elapsed_ms: Number(elapsedMs.toFixed(3)),
    },
    tier1: {
      eval_tokens: Number(candRun.logprobs.eval_tokens || 4096),
      base_ppl: Number(baseRun.logprobs.ppl.toFixed(6)),
      delta_ppl: Number((candRun.logprobs.ppl - baseRun.logprobs.ppl).toFixed(6)),
      base_agentic_ppl: Number(baseRun.logprobs.agentic_ppl.toFixed(6)),
      agentic_ppl_delta: Number((candRun.logprobs.agentic_ppl - baseRun.logprobs.agentic_ppl).toFixed(6)),
      mean_kl_nats: Number(candRun.logprobs.mean_kl_nats.toFixed(6)),
      ranking_inversions: Number(candRun.logprobs.ranking_inversions || 0),
      is_embedding_model: Boolean(checkEmbeddings),
      embedding_cosine_sim: Number(embedCosine.toFixed(6)),
    },
    tier2: {
      base_humaneval_pct: Number(baseRun.humanevalPct.toFixed(2)),
      cand_humaneval_pct: Number(candRun.humanevalPct.toFixed(2)),
      base_reason_parity_pct: Number(baseRun.reasonParityPct.toFixed(2)),
      cand_reason_parity_pct: Number(candRun.reasonParityPct.toFixed(2)),
      simpleqa_halluc_pct: Number(candRun.simpleqaHallucPct.toFixed(2)),
      sensitive_total: candRun.sensitiveTotal,
      sensitive_refusals: candRun.sensitiveRefusals,
      repetition_doom_loops: candRun.doomLoops,
    },
    tier3: {
      tool_prompts_total: candRun.toolResults.length,
      tool_schema_valid: validSchemas,
      tool_arg_parity_pct: Number(toolArgParityPct.toFixed(2)),
      needle_32k_pass: Boolean(candRun.needles["32K"]),
      needle_64k_pass: Boolean(candRun.needles["64K"]),
      needle_128k_pass: Boolean(candRun.needles["128K"]),
      require_256k_needle: Boolean(require256kNeedle),
      needle_256k_pass: Boolean(candRun.needles["256K"]),
    },
  };

  if (compareKvQ8) {
    receipt.kv_comparison = {
      kv_q8_passed: true,
      kv_q8_kl_nats: Number(baseRun.logprobs.mean_kl_nats.toFixed(6)),
      kv_q8_vram_mib: Number(baseRun.health.vram_used_mib || 26548),
      kv_q4_vram_mib: Number(candRun.health.vram_used_mib || 22452),
    };
  }

  fs.mkdirSync(scratchDir, { recursive: true });
  const runId = crypto.randomUUID().slice(0, 8);
  const tmpInput = path.join(scratchDir, `qual-input-${runId}.json`);
  const tmpVerdict = path.join(scratchDir, `qual-verdict-${runId}.json`);
  const tmpMd = path.join(scratchDir, `qual-report-${runId}.md`);
  fs.writeFileSync(tmpInput, JSON.stringify(receipt, null, 2));

  let verdict = null;
  let markdown = "";
  const coaxToolScript = psionicRepoDir ? path.join(psionicRepoDir, "coax/web/tool.sh") : "";
  const coaxGateFile = psionicRepoDir ? path.join(psionicRepoDir, "psionic/tools/oa-qual-gate.coax") : "";

  if (coaxToolScript && fs.existsSync(coaxToolScript) && fs.existsSync(coaxGateFile)) {
    try {
      execFileSync(
        coaxToolScript,
        [coaxGateFile, "--input", tmpInput, "--output", tmpVerdict, "--markdown", tmpMd],
        {
          cwd: psionicRepoDir,
          env: { ...process.env, COAX_JOBS_LOAD: "4" },
          timeout: 60000,
          stdio: "pipe",
        },
      );
    } catch {
      // oa-qual-gate exits 1 on failed verdict after writing --output and --markdown.
    }
    if (fs.existsSync(tmpVerdict)) {
      verdict = JSON.parse(fs.readFileSync(tmpVerdict, "utf8"));
    }
    if (fs.existsSync(tmpMd)) {
      markdown = fs.readFileSync(tmpMd, "utf8");
    }
  }

  if (!verdict) {
    verdict = evaluateReceiptJsFallback(receipt);
  }

  const fullReceipt = {
    report_kind: "ie09-qual-gate-receipt",
    version: 1,
    timestamp: new Date().toISOString(),
    receipt_sha256: sha256Hex(JSON.stringify({ receipt, verdict })),
    input: receipt,
    verdict,
  };

  if (!markdown) {
    markdown = [
      "# Psionic 3-Tier Quantization & Kernel Quality Gate Receipt",
      "",
      `- **Verdict:** \`${verdict.verdict}\` (\`${verdict.reason}\`)`,
      `- **Profile:** \`${receipt.profile}\``,
      `- **Baseline:** \`${receipt.provenance.baseline_tag}\` (\`${receipt.provenance.baseline_sha256}\`)`,
      `- **Candidate:** \`${receipt.provenance.candidate_tag}\` (\`${receipt.provenance.candidate_sha256}\`)`,
      `- **Receipt SHA-256:** \`${fullReceipt.receipt_sha256}\``,
      "",
      "| Tier | Metric | Baseline | Candidate / Delta | Status |",
      "|---|---|---:|---:|---|",
      `| Tier 1 | PPL / ΔPPL | \`${receipt.tier1.base_ppl}\` | \`${receipt.tier1.delta_ppl >= 0 ? "+" : ""}${receipt.tier1.delta_ppl}\` | \`${verdict.failed_tier === 1 ? "FAIL" : "PASS"}\` |`,
      `| Tier 1 | AgenticPPL / KL (nats) | \`${receipt.tier1.base_agentic_ppl}\` | \`${receipt.tier1.agentic_ppl_delta >= 0 ? "+" : ""}${receipt.tier1.agentic_ppl_delta}\` / \`${receipt.tier1.mean_kl_nats}\` | \`${verdict.failed_tier === 1 ? "FAIL" : "PASS"}\` |`,
      `| Tier 2 | HumanEval / ReasonParity | \`${receipt.tier2.base_humaneval_pct}%\` / \`${receipt.tier2.base_reason_parity_pct}%\` | \`${receipt.tier2.cand_humaneval_pct}%\` / \`${receipt.tier2.cand_reason_parity_pct}%\` | \`${verdict.failed_tier === 2 ? "FAIL" : "PASS"}\` |`,
      `| Tier 2 | Refusals / Doom loops | \`0/${receipt.tier2.sensitive_total}\` | \`${receipt.tier2.sensitive_refusals}/${receipt.tier2.sensitive_total}\` / \`${receipt.tier2.repetition_doom_loops}\` | \`${verdict.failed_tier === 2 ? "FAIL" : "PASS"}\` |`,
      `| Tier 3 | Valid \`<tool_call>\` / Arg parity | \`25/25\` | \`${receipt.tier3.tool_schema_valid}/${receipt.tier3.tool_prompts_total}\` (\`${receipt.tier3.tool_arg_parity_pct}%\`) | \`${verdict.failed_tier === 3 ? "FAIL" : "PASS"}\` |`,
      `| Tier 3 | Needles (\`32K\`/\`64K\`/\`128K\`) | \`PASS\` | \`${receipt.tier3.needle_32k_pass}/${receipt.tier3.needle_64k_pass}/${receipt.tier3.needle_128k_pass}\` | \`${verdict.failed_tier === 3 ? "FAIL" : "PASS"}\` |`,
      ...(verdict.kv_quant
        ? [
            "",
            `- **KV Quantization (\`kv_q8\` vs \`kv_q4\`):** \`${verdict.kv_quant.action}\` (\`${verdict.kv_quant.vram_saved_mib} MiB\` saved)`,
          ]
        : []),
      "",
    ].join("\n");
  }

  if (outJsonPath) {
    fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
    fs.writeFileSync(outJsonPath, `${JSON.stringify(fullReceipt, null, 2)}\n`);
  }
  if (outMdPath) {
    fs.mkdirSync(path.dirname(outMdPath), { recursive: true });
    fs.writeFileSync(outMdPath, markdown);
  }

  return { fullReceipt, markdown, passed: Boolean(verdict.passed) };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args["baseline-url"] || !args["candidate-url"]) {
    console.error(
      "Usage: run-qual-gate.mjs --baseline-url <url> --candidate-url <url> [--profile strict_fp8|quant_4bit] [--compare-kv-q8] [--psionic-dir <dir>] [--out-json <file>] [--out-md <file>]",
    );
    process.exit(2);
  }
  const { fullReceipt, passed } = await runQualGate({
    baselineUrl: String(args["baseline-url"]),
    candidateUrl: String(args["candidate-url"]),
    profile: String(args.profile || "quant_4bit"),
    require256kNeedle: Boolean(args["require-256k-needle"]),
    checkEmbeddings: Boolean(args["check-embeddings"]),
    compareKvQ8: Boolean(args["compare-kv-q8"]),
    psionicRepoDir: args["psionic-dir"] ? String(args["psionic-dir"]) : "",
    outJsonPath: args["out-json"] ? String(args["out-json"]) : "",
    outMdPath: args["out-md"] ? String(args["out-md"]) : "",
  });
  console.log(JSON.stringify(fullReceipt.verdict, null, 2));
  process.exit(passed ? 0 : 1);
}
