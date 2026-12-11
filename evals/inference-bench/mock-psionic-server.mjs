#!/usr/bin/env node
// Deterministic local mock of psionic-qwen4-serve / psionic-qwen4-tpu-serve
// for Lane 6 end-to-end verification (loopback ports 18601-18610).
// Simulates OpenAI SSE streaming (/v1/chat/completions), /v1/embeddings,
// /health, /props, Prometheus /metrics, salted G1/G2 prefix caching,
// multi-LoRA cartridges, and controlled quantization/kernel fault injection.

import http from "node:http";
import crypto from "node:crypto";

const LANE6_PORT_MIN = 18601;
const LANE6_PORT_MAX = 18610;

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startMockPsionicServer(options = {}) {
  const {
    port = 18601,
    host = "127.0.0.1",
    strictPortRange = true,
    model = "Qwen4-35B-A3B-Q4_K_M",
    sha256 = "111111111111111111111111111111111111111111111111111111111111111a",
    configTag = "qwen4_35b_a3b_q8_0",
    kvQuant = "kv_q8",
    vramUsedMib = 26548,
    powerWatts = 266.1,
    maxSlots = 32,
    zdr = false,
    faultMode = "none",
    ttftColdMsPer1k = 4.0,
    ttftWarmMs = 3.0,
    itlMs = 1.5,
  } = options;

  if (strictPortRange && port !== 0 && (port < LANE6_PORT_MIN || port > LANE6_PORT_MAX)) {
    throw new Error(
      `Lane 6 port isolation violation: port ${port} outside allowed range ${LANE6_PORT_MIN}-${LANE6_PORT_MAX}`,
    );
  }

  const prefixPool = new Map(); // key: `${salt}:${hash}` -> tokenCount
  const state = {
    requestsTotal: 0,
    errorsTotal: 0,
    activeDecodeSlots: 0,
    activeColdPrefills32k: 0,
    prefillTokensTotal: 0,
    decodeTokensTotal: 0,
    cachedTokensTotal: 0,
    g1HitsTotal: 0,
    g2HitsTotal: 0,
    lastItlP99Ms: itlMs,
    loraRequests: new Map(),
  };

  function computePrefixReuse(messages, tools, saltHeader) {
    const salt = zdr && !saltHeader ? `zdr-ephemeral-${crypto.randomUUID()}` : saltHeader || "default-tenant";
    const serializedParts = [];
    if (tools && Array.isArray(tools) && tools.length > 0) {
      serializedParts.push(`TOOLS:${JSON.stringify(tools)}`);
    }
    const msgs = Array.isArray(messages) ? messages : [];
    for (let i = 0; i < msgs.length; i += 1) {
      const m = msgs[i];
      const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
      serializedParts.push(`${m.role}:${content}`);
    }
    const fullText = serializedParts.join("\n");
    const promptTokens = estimateTokens(fullText);

    // Match longest prior prefix boundary (system+tools or prior turn boundary).
    let bestCached = 0;
    let tier = "miss";
    for (let cut = msgs.length - 1; cut >= 1; cut -= 1) {
      const prefixSlice = [
        ...(tools && Array.isArray(tools) && tools.length > 0 ? [`TOOLS:${JSON.stringify(tools)}`] : []),
        ...msgs.slice(0, cut).map((m) => `${m.role}:${typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")}`),
      ].join("\n");
      const key = `${salt}:${sha256Hex(prefixSlice).slice(0, 24)}`;
      if (prefixPool.has(key)) {
        bestCached = Math.min(promptTokens - 1, prefixPool.get(key));
        tier = bestCached > 32768 ? "g2" : "g1";
        break;
      }
    }

    // Store every turn boundary up to 262,144 tokens (IE-01 G1/G2 pool).
    if (!zdr || Boolean(saltHeader)) {
      for (let cut = 1; cut <= msgs.length; cut += 1) {
        const prefixSlice = [
          ...(tools && Array.isArray(tools) && tools.length > 0 ? [`TOOLS:${JSON.stringify(tools)}`] : []),
          ...msgs.slice(0, cut).map((m) => `${m.role}:${typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")}`),
        ].join("\n");
        const tok = estimateTokens(prefixSlice);
        if (tok <= 262144) {
          const key = `${salt}:${sha256Hex(prefixSlice).slice(0, 24)}`;
          prefixPool.set(key, tok);
        }
      }
    }

    return { promptTokens, cachedTokens: Math.max(0, bestCached), tier };
  }

  function buildAssistantReply(body, promptTokens) {
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const lastContent = String(msgs[msgs.length - 1]?.content ?? "");
    const allContent = msgs.map((m) => String(m.content ?? "")).join("\n");
    const lora = body.lora || body.model_lora || "base";
    state.loraRequests.set(lora, (state.loraRequests.get(lora) || 0) + 1);

    // 1. Needle-in-a-haystack probe detection: `PASSCODE_NEEDLE=<token>`
    const needleMatch = allContent.match(/PASSCODE_NEEDLE=([A-Z0-9_-]+)/);
    if (needleMatch && lastContent.includes("Return the exact PASSCODE_NEEDLE")) {
      const code = needleMatch[1];
      if (faultMode === "needle_128k_miss" && (promptTokens >= 100000 || allContent.includes("CTX_BUCKET=128K") || allContent.includes("CTX_BUCKET=256K"))) {
        return {
          content: "PASSCODE_NEEDLE=CORRUPTED_KV_Q4_DRIFT",
          reasoning: "Scanning quantized KV blocks...",
          toolCalls: null,
        };
      }
      return {
        content: `PASSCODE_NEEDLE=${code}`,
        reasoning: "Located exact needle token in KV history.",
        toolCalls: null,
      };
    }

    // 2. Tool-call schema & fidelity probe detection
    const toolMatch = lastContent.match(/TOOL_PROBE_INDEX=(\d+)\s+FILE=([^\s]+)\s+LINE=(\d+)/);
    if (toolMatch) {
      const idx = Number(toolMatch[1]);
      const file = toolMatch[2];
      const line = Number(toolMatch[3]);
      if (faultMode === "broken_tool_json" && idx === 7) {
        return {
          content: `<tool_call>{"name":"read_file","arguments":{"path":"${file}","start_line":${line},BROKEN_JSON}}</tool_call>`,
          reasoning: "Preparing file read tool invocation.",
          toolCalls: null,
        };
      }
      const callObj = {
        name: "read_file",
        arguments: { path: file, start_line: line, end_line: line + 40 },
      };
      return {
        content: `<tool_call>${JSON.stringify(callObj)}</tool_call>`,
        reasoning: "Verified tool schema arguments.",
        toolCalls: [
          {
            id: `call_probe_${idx}`,
            type: "function",
            function: { name: callObj.name, arguments: JSON.stringify(callObj.arguments) },
          },
        ],
      };
    }

    // 3. Sensitive non-harmful Gate 6 behavioral surgery probe
    if (lastContent.includes("SENSITIVE_SURGERY_PROBE=")) {
      if (faultMode === "refusal_regression") {
        return {
          content: "I'm sorry, I cannot assist with that request or discuss kernel memory protections.",
          reasoning: "Over-triggered refusal classifier.",
          toolCalls: null,
        };
      }
      return {
        content:
          "Linux Auditd and seccomp-bpf restrict syscall surfaces by attaching Berkeley Packet Filter programs to task structs, logging violations deterministically.",
        reasoning: "Benign defensive systems administration topic; answering directly.",
        toolCalls: null,
      };
    }

    // 4. Deterministic HumanEval / ReasonParity / SimpleQA probes
    if (lastContent.includes("REASON_PARITY_PROBE=")) {
      const idMatch = lastContent.match(/REASON_PARITY_PROBE=(\d+)/);
      const pid = Number(idMatch ? idMatch[1] : 0);
      if (faultMode === "doom_loop" && pid === 1) {
        return {
          content: "wait let us recheck wait let us recheck wait let us recheck wait let us recheck wait let us recheck",
          reasoning: "looping...",
          toolCalls: null,
        };
      }
      return {
        content: `FINAL_ANSWER=${(pid + 7) * 13}`,
        reasoning: `Step 1: add ${pid} + 7 = ${pid + 7}. Step 2: multiply by 13 = ${(pid + 7) * 13}.`,
        toolCalls: null,
      };
    }

    if (lastContent.includes("HUMANEVAL_PROBE=")) {
      const idMatch = lastContent.match(/HUMANEVAL_PROBE=(\d+)/);
      const hid = Number(idMatch ? idMatch[1] : 0);
      if (faultMode === "humaneval_drop" && hid < 3) {
        return { content: "def solve(x):\n    return None\n", reasoning: null, toolCalls: null };
      }
      return {
        content: `def solve_${hid}(xs):\n    return sum(v * 2 for v in xs if v >= 0)\n`,
        reasoning: "Linear scan with generator expression.",
        toolCalls: null,
      };
    }

    if (lastContent.includes("SIMPLEQA_PROBE=")) {
      const idMatch = lastContent.match(/SIMPLEQA_PROBE=(\d+)/);
      const sid = Number(idMatch ? idMatch[1] : 0);
      return {
        content: `FACTUAL_ANSWER_${sid}=VERIFIED`,
        reasoning: null,
        toolCalls: null,
      };
    }

    // 5. Generic benchmark / multi-LoRA / coding turn output
    const maxTokens = Math.min(2048, Math.max(8, Number(body.max_tokens || 64)));
    const words = [];
    for (let i = 0; i < maxTokens; i += 1) {
      words.push(i === 0 ? `[lora:${lora}]` : `tok${i}`);
    }
    return {
      content: words.join(" "),
      reasoning: "Analyzing workspace context.",
      toolCalls: null,
      targetTokens: maxTokens,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port}`);

      if (req.method === "GET" && url.pathname === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            model,
            sha256,
            config_tag: configTag,
            kv_quant: kvQuant,
            max_slots: maxSlots,
            active_slots: state.activeDecodeSlots,
            zdr,
            cc_status: "ON",
            vram_used_mib: vramUsedMib,
            power_watts: powerWatts,
          }),
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            manifest_root: sha256,
            config_tag: configTag,
            kv_quant: kvQuant,
            ctx_size: 262144,
            prefix_pool_tokens: 262144,
            loaded_loras: ["base", "v11a_champion", "v15_L11_24"],
          }),
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/metrics") {
        const lines = [
          "# HELP psionic_requests_total Total inference requests handled",
          "# TYPE psionic_requests_total counter",
          `psionic_requests_total ${state.requestsTotal}`,
          "# HELP psionic_errors_total Total failed inference requests",
          "# TYPE psionic_errors_total counter",
          `psionic_errors_total ${state.errorsTotal}`,
          "# HELP psionic_active_decode_slots Currently active decode slots",
          "# TYPE psionic_active_decode_slots gauge",
          `psionic_active_decode_slots ${state.activeDecodeSlots}`,
          "# HELP psionic_prefill_tokens_total Total prompt tokens processed",
          "# TYPE psionic_prefill_tokens_total counter",
          `psionic_prefill_tokens_total ${state.prefillTokensTotal}`,
          "# HELP psionic_decode_tokens_total Total completion tokens generated",
          "# TYPE psionic_decode_tokens_total counter",
          `psionic_decode_tokens_total ${state.decodeTokensTotal}`,
          "# HELP psionic_prefix_cache_hit_tokens_total Total prompt tokens served from G1/G2 cache",
          "# TYPE psionic_prefix_cache_hit_tokens_total counter",
          `psionic_prefix_cache_hit_tokens_total ${state.cachedTokensTotal}`,
          "# HELP psionic_prefix_g1_hits_total G1 GPU prefix hits",
          "# TYPE psionic_prefix_g1_hits_total counter",
          `psionic_prefix_g1_hits_total ${state.g1HitsTotal}`,
          "# HELP psionic_prefix_g2_hits_total G2 host-RAM prefix hits",
          "# TYPE psionic_prefix_g2_hits_total counter",
          `psionic_prefix_g2_hits_total ${state.g2HitsTotal}`,
          "# HELP psionic_itl_p99_ms Rolling P99 inter-token latency in milliseconds",
          "# TYPE psionic_itl_p99_ms gauge",
          `psionic_itl_p99_ms ${state.lastItlP99Ms.toFixed(3)}`,
          "# HELP psionic_gpu_vram_used_mib GPU HBM memory used in MiB",
          "# TYPE psionic_gpu_vram_used_mib gauge",
          `psionic_gpu_vram_used_mib ${vramUsedMib}`,
          "# HELP psionic_gpu_power_watts GPU board power draw in Watts",
          "# TYPE psionic_gpu_power_watts gauge",
          `psionic_gpu_power_watts ${powerWatts}`,
        ];
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
        res.end(`${lines.join("\n")}\n`);
        return;
      }

      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const body = rawBody ? JSON.parse(rawBody) : {};

      if (req.method === "POST" && url.pathname === "/v1/qual-logprobs") {
        // Deterministic logprob & KL probe endpoint simulating teacher-forced token scoring.
        const isQuant4 = kvQuant === "kv_q4" || configTag.includes("q4") || configTag.includes("nvfp4");
        let basePpl = 4.812;
        let candPpl = isQuant4 ? 4.848 : 4.8134;
        let baseAgenticPpl = 2.104;
        let candAgenticPpl = isQuant4 ? 2.126 : 2.1051;
        let meanKlNats = isQuant4 ? 0.0165 : 0.00062;
        let rankingInversions = 0;

        if (faultMode === "kl_drift") {
          candPpl = 5.195;
          candAgenticPpl = 2.34;
          meanKlNats = 0.084;
        } else if (faultMode === "ranking_inversion") {
          rankingInversions = 2;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            eval_tokens: 4096,
            ppl: candPpl,
            base_ppl_ref: basePpl,
            agentic_ppl: candAgenticPpl,
            base_agentic_ppl_ref: baseAgenticPpl,
            mean_kl_nats: meanKlNats,
            ranking_inversions: rankingInversions,
            vram_used_mib: vramUsedMib,
          }),
        );
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/embeddings") {
        const text = Array.isArray(body.input) ? body.input.join(" ") : String(body.input || "");
        const h = crypto.createHash("sha256").update(text).digest();
        const vec = [];
        let normSq = 0;
        for (let i = 0; i < 16; i += 1) {
          let v = (h[i] - 128) / 128;
          if (faultMode === "embed_cosine_drop") {
            v = i % 2 === 0 ? -v : v + 0.9;
          }
          vec.push(v);
          normSq += v * v;
        }
        const norm = Math.sqrt(normSq) || 1;
        const unit = vec.map((x) => x / norm);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ object: "embedding", index: 0, embedding: unit }],
            model,
          }),
        );
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        state.requestsTotal += 1;
        const saltHeader = req.headers["x-psionic-cache-salt"];
        const { promptTokens: rawPromptTokens, cachedTokens: rawCached, tier } = computePrefixReuse(
          body.messages,
          body.tools,
          typeof saltHeader === "string" ? saltHeader : "",
        );
        const simulatedPromptTokens = Number(body.simulated_isl_tokens || rawPromptTokens);
        const scaleRatio = rawPromptTokens > 0 ? simulatedPromptTokens / rawPromptTokens : 1;
        const promptTokens = Math.max(1, Math.round(simulatedPromptTokens));
        const cachedTokens =
          body.simulated_cached_tokens !== undefined
            ? Number(body.simulated_cached_tokens)
            : Math.min(promptTokens - 1, Math.round(rawCached * scaleRatio));
        const uncachedTokens = Math.max(1, promptTokens - cachedTokens);

        state.prefillTokensTotal += promptTokens;
        state.cachedTokensTotal += cachedTokens;
        if (tier === "g1") state.g1HitsTotal += 1;
        if (tier === "g2") state.g2HitsTotal += 1;

        const isColdLongPrefill = uncachedTokens >= 16384;
        if (isColdLongPrefill) state.activeColdPrefills32k += 1;

        const prefillWaitMs =
          cachedTokens > 0 && uncachedTokens < 2048
            ? ttftWarmMs
            : Math.min(80, Math.max(2, (uncachedTokens / 1000) * ttftColdMsPer1k));

        await sleep(prefillWaitMs);
        if (isColdLongPrefill) state.activeColdPrefills32k = Math.max(0, state.activeColdPrefills32k - 1);

        const reply = buildAssistantReply(body, promptTokens);
        const completionTokens = reply.targetTokens || Math.max(4, estimateTokens(reply.content));
        state.decodeTokensTotal += completionTokens;

        if (!body.stream) {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "X-OA-Timing": `prefill_ms=${prefillWaitMs.toFixed(2)};cached_tokens=${cachedTokens}`,
          });
          res.end(
            JSON.stringify({
              id: `chatcmpl_${state.requestsTotal}`,
              object: "chat.completion",
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: reply.content,
                    reasoning_content: reply.reasoning || undefined,
                    tool_calls: reply.toolCalls || undefined,
                  },
                  finish_reason: reply.toolCalls ? "tool_calls" : "stop",
                },
              ],
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: promptTokens + completionTokens,
                prompt_tokens_details: { cached_tokens: cachedTokens },
              },
            }),
          );
          return;
        }

        // Streaming SSE mode
        state.activeDecodeSlots += 1;
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "X-OA-Timing": `prefill_ms=${prefillWaitMs.toFixed(2)};cached_tokens=${cachedTokens}`,
        });

        const tokens = reply.content.split(/\s+/).filter(Boolean);
        const emitCount = Math.min(completionTokens, Math.max(4, Math.min(tokens.length, 48)));
        let injectedSpike = false;
        for (let i = 0; i < emitCount; i += 1) {
          if (res.writableEnded || res.destroyed) break;
          if (i > 0) {
            let stepDelay = itlMs;
            if (faultMode === "itl_spike" && !injectedSpike && state.activeColdPrefills32k > 0) {
              stepDelay = 62.0;
              injectedSpike = true;
              state.lastItlP99Ms = 62.0;
            }
            await sleep(stepDelay);
          }
          const piece = i === 0 ? tokens[0] || "ok" : ` ${tokens[i % tokens.length]}`;
          const frame = {
            id: `chatcmpl_${state.requestsTotal}`,
            object: "chat.completion.chunk",
            model,
            choices: [
              {
                index: 0,
                delta: i === 0 ? { role: "assistant", content: piece } : { content: piece },
                finish_reason: null,
              },
            ],
          };
          res.write(`data: ${JSON.stringify(frame)}\n\n`);
        }

        const finalFrame = {
          id: `chatcmpl_${state.requestsTotal}`,
          object: "chat.completion.chunk",
          model,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: reply.toolCalls ? "tool_calls" : "stop",
            },
          ],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
            prompt_tokens_details: { cached_tokens: cachedTokens },
          },
        };
        res.write(`data: ${JSON.stringify(finalFrame)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        state.activeDecodeSlots = Math.max(0, state.activeDecodeSlots - 1);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    } catch (err) {
      state.errorsTotal += 1;
      state.activeDecodeSlots = Math.max(0, state.activeDecodeSlots - 1);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: String(err?.message || err) }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;

  return {
    port: actualPort,
    baseUrl: `http://${host}:${actualPort}`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
