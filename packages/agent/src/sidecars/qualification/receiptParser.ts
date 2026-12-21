// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import {
  buildModelProfileKey,
  formatQualificationBadgeSummary,
  redactQualificationExcerpt,
  type ModelProfileKeyParts,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus,
} from "../modelProfileStore.ts";

/**
 * Normalizes a JSON receipt returned by `psionic-qwen4-serve --qualify-json` or `POST /v1/qualify`.
 */
export function parseSidecarQualifyReceiptJson(
  rawJson: string | Record<string, unknown>,
  keyParts: ModelProfileKeyParts & { readonly modelId?: string | undefined },
): ModelQualificationReceipt {
  const obj: Record<string, unknown> =
    typeof rawJson === "string"
      ? (JSON.parse(rawJson.trim()) as Record<string, unknown>)
      : rawJson;

  const engineBuild =
    typeof obj["engine_build"] === "string" && obj["engine_build"].length > 0
      ? obj["engine_build"]
      : keyParts.engineBuild;
  const gpuId =
    typeof obj["gpu_id"] === "string" && obj["gpu_id"].length > 0
      ? obj["gpu_id"]
      : keyParts.gpuId;
  const profileKey = buildModelProfileKey({
    weightsSha256: keyParts.weightsSha256,
    loraSha256: keyParts.loraSha256,
    engineBuild,
    gpuId,
  });

  const probesMap =
    typeof obj["probes"] === "object" && obj["probes"] !== null && !Array.isArray(obj["probes"])
      ? (obj["probes"] as Record<string, unknown>)
      : null;
  const rawProbes: unknown[] = Array.isArray(obj["probes"])
    ? obj["probes"]
    : probesMap
      ? ([
          ["P1", "P1_ready_plain", "Readiness & thinking-off control"],
          ["P2", "P2_tool_call_emit", "Tool-call invocation"],
          ["P3", "P3_tool_roundtrip", "Multi-turn tool-result round-trip"],
          ["P4", "P4_thinking_hygiene", "Thinking tag closure & separation hygiene"],
          ["P5", "P5_vision_mmproj", "Multimodal 64x64 red PNG check"],
          ["P6", "P6_throughput_receipt", "Measured TTFT & tok/s receipt"],
          ["P7", "P7_long_context_needle", "Long-context 3-needle exact retrieval (50%/85%)"],
          ["P8", "P8_concurrent_full_kv_soak", "Concurrent full-KV multi-slot needle soak"],
        ] as const)
          .map(([id, mapKey, defaultName]) => {
            const altKey =
              id === "P7"
                ? "long_context_needle"
                : id === "P8"
                  ? "concurrent_full_kv_soak"
                  : null;
            const entry =
              probesMap[mapKey] ??
              probesMap[id] ??
              (altKey ? probesMap[altKey] : undefined);
            if (typeof entry !== "object" || entry === null) return null;
            const e = entry as Record<string, unknown>;
            const reason = typeof e["reason"] === "string" ? e["reason"] : "";
            return {
              ...e,
              id,
              name: typeof e["name"] === "string" ? e["name"] : defaultName,
              duration_ms: e["duration_ms"] ?? e["elapsed_ms"] ?? 0,
              detail:
                typeof e["detail"] === "string"
                  ? e["detail"]
                  : reason && reason !== "ok"
                    ? reason
                    : typeof e["status"] === "string"
                      ? e["status"]
                      : "pass",
              ...(e["status"] === "fail" && reason && reason !== "ok" && !e["failure_code"]
                ? { failure_code: reason }
                : {}),
            };
          })
          .filter((item) => item !== null)
      : [];

  const optPositiveNum = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
  const optNonNegNum = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

  const p7MapEntry =
    probesMap &&
    typeof (probesMap["P7_long_context_needle"] ?? probesMap["long_context_needle"] ?? probesMap["P7"]) === "object" &&
    (probesMap["P7_long_context_needle"] ?? probesMap["long_context_needle"] ?? probesMap["P7"]) !== null
      ? ((probesMap["P7_long_context_needle"] ??
          probesMap["long_context_needle"] ??
          probesMap["P7"]) as Record<string, unknown>)
      : null;
  const p8MapEntry =
    probesMap &&
    typeof (probesMap["P8_concurrent_full_kv_soak"] ?? probesMap["concurrent_full_kv_soak"] ?? probesMap["P8"]) === "object" &&
    (probesMap["P8_concurrent_full_kv_soak"] ?? probesMap["concurrent_full_kv_soak"] ?? probesMap["P8"]) !== null
      ? ((probesMap["P8_concurrent_full_kv_soak"] ??
          probesMap["concurrent_full_kv_soak"] ??
          probesMap["P8"]) as Record<string, unknown>)
      : null;
  let p7ArrayEntry: Record<string, unknown> | null = null;
  let p8ArrayEntry: Record<string, unknown> | null = null;

  const probes: QualificationProbeResult[] = [];
  for (const item of rawProbes) {
    if (typeof item !== "object" || item === null) continue;
    const p = item as Record<string, unknown>;
    const rawId = p["id"];
    const id: QualificationProbeId | null =
      rawId === "P1" ||
      rawId === "P2" ||
      rawId === "P3" ||
      rawId === "P4" ||
      rawId === "P5" ||
      rawId === "P6" ||
      rawId === "P7" ||
      rawId === "P8"
        ? rawId
        : rawId === "long_context_needle"
          ? "P7"
          : rawId === "concurrent_full_kv_soak"
            ? "P8"
            : null;
    if (id === null) {
      continue;
    }
    if (id === "P7") p7ArrayEntry = p;
    if (id === "P8") p8ArrayEntry = p;

    const rawStatus = p["status"];
    let status: QualificationProbeStatus =
      rawStatus === "pass" || rawStatus === "skipped" ? rawStatus : "fail";
    let failureCode = typeof p["failure_code"] === "string" ? p["failure_code"] : undefined;
    let detailStr = typeof p["detail"] === "string" ? p["detail"] : status;

    // Enforce SYB-05 P7 needle invariants even on raw receipts claiming "pass"
    if (id === "P7" && status === "pass") {
      const hits50 = optNonNegNum(p["needle_hits_50pct"] ?? p["needleHits50Pct"]);
      const hits85 = optNonNegNum(p["needle_hits_85pct"] ?? p["needleHits85Pct"]);
      const totalHits = optNonNegNum(p["needle_hits"] ?? p["needleHits"]);
      if (
        (hits50 !== undefined && hits50 < 3) ||
        (hits85 !== undefined && hits85 < 3) ||
        (totalHits !== undefined && hits50 === undefined && hits85 === undefined && totalHits < 3)
      ) {
        status = "fail";
        failureCode = failureCode ?? "p7_needle_mismatch";
        detailStr = `P7 long-context needle hits below 3/3 threshold (50%=${hits50 ?? "n/a"}, 85%=${hits85 ?? "n/a"}, total=${totalHits ?? "n/a"}).`;
      }
    }

    // Enforce SYB-05 P8 concurrent soak needle + footprint cap invariants
    if (id === "P8" && status === "pass") {
      const slots = optPositiveNum(p["soak_slots"] ?? p["soakSlots"]);
      const soakHits = optNonNegNum(
        p["soak_needle_hits"] ?? p["needle_hits"] ?? p["soakNeedleHits"],
      );
      const peakFootprint = optPositiveNum(
        p["peak_footprint_bytes"] ?? p["peakFootprintBytes"],
      );
      const admittedCap = optPositiveNum(
        p["admitted_cap_bytes"] ?? p["admittedCapBytes"],
      );
      if (slots !== undefined && soakHits !== undefined && soakHits < slots * 3) {
        status = "fail";
        failureCode = failureCode ?? "p8_soak_needle_mismatch";
        detailStr = `P8 concurrent soak matched ${soakHits}/${slots * 3} needles across ${slots} slots.`;
      } else if (
        peakFootprint !== undefined &&
        admittedCap !== undefined &&
        peakFootprint > admittedCap
      ) {
        status = "fail";
        failureCode = failureCode ?? "p8_footprint_exceeds_admitted_cap";
        detailStr = `P8 peak_footprint_bytes (${peakFootprint}) exceeded admitted_cap_bytes (${admittedCap}).`;
      }
    }

    const errRaw =
      typeof p["error_excerpt"] === "string"
        ? p["error_excerpt"]
        : typeof p["error"] === "string"
          ? p["error"]
          : undefined;
    probes.push({
      id,
      name: typeof p["name"] === "string" ? p["name"] : id,
      mandatory:
        typeof p["mandatory"] === "boolean"
          ? p["mandatory"]
          : id === "P1" || id === "P2" || id === "P3",
      status,
      durationMs:
        typeof p["duration_ms"] === "number" && Number.isFinite(p["duration_ms"])
          ? p["duration_ms"]
          : 0,
      detail: redactQualificationExcerpt(detailStr),
      ...(failureCode ? { failureCode } : {}),
      ...(errRaw ? { errorExcerpt: redactQualificationExcerpt(errRaw) } : {}),
    });
  }

  const p6Entry =
    probesMap && typeof probesMap["P6_throughput_receipt"] === "object" && probesMap["P6_throughput_receipt"] !== null
      ? (probesMap["P6_throughput_receipt"] as Record<string, unknown>)
      : null;
  const p7Src = p7MapEntry ?? p7ArrayEntry;
  const p8Src = p8MapEntry ?? p8ArrayEntry;
  const mObj =
    typeof obj["metrics"] === "object" && obj["metrics"] !== null
      ? (obj["metrics"] as Record<string, unknown>)
      : p6Entry ?? obj;
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;

  const coldPrefillTokPerSec = optPositiveNum(
    p7Src?.["cold_prefill_tok_s"] ??
      p7Src?.["coldPrefillTokPerSec"] ??
      mObj["cold_prefill_tok_s"] ??
      mObj["coldPrefillTokPerSec"],
  );
  const warmCachedTtftMs = optPositiveNum(
    p7Src?.["warm_cached_ttft_ms"] ??
      p7Src?.["warmCachedTtftMs"] ??
      mObj["warm_cached_ttft_ms"] ??
      mObj["warmCachedTtftMs"],
  );
  const testedCtxTokens = optPositiveNum(
    p7Src?.["tested_ctx_tokens"] ??
      p7Src?.["testedCtxTokens"] ??
      mObj["tested_ctx_tokens"] ??
      mObj["testedCtxTokens"],
  );
  const needleHits50Pct = optNonNegNum(
    p7Src?.["needle_hits_50pct"] ??
      p7Src?.["needleHits50Pct"] ??
      mObj["needle_hits_50pct"] ??
      mObj["needleHits50Pct"],
  );
  const needleHits85Pct = optNonNegNum(
    p7Src?.["needle_hits_85pct"] ??
      p7Src?.["needleHits85Pct"] ??
      mObj["needle_hits_85pct"] ??
      mObj["needleHits85Pct"],
  );
  const soakSlots = optPositiveNum(
    p8Src?.["soak_slots"] ??
      p8Src?.["soakSlots"] ??
      mObj["soak_slots"] ??
      mObj["soakSlots"],
  );
  const soakNeedleHits = optNonNegNum(
    p8Src?.["soak_needle_hits"] ??
      p8Src?.["needle_hits"] ??
      p8Src?.["soakNeedleHits"] ??
      mObj["soak_needle_hits"] ??
      mObj["soakNeedleHits"],
  );
  const soakNeedleTotal = optPositiveNum(
    p8Src?.["soak_needle_total"] ??
      p8Src?.["needle_total"] ??
      p8Src?.["soakNeedleTotal"] ??
      mObj["soak_needle_total"] ??
      mObj["soakNeedleTotal"] ??
      (soakSlots !== undefined ? soakSlots * 3 : undefined),
  );
  const peakGpuResidentBytes = optPositiveNum(
    p8Src?.["peak_gpu_resident_bytes"] ??
      p8Src?.["gpu_resident_bytes"] ??
      p8Src?.["peakGpuResidentBytes"] ??
      mObj["peak_gpu_resident_bytes"] ??
      mObj["peakGpuResidentBytes"] ??
      obj["peak_gpu_resident_bytes"],
  );
  const peakHostAnonBytes = optPositiveNum(
    p8Src?.["peak_host_anon_bytes"] ??
      p8Src?.["host_anon_bytes"] ??
      p8Src?.["peakHostAnonBytes"] ??
      mObj["peak_host_anon_bytes"] ??
      mObj["peakHostAnonBytes"] ??
      obj["peak_host_anon_bytes"],
  );
  const peakFootprintBytes = optPositiveNum(
    p8Src?.["peak_footprint_bytes"] ??
      p8Src?.["peakFootprintBytes"] ??
      mObj["peak_footprint_bytes"] ??
      mObj["peakFootprintBytes"] ??
      obj["peak_footprint_bytes"],
  );
  const admittedCapBytes = optPositiveNum(
    p8Src?.["admitted_cap_bytes"] ??
      p8Src?.["admittedCapBytes"] ??
      mObj["admitted_cap_bytes"] ??
      mObj["admittedCapBytes"] ??
      obj["admitted_cap_bytes"],
  );

  const metrics: QualificationPerformanceMetrics = {
    coldTtftMs: num(mObj["cold_ttft_ms"] ?? mObj["coldTtftMs"]),
    warmTtftMs: num(mObj["warm_ttft_ms"] ?? mObj["warmTtftMs"]),
    prefillTokPerSec: num(
      mObj["prefill_tok_per_sec"] ?? mObj["prefillTokPerSec"] ?? mObj["prefill_tok_s"],
    ),
    decodeTokPerSec: num(
      mObj["decode_tok_per_sec"] ?? mObj["decodeTokPerSec"] ?? mObj["decode_tok_s"],
    ),
    ...(coldPrefillTokPerSec !== undefined ? { coldPrefillTokPerSec } : {}),
    ...(warmCachedTtftMs !== undefined ? { warmCachedTtftMs } : {}),
    ...(testedCtxTokens !== undefined ? { testedCtxTokens } : {}),
    ...(needleHits50Pct !== undefined ? { needleHits50Pct } : {}),
    ...(needleHits85Pct !== undefined ? { needleHits85Pct } : {}),
    ...(soakSlots !== undefined ? { soakSlots } : {}),
    ...(soakNeedleHits !== undefined ? { soakNeedleHits } : {}),
    ...(soakNeedleTotal !== undefined ? { soakNeedleTotal } : {}),
    ...(peakGpuResidentBytes !== undefined ? { peakGpuResidentBytes } : {}),
    ...(peakHostAnonBytes !== undefined ? { peakHostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(admittedCapBytes !== undefined ? { admittedCapBytes } : {}),
  };

  const probePass = (id: QualificationProbeId): boolean =>
    probes.find((p) => p.id === id)?.status === "pass";
  const hasProbe = (id: QualificationProbeId): boolean =>
    probes.some((p) => p.id === id);
  const mandatoryPassed =
    probes.length > 0
      ? probes.filter((p) => p.mandatory).every((p) => p.status === "pass")
      : Boolean(obj["passed"] ?? obj["ok"]);
  const passed =
    probes.length > 0
      ? probes.every((p) => p.status === "pass" || p.status === "skipped")
      : Boolean(obj["passed"] ?? obj["ok"]);

  const capabilities: ModelQualificationCapabilities = {
    chatReady: probes.length > 0 ? probePass("P1") : passed,
    toolsVerified: probes.length > 0 ? probePass("P2") && probePass("P3") : passed,
    thinkingVerified: probes.length > 0 ? probePass("P4") : passed,
    visionVerified: probes.length > 0 ? probePass("P5") : Boolean(obj["vision_verified"]),
    ...(hasProbe("P7") ? { longContextVerified: probePass("P7") } : {}),
    ...(hasProbe("P8") ? { concurrentSoakVerified: probePass("P8") } : {}),
  };

  const firstFail = probes.find((p) => p.status === "fail");
  const failureCode =
    firstFail?.failureCode ??
    (typeof obj["failure_code"] === "string" ? obj["failure_code"] : passed ? null : "qualify_failed");

  return {
    profileKey,
    weightsSha256: keyParts.weightsSha256.trim().toLowerCase(),
    loraSha256:
      keyParts.loraSha256 && keyParts.loraSha256.trim().length > 0
        ? keyParts.loraSha256.trim().toLowerCase()
        : null,
    engineBuild,
    gpuId,
    modelId: keyParts.modelId ?? (typeof obj["model_id"] === "string" ? obj["model_id"] : "qwen4-35b-a3b"),
    qualifiedAt: Date.now(),
    durationMs: num(obj["duration_ms"] ?? obj["durationMs"] ?? obj["elapsed_ms"]),
    passed,
    mandatoryPassed,
    capabilities,
    metrics,
    probes,
    failureCode,
    badgeSummary: formatQualificationBadgeSummary({
      capabilities,
      decodeTokPerSec: metrics.decodeTokPerSec,
    }),
  };
}
