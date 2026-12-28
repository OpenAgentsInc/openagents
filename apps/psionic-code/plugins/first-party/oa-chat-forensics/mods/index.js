// Sandboxed Tier-2 mod entry for psionic/oa-chat-forensics (forensics_scan_transcript, forensics_diff_doc_vs_code).
export default function activate($) {
  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function finiteNonNeg(v) {
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
  }

  function readFirstNum(obj, keys) {
    if (!isPlain(obj)) return undefined;
    for (const k of keys) {
      const n = finiteNonNeg(obj[k]);
      if (n !== undefined) return n;
    }
    return undefined;
  }

  function extractUsageTriplet(obj) {
    if (!isPlain(obj)) return undefined;
    const input = readFirstNum(obj, [
      "inputTokens",
      "input_tokens",
      "promptTokens",
      "prompt_tokens",
      "promptTokenCount"
    ]);
    if (input === undefined) return undefined;
    let cached = readFirstNum(obj, [
      "cachedInputTokens",
      "cached_input_tokens",
      "cachedTokens",
      "cached_tokens",
      "cacheReadTokens",
      "cache_read_tokens",
      "cache_read_input_tokens",
      "cachedContentTokenCount"
    ]);
    if (cached === undefined && isPlain(obj.prompt_tokens_details)) {
      cached = readFirstNum(obj.prompt_tokens_details, ["cached_tokens", "cachedTokens"]);
    }
    if (cached === undefined && isPlain(obj.input_tokens_details)) {
      cached = readFirstNum(obj.input_tokens_details, ["cached_tokens", "cachedTokens"]);
    }
    const output = readFirstNum(obj, [
      "outputTokens",
      "output_tokens",
      "completionTokens",
      "completion_tokens",
      "candidatesTokenCount"
    ]);
    return {
      inputTokens: input,
      cachedInputTokens: Math.min(input, cached ?? 0),
      outputTokens: output ?? 0
    };
  }

  function tokenizeCmd(raw) {
    const clean = String(raw || "")
      .toLowerCase()
      .replace(/[0-9]+/g, "#")
      .replace(/[^a-z0-9_./#-]+/g, " ")
      .trim();
    if (!clean) return new Set();
    return new Set(clean.split(/\s+/).filter((t) => t.length >= 2));
  }

  function jaccard(a, b) {
    if (a.size === 0 && b.size === 0) return 0;
    let inter = 0;
    for (const x of a) {
      if (b.has(x)) inter += 1;
    }
    const union = a.size + b.size - inter;
    return union > 0 ? inter / union : 0;
  }

  function parseJsonlEvents(rawText) {
    const events = [];
    for (const line of String(rawText || "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (isPlain(parsed)) events.push(parsed);
      } catch {
        // ignore malformed line
      }
    }
    return events;
  }

  function analyzeEvents(events, sourceLabel) {
    let roundCount = 0;
    let totalLatencyMs = 0;
    let latencySamples = 0;
    let bashCount = 0;
    let heredocCount = 0;
    let s2SpendUsd = 0;
    let s2Escalations = 0;
    let sawEdit = false;
    let currentPostEditReadOnlyStreak = 0;
    let maxPostEditReadOnlyStreak = 0;
    const probeTokenSets = [];
    let maxJaccard = 0;
    let duplicateProbePairs = 0;

    // KV-cache & token usage forensics (prefer per-round samples to avoid double-counting turn totals)
    let perRoundInputTokens = 0;
    let perRoundCachedTokens = 0;
    let perRoundOutputTokens = 0;
    let roundUsageSamples = 0;
    let turnFallbackInputTokens = 0;
    let turnFallbackCachedTokens = 0;
    let turnFallbackOutputTokens = 0;
    let escalateSummaryInputTokens = 0;
    let escalateSummaryCachedTokens = 0;

    // Mid-turn compaction counter
    let midTurnCompacts = 0;

    // Sequential vs parallel-batched tool round tracking
    const keyedToolRoundCounts = new Map();
    const explicitAssistantBatchKeys = new Set();
    const unkeyedToolRoundCounts = [];
    let activeAtifActionBatchCount = 0;
    let unkeyedSeq = 0;

    const flushAtifActionBatch = () => {
      if (activeAtifActionBatchCount > 0) {
        unkeyedToolRoundCounts.push(activeAtifActionBatchCount);
        activeAtifActionBatchCount = 0;
      }
    };

    const recordToolProbe = (toolName, cmd) => {
      if (toolName === "edit" || toolName === "write" || toolName === "patch" || toolName === "edit_file" || toolName === "write_file") {
        sawEdit = true;
        currentPostEditReadOnlyStreak = 0;
      } else if (toolName === "read" || toolName === "read_file" || toolName === "grep" || toolName === "glob" || toolName === "list") {
        if (sawEdit) {
          currentPostEditReadOnlyStreak += 1;
          if (currentPostEditReadOnlyStreak > maxPostEditReadOnlyStreak) {
            maxPostEditReadOnlyStreak = currentPostEditReadOnlyStreak;
          }
        }
        const tokSet = tokenizeCmd(toolName + " " + cmd);
        for (const prev of probeTokenSets.slice(-12)) {
          const j = jaccard(tokSet, prev);
          if (j > maxJaccard) maxJaccard = j;
          if (j >= 0.72) duplicateProbePairs += 1;
        }
        probeTokenSets.push(tokSet);
      } else if (toolName === "bash" || toolName === "shell" || toolName === "run_command") {
        bashCount += 1;
        if (/<<-?\s*['"]?[A-Za-z0-9_]+['"]?/.test(cmd)) {
          heredocCount += 1;
        }
        const tokSet = tokenizeCmd(cmd);
        for (const prev of probeTokenSets.slice(-12)) {
          const j = jaccard(tokSet, prev);
          if (j > maxJaccard) maxJaccard = j;
          if (j >= 0.72) duplicateProbePairs += 1;
        }
        probeTokenSets.push(tokSet);
      }
    };

    for (const ev of events) {
      const kind = String(ev._tag || ev.type || ev.kind || "").toLowerCase();
      const role = String(ev.role || "").toLowerCase();
      const atifEvent = kind === "event" && isPlain(ev.event) ? ev.event : undefined;
      const atifAction = atifEvent && isPlain(atifEvent.action) ? atifEvent.action : undefined;
      const atifStep = atifEvent && isPlain(atifEvent.step) ? atifEvent.step : undefined;

      const toolName = String(
        ev.name || ev.tool || ev.toolName || (atifAction && atifAction.name) || ""
      ).toLowerCase();
      const rawArgs =
        typeof ev.rawArgs === "string"
          ? ev.rawArgs
          : typeof ev.arguments === "string"
            ? ev.arguments
            : JSON.stringify(ev.args || ev.input || (atifAction && atifAction.arguments) || "");
      const cmd = typeof ev.command === "string" ? ev.command : rawArgs;

      if (typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0) {
        totalLatencyMs += ev.durationMs;
        latencySamples += 1;
      } else if (typeof ev.latencyMs === "number" && Number.isFinite(ev.latencyMs) && ev.latencyMs >= 0) {
        totalLatencyMs += ev.latencyMs;
        latencySamples += 1;
      } else if (
        atifAction &&
        isPlain(atifAction.extensions) &&
        isPlain(atifAction.extensions["psionic-code"]) &&
        finiteNonNeg(atifAction.extensions["psionic-code"].duration_ms) !== undefined
      ) {
        totalLatencyMs += atifAction.extensions["psionic-code"].duration_ms;
        latencySamples += 1;
      }

      if (
        kind.includes("round") ||
        kind.includes("turn") ||
        kind === "tool_call" ||
        kind === "toolcallstart" ||
        Boolean(atifAction)
      ) {
        roundCount += 1;
      }

      // 1. Mid-turn compaction detection (Psionic Code, subagent sidechains, ATIF-E, Antigravity)
      const compName = String(ev.component || "").toLowerCase();
      const summaryStr = typeof ev.summary === "string" ? ev.summary : "";
      const triggerStr = String(ev.trigger || ev.reason || "").toLowerCase();
      if (
        compName === "mid_turn_compact" ||
        kind === "mid_turn_compact" ||
        kind === "mid_turn_compaction" ||
        (kind.includes("compact") &&
          (ev.midTurn === true ||
            /mid[-_ ]?turn/i.test(triggerStr) ||
            /mid[-_ ]?turn/i.test(summaryStr) ||
            (typeof ev.text === "string" && /mid[-_ ]?turn/i.test(ev.text))))
      ) {
        midTurnCompacts += 1;
      } else if (
        atifStep &&
        isPlain(atifStep.compaction) &&
        typeof atifStep.compaction.summary === "string" &&
        /mid[-_ ]?turn/i.test(atifStep.compaction.summary)
      ) {
        midTurnCompacts += 1;
      }

      // 2. KV-cache & token usage forensics
      if (kind === "round_usage") {
        const tri = extractUsageTriplet(ev) || extractUsageTriplet(ev.usage);
        if (tri && tri.inputTokens > 0) {
          perRoundInputTokens += tri.inputTokens;
          perRoundCachedTokens += tri.cachedInputTokens;
          perRoundOutputTokens += tri.outputTokens;
          roundUsageSamples += 1;
        }
      } else if (atifStep && isPlain(atifStep.metrics)) {
        const tri = extractUsageTriplet(atifStep.metrics);
        if (tri && tri.inputTokens > 0) {
          turnFallbackInputTokens += tri.inputTokens;
          turnFallbackCachedTokens += tri.cachedInputTokens;
          turnFallbackOutputTokens += tri.outputTokens;
        }
      } else if (kind === "assistant_turn" || kind === "done") {
        const tri = extractUsageTriplet(ev.usage) || extractUsageTriplet(ev.usageMetadata);
        if (tri && tri.inputTokens > 0) {
          turnFallbackInputTokens += tri.inputTokens;
          turnFallbackCachedTokens += tri.cachedInputTokens;
          turnFallbackOutputTokens += tri.outputTokens;
        }
      } else {
        const tri =
          extractUsageTriplet(ev.usageMetadata) ||
          extractUsageTriplet(ev.usage) ||
          (isPlain(ev.metrics) ? extractUsageTriplet(ev.metrics) : undefined);
        if (tri && tri.inputTokens > 0) {
          perRoundInputTokens += tri.inputTokens;
          perRoundCachedTokens += tri.cachedInputTokens;
          perRoundOutputTokens += tri.outputTokens;
          roundUsageSamples += 1;
        }
      }

      // 3. Tool-call batching & probe analysis
      const assistantCalls = Array.isArray(ev.toolCalls)
        ? ev.toolCalls
        : Array.isArray(ev.tool_calls)
          ? ev.tool_calls
          : Array.isArray(ev.parts)
            ? ev.parts.filter((p) => isPlain(p) && isPlain(p.functionCall)).map((p) => p.functionCall)
            : undefined;

      if (assistantCalls && assistantCalls.length > 0 && (kind === "assistant_tool_calls" || role === "assistant" || role === "model" || kind === "assistant" || kind === "model_turn" || kind === "step")) {
        flushAtifActionBatch();
        const hasTurnRound = typeof ev.turn === "number" && typeof ev.round === "number";
        if (hasTurnRound) {
          const rk = "t" + String(ev.turn) + ":r" + String(ev.round);
          keyedToolRoundCounts.set(rk, assistantCalls.length);
          explicitAssistantBatchKeys.add(rk);
        } else {
          unkeyedToolRoundCounts.push(assistantCalls.length);
        }
        for (const call of assistantCalls) {
          if (!isPlain(call)) continue;
          const fn = isPlain(call.function) ? call.function : call;
          const cName = String(fn.name || call.name || "").toLowerCase();
          const cArgs =
            typeof fn.arguments === "string"
              ? fn.arguments
              : JSON.stringify(fn.args || fn.arguments || call.args || "");
          recordToolProbe(cName, cArgs);
        }
      } else if (atifAction) {
        activeAtifActionBatchCount += 1;
        recordToolProbe(toolName, cmd);
      } else {
        if (atifStep) {
          flushAtifActionBatch();
        }
        if (kind === "tool_call" || kind === "toolcallstart" || (toolName.length > 0 && !kind.includes("result"))) {
          flushAtifActionBatch();
          const hasTurnRound = typeof ev.turn === "number" && typeof ev.round === "number";
          const explicitBatchKey =
            hasTurnRound
              ? "t" + String(ev.turn) + ":r" + String(ev.round)
              : typeof ev.round === "number"
                ? "r" + String(ev.round)
                : typeof ev.roundId === "string" && ev.roundId.trim()
                  ? "rid:" + ev.roundId.trim()
                  : typeof ev.batchId === "string" && ev.batchId.trim()
                    ? "bid:" + ev.batchId.trim()
                    : undefined;
          if (explicitBatchKey) {
            if (!explicitAssistantBatchKeys.has(explicitBatchKey)) {
              keyedToolRoundCounts.set(explicitBatchKey, (keyedToolRoundCounts.get(explicitBatchKey) || 0) + 1);
            }
          } else {
            unkeyedSeq += 1;
            keyedToolRoundCounts.set("u:" + String(unkeyedSeq), 1);
          }
          recordToolProbe(toolName, cmd);
        }
      }

      if (ev.component === "zeratul:escalate") {
        s2Escalations += 1;
      }
      if (ev.component === "zeratul:escalate_done" && typeof ev.summary === "string") {
        const m = /\busd=([0-9.]+)/.exec(ev.summary);
        if (m && m[1]) {
          const val = Number.parseFloat(m[1]);
          if (Number.isFinite(val) && val >= 0) s2SpendUsd += val;
        }
        const mIn = /\binput_tok=([0-9]+)/.exec(ev.summary);
        const mCached = /\bcached_tok=([0-9]+)/.exec(ev.summary);
        if (mIn && mIn[1]) {
          const inVal = Number.parseInt(mIn[1], 10);
          const cachedVal = mCached && mCached[1] ? Number.parseInt(mCached[1], 10) : 0;
          if (Number.isFinite(inVal) && inVal > 0) {
            escalateSummaryInputTokens += inVal;
            escalateSummaryCachedTokens += Math.min(inVal, Number.isFinite(cachedVal) && cachedVal > 0 ? cachedVal : 0);
          }
        }
      }
      if (typeof ev.estimatedUsd === "number" && Number.isFinite(ev.estimatedUsd) && ev.estimatedUsd > 0) {
        s2SpendUsd += ev.estimatedUsd;
      }
    }
    flushAtifActionBatch();

    const totalInputTokens =
      perRoundInputTokens > 0
        ? perRoundInputTokens
        : turnFallbackInputTokens > 0
          ? turnFallbackInputTokens
          : escalateSummaryInputTokens;
    const totalCachedInputTokens =
      perRoundInputTokens > 0
        ? perRoundCachedTokens
        : turnFallbackInputTokens > 0
          ? turnFallbackCachedTokens
          : escalateSummaryCachedTokens;
    const totalOutputTokens =
      perRoundInputTokens > 0
        ? perRoundOutputTokens
        : turnFallbackOutputTokens;
    const cacheHitRate =
      totalInputTokens > 0
        ? Number(Math.min(1, Math.max(0, totalCachedInputTokens / totalInputTokens)).toFixed(4))
        : 0;
    const cacheHitPct = Number((cacheHitRate * 100).toFixed(1));

    const allToolRoundCounts = [...keyedToolRoundCounts.values(), ...unkeyedToolRoundCounts];
    const toolRoundCount = allToolRoundCounts.length;
    let sequentialSingleToolRounds = 0;
    let parallelBatchedToolRounds = 0;
    let totalToolCallsInRounds = 0;
    for (const cnt of allToolRoundCounts) {
      totalToolCallsInRounds += cnt;
      if (cnt === 1) sequentialSingleToolRounds += 1;
      else if (cnt >= 2) parallelBatchedToolRounds += 1;
    }
    const sequentialSingleToolRoundRatio =
      toolRoundCount > 0 ? Number((sequentialSingleToolRounds / toolRoundCount).toFixed(4)) : 0;
    const meanToolsPerRound =
      toolRoundCount > 0 ? Number((totalToolCallsInRounds / toolRoundCount).toFixed(2)) : 0;

    const heredocRatio = bashCount > 0 ? Number((heredocCount / bashCount).toFixed(4)) : 0;
    const meanRoundLatencyMs =
      latencySamples > 0 ? Number((totalLatencyMs / latencySamples).toFixed(2)) : 0;
    const flags = [];
    if (heredocRatio >= 0.5 && heredocCount >= 2) flags.push("high_heredoc_bash_ratio");
    if (maxJaccard >= 0.72 && duplicateProbePairs > 0) flags.push("duplicate_probe_spin");
    if (maxPostEditReadOnlyStreak >= 8) flags.push("post_edit_readonly_streak");
    if (midTurnCompacts >= 1) flags.push("mid_turn_compaction_thrash");
    if (totalInputTokens >= 10000 && cacheHitRate < 0.5) flags.push("low_cache_hit_rate");
    if (toolRoundCount >= 6 && sequentialSingleToolRoundRatio >= 0.75) flags.push("sequential_single_tool_rounds");

    const summaryLines = [
      "Source: " + sourceLabel,
      "Events: " + String(events.length) + " | Rounds: " + String(roundCount) + " | MeanLatencyMs: " + String(meanRoundLatencyMs),
      "Bash: " + String(bashCount) + " (heredocRatio=" + String(heredocRatio) + ") | MaxJaccard: " + String(Number(maxJaccard.toFixed(4))) + " (dupPairs=" + String(duplicateProbePairs) + ")",
      "CacheHitRate: " + String(cacheHitPct) + "% (" + String(totalCachedInputTokens) + "/" + String(totalInputTokens) + " tok) | MidTurnCompacts: " + String(midTurnCompacts) + " | SingleToolRounds: " + String(sequentialSingleToolRounds) + "/" + String(toolRoundCount) + " (" + String(sequentialSingleToolRoundRatio) + ")",
      "MaxPostEditReadOnlyStreak: " + String(maxPostEditReadOnlyStreak) + " | S2Escalations: " + String(s2Escalations) + " | PublishedGaS2Usd: $" + s2SpendUsd.toFixed(4),
      "Flags: " + (flags.length > 0 ? flags.join(", ") : "clean")
    ];

    return {
      ok: true,
      source: sourceLabel,
      eventCount: events.length,
      roundCount,
      meanRoundLatencyMs,
      bashCount,
      heredocCount,
      heredocRatio,
      maxJaccardScore: Number(maxJaccard.toFixed(4)),
      duplicateProbePairs,
      maxPostEditReadOnlyStreak,
      s2Escalations,
      publishedGaS2SpendUsd: Number(s2SpendUsd.toFixed(6)),
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens,
      roundUsageSamples,
      cacheHitRate,
      cacheHitPct,
      midTurnCompacts,
      toolRoundCount,
      sequentialSingleToolRounds,
      parallelBatchedToolRounds,
      sequentialSingleToolRoundRatio,
      meanToolsPerRound,
      stagnationFlags: flags,
      compactS1Packet: summaryLines.join("\n")
    };
  }

  $.registerTool({
    name: "forensics_scan_transcript",
    description:
      "Scan a Psionic Code session JSONL, subagent sidechain JSONL, ATIF-E trace, or Antigravity transcript.jsonl to compute round latency, heredoc ratio, Jaccard duplicate-probe score, KV cache hit rate, mid-turn compactions, sequential single-tool round ratio, post-edit read-only streak, and published-GA S2 spend.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("forensics_scan_transcript expects a JSON object argument.");
      }
      const sessionOrPath =
        typeof args.sessionId === "string" && args.sessionId.trim()
          ? args.sessionId.trim()
          : typeof args.path === "string" && args.path.trim()
            ? args.path.trim()
            : "";
      const inlineJsonl = typeof args.inlineJsonl === "string" ? args.inlineJsonl : undefined;
      const inlineEvents = Array.isArray(args.events) ? args.events.filter(isPlain) : undefined;

      if (!sessionOrPath && inlineJsonl === undefined && !inlineEvents) {
        throw new Error("forensics_scan_transcript requires 'sessionId', 'path', 'inlineJsonl', or 'events'.");
      }

      if ($.tools.psionic_host && typeof $.tools.psionic_host.forensics_scan_transcript === "function" && sessionOrPath && inlineJsonl === undefined && !inlineEvents) {
        return await $.tools.psionic_host.forensics_scan_transcript({ target: sessionOrPath });
      }

      const events = inlineEvents ?? parseJsonlEvents(inlineJsonl || "");
      return analyzeEvents(events, sessionOrPath || "inline");
    }
  });

  $.registerTool({
    name: "forensics_diff_doc_vs_code",
    description:
      "Compare documented file paths and symbol claims against observed live code inventory and emit a compact <6K S1 audit packet.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("forensics_diff_doc_vs_code expects a JSON object argument.");
      }
      const docClaims = Array.isArray(args.docClaims)
        ? args.docClaims.map((x) => String(x).trim()).filter(Boolean)
        : [];
      const observedFacts = Array.isArray(args.observedFacts)
        ? args.observedFacts.map((x) => String(x).trim()).filter(Boolean)
        : [];
      if (docClaims.length === 0) {
        throw new Error("forensics_diff_doc_vs_code requires a non-empty 'docClaims' array.");
      }
      const observedLower = observedFacts.map((f) => f.toLowerCase());
      const verified = [];
      const drifted = [];
      for (const claim of docClaims) {
        const needle = claim.toLowerCase();
        const hit = observedLower.some((f) => f.includes(needle) || needle.includes(f));
        if (hit) verified.push(claim);
        else drifted.push(claim);
      }
      const parityRatio = Number((verified.length / docClaims.length).toFixed(4));
      const packet = [
        "Doc-vs-Code Audit (" + String(verified.length) + "/" + String(docClaims.length) + " verified, parity=" + String(parityRatio) + ")",
        "Verified: " + (verified.length > 0 ? verified.join("; ") : "none"),
        "Drifted/Missing: " + (drifted.length > 0 ? drifted.join("; ") : "none")
      ].join("\n").slice(0, 6000);
      return {
        ok: true,
        verifiedCount: verified.length,
        driftedCount: drifted.length,
        parityRatio,
        verified,
        drifted,
        compactS1Packet: packet
      };
    }
  });
}
