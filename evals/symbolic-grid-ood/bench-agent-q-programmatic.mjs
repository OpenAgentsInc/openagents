#!/usr/bin/env node
// Firm reason: 3 (Node ESM benchmark harness driving @openagentsinc/agent TypeScript SDK, loopback HTTP/SSE/OpenAI/MCP, and standalone oa-desktop.cjs CLI against live psionic-qwen4-serve).
/**
 * Agent Q Programmatic Control Benchmark (`evals/symbolic-grid-ood/bench-agent-q-programmatic.mjs`).
 *
 * Benchmarks all 6 programmatic control surfaces against live `psionic-qwen4-serve` (`$0.00`):
 *   1. Control-plane loopback overhead (`N=50` discovery, `/v1/status`, `/v1/agent-q/ledger`, `/v1/ui/control`)
 *   2. Direct in-process `AgentQControlCoordinator.runTurn` (real Python bugfix + test verification)
 *   3. Loopback SSE `AgentQClient.streamTurn` (`syncUi: true`, Turn 1 + Turn 2 `Snapshot B` prefix cache)
 *   4. OpenAI-compatible `POST /v1/chat/completions` (`stream: true` SSE + `x_openagents_q` ledger receipt)
 *   5. Loopback MCP `POST /mcp/openagents` (`CreateSession` + `WaitForSessions` + `ListSessionMessages` + `GetAgentQLedger`)
 *   6. Standalone `oa-desktop.cjs agent-q run` OS subprocess + mid-turn `< 5 ms` `steer` preemption
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AgentQClient,
  AgentQControlCoordinator,
  OpenAgentsEngine,
  SessionMcpHost,
  removeDesktopControlManifest,
  writeDesktopControlManifest
} from "../../packages/agent/src/index.ts"
import { Qwen4LocalSupervisor } from "../../apps/desktop/src/main/psionic/qwen4-local.ts"

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../..")

const percentile = (sorted, p) => {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] * 100) / 100
}

const summarizeLatencies = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b)
  const mean =
    sorted.length > 0
      ? Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) / 100
      : 0
  return {
    count: sorted.length,
    minMs: sorted[0] ?? 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: mean
  }
}

async function main() {
  let qwen4BaseUrl = (process.env["OA_QWEN4_BASE_URL"]?.trim() || "http://127.0.0.1:8093").replace(
    /\/v1\/?$/,
    ""
  )
  let managedQwen4 = null
  let healthResp = await fetch(`${qwen4BaseUrl}/health`, {
    signal: AbortSignal.timeout(2_500)
  }).catch(() => null)
  if (!healthResp || !healthResp.ok) {
    managedQwen4 = new Qwen4LocalSupervisor({
      isPackaged: false,
      repoRoot
    })
    const startedUrl = await managedQwen4.ensureServerBaseUrl()
    qwen4BaseUrl = startedUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
    healthResp = await fetch(`${qwen4BaseUrl}/health`, {
      signal: AbortSignal.timeout(5_000)
    })
  }
  const healthJson = await healthResp.json()

  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q7-prog-bench-"))
  const userDataDir = path.join(scratchRoot, "userdata")
  const wsDir = path.join(scratchRoot, "workspace")
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.mkdirSync(wsDir, { recursive: true })

  fs.writeFileSync(
    path.join(wsDir, "discount.py"),
    [
      "def apply_discount(price_cents: int, pct: int) -> int:",
      "    # BUG: adds discount instead of subtracting",
      "    return price_cents + (price_cents * pct) // 100",
      ""
    ].join("\n"),
    "utf8"
  )
  fs.writeFileSync(
    path.join(wsDir, "config.env"),
    "SERVICE_PORT=9418\nBUILD_TAG=aurora-q7\n",
    "utf8"
  )

  let uiSelectedModel = "google/gemini-4-neon"
  let uiActiveCwd = wsDir
  let uiSyncedPrompts = 0

  const engine = new OpenAgentsEngine({
    cwd: wsDir,
    configDir: path.join(scratchRoot, "opencode-cfg"),
    databasePath: ":memory:",
    requireAuth: true,
    initialAuthHeader: null,
    agentQ: {
      mode: "psionic-qwen4",
      ensureQwen4ServerBaseUrl: async () => qwen4BaseUrl,
      enableClassEStream: true
    }
  })
  engine.setModel(AGENT_Q_MODEL_OPTION_ID)
  await engine.start()

  const coordinator = new AgentQControlCoordinator({
    engine,
    uiBridge: {
      getSelectedModel: () => uiSelectedModel,
      setSelectedModel: (m) => {
        uiSelectedModel = m
        engine.setModel(m)
      },
      getActiveCwd: () => uiActiveCwd,
      setActiveCwd: (next) => {
        uiActiveCwd = next
        return engine.setCwd(next)
      },
      selectConversationInUi: (id) => {
        engine.setConversation(id)
      },
      notifyProgrammaticPromptToUi: (payload) => {
        if (payload.focusConversation) uiSyncedPrompts += 1
      }
    }
  })

  // Minimal MCP host backend wired to coordinator for Surface D
  const mcpSessions = new Map()
  const mcpHost = new SessionMcpHost({
    hostBackend: {
      whoAmI: async () => ({
        userId: null,
        hostName: os.hostname(),
        platform: process.platform,
        activeWorkspacePath: uiActiveCwd
      }),
      listRepositories: async () => [
        { path: uiActiveCwd, displayName: "workspace", defaultBranch: "main" }
      ],
      listModels: async () => [
        { id: AGENT_Q_MODEL_OPTION_ID, label: "Agent Q", harness: "agent-q" }
      ],
      listWorkspaces: async () => [],
      getWorkspaces: async () => [],
      createWorkspace: async () => {
        throw new Error("unused")
      },
      archiveWorkspaces: async () => ({ archivedIds: [] }),
      listSessions: async () => Array.from(mcpSessions.values()),
      getSessions: async (ids) => ids.map((id) => mcpSessions.get(id)).filter(Boolean),
      createSession: async (input) => {
        const id = `mcp_q_${Date.now().toString(36)}`
        const entry = {
          id,
          harness: input.harness,
          title: input.title ?? "MCP Agent Q",
          status: "running",
          workspacePath: input.workspacePath ?? wsDir,
          updatedAtMs: Date.now(),
          messages: [{ index: 0, role: "user", text: input.prompt ?? "", createdAtMs: Date.now() }]
        }
        mcpSessions.set(id, entry)
        if (input.prompt) {
          void coordinator
            .runTurn({
              conversationId: id,
              prompt: input.prompt,
              cwd: entry.workspacePath,
              syncUi: false
            })
            .then((res) => {
              entry.status = res.ok ? "completed" : "failed"
              entry.updatedAtMs = Date.now()
              entry.messages.push({
                index: 1,
                role: "assistant",
                text: res.reply,
                createdAtMs: entry.updatedAtMs
              })
            })
        }
        return entry
      },
      sendSessionMessage: async () => ({ ok: true, mode: "queue" }),
      waitForSessions: async (input) => {
        const deadline = Date.now() + input.timeoutMs
        while (Date.now() < deadline) {
          const allDone = input.sessionIds.every((id) => {
            const s = mcpSessions.get(id)
            return !s || s.status === "completed" || s.status === "failed"
          })
          if (allDone) {
            return {
              timedOut: false,
              sessions: input.sessionIds.map((id) => mcpSessions.get(id)).filter(Boolean)
            }
          }
          await new Promise((r) => setTimeout(r, 30))
        }
        return { timedOut: true, sessions: [] }
      },
      listSessionMessages: async (input) => {
        const s = mcpSessions.get(input.sessionId)
        return { messages: s ? s.messages.filter((m) => m.index > input.afterIndex) : [], nextAfterIndex: null }
      },
      cancelSessions: async (ids) => ({ cancelledIds: ids }),
      getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
      getDiffComments: async () => [],
      addDiffComment: async () => {
        throw new Error("unused")
      },
      getTerminalOutput: async () => ({ tabs: [] }),
      setTargetBranch: async () => ({ ok: true, targetBranch: "main" }),
      notifyUser: async () => ({ ok: true }),
      getAgentQLedger: async (input) => ({ ok: true, ...coordinator.getLedger(input.sessionId) })
    },
    getWorkspaceDir: () => uiActiveCwd,
    getManagedServers: () => [],
    getExcludedServerIdsForRepo: () => new Set(),
    httpControlHandler: (req, res) => coordinator.handleHttpRequest(req, res)
  })

  const { baseUrl } = await mcpHost.start()
  const manifestPaths = writeDesktopControlManifest(
    {
      version: 1,
      pid: process.pid,
      baseUrl,
      mcpUrl: `${baseUrl}/mcp/openagents`,
      openAiBaseUrl: `${baseUrl}/v1`,
      bearerToken: mcpHost.getBearerSecret(),
      startedAtMs: Date.now(),
      activeCwd: wsDir,
      selectedModel: AGENT_Q_MODEL_OPTION_ID,
      appVersion: "1.0.0-bench"
    },
    { userDataDir, includeHomeDefault: false }
  )

  try {
    // ── 1. Control-Plane Microbenchmark (N=50) ──
    const discoverySamples = []
    const statusSamples = []
    const uiControlSamples = []
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now()
      const c = AgentQClient.connectDesktop({ userDataDir, homeDir: userDataDir })
      discoverySamples.push(performance.now() - t0)

      const t1 = performance.now()
      await c.status()
      statusSamples.push(performance.now() - t1)

      const t2 = performance.now()
      await c.uiControl({ action: "select_model", model: AGENT_Q_MODEL_OPTION_ID })
      uiControlSamples.push(performance.now() - t2)
    }

    const client = AgentQClient.connectDesktop({ userDataDir, homeDir: userDataDir })

    // ── 2. Surface A: Direct In-Process Coordinator Coding Fix + Verification ──
    const tDirect0 = performance.now()
    const directTurn = await coordinator.runTurn({
      conversationId: "qbench_direct_fix",
      prompt:
        "Fix discount.py so apply_discount subtracts (price_cents * pct) // 100 instead of adding it, verify with python3 -c 'import discount; assert discount.apply_discount(1000, 15) == 850', and reply FIXED_850.",
      cwd: wsDir,
      syncUi: true,
      timeoutMs: 90_000
    })
    const directWallMs = Math.round((performance.now() - tDirect0) * 100) / 100
    const discountFixed = fs.readFileSync(path.join(wsDir, "discount.py"), "utf8").includes("- (")

    // ── 3. Surface B: Loopback SSE `AgentQClient.streamTurn` (Multi-Turn Snapshot B Prefix Cache) ──
    const streamConvId = "qbench_sse_multiturn"
    const tSse1Start = performance.now()
    let sse1FirstEventMs = null
    let sse1Events = 0
    let sse1Result = null
    for await (const ev of client.streamTurn({
      conversationId: streamConvId,
      prompt: "Read config.env and reply with SERVICE_PORT only.",
      cwd: wsDir,
      syncUi: true,
      timeoutMs: 60_000
    })) {
      if (sse1FirstEventMs === null) sse1FirstEventMs = performance.now() - tSse1Start
      sse1Events += 1
      if (ev.type === "turn_completed") sse1Result = ev.result
    }
    const sse1WallMs = Math.round((performance.now() - tSse1Start) * 100) / 100

    const tSse2Start = performance.now()
    let sse2Result = null
    for await (const ev of client.streamTurn({
      conversationId: streamConvId,
      prompt: "Without re-reading config.env, what was BUILD_TAG?",
      cwd: wsDir,
      syncUi: true,
      timeoutMs: 60_000
    })) {
      if (ev.type === "turn_completed") sse2Result = ev.result
    }
    const sse2WallMs = Math.round((performance.now() - tSse2Start) * 100) / 100

    // Measure ledger read latency over loopback after real multi-turn session
    const ledgerSamples = []
    for (let i = 0; i < 50; i += 1) {
      const tl = performance.now()
      await client.getLedger(streamConvId)
      ledgerSamples.push(performance.now() - tl)
    }

    // ── 4. Surface C: OpenAI-Compatible `/v1/chat/completions` (`stream: true` SSE) ──
    const tOai0 = performance.now()
    const oaiResp = await fetch(`${client.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${client.bearerToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: "agent-q",
        stream: true,
        cwd: wsDir,
        messages: [
          {
            role: "user",
            content: "Compute 37 * 19 and reply with the integer only."
          }
        ]
      }),
      signal: AbortSignal.timeout(60_000)
    })
    const oaiRaw = await oaiResp.text()
    const oaiWallMs = Math.round((performance.now() - tOai0) * 100) / 100
    let oaiContent = ""
    let oaiChunks = 0
    for (const line of oaiRaw.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === "[DONE]") continue
      oaiChunks += 1
      const parsed = JSON.parse(payload)
      const delta = parsed?.choices?.[0]?.delta?.content
      if (typeof delta === "string") oaiContent += delta
    }

    // ── 5. Surface D: Loopback MCP `/mcp/openagents` ──
    const callMcp = async (name, args) => {
      const resp = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${mcpHost.getBearerSecret()}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args }
        }),
        signal: AbortSignal.timeout(60_000)
      })
      const json = await resp.json()
      return json.result.structuredContent
    }
    const tMcp0 = performance.now()
    const createdMcp = await callMcp("CreateSession", {
      harness: "agent-q",
      workspacePath: wsDir,
      prompt: "Reply with the exact token MCP_BENCH_PASS."
    })
    await callMcp("WaitForSessions", {
      sessionIds: [createdMcp.id],
      until: "allSettled",
      timeoutMs: 50_000
    })
    const mcpMessages = await callMcp("ListSessionMessages", {
      sessionId: createdMcp.id,
      afterIndex: -1,
      limit: 10
    })
    const mcpLedger = await callMcp("GetAgentQLedger", { sessionId: createdMcp.id })
    const mcpWallMs = Math.round((performance.now() - tMcp0) * 100) / 100

    // ── 6. Surface E: Standalone `oa-desktop.cjs agent-q` OS Subprocess + Mid-Turn `steer` ──
    const cliPath = path.join(repoRoot, "apps/web/public/oa-desktop.cjs")
    const manifestFile = manifestPaths[0]
    const tCliStatus0 = performance.now()
    const cliStatusOut = await execFileAsync(
      process.execPath,
      [cliPath, "agent-q", "status", "--control-file", manifestFile, "--json"],
      { timeout: 15_000 }
    )
    const cliStatusMs = Math.round((performance.now() - tCliStatus0) * 100) / 100

    const tCliRun0 = performance.now()
    const cliRunOut = await execFileAsync(
      process.execPath,
      [
        cliPath,
        "agent-q",
        "run",
        "Reply with the exact token CLI_BENCH_OK only.",
        "--headless",
        "--control-file",
        manifestFile,
        "--json"
      ],
      { timeout: 60_000 }
    )
    const cliRunMs = Math.round((performance.now() - tCliRun0) * 100) / 100
    const cliRunParsed = JSON.parse(cliRunOut.stdout)

    // Mid-turn steer preemption latency check
    const steerConvId = "qbench_live_steer"
    const inFlightTurn = client.runTurn({
      conversationId: steerConvId,
      prompt: "List 12 short bullet points on deterministic state machines.",
      cwd: wsDir,
      syncUi: false,
      timeoutMs: 60_000
    })
    await new Promise((r) => setTimeout(r, 120))
    const tSteer0 = performance.now()
    const steerAck = await client.steer({
      sessionId: steerConvId,
      message: "Stop listing bullets and reply STEERED_NOW only.",
      syncUi: false
    })
    const steerAckMs = Math.round((performance.now() - tSteer0) * 100) / 100
    await inFlightTurn.catch(() => null)
    await engine.waitForIdle(steerConvId).catch(() => undefined)

    const finalDiag = engine.getHarnessDiagnostics()

    const receipt = {
      phase: "Q7",
      receiptType: "programmatic-control-benchmark",
      recordedAt: new Date().toISOString(),
      costUsd: 0,
      host: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        qwen4Endpoint: qwen4BaseUrl,
        qwen4Model: healthJson?.model ?? "qwen4-35b-a3b"
      },
      controlPlaneOverheadN50: {
        manifestDiscovery: summarizeLatencies(discoverySamples),
        httpStatusGet: summarizeLatencies(statusSamples),
        httpUiControlPost: summarizeLatencies(uiControlSamples),
        httpLedgerGet: summarizeLatencies(ledgerSamples)
      },
      surfaces: {
        directCoordinatorCodingFix: {
          ok: directTurn.ok && discountFixed,
          discountBugFixedOnDisk: discountFixed,
          wallMs: directWallMs,
          toolActivities: directTurn.activities.length,
          ttftMs: directTurn.stats?.ttftMs ?? null,
          tokPerSec: directTurn.stats?.tokPerSec ?? null,
          promptTokens: directTurn.stats?.promptTokens ?? null,
          outputTokens: directTurn.stats?.outputTokens ?? null,
          replyPreview: directTurn.reply.slice(0, 160)
        },
        loopbackSseStreamTurnMultiTurn: {
          turn1Cold: {
            ok: Boolean(sse1Result?.ok && sse1Result.reply.includes("9418")),
            wallMs: sse1WallMs,
            firstSseFrameMs: Math.round((sse1FirstEventMs ?? 0) * 100) / 100,
            sseEventsCount: sse1Events,
            promptTokens: sse1Result?.stats?.promptTokens ?? null,
            cachedTokens: sse1Result?.stats?.cachedTokens ?? 0,
            tokPerSec: sse1Result?.stats?.tokPerSec ?? null,
            reply: sse1Result?.reply ?? ""
          },
          turn2WarmSnapshotB: {
            ok: Boolean(sse2Result?.ok && sse2Result.reply.includes("aurora-q7")),
            wallMs: sse2WallMs,
            promptTokens: sse2Result?.stats?.promptTokens ?? null,
            cachedTokens: sse2Result?.stats?.cachedTokens ?? 0,
            tokPerSec: sse2Result?.stats?.tokPerSec ?? null,
            reply: sse2Result?.reply ?? ""
          },
          uiSyncedPromptsCount: uiSyncedPrompts
        },
        openAiChatCompletionsStream: {
          ok: oaiResp.ok && oaiContent.includes("703"),
          wallMs: oaiWallMs,
          sseChunks: oaiChunks,
          content: oaiContent.trim()
        },
        mcpHostControlLoopback: {
          ok:
            Array.isArray(mcpMessages.messages) &&
            mcpMessages.messages.some((m) => m.role === "assistant" && String(m.text).includes("MCP_BENCH_PASS")) &&
            mcpLedger.ok === true,
          wallMs: mcpWallMs,
          messageCount: mcpMessages.messages?.length ?? 0,
          ledgerOk: mcpLedger.ok === true
        },
        standaloneOaDesktopCli: {
          statusSubprocessMs: cliStatusMs,
          statusOk: JSON.parse(cliStatusOut.stdout).ok === true,
          runSubprocessWallMs: cliRunMs,
          runOk: cliRunParsed.ok === true && String(cliRunParsed.reply ?? "").includes("CLI_BENCH_OK"),
          reply: String(cliRunParsed.reply ?? "").trim()
        },
        midTurnSteerControl: {
          steerAckOk: steerAck.ok,
          steerHttpRoundTripMs: steerAckMs,
          steerPreemptionsRecorded: finalDiag.steerPreemptions
        }
      },
      harnessInvariants: {
        prefixInvalidations: finalDiag.prefixInvalidations,
        qStepZeroBriefings: finalDiag.qStepZeroBriefings,
        qClassEExecCalls: finalDiag.qClassEExecCalls,
        shellSandboxWraps: finalDiag.shellSandboxWraps
      }
    }

    const baselinesDir = path.join(repoRoot, "docs/agent-q/baselines")
    fs.mkdirSync(baselinesDir, { recursive: true })
    const jsonOutPath = path.join(baselinesDir, "q7-programmatic-control-receipt.json")
    const mdOutPath = path.join(baselinesDir, "q7-programmatic-control-receipt.md")
    fs.writeFileSync(jsonOutPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")

    const md = [
      "# Phase Q7 — Agent Q Programmatic Control Benchmark Receipt",
      "",
      `- **Recorded At:** \`${receipt.recordedAt}\``,
      `- **Backend:** Local \`psionic-qwen4-serve\` (\`${receipt.host.qwen4Model}\`, \`$0.00\`)`,
      `- **Platform:** \`${receipt.host.platform}/${receipt.host.arch}\` (\`${receipt.host.node}\`)`,
      `- **Prefix Invalidations Across All Surfaces:** \`${receipt.harnessInvariants.prefixInvalidations}\``,
      "",
      "## 1. Control-Plane Loopback Overhead (`N = 50`)",
      "",
      "| Operation | p50 (ms) | p95 (ms) | Mean (ms) | Min (ms) |",
      "| :--- | ---: | ---: | ---: | ---: |",
      `| \`desktop-control.json\` Discovery + PID Verify | \`${receipt.controlPlaneOverheadN50.manifestDiscovery.p50Ms}\` | \`${receipt.controlPlaneOverheadN50.manifestDiscovery.p95Ms}\` | \`${receipt.controlPlaneOverheadN50.manifestDiscovery.meanMs}\` | \`${receipt.controlPlaneOverheadN50.manifestDiscovery.minMs}\` |`,
      `| \`GET /v1/status\` (Bearer Auth) | \`${receipt.controlPlaneOverheadN50.httpStatusGet.p50Ms}\` | \`${receipt.controlPlaneOverheadN50.httpStatusGet.p95Ms}\` | \`${receipt.controlPlaneOverheadN50.httpStatusGet.meanMs}\` | \`${receipt.controlPlaneOverheadN50.httpStatusGet.minMs}\` |`,
      `| \`POST /v1/ui/control\` (Live UI Sync) | \`${receipt.controlPlaneOverheadN50.httpUiControlPost.p50Ms}\` | \`${receipt.controlPlaneOverheadN50.httpUiControlPost.p95Ms}\` | \`${receipt.controlPlaneOverheadN50.httpUiControlPost.meanMs}\` | \`${receipt.controlPlaneOverheadN50.httpUiControlPost.minMs}\` |`,
      `| \`GET /v1/agent-q/sessions/:id/ledger\` | \`${receipt.controlPlaneOverheadN50.httpLedgerGet.p50Ms}\` | \`${receipt.controlPlaneOverheadN50.httpLedgerGet.p95Ms}\` | \`${receipt.controlPlaneOverheadN50.httpLedgerGet.meanMs}\` | \`${receipt.controlPlaneOverheadN50.httpLedgerGet.minMs}\` |`,
      "",
      "## 2. Live End-to-End Surface Benchmarks (`psionic-qwen4-serve`)",
      "",
      "| Control Surface | Task | Pass | Wall Time (ms) | Throughput / Cache |",
      "| :--- | :--- | :---: | ---: | :--- |",
      `| In-Process \`AgentQControlCoordinator.runTurn\` | Edit \`discount.py\` + \`python3\` assert | \`${receipt.surfaces.directCoordinatorCodingFix.ok}\` | \`${receipt.surfaces.directCoordinatorCodingFix.wallMs}\` | \`${receipt.surfaces.directCoordinatorCodingFix.tokPerSec ?? "n/a"} tok/s\` (\`${receipt.surfaces.directCoordinatorCodingFix.toolActivities}\` tool actions) |`,
      `| \`AgentQClient.streamTurn\` SSE Turn 1 (\`syncUi: true\`) | Read \`config.env\` \`SERVICE_PORT\` | \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn1Cold.ok}\` | \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn1Cold.wallMs}\` | \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn1Cold.tokPerSec ?? "n/a"} tok/s\`, \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn1Cold.sseEventsCount}\` SSE frames |`,
      `| \`AgentQClient.streamTurn\` SSE Turn 2 (\`Snapshot B\`) | Recall \`BUILD_TAG\` from prefix | \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn2WarmSnapshotB.ok}\` | \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn2WarmSnapshotB.wallMs}\` | \`cachedTokens=${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn2WarmSnapshotB.cachedTokens}\`, \`${receipt.surfaces.loopbackSseStreamTurnMultiTurn.turn2WarmSnapshotB.tokPerSec ?? "n/a"} tok/s\` |`,
      `| OpenAI \`POST /v1/chat/completions\` (\`stream: true\`) | \`37 * 19 = 703\` | \`${receipt.surfaces.openAiChatCompletionsStream.ok}\` | \`${receipt.surfaces.openAiChatCompletionsStream.wallMs}\` | \`${receipt.surfaces.openAiChatCompletionsStream.sseChunks}\` OpenAI SSE chunks |`,
      `| MCP \`POST /mcp/openagents\` (\`harness: \"agent-q\"\`) | \`CreateSession\` + \`WaitForSessions\` + \`GetAgentQLedger\` | \`${receipt.surfaces.mcpHostControlLoopback.ok}\` | \`${receipt.surfaces.mcpHostControlLoopback.wallMs}\` | \`${receipt.surfaces.mcpHostControlLoopback.messageCount}\` messages + ledger verified |`,
      `| CLI \`oa-desktop.cjs agent-q\` Subprocess | \`status\` + \`run --headless --json\` | \`${receipt.surfaces.standaloneOaDesktopCli.runOk}\` | \`${receipt.surfaces.standaloneOaDesktopCli.runSubprocessWallMs}\` | \`status\` cold CLI = \`${receipt.surfaces.standaloneOaDesktopCli.statusSubprocessMs} ms\` |`,
      `| Mid-Turn \`POST /v1/agent-q/sessions/:id/steer\` | Preempt active generation stream | \`${receipt.surfaces.midTurnSteerControl.steerAckOk}\` | \`${receipt.surfaces.midTurnSteerControl.steerHttpRoundTripMs}\` | \`steerPreemptions=${receipt.surfaces.midTurnSteerControl.steerPreemptionsRecorded}\` |`,
      ""
    ].join("\n")
    fs.writeFileSync(mdOutPath, md, "utf8")

    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
  } finally {
    removeDesktopControlManifest(manifestPaths)
    coordinator.dispose()
    await mcpHost.close()
    await engine.close()
    if (managedQwen4) {
      await managedQwen4.dispose().catch(() => undefined)
    }
    fs.rmSync(scratchRoot, { recursive: true, force: true })
  }
}

main().catch((err) => {
  process.stderr.write(`bench-agent-q-programmatic failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  process.exit(1)
})
