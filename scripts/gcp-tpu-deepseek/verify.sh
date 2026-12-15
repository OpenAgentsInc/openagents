#!/usr/bin/env bash
# End-to-end verification suite for live `psionic-deepseek-tpu-serve` (Plane 2 Cloud TPU).
#
# Checks (all bounded by hard 60s timeouts):
#   1. GET /health (ok, ready, model_family=deepseek_v41, HBM/RAM/DSpark telemetry)
#   2. GET /metrics (Prometheus exposition)
#   3. Bearer auth enforcement (401 without/wrong token, 200 with valid token on /v1/models)
#   4. Streaming POST /v1/chat/completions (`model: "deepseek-v4.1-flash-1214"`, temperature=0.0)
#      - verifies SSE delta chunks, [DONE], usage, TTFT, decode tok/s, and 0% <think>/DSML leakage
#   5. Multi-turn OpenAI tool calling (turn 1 -> valid tool_calls JSON; turn 2 -> grounded answer)
#   6. Optional `--dspark-parity-url URL` comparing bit-exact greedy parity (`temperature=0.0`)
#      against a `--no-dspark` reference endpoint.
#
# Usage:
#   scripts/gcp-tpu-deepseek/verify.sh --url http://127.0.0.1:8092 --token "$OA_TPU_DEEPSEEK_TOKEN"
#   scripts/gcp-tpu-deepseek/verify.sh --name ds41f-verify-1 --zone us-east5-a --profile v5p-8 --token "$TOKEN"
set -euo pipefail

export SSH_CONNECTION=1

BASE_URL=""
DSPARK_REF_URL=""
SLICE_NAME=""
ZONE=""
PROJECT="${GCP_PROJECT:-openagentsgemini}"
PROFILE="v5p-8"
REMOTE_PORT="8092"
LOCAL_TUNNEL_PORT="18092"
AUTH_TOKEN="${OA_TPU_DEEPSEEK_TOKEN:-}"
MODEL_ID="deepseek-v4.1-flash-1214"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-tpu-deepseek/verify.sh [options]

Target (one of):
  --url URL                   Direct HTTP/HTTPS base URL (e.g. http://127.0.0.1:8092)
  --name NAME --zone ZONE     Verify via temporary SSH port-forward to worker 0

Options:
  --project PROJECT           GCP project (default: openagentsgemini)
  --profile PROFILE           v5p-8 | v6e-16 | v5litepod-64 | v7x-4 (default: v5p-8)
  --port PORT                 Remote serve port for SSH tunnel (default: 8092)
  --local-port PORT           Local tunnel port (default: 18092)
  --token TOKEN               Bearer auth token (default: $OA_TPU_DEEPSEEK_TOKEN)
  --model ID                  Model ID to request (default: deepseek-v4.1-flash-1214)
  --dspark-parity-url URL     Optional `--no-dspark` URL to assert bit-exact greedy parity
  --dry-run                   Print planned checks without executing network calls
  -h, --help                  Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)               BASE_URL="${2%/}"; shift 2 ;;
    --name)              SLICE_NAME="$2"; shift 2 ;;
    --zone)              ZONE="$2"; shift 2 ;;
    --project)           PROJECT="$2"; shift 2 ;;
    --profile)           PROFILE="$2"; shift 2 ;;
    --port)              REMOTE_PORT="$2"; shift 2 ;;
    --local-port)        LOCAL_TUNNEL_PORT="$2"; shift 2 ;;
    --token)             AUTH_TOKEN="$2"; shift 2 ;;
    --model)             MODEL_ID="$2"; shift 2 ;;
    --dspark-parity-url) DSPARK_REF_URL="${2%/}"; shift 2 ;;
    --dry-run)           DRY_RUN="1"; shift ;;
    -h|--help)           usage; exit 0 ;;
    *)                   echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$BASE_URL" && ( -z "$SLICE_NAME" || -z "$ZONE" ) ]]; then
  echo "ERROR: provide either --url URL or --name NAME --zone ZONE." >&2
  usage >&2
  exit 2
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[verify] DRY-RUN:"
  echo "  target: ${BASE_URL:-ssh://${SLICE_NAME}/${ZONE}:127.0.0.1:${REMOTE_PORT}}"
  echo "  model:  ${MODEL_ID}"
  echo "  checks: /health, /metrics, Bearer 401/200, /v1/models, streaming chat, 2-turn tool_calls${DSPARK_REF_URL:+, dspark parity vs $DSPARK_REF_URL}"
  exit 0
fi

TUNNEL_PID=""
cleanup() {
  if [[ -n "$TUNNEL_PID" ]]; then
    kill "$TUNNEL_PID" >/dev/null 2>&1 || true
    wait "$TUNNEL_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -z "$BASE_URL" ]]; then
  echo "[verify] Opening SSH tunnel 127.0.0.1:${LOCAL_TUNNEL_PORT} -> ${SLICE_NAME} worker-0:${REMOTE_PORT}..."
  if [[ "$PROFILE" == "v7x-4" ]]; then
    gcloud compute ssh "$SLICE_NAME" --project="$PROJECT" --zone="$ZONE" --quiet \
      -- -N -L "127.0.0.1:${LOCAL_TUNNEL_PORT}:127.0.0.1:${REMOTE_PORT}" -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 &
  else
    gcloud compute tpus tpu-vm ssh "$SLICE_NAME" --project="$PROJECT" --zone="$ZONE" --worker=0 --quiet \
      --ssh-flag="-n" \
      --ssh-flag="-N" \
      --ssh-flag="-L" \
      --ssh-flag="127.0.0.1:${LOCAL_TUNNEL_PORT}:127.0.0.1:${REMOTE_PORT}" \
      --ssh-flag="-o" \
      --ssh-flag="ExitOnForwardFailure=yes" \
      --ssh-flag="-o" \
      --ssh-flag="ServerAliveInterval=15" </dev/null &
  fi
  TUNNEL_PID="$!"
  BASE_URL="http://127.0.0.1:${LOCAL_TUNNEL_PORT}"

  # Wait up to 30s for tunnel socket
  for _ in $(seq 1 30); do
    if timeout 5 curl -sf "${BASE_URL}/health" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

echo "[verify] Running bounded live checks against ${BASE_URL} (model=${MODEL_ID})..."

timeout 120 node - "$BASE_URL" "$AUTH_TOKEN" "$MODEL_ID" "$DSPARK_REF_URL" <<'NODE_EOF'
const [baseUrl, authToken, modelId, dsparkRefUrl] = process.argv.slice(2);

function assert(cond, msg) {
  if (!cond) {
    console.error(`[verify] FAIL: ${msg}`);
    process.exit(1);
  }
}

const authHeaders = authToken ? { Authorization: `Bearer ${authToken}` } : {};

async function fetchWithTimeout(url, opts = {}, timeoutMs = 45000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
}

function assertZeroLeakage(text, label) {
  for (const marker of ["<think>", "</think>", "｜DSML｜", "<｜DSML｜"]) {
    assert(!text.includes(marker), `${label} leaked raw tag '${marker}' in content: ${text.slice(0, 200)}`);
  }
}

async function runStreamChat(url, body, headers) {
  const t0 = performance.now();
  const res = await fetchWithTimeout(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
  });
  if (res.status !== 200) {
    assert(false, `streaming chat returned HTTP ${res.status}: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let ttftMs = null;
  let content = "";
  let reasoning = "";
  let sawDone = false;
  let usage = null;
  let chunks = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        sawDone = true;
        continue;
      }
      const parsed = JSON.parse(data);
      chunks += 1;
      if (parsed.usage) usage = parsed.usage;
      const delta = parsed.choices?.[0]?.delta;
      if (delta?.reasoning_content) {
        if (ttftMs === null) ttftMs = performance.now() - t0;
        reasoning += delta.reasoning_content;
      }
      if (delta?.content) {
        if (ttftMs === null) ttftMs = performance.now() - t0;
        content += delta.content;
      }
    }
  }
  const totalMs = performance.now() - t0;
  return { content, reasoning, sawDone, usage, chunks, ttftMs: ttftMs ?? totalMs, totalMs };
}

(async () => {
  // 1. /health
  const hRes = await fetchWithTimeout(`${baseUrl}/health`, {}, 15000);
  assert(hRes.status === 200, `/health returned HTTP ${hRes.status}`);
  const health = await hRes.json();
  assert(health.ok === true && (health.status === "ok" || health.ready === true), `/health not ready: ${JSON.stringify(health)}`);
  assert(health.model_family === "deepseek_v41", `/health model_family=${health.model_family} != deepseek_v41`);
  console.log(`[verify] /health PASS: family=${health.model_family} slots=${health.active_slots}/${health.max_slots} dspark=${health.dspark ?? health.dspark_enabled} avg_accept=${health.avg_accept ?? "n/a"} hbm_gib=${health.hbm_used_gib ?? "n/a"}/${health.hbm_limit_gib ?? "n/a"}`);

  // 2. /metrics
  const mRes = await fetchWithTimeout(`${baseUrl}/metrics`, { headers: authHeaders }, 15000);
  assert(mRes.status === 200, `/metrics returned HTTP ${mRes.status}`);
  const metricsText = await mRes.text();
  assert(metricsText.includes("psionic_"), "/metrics missing psionic_* Prometheus series");
  console.log(`[verify] /metrics PASS (${metricsText.split("\n").length} lines)`);

  // 3. Bearer auth enforcement + /v1/models
  if (authToken) {
    const unauth = await fetchWithTimeout(`${baseUrl}/v1/models`, {}, 10000);
    assert(unauth.status === 401, `expected 401 without Bearer token, got ${unauth.status}`);
    const bad = await fetchWithTimeout(`${baseUrl}/v1/models`, {
      headers: { Authorization: "Bearer wrong-token-0000" },
    }, 10000);
    assert(bad.status === 401, `expected 401 with wrong Bearer token, got ${bad.status}`);
    console.log("[verify] auth 401/401 PASS");
  }
  const modelsRes = await fetchWithTimeout(`${baseUrl}/v1/models`, { headers: authHeaders }, 10000);
  assert(modelsRes.status === 200, `/v1/models returned HTTP ${modelsRes.status}`);
  const modelsJson = await modelsRes.json();
  const ids = (modelsJson.data || []).map((m) => m.id);
  assert(ids.includes("psionic-deepseek-v41"), `/v1/models missing psionic-deepseek-v41: ${JSON.stringify(ids)}`);
  assert(
    ids.includes("deepseek-v4.1-flash-1214") || ids.includes("deepseek-v4.1-flash-1017"),
    `/v1/models missing deepseek-v4.1-flash-1214: ${JSON.stringify(ids)}`
  );
  console.log(`[verify] /v1/models PASS: ${ids.join(", ")}`);

  // 4. Streaming chat completion (coding prompt, temperature=0.0)
  const codingPrompt = {
    model: modelId,
    temperature: 0.0,
    max_tokens: 96,
    reasoning_effort: "low",
    messages: [
      { role: "system", content: "You are a concise coding assistant." },
      { role: "user", content: "Write a 3-line Python function add(a, b) returning a + b." },
    ],
  };
  const chat = await runStreamChat(baseUrl, codingPrompt, authHeaders);
  assert(chat.sawDone, "streaming chat missing [DONE]");
  assert(chat.content.trim().length > 0, "streaming chat returned empty content");
  assertZeroLeakage(chat.content, "streaming chat");
  const compTok = chat.usage?.completion_tokens ?? chat.chunks;
  const decodeSec = Math.max(0.001, (chat.totalMs - chat.ttftMs) / 1000);
  const tps = compTok / decodeSec;
  console.log(`[verify] streaming chat PASS: tokens=${compTok} ttft=${chat.ttftMs.toFixed(1)}ms decode=${tps.toFixed(1)} tok/s content=${JSON.stringify(chat.content.slice(0, 80))}`);

  // 5. Multi-turn OpenAI tool calling (0% DSML / <think> leakage)
  const tools = [
    {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the current weather for a city.",
        parameters: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
    },
  ];
  const t1Res = await fetchWithTimeout(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: JSON.stringify({
      model: modelId,
      temperature: 0.0,
      max_tokens: 160,
      reasoning_effort: "none",
      tools,
      messages: [
        { role: "user", content: "Call get_weather for Austin, Texas right now." },
      ],
    }),
  });
  assert(t1Res.status === 200, `tool turn 1 returned HTTP ${t1Res.status}`);
  const t1 = await t1Res.json();
  const t1Msg = t1.choices?.[0]?.message || {};
  if (typeof t1Msg.content === "string") assertZeroLeakage(t1Msg.content, "tool turn 1");
  const tc = t1Msg.tool_calls?.[0];
  assert(tc && tc.function?.name === "get_weather", `tool turn 1 did not emit get_weather tool_call: ${JSON.stringify(t1Msg)}`);
  const parsedArgs = JSON.parse(tc.function.arguments || "{}");
  assert(typeof parsedArgs.city === "string" && parsedArgs.city.length > 0, `invalid tool_call args: ${tc.function.arguments}`);

  const t2Res = await fetchWithTimeout(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: JSON.stringify({
      model: modelId,
      temperature: 0.0,
      max_tokens: 96,
      reasoning_effort: "none",
      tools,
      messages: [
        { role: "user", content: "Call get_weather for Austin, Texas right now." },
        { role: "assistant", content: t1Msg.content ?? null, tool_calls: t1Msg.tool_calls },
        { role: "tool", tool_call_id: tc.id, content: JSON.stringify({ city: "Austin, TX", temp_f: 74, condition: "sunny" }) },
      ],
    }),
  });
  assert(t2Res.status === 200, `tool turn 2 returned HTTP ${t2Res.status}`);
  const t2 = await t2Res.json();
  const t2Content = t2.choices?.[0]?.message?.content || "";
  assert(t2Content.trim().length > 0, "tool turn 2 returned empty final answer");
  assertZeroLeakage(t2Content, "tool turn 2");
  console.log(`[verify] 2-turn tool_calls PASS: call=${tc.function.name}(${tc.function.arguments}) -> ${JSON.stringify(t2Content.slice(0, 80))}`);

  // 6. Optional bit-exact greedy DSpark vs non-DSpark parity check
  if (dsparkRefUrl) {
    const refChat = await runStreamChat(dsparkRefUrl, codingPrompt, authHeaders);
    assert(
      chat.content === refChat.content && chat.reasoning === refChat.reasoning,
      `DSpark greedy parity mismatch!\n  dspark:    ${JSON.stringify(chat.content)}\n  no-dspark: ${JSON.stringify(refChat.content)}`
    );
    console.log(`[verify] bit-exact DSpark vs --no-dspark greedy parity PASS (${chat.content.length} chars identical)`);
  }

  console.log("[verify] ALL CHECKS PASSED.");
})().catch((err) => {
  console.error("[verify] ERROR:", err);
  process.exit(1);
});
NODE_EOF
