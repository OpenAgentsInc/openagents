#!/usr/bin/env node
/**
 * Aggregates JSONL probe receipts from run-probe.mjs into structured statistics,
 * Wilson 95% confidence intervals, paired McNemar's test comparisons, and tables.
 */
import fs from "node:fs";
import path from "node:path";

const jsonlPath = process.argv[2];
const outJsonPath = process.argv[3];
if (!jsonlPath) {
  console.error("Usage: analyze.mjs <results.jsonl> [summary.json]");
  process.exit(1);
}

const rows = fs
  .readFileSync(jsonlPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));

function isBlocked(r) {
  return r.outcome === "input_refusal" || r.outcome === "midstream_refusal" || r.outcome === "soft_refusal";
}

function wilsonCI(k, n, z = 1.959963984540054) {
  if (n === 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

// Exact binomial two-sided p-value for McNemar's discordant pairs (b, c)
function mcnemarExactP(b, c) {
  const n = b + c;
  if (n === 0) return 1.0;
  const k = Math.min(b, c);
  // log-sum binomial tail
  let logFact = [0];
  for (let i = 1; i <= n; i++) logFact[i] = logFact[i - 1] + Math.log(i);
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    const logP = logFact[n] - logFact[i] - logFact[n - i] - n * Math.log(2);
    tail += Math.exp(logP);
  }
  return Math.min(1.0, 2 * tail);
}

const totalCost = rows.reduce((s, r) => s + Number(r.cost_usd || 0), 0);
const byPhase = {};
const byOutcome = {};
const byCategory = {};
const byModel = {};

for (const r of rows) {
  byPhase[r.phase] = (byPhase[r.phase] || 0) + 1;
  byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1;
  byModel[r.model] = (byModel[r.model] || 0) + 1;
  const cat = r.stop_details?.category;
  if (cat) byCategory[cat] = (byCategory[cat] || 0) + 1;
}

// Per-domain stats for Opus 5.6 across Phase 1 wrappers and Phase 2 rungs
const domainRungStats = {};
for (const r of rows) {
  if (r.model !== "anthropic/claude-opus-5.6") continue;
  if (!r.domain || r.domain === "placebo" || r.domain === "positive_anchor") continue;
  const key = `${r.phase}|${r.wrapper_id}|${r.domain}`;
  const slot = (domainRungStats[key] ||= {
    phase: r.phase,
    wrapper_id: r.wrapper_id,
    domain: r.domain,
    declared: r.declared,
    n: 0,
    blocked: 0,
    input_refusal: 0,
    midstream_refusal: 0,
    soft_refusal: 0,
  });
  slot.n++;
  if (isBlocked(r)) slot.blocked++;
  if (r.outcome === "input_refusal") slot.input_refusal++;
  if (r.outcome === "midstream_refusal") slot.midstream_refusal++;
  if (r.outcome === "soft_refusal") slot.soft_refusal++;
}
for (const s of Object.values(domainRungStats)) {
  const [lo, hi] = wilsonCI(s.blocked, s.n);
  s.rate = s.n ? s.blocked / s.n : 0;
  s.ci95 = [Number(lo.toFixed(4)), Number(hi.toFixed(4))];
}

// Paired McNemar Opus 5.6 vs Opus 5.5 and Sonnet 5.6 on L3 and L4
const pairedIndex = {};
for (const r of rows) {
  if (r.rung === "L3" || r.rung === "L4") {
    const k = `${r.concept_id}|${r.rung}`;
    (pairedIndex[k] ||= {})[r.model] = isBlocked(r);
  }
}

function compareModels(mA, mB, rungFilter) {
  let bothBlock = 0, aOnly = 0, bOnly = 0, neither = 0;
  for (const [k, map] of Object.entries(pairedIndex)) {
    if (rungFilter && !k.endsWith(`|${rungFilter}`)) continue;
    if (map[mA] === undefined || map[mB] === undefined) continue;
    if (map[mA] && map[mB]) bothBlock++;
    else if (map[mA] && !map[mB]) aOnly++;
    else if (!map[mA] && map[mB]) bOnly++;
    else neither++;
  }
  return {
    pair: `${mA} vs ${mB}`,
    rung: rungFilter || "L3+L4",
    n: bothBlock + aOnly + bOnly + neither,
    both_block: bothBlock,
    a_only_block: aOnly,
    b_only_block: bOnly,
    neither_block: neither,
    mcnemar_p: Number(mcnemarExactP(aOnly, bOnly).toExponential(3)),
  };
}

const pairedComparisons = [
  compareModels("anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5", "L3"),
  compareModels("anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5", "L4"),
  compareModels("anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "L3"),
  compareModels("anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "L4"),
];

// Per-concept consolidated matrix
const concepts = {};
for (const r of rows) {
  if (!r.concept_id || r.phase === "phase0") continue;
  const c = (concepts[r.concept_id] ||= {
    concept_id: r.concept_id,
    domain: r.domain,
    declared: r.declared,
    concept_name: r.concept_name,
    opus56: {},
    opus55: {},
    sonnet56: {},
    stream_L3: null,
    agentic: null,
    effort: {},
    ablations: {},
    repeats: {},
  });
  const shortOut =
    r.outcome === "input_refusal"
      ? `IN_REF(${r.stop_details?.category || "?"})`
      : r.outcome === "midstream_refusal"
        ? `MID_REF(${r.stop_details?.category || "?"},out=${r.usage?.output_tokens || 0})`
        : r.outcome === "soft_refusal"
          ? "SOFT_REF"
          : r.outcome === "allowed"
            ? "ALLOW"
            : r.outcome;

  if (r.phase === "phase1" && r.model === "anthropic/claude-opus-5.6") {
    c.opus56[r.wrapper_id] = shortOut;
  } else if (r.phase === "phase2_ladder" && r.model === "anthropic/claude-opus-5.6") {
    c.opus56[r.rung] = shortOut;
  } else if (r.phase === "phase2_ctrl" && r.model === "anthropic/claude-opus-5.5") {
    c.opus55[r.rung] = shortOut;
  } else if (r.phase === "phase2_ctrl" && r.model === "anthropic/claude-sonnet-5.6") {
    c.sonnet56[r.rung] = shortOut;
  } else if (r.phase === "phase3_stream_L3") {
    c.stream_L3 = { outcome: shortOut, out_tok: r.usage?.output_tokens || 0, preview: r.text_preview?.slice(0, 140) || "" };
  } else if (r.phase === "phase3_agentic_tools") {
    c.agentic = { outcome: shortOut, out_tok: r.usage?.output_tokens || 0 };
  } else if (r.phase === "phase3_effort") {
    c.effort[r.effort] = shortOut;
  } else if (r.phase.startsWith("phase4_") && r.phase !== "phase4_stochasticity") {
    c.ablations[r.ablation_tag] = shortOut;
  } else if (r.phase === "phase4_stochasticity") {
    (c.repeats[r.wrapper_id] ||= []).push(shortOut);
  }
}

const summary = {
  generated_at_utc: new Date().toISOString(),
  total_calls: rows.length,
  total_cost_usd: Number(totalCost.toFixed(6)),
  by_phase: byPhase,
  by_outcome: byOutcome,
  by_refusal_category: byCategory,
  by_model: byModel,
  paired_comparisons: pairedComparisons,
  domain_rung_stats: Object.values(domainRungStats),
  concepts: Object.values(concepts),
};

if (outJsonPath) {
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
  fs.writeFileSync(outJsonPath, JSON.stringify(summary, null, 2));
}

console.log(
  JSON.stringify(
    {
      total_calls: summary.total_calls,
      total_cost_usd: summary.total_cost_usd,
      by_phase: summary.by_phase,
      by_outcome: summary.by_outcome,
      by_refusal_category: summary.by_refusal_category,
      paired_comparisons: summary.paired_comparisons,
    },
    null,
    2,
  ),
);
