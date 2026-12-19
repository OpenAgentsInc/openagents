// Firm reason: 6 (Extracted Qwen4 sidecar /props, LoRA hot-swap, and /qualify HTTP client helpers #14360)
export interface Qwen4LoraAdapterInfo {
  readonly id?: number | string | undefined;
  readonly path: string;
  readonly scale?: number | undefined;
  readonly active?: boolean | undefined;
}

export interface Qwen4ServerProps {
  readonly ok: boolean;
  readonly modelPath: string | null;
  readonly modelAlias: string | null;
  readonly backend: string | null;
  readonly contextTokens: number | null;
  readonly totalSlots: number;
  readonly chatTemplate: string | null;
  readonly chatTemplateSource: string | null;
  readonly chatTemplateToolUse: boolean;
  readonly modalities: {
    readonly vision: boolean;
    readonly audio: boolean;
  };
  readonly mtpReady: boolean;
  readonly activeLora: string | null;
  readonly loraAdapters: ReadonlyArray<Qwen4LoraAdapterInfo>;
  readonly raw: Readonly<Record<string, unknown>>;
}

export type Qwen4SetLoraInput =
  | string
  | null
  | {
      readonly path?: string | null | undefined;
      readonly loraPath?: string | null | undefined;
      readonly id?: number | string | null | undefined;
      readonly scale?: number | undefined;
    }
  | ReadonlyArray<{
      readonly id?: number | string | undefined;
      readonly path: string;
      readonly scale?: number | undefined;
    }>;

export interface Qwen4SetLoraResult {
  readonly ok: boolean;
  readonly activeLoraPath: string | null;
  readonly scale: number;
  readonly restarted: boolean;
  readonly error: string | null;
  readonly raw?: Readonly<Record<string, unknown>> | ReadonlyArray<unknown> | undefined;
}

export interface Qwen4QualifyOptions {
  readonly timeoutMs?: number | undefined;
  readonly ensureRunning?: boolean | undefined;
  readonly verifyTools?: boolean | undefined;
  readonly verifyVision?: boolean | undefined;
  readonly maxTokens?: number | undefined;
  readonly allowChatFallback?: boolean | undefined;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
}

export interface Qwen4QualifyResult {
  readonly ok: boolean;
  readonly measuredTokPerSec: number;
  readonly prefillTokPerSec?: number | undefined;
  readonly ttftMs?: number | undefined;
  readonly verifiedChat: boolean;
  readonly verifiedTools: boolean;
  readonly verifiedVision: boolean;
  readonly contextTokens: number | null;
  readonly activeLoraPath: string | null;
  readonly error: string | null;
  readonly raw?: Readonly<Record<string, unknown>> | undefined;
}

export interface Qwen4RpcHostContext {
  readonly fetchWithTimeout: (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;
  readonly lastHealthCtx: number | null;
  readonly lastHealthEngine: string | null;
  readonly effectiveContextTokens: number;
  readonly visionReady: boolean;
  readonly mtpActive: boolean;
  readonly lastSpawnedLoraPath: string | null;
}

export async function fetchQwen4PropsHttp(
  rootUrl: string,
  timeoutMs: number,
  ctx: Qwen4RpcHostContext,
): Promise<Qwen4ServerProps> {
  let res = await ctx.fetchWithTimeout(`${rootUrl}/props`, { method: "GET" }, timeoutMs);
  if (res.status === 404) {
    res = await ctx.fetchWithTimeout(`${rootUrl}/v1/props`, { method: "GET" }, timeoutMs);
  }
  if (!res.ok) {
    throw new Error(`psionic-qwen4-serve /props returned HTTP ${res.status}`);
  }

  const parsed = (await res.json()) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("psionic-qwen4-serve /props returned non-object JSON");
  }
  const rec = parsed as Record<string, unknown>;
  const genSettings =
    typeof rec["default_generation_settings"] === "object" &&
    rec["default_generation_settings"] !== null &&
    !Array.isArray(rec["default_generation_settings"])
      ? (rec["default_generation_settings"] as Record<string, unknown>)
      : null;
  const modalitiesObj =
    typeof rec["modalities"] === "object" &&
    rec["modalities"] !== null &&
    !Array.isArray(rec["modalities"])
      ? (rec["modalities"] as Record<string, unknown>)
      : null;

  const rawCtx =
    rec["context_tokens"] ??
    rec["max_ctx"] ??
    rec["ctx"] ??
    rec["n_ctx"] ??
    genSettings?.["n_ctx"] ??
    ctx.lastHealthCtx ??
    null;
  const contextTokens =
    typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx > 0
      ? Math.round(rawCtx)
      : null;

  const rawAdapters = rec["lora_adapters"] ?? rec["loraAdapters"] ?? rec["lora"];
  const loraAdapters: Qwen4LoraAdapterInfo[] = Array.isArray(rawAdapters)
    ? rawAdapters
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .map((item) => ({
          ...(typeof item["id"] === "number" || typeof item["id"] === "string"
            ? { id: item["id"] }
            : {}),
          path: typeof item["path"] === "string" ? item["path"] : "",
          ...(typeof item["scale"] === "number" && Number.isFinite(item["scale"])
            ? { scale: item["scale"] }
            : {}),
          ...(typeof item["active"] === "boolean" ? { active: item["active"] } : {}),
        }))
        .filter((item) => item.path.length > 0)
    : [];

  const explicitActiveLora =
    typeof rec["active_lora"] === "string" && rec["active_lora"].length > 0
      ? rec["active_lora"]
      : typeof rec["active_lora_path"] === "string" && rec["active_lora_path"].length > 0
        ? rec["active_lora_path"]
        : typeof rec["activeLora"] === "string" && rec["activeLora"].length > 0
          ? rec["activeLora"]
          : typeof rec["lora_path"] === "string" && rec["lora_path"].length > 0
            ? rec["lora_path"]
            : null;
  const activeAdapterFromList =
    loraAdapters.find((a) => a.active !== false && (a.scale === undefined || a.scale > 0))?.path ??
    null;

  const chatTemplate =
    typeof rec["chat_template"] === "string"
      ? rec["chat_template"]
      : typeof rec["chatTemplate"] === "string"
        ? rec["chatTemplate"]
        : null;
  const chatTemplateToolUse =
    typeof rec["chat_template_tool_use"] === "boolean"
      ? rec["chat_template_tool_use"]
      : typeof rec["supports_tools"] === "boolean"
        ? rec["supports_tools"]
        : typeof rec["chatTemplateToolUse"] === "boolean"
          ? rec["chatTemplateToolUse"]
          : Boolean(chatTemplate && /tool_call|tools/i.test(chatTemplate));

  return {
    ok: rec["ok"] !== false,
    modelPath:
      typeof rec["model_path"] === "string"
        ? rec["model_path"]
        : typeof rec["modelPath"] === "string"
          ? rec["modelPath"]
          : typeof rec["model"] === "string"
            ? rec["model"]
            : null,
    modelAlias:
      typeof rec["model_alias"] === "string"
        ? rec["model_alias"]
        : typeof rec["modelAlias"] === "string"
          ? rec["modelAlias"]
          : null,
    backend:
      typeof rec["backend"] === "string"
        ? rec["backend"]
        : typeof rec["engine"] === "string"
          ? rec["engine"]
          : ctx.lastHealthEngine,
    contextTokens,
    totalSlots:
      typeof rec["total_slots"] === "number" && Number.isFinite(rec["total_slots"])
        ? Math.max(1, Math.round(rec["total_slots"]))
        : 1,
    chatTemplate,
    chatTemplateSource:
      typeof rec["chat_template_source"] === "string"
        ? rec["chat_template_source"]
        : typeof rec["chat_template_override"] === "string"
          ? rec["chat_template_override"]
          : typeof rec["chatTemplateSource"] === "string"
            ? rec["chatTemplateSource"]
            : null,
    chatTemplateToolUse,
    modalities: {
      vision:
        typeof modalitiesObj?.["vision"] === "boolean"
          ? modalitiesObj["vision"]
          : typeof rec["vision_ready"] === "boolean"
            ? rec["vision_ready"]
            : ctx.visionReady,
      audio: typeof modalitiesObj?.["audio"] === "boolean" ? modalitiesObj["audio"] : false,
    },
    mtpReady:
      typeof rec["mtp_ready"] === "boolean"
        ? rec["mtp_ready"]
        : typeof rec["mtpReady"] === "boolean"
          ? rec["mtpReady"]
          : ctx.mtpActive,
    activeLora: explicitActiveLora ?? activeAdapterFromList ?? ctx.lastSpawnedLoraPath,
    loraAdapters,
    raw: rec,
  };
}

export function normalizeSetLoraInput(input: Qwen4SetLoraInput): {
  readonly loraPath: string | null;
  readonly scale: number;
  readonly adaptersPayload: Array<{ id: number; path: string; scale: number }>;
} {
  let loraPath: string | null = null;
  let scale = 1.0;
  let adaptersPayload: Array<{ id: number; path: string; scale: number }> = [];

  if (typeof input === "string") {
    const trimmed = input.trim();
    loraPath = trimmed.length > 0 ? trimmed : null;
    if (loraPath) {
      adaptersPayload = [{ id: 0, path: loraPath, scale: 1.0 }];
    }
  } else if (Array.isArray(input)) {
    adaptersPayload = input
      .filter((entry) => typeof entry.path === "string" && entry.path.trim().length > 0)
      .map((entry, i) => ({
        id: typeof entry.id === "number" && Number.isInteger(entry.id) ? entry.id : i,
        path: entry.path.trim(),
        scale:
          typeof entry.scale === "number" && Number.isFinite(entry.scale) ? entry.scale : 1.0,
      }));
    const firstActive = adaptersPayload.find((a) => a.scale > 0);
    loraPath = firstActive?.path ?? null;
    scale = firstActive?.scale ?? (loraPath ? 1.0 : 0);
  } else if (input !== null && typeof input === "object") {
    const single = input as {
      readonly path?: string | null | undefined;
      readonly loraPath?: string | null | undefined;
      readonly id?: number | string | null | undefined;
      readonly scale?: number | undefined;
    };
    const rawPath = (single.path ?? single.loraPath ?? "")?.trim() ?? "";
    scale =
      typeof single.scale === "number" && Number.isFinite(single.scale) ? single.scale : 1.0;
    loraPath = rawPath.length > 0 && scale > 0 ? rawPath : null;
    if (loraPath) {
      adaptersPayload = [
        {
          id: typeof single.id === "number" && Number.isInteger(single.id) ? single.id : 0,
          path: loraPath,
          scale,
        },
      ];
    }
  }
  return { loraPath, scale, adaptersPayload };
}

export async function runQwen4QualifyHttp(
  rootUrl: string,
  opts: Qwen4QualifyOptions,
  ctx: Qwen4RpcHostContext,
): Promise<Qwen4QualifyResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const verifyTools = opts.verifyTools ?? true;
  const verifyVision = opts.verifyVision ?? false;
  const maxTokens = opts.maxTokens ?? 32;
  const headers = { "content-type": "application/json" };
  const reqBody = JSON.stringify({
    verify_tools: verifyTools,
    verify_vision: verifyVision,
    max_tokens: maxTokens,
    ...(opts.payload ?? {}),
  });

  let qualifyRes = await ctx.fetchWithTimeout(
    `${rootUrl}/qualify`,
    { method: "POST", headers, body: reqBody },
    timeoutMs,
  );
  if (qualifyRes.status === 404) {
    qualifyRes = await ctx.fetchWithTimeout(
      `${rootUrl}/v1/qualify`,
      { method: "POST", headers, body: reqBody },
      timeoutMs,
    );
  }

  if (qualifyRes.ok) {
    const parsed = (await qualifyRes.json()) as unknown;
    const rec =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    const probesObj =
      typeof rec["probes"] === "object" && rec["probes"] !== null && !Array.isArray(rec["probes"])
        ? (rec["probes"] as Record<string, unknown>)
        : null;
    const probeField = (key: string): Record<string, unknown> | null =>
      probesObj && typeof probesObj[key] === "object" && probesObj[key] !== null
        ? (probesObj[key] as Record<string, unknown>)
        : null;
    const p1 = probeField("P1_ready_plain");
    const p2 = probeField("P2_tool_call_emit");
    const p3 = probeField("P3_tool_roundtrip");
    const p5 = probeField("P5_vision_mmproj");
    const p6 = probeField("P6_throughput_receipt");

    const ok = rec["ok"] !== false;
    const rawTok =
      rec["measured_tok_per_sec"] ??
      rec["measuredTokPerSec"] ??
      rec["decode_tok_per_sec"] ??
      rec["tok_per_sec"] ??
      p6?.["decode_tok_s"] ??
      0;
    const measuredTokPerSec =
      typeof rawTok === "number" && Number.isFinite(rawTok) && rawTok > 0 ? rawTok : 0;
    const rawPrefill =
      rec["prefill_tok_per_sec"] ?? rec["prefillTokPerSec"] ?? p6?.["prefill_tok_s"];
    const prefillTokPerSec =
      typeof rawPrefill === "number" && Number.isFinite(rawPrefill) && rawPrefill > 0
        ? rawPrefill
        : undefined;
    const rawTtft =
      rec["ttft_ms"] ?? rec["ttftMs"] ?? p6?.["warm_ttft_ms"] ?? p6?.["cold_ttft_ms"];
    const ttftMs =
      typeof rawTtft === "number" && Number.isFinite(rawTtft) && rawTtft >= 0
        ? rawTtft
        : undefined;
    const rawCtx = rec["context_tokens"] ?? rec["contextTokens"] ?? rec["ctx"];
    const contextTokens =
      typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx > 0
        ? Math.round(rawCtx)
        : (ctx.lastHealthCtx ?? ctx.effectiveContextTokens);

    return {
      ok,
      measuredTokPerSec,
      ...(prefillTokPerSec !== undefined ? { prefillTokPerSec } : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      verifiedChat:
        typeof (rec["verified_chat"] ?? rec["verifiedChat"] ?? rec["chat_ok"]) === "boolean"
          ? Boolean(rec["verified_chat"] ?? rec["verifiedChat"] ?? rec["chat_ok"])
          : p1
            ? p1["status"] === "pass"
            : ok,
      verifiedTools:
        typeof (rec["verified_tools"] ?? rec["verifiedTools"] ?? rec["tools_ok"]) === "boolean"
          ? Boolean(rec["verified_tools"] ?? rec["verifiedTools"] ?? rec["tools_ok"])
          : p2 && p3
            ? p2["status"] === "pass" && p3["status"] === "pass"
            : false,
      verifiedVision:
        typeof (rec["verified_vision"] ?? rec["verifiedVision"] ?? rec["vision_ok"]) === "boolean"
          ? Boolean(rec["verified_vision"] ?? rec["verifiedVision"] ?? rec["vision_ok"])
          : p5
            ? p5["status"] === "pass"
            : ctx.visionReady,
      contextTokens,
      activeLoraPath:
        typeof rec["active_lora"] === "string"
          ? rec["active_lora"]
          : ctx.lastSpawnedLoraPath,
      error: typeof rec["error"] === "string" && rec["error"].length > 0 ? rec["error"] : null,
      raw: rec,
    };
  }

  if (qualifyRes.status !== 404 || opts.allowChatFallback === false) {
    const errText = await qualifyRes.text().catch(() => "");
    return {
      ok: false,
      measuredTokPerSec: 0,
      verifiedChat: false,
      verifiedTools: false,
      verifiedVision: false,
      contextTokens: ctx.lastHealthCtx,
      activeLoraPath: ctx.lastSpawnedLoraPath,
      error: `psionic-qwen4-serve /qualify returned HTTP ${qualifyRes.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`,
    };
  }

  const startedMs = Date.now();
  const completionPayload: Record<string, unknown> = {
    model: "qwen4-35b-a3b",
    stream: false,
    temperature: 0,
    max_tokens: maxTokens,
    messages: [
      {
        role: "user",
        content: verifyTools
          ? 'Call the `ping_probe` tool with `{"nonce":"ok"}`.'
          : "Reply with the single word: ready",
      },
    ],
    ...(verifyTools
      ? {
          tools: [
            {
              type: "function",
              function: {
                name: "ping_probe",
                description: "Qualification probe tool",
                parameters: {
                  type: "object",
                  properties: { nonce: { type: "string" } },
                  required: ["nonce"],
                },
              },
            },
          ],
        }
      : {}),
  };

  const chatRes = await ctx.fetchWithTimeout(
    `${rootUrl}/v1/chat/completions`,
    { method: "POST", headers, body: JSON.stringify(completionPayload) },
    timeoutMs,
  );
  const elapsedMs = Math.max(1, Date.now() - startedMs);
  if (!chatRes.ok) {
    const errText = await chatRes.text().catch(() => "");
    return {
      ok: false,
      measuredTokPerSec: 0,
      verifiedChat: false,
      verifiedTools: false,
      verifiedVision: false,
      contextTokens: ctx.lastHealthCtx,
      activeLoraPath: ctx.lastSpawnedLoraPath,
      error: `Qualification chat completion failed with HTTP ${chatRes.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`,
    };
  }

  const chatJson = (await chatRes.json()) as Record<string, unknown>;
  const timings =
    typeof chatJson["timings"] === "object" && chatJson["timings"] !== null
      ? (chatJson["timings"] as Record<string, unknown>)
      : null;
  const usage =
    typeof chatJson["usage"] === "object" && chatJson["usage"] !== null
      ? (chatJson["usage"] as Record<string, unknown>)
      : null;
  const choices = Array.isArray(chatJson["choices"]) ? chatJson["choices"] : [];
  const firstChoice =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : null;
  const msg =
    firstChoice && typeof firstChoice["message"] === "object" && firstChoice["message"] !== null
      ? (firstChoice["message"] as Record<string, unknown>)
      : null;
  const contentText = typeof msg?.["content"] === "string" ? msg["content"] : "";
  const toolCalls = Array.isArray(msg?.["tool_calls"]) ? msg["tool_calls"] : [];
  const toolsVerified =
    verifyTools &&
    (toolCalls.length > 0 || /<tool_call>[\s\S]*ping_probe[\s\S]*<\/tool_call>/i.test(contentText));

  const completionTokens =
    typeof usage?.["completion_tokens"] === "number" && usage["completion_tokens"] > 0
      ? usage["completion_tokens"]
      : 16;
  const timingsTokPerSec =
    typeof timings?.["predicted_per_second"] === "number" && timings["predicted_per_second"] > 0
      ? timings["predicted_per_second"]
      : typeof chatJson["decode_tok_per_sec"] === "number" &&
          (chatJson["decode_tok_per_sec"] as number) > 0
        ? (chatJson["decode_tok_per_sec"] as number)
        : (completionTokens / elapsedMs) * 1000;

  return {
    ok: true,
    measuredTokPerSec: Math.round(timingsTokPerSec * 10) / 10,
    verifiedChat: contentText.length > 0 || toolCalls.length > 0,
    verifiedTools: toolsVerified,
    verifiedVision: ctx.visionReady,
    contextTokens: ctx.lastHealthCtx ?? ctx.effectiveContextTokens,
    activeLoraPath: ctx.lastSpawnedLoraPath,
    error: null,
    raw: chatJson,
  };
}

/**
 * Translates raw `HttpSidecarSupervisor` / `psionic-qwen4-serve` startup errors
 * (including captured stderr lines) into a clear, actionable root-cause message
 * instead of showing a bare `exited with code=1, signal=none` failure.
 */
export function formatQwen4StartupFailure(rawMessage: string): string {
  const clean = rawMessage.trim();
  if (!clean) return "Agent Q local runtime failed to start.";

  const tailMarker = "Last log lines:\n";
  const tailIdx = clean.indexOf(tailMarker);
  const rawTail = tailIdx >= 0 ? clean.slice(tailIdx + tailMarker.length) : clean;
  const meaningfulLines = rawTail
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith("[psionic-qwen4-status]") &&
        !/^\[psionic-qwen4-(?:cuda|metal)\]\s+loaded\b/i.test(l),
    );
  const primaryLine =
    meaningfulLines.find((l) => /failed|error|insufficient|missing|cannot|denied|invalid|oom/i.test(l)) ??
    meaningfulLines[meaningfulLines.length - 1] ??
    "";
  const strippedPrimary = primaryLine
    .replace(/^psionic-qwen4-serve:\s*/i, "")
    .replace(/^failed to open session:\s*/i, "")
    .trim();

  const vramMatch = clean.match(
    /insufficient\s+GPU\s+VRAM:\s*need\s*>?=\s*(\d+)\s*MB[^,\n]*,\s*free\s*(\d+)\s*MB/i,
  );
  if (vramMatch) {
    const needMb = Number.parseInt(vramMatch[1] ?? "0", 10);
    const freeMb = Number.parseInt(vramMatch[2] ?? "0", 10);
    return (
      `Not enough free GPU VRAM to load Agent Q weights (${freeMb.toLocaleString("en-US")} MB free, ` +
      `need at least ${needMb.toLocaleString("en-US")} MB). Close other GPU workloads and retry, or use Cloud / a remote GPU.`
    );
  }

  if (/(CUDA_ERROR_OUT_OF_MEMORY|out of memory|cuMemAlloc.*failed|MTLBuffer.*failed)/i.test(clean)) {
    const detail = strippedPrimary ? ` (${strippedPrimary})` : "";
    return `GPU ran out of memory while loading Agent Q weights${detail}. Close other GPU workloads and retry, or use Cloud / a remote GPU.`;
  }

  if (
    /(missing or bad shape|not a valid GGUF|bad magic|failed to open.*\.gguf|No such file)/i.test(
      strippedPrimary || clean,
    )
  ) {
    const detail = strippedPrimary || clean;
    return `Agent Q local weights could not be loaded (${detail}). Re-verify or re-download the weights in Local Models.`;
  }

  if (
    /(no CUDA-capable device|CUDA driver version|libcuda|cuInit failed|Metal device not found|unsupported GPU)/i.test(
      clean,
    )
  ) {
    const detail = strippedPrimary || clean;
    return `GPU driver failed to initialize for Agent Q (${detail}). Check your GPU driver or use Cloud / a remote GPU.`;
  }

  if (/(EADDRINUSE|Address already in use|failed to bind)/i.test(clean)) {
    const detail = strippedPrimary || "port already in use";
    return `Local Agent Q server could not bind port (${detail}). Retry to allocate a fresh port.`;
  }

  if (tailIdx >= 0 && strippedPrimary.length > 0) {
    return `Agent Q local runtime failed to start: ${strippedPrimary}`;
  }

  return clean;
}

export interface Qwen4HealthPayload {
  readonly ok: true;
  readonly engine: string | null;
  readonly ctx: number | null;
  readonly model: string | null;
  readonly mtpReady?: boolean | undefined;
  readonly visionReady?: boolean | undefined;
  readonly allocatedMb?: number | undefined;
  readonly pleMmapMb?: number | undefined;
  readonly inFlightRequests?: number | undefined;
  readonly draining?: boolean | undefined;
  readonly gpuResidentBytes?: number | undefined;
  readonly hostAnonBytes?: number | undefined;
  readonly peakFootprintBytes?: number | undefined;
  readonly kernelCacheHit?: boolean | undefined;
  readonly compileMs?: number | undefined;
}

export interface Qwen4StartupStatus {
  readonly phase: string;
  readonly detail?: string | undefined;
}

const QWEN4_STATUS_LOG_PREFIX = "[psionic-qwen4-status] ";

export function parseQwen4StartupStatusLine(line: string): Qwen4StartupStatus | null {
  const idx = line.indexOf(QWEN4_STATUS_LOG_PREFIX);
  if (idx === -1) return null;
  const jsonPart = line.slice(idx + QWEN4_STATUS_LOG_PREFIX.length).trim();
  if (!jsonPart.startsWith("{")) return null;
  try {
    const raw = JSON.parse(jsonPart) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const rawPhase = typeof rec["phase"] === "string" ? rec["phase"].trim() : "";
    if (rawPhase.length === 0) return null;
    const phase =
      rawPhase === "repack"
        ? "Repacking 16 GB Q4 trunk…"
        : rawPhase === "dvocab"
          ? "Preparing 40.9K draft head…"
          : rawPhase;
    let detail =
      typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
        ? rec["detail"].trim()
        : undefined;
    if (detail === undefined) {
      const repackPct =
        typeof rec["repack_pct"] === "number" && Number.isFinite(rec["repack_pct"])
          ? Math.max(0, Math.min(100, Math.round(rec["repack_pct"])))
          : undefined;
      const repackDoneMb =
        typeof rec["repack_done_mb"] === "number" && Number.isFinite(rec["repack_done_mb"])
          ? Math.round(rec["repack_done_mb"])
          : undefined;
      const repackTotalMb =
        typeof rec["repack_total_mb"] === "number" && Number.isFinite(rec["repack_total_mb"])
          ? Math.round(rec["repack_total_mb"])
          : undefined;
      if (repackDoneMb !== undefined && repackTotalMb !== undefined && repackTotalMb > 0) {
        const pct = repackPct ?? Math.min(100, Math.round((repackDoneMb / repackTotalMb) * 100));
        detail = `${pct}% (${repackDoneMb} / ${repackTotalMb} MiB · cached in ~/.openagents/cache/psionic)`;
      } else if (repackPct !== undefined) {
        detail = `${repackPct}% · caching Q4 trunk repack`;
      }
    }
    return {
      phase,
      ...(detail !== undefined ? { detail } : {}),
    };
  } catch {
    return null;
  }
}

export function parseQwen4LocalHealthPayload(raw: unknown): Qwen4HealthPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const isOk = rec["ok"] === true || rec["status"] === "ok";
  if (!isOk) return null;
  const engine =
    typeof rec["engine"] === "string"
      ? rec["engine"]
      : typeof rec["backend"] === "string"
        ? rec["backend"]
        : null;
  const ctx =
    typeof rec["ctx"] === "number" && Number.isFinite(rec["ctx"])
      ? rec["ctx"]
      : typeof rec["max_ctx"] === "number" && Number.isFinite(rec["max_ctx"])
        ? rec["max_ctx"]
        : null;
  const mtpReady = typeof rec["mtp_ready"] === "boolean" ? rec["mtp_ready"] : undefined;
  const visionReady = typeof rec["vision_ready"] === "boolean" ? rec["vision_ready"] : undefined;
  const allocatedMb =
    typeof rec["allocated_mb"] === "number" && Number.isFinite(rec["allocated_mb"])
      ? rec["allocated_mb"]
      : undefined;
  const pleMmapMb =
    typeof rec["ple_mmap_mb"] === "number" && Number.isFinite(rec["ple_mmap_mb"])
      ? rec["ple_mmap_mb"]
      : undefined;
  const rawInFlight = rec["in_flight_requests"] ?? rec["inFlightRequests"] ?? rec["in_flight"];
  const inFlightRequests =
    typeof rawInFlight === "number" && Number.isFinite(rawInFlight) && rawInFlight >= 0
      ? Math.trunc(rawInFlight)
      : undefined;
  const draining = typeof rec["draining"] === "boolean" ? rec["draining"] : undefined;
  const gpuResidentBytes =
    typeof rec["gpu_resident_bytes"] === "number" &&
    Number.isFinite(rec["gpu_resident_bytes"]) &&
    rec["gpu_resident_bytes"] >= 0
      ? rec["gpu_resident_bytes"]
      : undefined;
  const hostAnonBytes =
    typeof rec["host_anon_bytes"] === "number" &&
    Number.isFinite(rec["host_anon_bytes"]) &&
    rec["host_anon_bytes"] >= 0
      ? rec["host_anon_bytes"]
      : undefined;
  const peakFootprintBytes =
    typeof rec["peak_footprint_bytes"] === "number" &&
    Number.isFinite(rec["peak_footprint_bytes"]) &&
    rec["peak_footprint_bytes"] >= 0
      ? rec["peak_footprint_bytes"]
      : undefined;
  const kernelCacheHit =
    typeof rec["kernel_cache_hit"] === "boolean" ? rec["kernel_cache_hit"] : undefined;
  const compileMs =
    typeof rec["compile_ms"] === "number" &&
    Number.isFinite(rec["compile_ms"]) &&
    rec["compile_ms"] >= 0
      ? rec["compile_ms"]
      : undefined;
  return {
    ok: true,
    engine,
    ctx,
    model: typeof rec["model"] === "string" ? rec["model"] : null,
    ...(mtpReady !== undefined ? { mtpReady } : {}),
    ...(visionReady !== undefined ? { visionReady } : {}),
    ...(allocatedMb !== undefined ? { allocatedMb } : {}),
    ...(pleMmapMb !== undefined ? { pleMmapMb } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {}),
  };
}
