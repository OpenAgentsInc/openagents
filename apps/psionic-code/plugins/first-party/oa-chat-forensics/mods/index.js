// Sandboxed Tier-2 mod entry for psionic/oa-chat-forensics (forensics_scan_transcript, forensics_diff_doc_vs_code).
export default function activate($) {
  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function tokenizeCmd(raw) {
    const clean = String(raw || "")
      .toLowerCase()
      .replace(/[0-9]+/g, "#")
      .replace(/[^a-z0-9_./-]+/g, " ")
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

    for (const ev of events) {
      const kind = String(ev._tag || ev.type || ev.kind || "").toLowerCase();
      const toolName = String(ev.name || ev.tool || ev.toolName || "").toLowerCase();
      const rawArgs = typeof ev.rawArgs === "string" ? ev.rawArgs : JSON.stringify(ev.args || ev.input || "");
      const cmd = typeof ev.command === "string" ? ev.command : rawArgs;

      if (typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0) {
        totalLatencyMs += ev.durationMs;
        latencySamples += 1;
      } else if (typeof ev.latencyMs === "number" && Number.isFinite(ev.latencyMs) && ev.latencyMs >= 0) {
        totalLatencyMs += ev.latencyMs;
        latencySamples += 1;
      }

      if (kind.includes("round") || kind.includes("turn") || kind === "tool_call" || kind === "toolcallstart") {
        roundCount += 1;
      }

      if (toolName === "edit" || toolName === "write" || toolName === "patch") {
        sawEdit = true;
        currentPostEditReadOnlyStreak = 0;
      } else if (toolName === "read" || toolName === "grep" || toolName === "glob" || toolName === "list") {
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
      } else if (toolName === "bash" || toolName === "shell") {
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

      if (ev.component === "zeratul:escalate") {
        s2Escalations += 1;
      }
      if (ev.component === "zeratul:escalate_done" && typeof ev.summary === "string") {
        const m = /\busd=([0-9.]+)/.exec(ev.summary);
        if (m && m[1]) {
          const val = Number.parseFloat(m[1]);
          if (Number.isFinite(val) && val >= 0) s2SpendUsd += val;
        }
      }
      if (typeof ev.estimatedUsd === "number" && Number.isFinite(ev.estimatedUsd) && ev.estimatedUsd > 0) {
        s2SpendUsd += ev.estimatedUsd;
      }
    }

    const heredocRatio = bashCount > 0 ? Number((heredocCount / bashCount).toFixed(4)) : 0;
    const meanRoundLatencyMs =
      latencySamples > 0 ? Number((totalLatencyMs / latencySamples).toFixed(2)) : 0;
    const flags = [];
    if (heredocRatio >= 0.5 && heredocCount >= 2) flags.push("high_heredoc_bash_ratio");
    if (maxJaccard >= 0.72 && duplicateProbePairs > 0) flags.push("duplicate_probe_spin");
    if (maxPostEditReadOnlyStreak >= 8) flags.push("post_edit_readonly_streak");

    const summaryLines = [
      "Source: " + sourceLabel,
      "Events: " + String(events.length) + " | Rounds: " + String(roundCount) + " | MeanLatencyMs: " + String(meanRoundLatencyMs),
      "Bash: " + String(bashCount) + " (heredocRatio=" + String(heredocRatio) + ") | MaxJaccard: " + String(Number(maxJaccard.toFixed(4))) + " (dupPairs=" + String(duplicateProbePairs) + ")",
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
      stagnationFlags: flags,
      compactS1Packet: summaryLines.join("\n")
    };
  }

  $.registerTool({
    name: "forensics_scan_transcript",
    description:
      "Scan a Psionic Code session JSONL, ATIF-E trace, or Antigravity transcript.jsonl to compute round latency, heredoc ratio, Jaccard duplicate-probe score, post-edit read-only streak, and published-GA S2 spend.",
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
