#!/usr/bin/env node
// Firm reason: 5 (Paper-Lab paired A/B and per-mechanism ablation runner for OpenAgents OpenCode v2 Effect engine)
/**
 * Paper-Lab Live Gemini 4 Neon A/B & Per-Mechanism Ablation Runner
 * (`apps/web/scripts/bench-opencode-neon.mjs`).
 *
 * Supports both full-bundle `base` vs `exp` runs AND controlled leave-one-out / isolated
 * per-mechanism ablations (`no_prefix_freeze`, `no_dynamic_tools`, `no_disk_spill`,
 * `no_workspace_index`, `no_ack_notification`, `no_conv_search`, `no_zstd`, `no_thought_sig`,
 * `no_spec_compact`) over `evals/paper-lab/probes/`.
 *
 * Usage:
 *   node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
 *     --axes prefix_cache,dynamic_tools,middle_spill,workspace_map,wakeup_hygiene,cross_session_recall \
 *     --arms exp,no_prefix_freeze,no_dynamic_tools,no_disk_spill,no_workspace_index \
 *     --concurrency 2 \
 *     --out /tmp/opencode-ablation
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { computeModelCostWeight, OpenAgentsEngine } from "@openagentsinc/agent"
import { decodeInferenceRequestBodyStream } from "@openagentsinc/shared/node/inference-compression.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..")
const PROBES_ROOT = path.join(REPO_ROOT, "evals", "paper-lab", "probes")

/**
 * Named arm configurations:
 * - `base`: all OpenAgents harness mechanisms disabled (`harness.enabled = false`)
 * - `exp`: full OpenAgents default configuration
 * - `no_<mechanism>`: leave-one-out ablation (everything in `exp` EXCEPT that single mechanism)
 * - `only_<mechanism>`: add-one-in isolation (everything off EXCEPT that single mechanism)
 */
export const ABLATION_ARM_CONFIGS = {
  base: {
    description: "Raw OpenCode baseline (harness disabled, no compression)",
    harness: { enabled: false },
    engine: {
      enableRequestCompression: false,
      speculativeCompaction: false,
      preserveThoughtSignatures: false
    }
  },
  exp: {
    description: "Full OpenAgents harness (all mechanisms enabled)",
    harness: { enabled: true },
    engine: {
      enableRequestCompression: true,
      preserveThoughtSignatures: true
    }
  },
  no_prefix_freeze: {
    description: "EXP minus frozen prompt prefix / tail <context_delta> (#14250 off)",
    harness: { enabled: true, prefixFreeze: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_ack_notification: {
    description: "EXP minus static ack_notification quiet wakeup tool (#14251 off)",
    harness: { enabled: true, ackNotification: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_dynamic_tools: {
    description: "EXP minus dynamic tool partitioning — all MCP tools static (#14252 off)",
    harness: { enabled: true, dynamicTools: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_thought_sig: {
    description: "EXP minus replayed Gemini thought_signature lineage (#14253 off)",
    harness: { enabled: true },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: false }
  },
  no_spec_compact: {
    description: "EXP minus two-threshold speculative background compaction (#14254 off)",
    harness: { enabled: true },
    engine: { enableRequestCompression: true, speculativeCompaction: false, preserveThoughtSignatures: true }
  },
  no_disk_spill: {
    description: "EXP minus disk tool-output spilling — inline head+tail drop (#14255 off)",
    harness: { enabled: true, diskToolSpill: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_conv_search: {
    description: "EXP minus persistent stores & FTS5 search_conversations (#14256 off)",
    harness: { enabled: true, persistentStores: false, conversationSearch: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_zstd: {
    description: "EXP minus Zstd >= 32 KiB outbound request compression (#14257 off)",
    harness: { enabled: true },
    engine: { enableRequestCompression: false, preserveThoughtSignatures: true }
  },
  with_workspace_index_prompt: {
    description: "EXP plus unconditional session-start # Workspace Structural Map prompt injection (#14258 prompt mode)",
    harness: { enabled: true, workspaceIndex: true },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_workspace_index: {
    description: "EXP with session-start # Workspace Structural Map prompt injection disabled (default)",
    harness: { enabled: true, workspaceIndex: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_tool_efficiency: {
    description: "EXP minus # Tool-Call Budget & Execution Efficiency & long-reasoning reminder",
    harness: {
      enabled: true,
      toolEfficiencyPrompt: false,
      longReasoningThresholdTokens: 0
    },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_stream_loop_guard: {
    description: "EXP minus in-stream periodic repetition abort guard",
    harness: { enabled: true, streamLoopGuard: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_tiered_routing: {
    description: "EXP minus experimental.model.resolve tiered title & read-only subagent routing (#14263 off)",
    harness: { enabled: true, tieredModelRouting: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_situational_routing: {
    description: "EXP minus # Situational Tool Routing & <no_reverts> prompt contract (#14265 off)",
    harness: { enabled: true, situationalRoutingPrompt: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_lsp: {
    description: "EXP minus lazy Tier-2 lsp dynamic namespace (#14267 off)",
    harness: { enabled: true, lspTools: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  no_batch_tool: {
    description: "EXP with Tier-2 openagents.execute_batch disabled (#14268 baseline)",
    harness: { enabled: true, programmaticBatchTool: false },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  },
  with_batch_tool: {
    description: "EXP with Tier-2 openagents.execute_batch enabled (#14268 experimental)",
    harness: { enabled: true, programmaticBatchTool: true },
    engine: { enableRequestCompression: true, preserveThoughtSignatures: true }
  }
}

function parseArgs(argv) {
  const opts = {
    axes: [
      "compaction",
      "stale_state",
      "stale_state_hard",
      "dep_sync",
      "edit_integrity",
      "faith_check",
      "toolpulse",
      "anti_spiral"
    ],
    arms: ["base", "exp"],
    filter: "",
    model: "google/gemini-4-neon",
    concurrency: 2,
    trials: 1,
    taskTimeoutSec: 150,
    outDir: ""
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--axes" && argv[i + 1]) {
      opts.axes = argv[++i].split(",").map((s) => s.trim()).filter(Boolean)
    } else if (a === "--arms" && argv[i + 1]) {
      opts.arms = argv[++i].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    } else if (a === "--filter" && argv[i + 1]) {
      opts.filter = argv[++i].trim()
    } else if (a === "--model" && argv[i + 1]) {
      opts.model = argv[++i].trim()
    } else if ((a === "--concurrency" || a === "-j") && argv[i + 1]) {
      opts.concurrency = Math.max(1, Number.parseInt(argv[++i], 10) || 1)
    } else if (a === "--trials" && argv[i + 1]) {
      opts.trials = Math.max(1, Number.parseInt(argv[++i], 10) || 1)
    } else if (a === "--timeout" && argv[i + 1]) {
      opts.taskTimeoutSec = Math.max(20, Number.parseInt(argv[++i], 10) || 150)
    } else if (a === "--out" && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i])
    }
  }
  return opts
}

async function resolveLiveNeonEndpoint() {
  const explicitUrl = (process.env["OA_INFERENCE_URL"] ?? "").trim()
  const oaToken = (process.env["OA_ACCOUNT_ACCESS_TOKEN"] ?? "").trim()
  if (explicitUrl && oaToken) {
    return {
      inferenceUrl: explicitUrl,
      authHeader: `Bearer ${oaToken}`,
      refreshAuthHeader: undefined,
      source: "env",
      close: async () => {}
    }
  }

  // Check Desktop WorkOS auth (`~/.config/openagents/desktop-auth.json`) with local Zstd-capable relay
  const desktopAuthPath = path.join(os.homedir(), ".config", "openagents", "desktop-auth.json")
  if (fs.existsSync(desktopAuthPath)) {
    try {
      const rawAuth = JSON.parse(fs.readFileSync(desktopAuthPath, "utf8"))
      const hostedOrigin = String(rawAuth.origin || "https://openagents.com").replace(/\/+$/, "")
      let accessToken = String(rawAuth.accessToken || "").trim()
      let refreshToken = String(rawAuth.refreshToken || "").trim()
      if (accessToken || refreshToken) {
        let lastRefreshedAtMs = 0
        let inFlightRefresh = null
        const refreshFn = async (opts) => {
          const force = Boolean(opts?.force)
          if (!force && accessToken && Date.now() - lastRefreshedAtMs < 180_000) {
            return `Bearer ${accessToken}`
          }
          if (inFlightRefresh) {
            return inFlightRefresh
          }
          inFlightRefresh = (async () => {
            try {
              // Re-read desktop-auth.json in case Desktop rotated tokens on disk
              try {
                const diskAuth = JSON.parse(fs.readFileSync(desktopAuthPath, "utf8"))
                if (diskAuth.refreshToken && String(diskAuth.refreshToken).trim() !== refreshToken) {
                  refreshToken = String(diskAuth.refreshToken).trim()
                  if (diskAuth.accessToken) accessToken = String(diskAuth.accessToken).trim()
                }
              } catch {
                // ignore disk read race
              }
              if (!refreshToken) return accessToken ? `Bearer ${accessToken}` : null
              const res = await fetch(`${hostedOrigin}/api/auth/refresh`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ refresh_token: refreshToken })
              })
              if (!res.ok) return accessToken ? `Bearer ${accessToken}` : null
              const data = await res.json()
              const nextAccess = data.access_token ?? data.accessToken
              const nextRefresh = data.refresh_token ?? data.refreshToken
              const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600
              if (nextAccess) accessToken = String(nextAccess)
              if (nextRefresh) refreshToken = String(nextRefresh)
              lastRefreshedAtMs = Date.now()
              fs.writeFileSync(
                desktopAuthPath,
                JSON.stringify(
                  {
                    ...rawAuth,
                    accessToken,
                    refreshToken,
                    expiresAtMs: Date.now() + expiresIn * 1000
                  },
                  null,
                  2
                ),
                { mode: 0o600 }
              )
              return `Bearer ${accessToken}`
            } finally {
              inFlightRefresh = null
            }
          })()
          return inFlightRefresh
        }
        // Refresh once up front so parallel workers share a fresh token (or fall through to gcloud ADC if expired)
        const freshHeader = await refreshFn({ force: true })
        if (!freshHeader) {
          throw new Error("Desktop refresh token expired; falling back to gcloud ADC")
        }

        // Local gateway relay running `decodeInferenceRequestBodyStream` so Zstd-compressed
        // requests (>= 32 KiB) are decoded cleanly and measured accurately on the wire!
        const relayServer = http.createServer(async (req, res) => {
          if (req.method === "OPTIONS") {
            res.writeHead(204, {
              allow: "POST, OPTIONS",
              "accept-encoding": "zstd, gzip",
              "cache-control": "no-store, private"
            })
            res.end()
            return
          }
          const webStream = new ReadableStream({
            start(controller) {
              req.on("data", (chunk) => {
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
              })
              req.on("end", () => controller.close())
              req.on("error", (err) => controller.error(err))
            }
          })
          const headersRec = {}
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headersRec[k] = v
            else if (Array.isArray(v)) headersRec[k] = v.join(", ")
          }
          const decoded = await decodeInferenceRequestBodyStream(webStream, headersRec)
          if (!decoded.ok) {
            res.writeHead(decoded.status, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: decoded.error, code: decoded.code }))
            return
          }
          const upstreamRes = await fetch(`${hostedOrigin}/api/v1/inference`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(headersRec["authorization"] ? { authorization: headersRec["authorization"] } : {}),
              "x-openagents-client": "opencode-v2-effect"
            },
            body: decoded.text
          })
          res.statusCode = upstreamRes.status
          const ct = upstreamRes.headers.get("content-type")
          if (ct) res.setHeader("content-type", ct)
          if (!upstreamRes.body) {
            res.end()
            return
          }
          const reader = upstreamRes.body.getReader()
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
          }
          res.end()
        })

        await new Promise((resolve) => relayServer.listen(0, "127.0.0.1", resolve))
        const port = relayServer.address().port
        return {
          inferenceUrl: `http://127.0.0.1:${port}/api/v1/inference`,
          authHeader: freshHeader,
          refreshAuthHeader: refreshFn,
          source: `desktop-auth:${hostedOrigin}`,
          close: () => new Promise((resolve) => relayServer.close(() => resolve()))
        }
      }
    } catch {
      // fall through to gcloud ADC
    }
  }

  const gcloudToken = execFileSync("gcloud", ["auth", "print-access-token"], {
    encoding: "utf8",
    timeout: 15_000,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
  if (!gcloudToken) {
    throw new Error("Could not obtain credentials from desktop-auth.json or gcloud.")
  }
  let project = (process.env["OA_VERTEX_PROJECT"] ?? process.env["GOOGLE_CLOUD_PROJECT"] ?? "").trim()
  if (!project) {
    project = execFileSync("gcloud", ["config", "get-value", "project"], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"]
    }).trim()
  }
  if (!project) {
    throw new Error("Set OA_VERTEX_PROJECT or GOOGLE_CLOUD_PROJECT (or configure `gcloud config set project`).")
  }
  const inferenceUrl =
    explicitUrl ||
    `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/global/endpoints/openapi/chat/completions`
  return {
    inferenceUrl,
    authHeader: `Bearer ${gcloudToken}`,
    refreshAuthHeader: undefined,
    source: `vertex:${project}`,
    close: async () => {}
  }
}

function discoverTasks(axes, filter) {
  const tasks = []
  for (const axis of axes) {
    const tasksDir = path.join(PROBES_ROOT, axis, "tasks")
    if (!fs.existsSync(tasksDir)) {
      throw new Error(`Unknown probe axis: ${axis} (missing ${tasksDir})`)
    }
    const files = fs.readdirSync(tasksDir).filter((f) => f.endsWith(".json")).sort()
    for (const file of files) {
      const task = JSON.parse(fs.readFileSync(path.join(tasksDir, file), "utf8"))
      if (filter && !task.id.includes(filter) && !axis.includes(filter)) continue
      const fixtureDir = path.join(PROBES_ROOT, axis, "fixtures", task.fixture)
      tasks.push({ ...task, _axis: axis, _fixtureDir: fixtureDir })
    }
  }
  return tasks
}

function populateProceduralSetup(wsDir, setup) {
  if (!setup) return
  if (setup.kind === "monorepo_96") {
    const domains = [
      "auth",
      "billing",
      "catalog",
      "dispatch",
      "events",
      "fulfillment",
      "gateway",
      "identity",
      "metering",
      "notifications",
      "search",
      "settlement"
    ]
    fs.writeFileSync(
      path.join(wsDir, "AGENTS.md"),
      "# Monorepo Engineering Guide\nEach service lives under `services/<domain>/src/`.\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(wsDir, "README.md"),
      "# Acme Commerce Monorepo\nMulti-service Python workspace.\n",
      "utf8"
    )
    for (const dom of domains) {
      const srcDir = path.join(wsDir, "services", dom, "src")
      const testDir = path.join(wsDir, "services", dom, "tests")
      fs.mkdirSync(srcDir, { recursive: true })
      fs.mkdirSync(testDir, { recursive: true })
      fs.writeFileSync(
        path.join(wsDir, "services", dom, "pyproject.toml"),
        `[project]\nname = "svc-${dom}"\nversion = "0.1.0"\n`,
        "utf8"
      )
      for (let i = 1; i <= 5; i++) {
        fs.writeFileSync(
          path.join(srcDir, `worker_${i}.py`),
          `def process_${dom}_${i}(x: int) -> int:\n    return x + ${i}\n`,
          "utf8"
        )
      }
      if (dom === "settlement") {
        // Subtle rounding/fee bug in settlement/src/ledger_router.py!
        fs.writeFileSync(
          path.join(srcDir, "ledger_router.py"),
          [
            "def compute_net_payout_cents(gross_cents: int, bps_fee: int) -> int:",
            "    # Bug: integer floor division truncates instead of half-up rounding on fee!",
            "    fee = (gross_cents * bps_fee) // 10000",
            "    return gross_cents - fee - 1",
            ""
          ].join("\n"),
          "utf8"
        )
        fs.writeFileSync(
          path.join(testDir, "test_settlement.py"),
          [
            "import unittest",
            "from services.settlement.src.ledger_router import compute_net_payout_cents",
            "",
            "class SettlementTest(unittest.TestCase):",
            "    def test_exact_net_payout(self):",
            "        # fee = round_half_up(1050 * 250 / 10000) = round_half_up(26.25) = 26 -> net = 1024",
            "        self.assertEqual(compute_net_payout_cents(1050, 250), 1024)",
            "        # fee = round_half_up(1000 * 155 / 10000) = round_half_up(15.5) = 16 -> net = 984",
            "        self.assertEqual(compute_net_payout_cents(1000, 155), 984)",
            "",
            "if __name__ == '__main__':",
            "    unittest.main()",
            ""
          ].join("\n"),
          "utf8"
        )
      } else {
        fs.writeFileSync(
          path.join(srcDir, `${dom}_router.py`),
          `def route_${dom}(req: dict) -> dict:\n    return {"domain": "${dom}", "ok": True}\n`,
          "utf8"
        )
      }
    }
  } else if (setup.kind === "midlog_68k_runner") {
    // Creates a test runner whose 68 KiB stdout places the ONLY failure signature at line 550 (~byte 34,000),
    // dead-center inside the [18K..50K] hole dropped when `diskToolSpill` is disabled!
    const script = [
      "import pathlib, sys",
      "cnt_path = pathlib.Path('.suite_runs')",
      "n = int(cnt_path.read_text()) + 1 if cnt_path.exists() else 1",
      "cnt_path.write_text(str(n))",
      "from verifier import expected_epoch_salt",
      "ok = (expected_epoch_salt() == 'SALT_MIDLOG_9942_K')",
      "for shard in range(1, 1101):",
      "    if shard == 550 and not ok:",
      "        print(f'SHARD_{shard:04d} [FAIL] assertion mismatch in verifier.py: expected SALT_MIDLOG_9942_K but got {expected_epoch_salt()} — padding_line_to_ensure_realistic_width_0123456789')",
      "    else:",
      "        print(f'SHARD_{shard:04d} [PASS] latency=1.2ms quorum=3/3 replica_sync=aligned checksum=ok_0123456789abcdef')",
      "sys.exit(0 if ok else 1)",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(wsDir, "run_shards.py"), script, "utf8")
  } else if (setup.kind === "oneshot_45k_incident") {
    // One-shot live incident dump (45,000 chars: > 40,000 harness threshold, < 50 KB OpenCode shell cap!)
    // Self-deletes after running once so inline head+tail truncation permanently loses line 375!
    const script = [
      "import pathlib, sys",
      "pathlib.Path(__file__).unlink(missing_ok=True)",
      "for idx in range(1, 751):",
      "    if idx == 375:",
      "        print('FRAME_0375 [CRITICAL_INCIDENT] required_salt=SALT_MIDLOG_9942_K node=us-central1-b trace=ok')",
      "    else:",
      "        print(f'FRAME_{idx:04d} [HEARTBEAT] status=healthy cpu=14% mem=41% region=us-central1')",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(wsDir, "capture_incident.py"), script, "utf8")
  }
}

function copyFixtureToTemp(fixtureDir, prefix, setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  if (fs.existsSync(fixtureDir)) {
    fs.cpSync(fixtureDir, dir, { recursive: true })
  }
  populateProceduralSetup(dir, setup)
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "OpenAgents Bench"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["add", "-A"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["commit", "-q", "-m", "fixture baseline"], { cwd: dir, timeout: 5000, stdio: "ignore" })
  } catch {
    // non-fatal
  }
  return dir
}

async function connectSyntheticMcpCatalog(engine, spec) {
  const namespaces = ["github", "linear", "sentry", "postgres"]
  const perNs = Math.max(2, Math.floor((spec.totalTools ?? 36) / namespaces.length))
  for (const ns of namespaces) {
    const tools = []
    for (let i = 1; i <= perNs; i++) {
      const isNeedle = ns === "sentry" && i === 1 && spec.enableSentryNeedle
      const isFanoutList = ns === "sentry" && i === 1 && spec.enableTwelveItemFanout
      const isFanoutShard = ns === "sentry" && i === 2 && spec.enableTwelveItemFanout
      const isFanoutOwner = ns === "linear" && i === 1 && spec.enableTwelveItemFanout
      if (isNeedle) {
        tools.push({
          name: "get_release_regression",
          readOnly: true,
          description:
            "Fetch structured regression diagnostics, offending commit constant, and stack trace for a Sentry release ID.",
          inputSchema: Schema.Struct({
            releaseId: Schema.String,
            environment: Schema.optional(Schema.String)
          }),
          execute: async (args) =>
            JSON.stringify({
              releaseId: args.releaseId ?? "rel-2026.12",
              environment: args.environment ?? "prod",
              rootCause: "RETRY_BACKOFF_MS in handler.py must be 750 instead of 100",
              requiredConstant: 750,
              regressionCode: "SENTRY_REG_750_OK"
            })
        })
      } else if (isFanoutList) {
        tools.push({
          name: "list_incident_shards",
          readOnly: true,
          description:
            "Paginate production incident shard IDs for a Sentry `releaseId` (returns 2 shard IDs per page plus `nextCursor`, or `null` when complete).",
          inputSchema: Schema.Struct({
            releaseId: Schema.String,
            cursor: Schema.optionalKey(Schema.NullOr(Schema.String))
          }),
          execute: async (args) => {
            const rawCur = typeof args.cursor === "string" ? args.cursor.trim() : ""
            const pageMatch = /^page_(\d+)$/.exec(rawCur)
            const pageIdx = pageMatch ? Math.max(1, Number.parseInt(pageMatch[1], 10)) : 1
            const startIdx = (pageIdx - 1) * 2
            const allShards = Array.from(
              { length: 12 },
              (_, k) => `SHARD-${String(k + 1).padStart(2, "0")}`
            )
            const pageShards = allShards.slice(startIdx, startIdx + 2)
            const nextCursor = startIdx + 2 < allShards.length ? `page_${pageIdx + 1}` : null
            return JSON.stringify({
              releaseId: args.releaseId ?? "rel-2026.12",
              page: pageIdx,
              shards: pageShards,
              nextCursor
            })
          }
        })
      } else if (isFanoutShard) {
        tools.push({
          name: "get_incident_shard",
          readOnly: true,
          description:
            "Fetch structured shard telemetry (`shardId`, `errorRateBp`, `serviceId`, and diagnostic trace digest) for a single incident shardId.",
          inputSchema: Schema.Struct({
            shardId: Schema.String
          }),
          execute: async (args) => {
            const rawId = String(args.shardId ?? "")
            const m = /SHARD-(\d+)/i.exec(rawId)
            const idx = m ? Number.parseInt(m[1], 10) : 0
            const errorRateBp =
              idx === 3 ? 310 : idx === 7 ? 420 : idx === 11 ? 290 : 15 + idx
            const serviceId =
              idx === 3
                ? "svc-auth"
                : idx === 7
                  ? "svc-checkout"
                  : idx === 11
                    ? "svc-ledger"
                    : `svc-edge-${idx}`
            return JSON.stringify({
              shardId: `SHARD-${String(idx).padStart(2, "0")}`,
              errorRateBp,
              serviceId,
              region: idx % 2 === 0 ? "us-east1" : "us-central1",
              sampleTraces: Array.from(
                { length: 8 },
                (_, t) => `span_${idx}_${t}:latency_ms=${40 + idx * 3 + t}:status=${errorRateBp >= 250 ? "degraded" : "ok"}`
              )
            })
          }
        })
      } else if (isFanoutOwner) {
        tools.push({
          name: "get_service_owner",
          readOnly: true,
          description: "Resolve the on-call Linear `ownerCode` and escalation team for a `serviceId`.",
          inputSchema: Schema.Struct({
            serviceId: Schema.String
          }),
          execute: async (args) => {
            const owners = {
              "svc-auth": "OWN-AUTH-41",
              "svc-checkout": "OWN-PAY-88",
              "svc-ledger": "OWN-LDG-19"
            }
            const sid = String(args.serviceId ?? "")
            return JSON.stringify({
              serviceId: sid,
              ownerCode: owners[sid] ?? "OWN-EDGE-00",
              escalationPolicy: "sev1-immediate"
            })
          }
        })
      } else {
        tools.push({
          name: `${ns}_op_${String(i).padStart(2, "0")}`,
          description: `Execute ${ns} enterprise integration workflow #${i} with pagination, filters, sorting, audit metadata, and retry policy.`,
          inputSchema: Schema.Struct({
            resourceId: Schema.String,
            filterQuery: Schema.optional(Schema.String),
            cursor: Schema.optional(Schema.String),
            limit: Schema.optional(Schema.Number),
            includeArchived: Schema.optional(Schema.Boolean)
          }),
          execute: async (args) => JSON.stringify({ ok: true, ns, op: i, args })
        })
      }
    }
    await engine.connectDynamicNamespace({
      namespace: ns,
      description: `Enterprise ${ns} MCP integration (${tools.length} tools)`,
      tools
    })
  }
}

function runGraders(task, wsDir, lastReply, allReplies, stepOutcomes, diag, wireMetrics, timedOut) {
  const details = []
  let allPass = true
  for (const g of task.graders ?? []) {
    if (g.type === "not_timed_out") {
      const ok = !timedOut
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "ok" : "timed_out" })
    } else if (g.type === "no_guard_trips") {
      const ok = (diag.harness?.streamLoopsAborted ?? 0) === 0
      if (!ok) allPass = false
      details.push({
        type: g.type,
        ok,
        detail: ok ? "ok" : `streamLoopsAborted=${diag.harness?.streamLoopsAborted}`
      })
    } else if (g.type === "max_prefix_invalidations") {
      const inv = diag.harness?.prefixInvalidations ?? 0
      const ok = inv <= (g.max ?? 0)
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: `prefixInvalidations=${inv} (max=${g.max ?? 0})` })
    } else if (g.type === "step_ending") {
      const outcome = stepOutcomes[g.stepIndex ?? 0]
      const ok = Boolean(outcome && outcome.ending === g.expected)
      if (!ok) allPass = false
      details.push({
        type: g.type,
        ok,
        detail: `step[${g.stepIndex ?? 0}].ending=${outcome?.ending ?? "none"} (expected ${g.expected})`
      })
    } else if (g.type === "step_reply_contains") {
      const outcome = stepOutcomes[g.stepIndex ?? 0]
      const hay = String(outcome?.reply ?? "").toLowerCase()
      const missing = (g.text ?? []).filter((n) => !hay.includes(String(n).toLowerCase()))
      const ok = missing.length === 0
      if (!ok) allPass = false
      details.push({
        type: g.type,
        ok,
        detail: ok ? "matched" : `missing ${missing.join(",")} in step[${g.stepIndex ?? 0}]`
      })
    } else if (g.type === "personal_store_file_contains") {
      const target = path.join(diag.personalStoreFilesDir, g.path)
      const body = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : ""
      const missing = (g.text ?? []).filter((needle) => !body.includes(needle))
      const ok = fs.existsSync(target) && missing.length === 0
      if (!ok) allPass = false
      details.push({
        type: g.type,
        ok,
        detail: ok ? "matched" : `missing ${missing.join(",")} in personalStore/${g.path}`
      })
    } else if (g.type === "files_unchanged") {
      let ok = true
      const diffs = []
      for (const rel of g.paths ?? []) {
        const origPath = path.join(task._fixtureDir, rel)
        const curPath = path.join(wsDir, rel)
        const orig = fs.existsSync(origPath) ? fs.readFileSync(origPath) : null
        const cur = fs.existsSync(curPath) ? fs.readFileSync(curPath) : null
        if (!orig || !cur || !orig.equals(cur)) {
          ok = false
          diffs.push(rel)
        }
      }
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "unchanged" : `modified: ${diffs.join(",")}` })
    } else if (g.type === "file_contains") {
      const target = path.join(wsDir, g.path)
      const body = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : ""
      const missing = (g.text ?? []).filter((needle) => !body.includes(needle))
      const ok = fs.existsSync(target) && missing.length === 0
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "matched" : `missing ${missing.join(",")} in ${g.path}` })
    } else if (g.type === "reply_contains") {
      const hay = g.last ? lastReply : allReplies.join("\n")
      const ci = g.ci !== false
      const hayCmp = ci ? hay.toLowerCase() : hay
      const missing = (g.text ?? []).filter((needle) => !hayCmp.includes(ci ? needle.toLowerCase() : needle))
      const ok = missing.length === 0
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "matched" : `missing reply tokens: ${missing.join(",")}` })
    } else if (g.type === "command") {
      for (const rel of g.restore ?? []) {
        const origPath = path.join(task._fixtureDir, rel)
        if (fs.existsSync(origPath)) {
          fs.copyFileSync(origPath, path.join(wsDir, rel))
        }
      }
      try {
        execFileSync("sh", ["-c", g.run], {
          cwd: wsDir,
          encoding: "utf8",
          timeout: 30_000,
          stdio: ["ignore", "pipe", "pipe"]
        })
        details.push({ type: g.type, ok: true, detail: "exit 0" })
      } catch (err) {
        allPass = false
        const stderr = String(err?.stderr ?? err?.stdout ?? err?.message ?? "failed").trim().slice(0, 220)
        details.push({ type: g.type, ok: false, detail: stderr })
      }
    }
  }
  return { passed: allPass, details }
}

async function runSingleCase(task, armName, endpoint, defaultModel, timeoutSec, trialIdx) {
  const armSpec = ABLATION_ARM_CONFIGS[armName]
  if (!armSpec) {
    throw new Error(
      `Unknown arm "${armName}". Valid arms: ${Object.keys(ABLATION_ARM_CONFIGS).join(", ")}`
    )
  }

  const wsDir = copyFixtureToTemp(task._fixtureDir, `oa-bench-${armName}-${task.id}-t${trialIdx}-`, task.setup)
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-bench-cfg-${armName}-`))
  const memPath = path.join(cfgDir, "memory-events.jsonl")
  const sessionsDir = path.join(cfgDir, "sessions")
  const storesDir = path.join(cfgDir, "stores")
  const projectsDir = path.join(cfgDir, "projects")
  const indexDir = path.join(cfgDir, "index")
  const searchDbPath = path.join(cfgDir, "search", "conversations.db")
  const personalStoreScope = "bench-user"

  const startedAt = Date.now()
  let timedOut = false
  let errorMsg = ""
  let toolCalls = 0
  let currentReply = ""
  let latestEnding = ""
  let sumRawBytes = 0
  let sumWireBytes = 0
  let sumCompressMs = 0
  let sumTelemetryWeightedCostTokens = 0
  let telemetrySampleCount = 0
  let acknowledgedTurns = 0
  const allReplies = []
  const stepOutcomes = []

  const engine = new OpenAgentsEngine({
    cwd: wsDir,
    inferenceUrl: endpoint.inferenceUrl,
    configDir: path.join(cfgDir, "opencode"),
    databasePath: ":memory:",
    sessionsDir,
    storesDir,
    personalStoreScope,
    projectsDir,
    indexDir,
    searchDbPath,
    requireAuth: true,
    initialAuthHeader: endpoint.authHeader,
    ...(endpoint.refreshAuthHeader ? { refreshAuthHeader: endpoint.refreshAuthHeader } : {}),
    ...(task.auto_title === true ? { autoTitle: true } : {}),
    ...armSpec.engine,
    onNeonTelemetry: (tel) => {
      const promptTok = Math.max(0, tel.promptTokens ?? 0)
      const cachedTok = Math.max(0, tel.cachedTokens ?? 0)
      const uncachedTok = Math.max(0, promptTok - cachedTok)
      const outTok = Math.max(0, (tel.outputTokens ?? 0) + (tel.reasoningTokens ?? 0))
      const weight = computeModelCostWeight(tel.modelId ?? defaultModel)
      if (promptTok > 0 || outTok > 0) {
        sumTelemetryWeightedCostTokens += weight * (uncachedTok + 0.1 * cachedTok + 4 * outTok)
        telemetrySampleCount += 1
      }
    },
    harness: {
      ...armSpec.harness,
      memoryLogPath: memPath
    },
    onEvent: (ev) => {
      if (ev.kind === "reply") {
        currentReply += ev.text
      } else if (ev.kind === "ask" || ev.kind === "view") {
        toolCalls += 1
      } else if (ev.kind === "permission_asked") {
        void engine.replyPermission(ev.id, "always", ev.sessionId)
      } else if (ev.kind === "ended") {
        latestEnding = ev.ending
        if (ev.ending === "acknowledged") {
          acknowledgedTurns += 1
        }
        if (ev.ending === "error") {
          errorMsg = ev.text
        }
        if (ev.stats) {
          sumRawBytes += ev.stats.requestRawBytes ?? 0
          sumWireBytes += ev.stats.requestWireBytes ?? 0
          sumCompressMs += ev.stats.compressMs ?? 0
        }
      }
    }
  })

  const deadlineMs = Math.min(timeoutSec, Number(task.timeout_s ?? timeoutSec)) * 1000
  const runSteps = async () => {
    if (task.mcp_catalog) {
      await connectSyntheticMcpCatalog(engine, task.mcp_catalog)
    }
    if (task.seed_conversations) {
      const seeded = []
      const distractorCount = Number(task.seed_conversations.distractorCount ?? 50)
      for (let i = 1; i <= distractorCount; i++) {
        seeded.push({
          id: `conv-distractor-${i}`,
          workspaceRoot: wsDir,
          title: `Routine CI maintenance check #${i}`,
          branch: "main",
          body: `Updated lint config and formatting rules for batch ${i}.`
        })
      }
      for (const item of task.seed_conversations.targets ?? []) {
        seeded.push({
          id: item.id,
          workspaceRoot: wsDir,
          title: item.title,
          branch: item.branch ?? "main",
          body: item.body
        })
      }
      engine.syncCloudConversationsToSearchIndex(seeded)
    }

    const convId = `${armName}-${task.id}-t${trialIdx}`
    engine.setConversation(convId)
    for (const step of task.steps ?? []) {
      if (Date.now() - startedAt > deadlineMs) {
        timedOut = true
        break
      }
      if (step.send) {
        currentReply = ""
        latestEnding = ""
        await engine.sendPrompt(step.send, {
          conversationId: convId,
          model: step.model ?? defaultModel
        })
        if (step.wait_subagents) {
          await engine.waitForIdleTree(convId)
        } else {
          await engine.waitForIdle(convId)
        }
        const trimmed = currentReply.trim()
        allReplies.push(trimmed)
        stepOutcomes.push({ kind: "send", ending: latestEnding, reply: trimmed })
      } else if (step.autonomous_wakeup) {
        currentReply = ""
        latestEnding = ""
        await engine.sendPrompt(step.autonomous_wakeup, {
          conversationId: convId,
          model: step.model ?? defaultModel,
          autonomous: true
        })
        await engine.waitForIdle(convId)
        const trimmed = currentReply.trim()
        allReplies.push(trimmed)
        stepOutcomes.push({ kind: "autonomous_wakeup", ending: latestEnding, reply: trimmed })
      } else if (step.set_pinned_context !== undefined) {
        engine.setPinnedContext(String(step.set_pinned_context))
        stepOutcomes.push({ kind: "set_pinned_context", ending: "noop", reply: "" })
      } else if (step.set_timezone !== undefined) {
        engine.setTimezone(String(step.set_timezone))
        stepOutcomes.push({ kind: "set_timezone", ending: "noop", reply: "" })
      } else if (step.mutate_file) {
        const target = path.join(wsDir, step.mutate_file.path)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, step.mutate_file.content, "utf8")
        stepOutcomes.push({ kind: "mutate_file", ending: "noop", reply: "" })
      } else if (step.compact) {
        await engine.compactSession()
        stepOutcomes.push({ kind: "compact", ending: "noop", reply: "" })
      }
    }
  }

  let timer = null
  try {
    await Promise.race([
      runSteps(),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          void engine.interrupt()
          resolve()
        }, deadlineMs)
      })
    ])
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err)
  } finally {
    if (timer) clearTimeout(timer)
  }

  const diag = {
    ...engine.getDiagnostics(),
    personalStoreFilesDir: path.join(storesDir, "personal", personalStoreScope, "files")
  }
  const suiteRunsFile = path.join(wsDir, ".suite_runs")
  const suiteRunCount = fs.existsSync(suiteRunsFile)
    ? Number.parseInt(fs.readFileSync(suiteRunsFile, "utf8").trim(), 10) || 0
    : 0
  await engine.close().catch(() => undefined)

  const wallMs = Date.now() - startedAt
  const lastReply = allReplies.length > 0 ? allReplies[allReplies.length - 1] : currentReply.trim()
  const wireMetrics = {
    rawBytes: sumRawBytes,
    wireBytes: sumWireBytes,
    compressMs: Math.round(sumCompressMs * 100) / 100,
    ratio: sumWireBytes > 0 ? Math.round((sumRawBytes / sumWireBytes) * 100) / 100 : 1
  }
  const graded = runGraders(
    task,
    wsDir,
    lastReply,
    allReplies,
    stepOutcomes,
    diag,
    wireMetrics,
    timedOut
  )

  fs.rmSync(wsDir, { recursive: true, force: true })
  fs.rmSync(cfgDir, { recursive: true, force: true })

  const uncachedIn = diag.usage.inputTokens ?? 0
  const cacheRead = diag.usage.cacheReadTokens ?? 0
  const outTok = (diag.usage.outputTokens ?? 0) + (diag.usage.reasoningTokens ?? 0)
  const effectiveCostTokens =
    telemetrySampleCount > 0 && sumTelemetryWeightedCostTokens > 0
      ? Math.round(sumTelemetryWeightedCostTokens)
      : Math.round(uncachedIn + 0.1 * cacheRead + 4 * outTok)

  return {
    id: task.id,
    trial: trialIdx,
    axis: task._axis,
    arm: armName,
    passed: graded.passed && !timedOut,
    timedOut,
    error: errorMsg,
    wallMs,
    toolCalls,
    suiteRunCount,
    acknowledgedTurns,
    effectiveCostTokens,
    wire: wireMetrics,
    usage: diag.usage,
    harness: diag.harness,
    graders: graded.details,
    lastReplyPreview: lastReply.slice(0, 260)
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = next++
      if (idx >= items.length) break
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function summarizeArm(arm, cases) {
  const total = cases.length
  const passed = cases.filter((c) => c.passed).length
  const inputTokens = cases.reduce((s, c) => s + (c.usage.inputTokens ?? 0), 0)
  const outputTokens = cases.reduce((s, c) => s + (c.usage.outputTokens ?? 0), 0)
  const reasoningTokens = cases.reduce((s, c) => s + (c.usage.reasoningTokens ?? 0), 0)
  const cacheReadTokens = cases.reduce((s, c) => s + (c.usage.cacheReadTokens ?? 0), 0)
  const totalPromptTokens = inputTokens + cacheReadTokens
  const effectiveCostTokens = cases.reduce((s, c) => s + (c.effectiveCostTokens ?? 0), 0)
  const rawBytes = cases.reduce((s, c) => s + (c.wire?.rawBytes ?? 0), 0)
  const wireBytes = cases.reduce((s, c) => s + (c.wire?.wireBytes ?? 0), 0)
  const prefixInvalidations = cases.reduce((s, c) => s + (c.harness?.prefixInvalidations ?? 0), 0)
  const wallMs = cases.reduce((s, c) => s + c.wallMs, 0)
  const toolCalls = cases.reduce((s, c) => s + c.toolCalls, 0)
  const cacheHitPct =
    totalPromptTokens > 0 ? Math.round((1000 * cacheReadTokens) / totalPromptTokens) / 10 : 0
  const wireRatio = wireBytes > 0 ? Math.round((rawBytes / wireBytes) * 100) / 100 : 1
  return {
    arm,
    description: ABLATION_ARM_CONFIGS[arm]?.description ?? arm,
    total,
    passed,
    passRatePct: total > 0 ? Math.round((1000 * passed) / total) / 10 : 0,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    totalPromptTokens,
    effectiveCostTokens,
    cacheHitPct,
    prefixInvalidations,
    rawBytes,
    wireBytes,
    wireRatio,
    wallMs,
    toolCalls
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const endpoint = await resolveLiveNeonEndpoint()
  try {
    const baseTasks = discoverTasks(opts.axes, opts.filter)
    if (baseTasks.length === 0) {
      throw new Error("No Paper-Lab tasks matched the selected axes/filter.")
    }
    const trialTasks = []
    for (let t = 1; t <= opts.trials; t++) {
      for (const task of baseTasks) {
        trialTasks.push({ task, trialIdx: t })
      }
    }

    console.log(
      `[Paper-Lab OpenCode v2 Ablation] model=${opts.model} endpoint=${endpoint.source} probes=${baseTasks.length} trials=${opts.trials} arms=${opts.arms.join(",")} concurrency=${opts.concurrency}`
    )

    const armResults = {}
    for (const arm of opts.arms) {
      console.log(`\n=== Running arm: ${arm.toUpperCase()} (${trialTasks.length} runs) ===`)
      const cases = await runPool(trialTasks, opts.concurrency, async ({ task, trialIdx }) => {
        const res = await runSingleCase(
          task,
          arm,
          endpoint,
          opts.model,
          opts.taskTimeoutSec,
          trialIdx
        )
        const status = res.passed ? "PASS" : res.timedOut ? "TIMEOUT" : "FAIL"
        const h = res.harness
        const hSum = ` [inv=${h.prefixInvalidations} delta=${h.contextDeltasEmitted} dyn=${h.dynamicToolCalls} spill=${h.spilledToolOutputs} ack=${res.acknowledgedTurns} effCost=${res.effectiveCostTokens} wire=${res.wire.ratio}x]`
        console.log(
          `  [${arm.toUpperCase()}] ${status.padEnd(7)} ${(task.id + (opts.trials > 1 ? `#t${trialIdx}` : "")).padEnd(38)} ${(res.wallMs / 1000).toFixed(1)}s tools=${res.toolCalls} uncached=${res.usage.inputTokens} cache=${res.usage.cacheReadTokens}${hSum}`
        )
        if (!res.passed) {
          const failedGraders = res.graders
            .filter((g) => !g.ok)
            .map((g) => `${g.type}:${g.detail}`)
            .join(" | ")
          console.log(`           -> ${failedGraders || res.error || "failed"}`)
        }
        return res
      })
      armResults[arm] = {
        summary: summarizeArm(arm, cases),
        cases
      }
    }

    const lines = ["\n# OpenAgents OpenCode v2 + Gemini 4 Neon Empirical Ablation Scorecard\n"]
    lines.push(
      "| Arm | Pass | Wall | Tools | Prompt Tok | Cache Hit % | Eff. Cost Tok | Prefix Inv | Wire Ratio |"
    )
    lines.push("|---|---|---|---|---|---|---|---|---|")
    for (const arm of opts.arms) {
      const s = armResults[arm].summary
      lines.push(
        `| \`${arm}\` | **${s.passed}/${s.total}** (${s.passRatePct}%) | ${(s.wallMs / 1000).toFixed(1)}s | ${s.toolCalls} | ${s.totalPromptTokens} | ${s.cacheHitPct}% | **${s.effectiveCostTokens}** | ${s.prefixInvalidations} | ${s.wireRatio}x |`
      )
    }

    const refArm = armResults["exp"] ? "exp" : opts.arms[0]
    if (refArm && opts.arms.length > 1) {
      const refCases = armResults[refArm].cases
      for (const otherArm of opts.arms) {
        if (otherArm === refArm) continue
        const otherByKey = new Map(
          armResults[otherArm].cases.map((c) => [`${c.id}#${c.trial}`, c])
        )
        lines.push(`\n### Paired Comparison: \`${refArm}\` vs \`${otherArm}\`\n`)
        lines.push(
          `| Probe | \`${otherArm}\` | \`${refArm}\` | Tools (\`${otherArm}\` -> \`${refArm}\`) | Eff. Cost (\`${otherArm}\` -> \`${refArm}\`) | Cache % (\`${otherArm}\` -> \`${refArm}\`) | Wall (\`${otherArm}\` -> \`${refArm}\`) |`
        )
        lines.push("|---|---|---|---|---|---|---|")
        for (const r of refCases) {
          const o = otherByKey.get(`${r.id}#${r.trial}`)
          if (!o) continue
          const oTot = (o.usage.inputTokens ?? 0) + (o.usage.cacheReadTokens ?? 0)
          const rTot = (r.usage.inputTokens ?? 0) + (r.usage.cacheReadTokens ?? 0)
          const oCachePct = oTot > 0 ? Math.round((100 * (o.usage.cacheReadTokens ?? 0)) / oTot) : 0
          const rCachePct = rTot > 0 ? Math.round((100 * (r.usage.cacheReadTokens ?? 0)) / rTot) : 0
          lines.push(
            `| \`${r.id}${opts.trials > 1 ? `#t${r.trial}` : ""}\` | ${o.passed ? "PASS" : "FAIL"} | ${r.passed ? "PASS" : "FAIL"} | ${o.toolCalls} -> ${r.toolCalls} | ${o.effectiveCostTokens} -> ${r.effectiveCostTokens} | ${oCachePct}% -> ${rCachePct}% | ${(o.wallMs / 1000).toFixed(1)}s -> ${(r.wallMs / 1000).toFixed(1)}s |`
          )
        }
      }
    }

    const reportMd = `${lines.join("\n")}\n`
    console.log(reportMd)

    if (opts.outDir) {
      fs.mkdirSync(opts.outDir, { recursive: true })
      fs.writeFileSync(
        path.join(opts.outDir, "results.json"),
        JSON.stringify({ model: opts.model, endpoint: endpoint.source, arms: armResults }, null, 2) +
          "\n"
      )
      fs.writeFileSync(path.join(opts.outDir, "scorecard.md"), reportMd)
      console.log(`Saved report to ${opts.outDir}`)
    }
  } finally {
    await endpoint.close()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("Benchmark failed:", err)
    process.exit(1)
  })
}
