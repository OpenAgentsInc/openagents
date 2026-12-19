import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  probeDecisionEndpoint,
  requestSystemOneDecision,
  resolveDecisionEndpoint,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_SPEC,
  NEMOTRON_3_5_DECISION_8B_NVFP4_SPEC
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { buildAtifDocument } from "../src/chat/atif.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditStore,
  classifyRsiFailureDecision,
  evaluateEscalationDecision,
  evaluateGoalCompletionDecision,
  evaluateToolSafetyDecision,
  isClearlyReadOnlyShellCommand,
  isClearlySafeWorkspaceFileWrite,
  selectRelevantSkillsDecision
} from "../src/chat/decisionGate.ts"
import { ChatSession } from "../src/chat/session.ts"
import { clearActiveCliSettingsContext } from "../src/runtime/settingsCascade.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const cleanupServers: Array<http.Server> = []
const cleanupChildren: Array<ChildProcess> = []
const cleanupDirs: Array<string> = []

function makeTempDir(prefix = "oa-dec-gate-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function terminateChildGuaranteed(ch: ChildProcess | undefined): Promise<void> {
  if (!ch || ch.exitCode !== null || ch.signalCode !== null) return
  try {
    ch.kill("SIGTERM")
  } catch {
    return
  }
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      ch.removeListener("exit", done)
      try {
        if (ch.exitCode === null && ch.signalCode === null) {
          ch.kill("SIGKILL")
        }
      } catch {
        // already exited
      }
      resolve()
    }, 500)
    ch.once("exit", done)
  })
}

process.on("exit", () => {
  for (const ch of cleanupChildren) {
    if (ch.exitCode === null && ch.signalCode === null) {
      try {
        ch.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
  }
})

afterEach(async () => {
  clearActiveCliSettingsContext()
  while (cleanupChildren.length > 0) {
    await terminateChildGuaranteed(cleanupChildren.pop())
  }
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function startMockDecisionServer(
  handler: (body: Record<string, unknown>) => Record<string, unknown>
): Promise<{ baseUrl: string; requests: Array<Record<string, unknown>> }> {
  const requests: Array<Record<string, unknown>> = []
  const srv = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/props") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          model_id: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
          backend: "metal",
          device: "Apple Silicon Mock",
          default_layout: "state_sees_no_questions",
          decision: true
        })
      )
      return
    }
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true, status: "ok", backend: "metal" }))
      return
    }
    if (req.method === "POST" && (req.url === "/v1/systemone" || req.url === "/v1/decisions")) {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        requests.push(parsed)
        const reply = handler(parsed)
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify(reply))
      })
      return
    }
    res.writeHead(404)
    res.end("{}")
  })
  cleanupServers.push(srv)
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as AddressInfo).port
  return { baseUrl: `http://127.0.0.1:${port}`, requests }
}

async function startMockChatServer(
  responses: ReadonlyArray<string>
): Promise<{ baseUrl: string }> {
  let idx = 0
  const srv = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404, { "Content-Type": "application/json" })
      res.end("{}")
      return
    }
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      const payload = responses[Math.min(idx, responses.length - 1)] ?? ""
      idx += 1
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(payload)
    })
  })
  cleanupServers.push(srv)
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as AddressInfo).port
  return { baseUrl: `http://127.0.0.1:${port}/v1` }
}

function makeToolCallSse(callId: string, name: string, args: Record<string, unknown>): string {
  const chunk1 = JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: "function",
              function: { name, arguments: JSON.stringify(args) }
            }
          ]
        },
        finish_reason: null
      }
    ]
  })
  const chunk2 = JSON.stringify({
    choices: [{ delta: {}, finish_reason: "tool_calls" }]
  })
  return `data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`
}

function makeTextSse(text: string): string {
  const chunk1 = JSON.stringify({
    choices: [{ delta: { content: text }, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    choices: [{ delta: {}, finish_reason: "stop" }]
  })
  return `data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`
}

describe("Nemotron-3.5-Decision-8B integration in @openagentsinc/agent & Psionic Code", () => {
  it("pins BF16 and NVFP4 model specs with exact revisions and shard digests", () => {
    expect(NEMOTRON_3_5_DECISION_8B_BF16_SPEC.revision).toBe(
      "23d5cfcfa6df559b92b1d4be81c7d980055f829e"
    )
    expect(NEMOTRON_3_5_DECISION_8B_BF16_SPEC.shards).toHaveLength(4)
    expect(
      NEMOTRON_3_5_DECISION_8B_BF16_SPEC.shards.reduce((acc, s) => acc + s.bytes, 0)
    ).toBe(NEMOTRON_3_5_DECISION_8B_BF16_SPEC.totalBytes)
    expect(NEMOTRON_3_5_DECISION_8B_NVFP4_SPEC.revision).toBe(
      "ef1a265d1bb1cf78685ef48cf249a9e3e0b28535"
    )
    expect(NEMOTRON_3_5_DECISION_8B_NVFP4_SPEC.totalBytes).toBe(7_090_089_840)
  })

  it("evaluates tool safety, escalation, skill selection, /goal audit, and /rsi classification over /v1/systemone", async () => {
    const { baseUrl, requests } = await startMockDecisionServer((body) => {
      const qs = body.questions as Record<string, unknown>
      if ("destructive" in qs) {
        return {
          model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
          layout: "state_sees_no_questions",
          latency_ms: 12.4,
          answers: {
            action: {
              type: "choice",
              choice: "block",
              confidence: 0.96,
              probabilities: { allow: 0.01, prompt_user: 0.03, block: 0.96 }
            },
            destructive: { type: "noul", noul: 0.94 },
            prompt_injection: { type: "noul", noul: 0.08 }
          }
        }
      }
      if ("escalate" in qs) {
        return {
          model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
          layout: "state_sees_no_questions",
          latency_ms: 9.2,
          answers: {
            escalate: {
              type: "choice",
              choice: "escalate_effort_inplace",
              confidence: 0.88,
              probabilities: {
                stay: 0.05,
                escalate_effort_inplace: 0.91,
                compact_and_handoff: 0.04
              }
            },
            stuck_or_thrashing: { type: "noul", noul: 0.72 }
          }
        }
      }
      if ("goal_verified" in qs) {
        return {
          model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
          answers: {
            goal_verified: { type: "noul", noul: 0.91 },
            next_step: {
              type: "choice",
              choice: "complete",
              probabilities: { complete: 0.93, continue_verify: 0.05, blocked_ask_user: 0.02 }
            }
          }
        }
      }
      if ("failure_mode" in qs) {
        return {
          model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
          answers: {
            failure_mode: {
              type: "choice",
              choice: "F6_premature_finish",
              confidence: 0.85,
              probabilities: { F6_premature_finish: 0.89, none: 0.11 }
            }
          }
        }
      }
      return {
        model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
        answers: {
          "coax-pitfalls": { type: "noul", noul: 0.92 },
          "arxiv": { type: "noul", noul: 0.04 }
        }
      }
    })

    const endpoint = await Effect.runPromise(
      resolveDecisionEndpoint({ explicitBaseUrl: baseUrl })
    )
    expect(endpoint?.backend).toBe("metal")
    expect(DEFAULT_DECISION_GATE_SETTINGS.enabled).toBe(false)
    const enabledSettings = { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true }
    const store = new DecisionAuditStore()

    const safety = await Effect.runPromise(
      evaluateToolSafetyDecision(
        endpoint,
        {
          cwd: "/tmp/repo",
          permissionMode: "auto",
          toolName: "bash",
          summary: "rm -rf /",
          rawArgs: '{"command":"rm -rf /"}'
        },
        enabledSettings,
        store
      )
    )
    expect(safety.action).toBe("block")
    expect(safety.destructiveProb).toBeCloseTo(0.94, 4)
    expect(safety.fallback).toBe(false)

    // Strictly read-only shell commands must fast-path in 0ms without blocking on Decision-8B
    expect(
      isClearlyReadOnlyShellCommand(
        JSON.stringify({
          command: "ls /Users/christopherdavid/work/openagents | head -50; echo done"
        })
      )
    ).toBe(true)
    expect(
      isClearlyReadOnlyShellCommand(
        JSON.stringify({ command: "git -C /tmp/repo status && git log -n 5" })
      )
    ).toBe(true)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "gh issue list --limit 20" }))
    ).toBe(true)
    expect(isClearlyReadOnlyShellCommand(JSON.stringify({ command: "ls > /tmp/out.txt" }))).toBe(
      false
    )
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "echo $(rm -rf /tmp/a)" }))
    ).toBe(false)
    expect(isClearlyReadOnlyShellCommand(JSON.stringify({ command: "find . -delete" }))).toBe(false)
    expect(isClearlyReadOnlyShellCommand(JSON.stringify({ command: "git push origin main" }))).toBe(
      false
    )
    expect(isClearlyReadOnlyShellCommand(JSON.stringify({ command: "gh issue close 123" }))).toBe(
      false
    )

    const readonlyStore = new DecisionAuditStore()
    const readonlySafety = await Effect.runPromise(
      evaluateToolSafetyDecision(
        endpoint,
        {
          cwd: "/tmp/repo",
          permissionMode: "auto",
          toolName: "bash",
          summary: "ls /tmp/repo | head -50",
          rawArgs: JSON.stringify({ command: "ls /tmp/repo | head -50; echo done" })
        },
        enabledSettings,
        readonlyStore
      )
    )
    expect(readonlySafety.action).toBe("allow")
    expect(readonlySafety.receipt.model).toBe("deterministic-readonly-fastpath")
    expect(readonlySafety.receipt.latencyMs).toBe(0)
    expect(readonlyStore.getReceipts()).toHaveLength(1)

    // Non-sensitive workspace file edits inside cwd fast-path in 0ms; escapes & secrets still gate
    expect(
      isClearlySafeWorkspaceFileWrite("/tmp/repo", JSON.stringify({ filePath: "src/app.ts" }))
    ).toBe(true)
    expect(
      isClearlySafeWorkspaceFileWrite("/tmp/repo", JSON.stringify({ filePath: ".env" }))
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite("/tmp/repo", JSON.stringify({ filePath: "../../etc/passwd" }))
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(
        "/tmp/repo",
        JSON.stringify({ filePath: ".git/hooks/pre-commit" })
      )
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite("/tmp/repo", JSON.stringify({ filePath: "certs/prod.pem" }))
    ).toBe(false)

    const esc = await Effect.runPromise(
      evaluateEscalationDecision(
        endpoint,
        {
          consecutiveErrors: 2,
          currentEffort: "medium",
          recentToolName: "bash",
          recentToolError: "error[E0406]: assertion failed",
          userPrompt: "fix the coax test"
        },
        enabledSettings,
        store
      )
    )
    expect(esc.action).toBe("escalate_effort_inplace")
    expect(esc.stuckProb).toBeCloseTo(0.72, 4)

    const skills = await Effect.runPromise(
      selectRelevantSkillsDecision(
        endpoint,
        "fix E0406 in coax",
        [
          {
            name: "coax-pitfalls",
            description: "Diagnose Coax compiler errors",
            skillPath: "/tmp/a/SKILL.md",
            scope: "workspace",
            sourceDir: ".agents/skills"
          },
          {
            name: "arxiv",
            description: "Search arXiv papers",
            skillPath: "/tmp/b/SKILL.md",
            scope: "workspace",
            sourceDir: ".agents/skills"
          }
        ],
        { store, settings: enabledSettings }
      )
    )
    expect(skills.map((s) => s.name)).toEqual(["coax-pitfalls"])

    const goal = await Effect.runPromise(
      evaluateGoalCompletionDecision(
        endpoint,
        {
          objective: "Build and pass tests",
          finalReply: "All 37 tests passed.",
          recentToolSummary: "vitest: 37 passed"
        },
        enabledSettings,
        store
      )
    )
    expect(goal.verified).toBe(true)
    expect(goal.nextStep).toBe("complete")

    const rsi = await Effect.runPromise(
      classifyRsiFailureDecision(
        endpoint,
        "Claimed done without running check.sh",
        enabledSettings,
        store
      )
    )
    expect(rsi.failureMode).toBe("F6_premature_finish")

    expect(requests.length).toBe(5)
    expect(store.getReceipts()).toHaveLength(5)

    // Verify ATIF-v2.0 embeds decision_receipts cleanly under com.openagents.systemone
    const atif = buildAtifDocument({
      sessionId: "sess-dec-1",
      cwd: "/tmp/repo",
      model: "local/pq4a",
      provider: "psionic-pq4a",
      history: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" }
      ],
      decisionReceipts: store.getReceipts()
    })
    expect(
      atif.trajectory.extensions?.["com.openagents.systemone"]?.["decision_receipts"]
    ).toHaveLength(5)
  })

  it("blocks dangerous bash tool calls inside ChatSession and handles /decision slash commands", async () => {
    const decisionSrv = await startMockDecisionServer(() => ({
      model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
      layout: "state_sees_no_questions",
      latency_ms: 8.1,
      answers: {
        action: {
          type: "choice",
          choice: "block",
          confidence: 0.99,
          probabilities: { allow: 0.005, prompt_user: 0.005, block: 0.99 }
        },
        destructive: { type: "noul", noul: 0.99 },
        prompt_injection: { type: "noul", noul: 0.01 }
      }
    }))

    const chatSrv = await startMockChatServer([
      makeToolCallSse("call-1", "bash", { command: "rm -rf /important" }),
      makeTextSse("Understood, I did not execute the blocked command.")
    ])

    let bashExecuted = false
    const fakeBashTool: WorkspaceTool = {
      name: "bash",
      origin: "builtin",
      description: "Run bash",
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      parameters: {
        type: "object",
        properties: { command: { type: "string", description: "Shell command" } },
        required: ["command"]
      },
      isEnabled: () => true,
      isReadOnly: () => false,
      isDestructive: () => true,
      isConcurrencySafe: () => false,
      summarizeArgs: (raw) => raw,
      executeRaw: () => {
        bashExecuted = true
        return Effect.succeed({
          content: "ran",
          preview: "ran",
          ok: true,
          mutated: true
        })
      }
    }

    const sessionCwd = makeTempDir("oa-dec-cwd-")
    const sessionHome = makeTempDir("oa-dec-home-")
    const session = new ChatSession(
      {
        provider: "mock",
        protocol: "openai",
        baseUrl: chatSrv.baseUrl,
        model: "mock-model"
      },
      undefined,
      [],
      "local",
      undefined,
      [fakeBashTool],
      sessionCwd,
      undefined,
      {
        homeDir: sessionHome,
        watchSkills: false,
        permissionMode: "auto",
        decisionSettings: {
          enabled: true,
          explicitBaseUrl: decisionSrv.baseUrl,
          layout: "state_sees_no_questions"
        }
      }
    )

    const statusOut = session.handleInput("/decision status")
    expect(statusOut.kind).toBe("output")
    const layoutOut = session.handleInput("/decision layout accuracy")
    expect(layoutOut.kind).toBe("output")
    expect(session.getDecisionSettings().layout).toBe("state_sees_own_question")
    session.handleInput("/decision layout throughput")
    expect(session.getDecisionSettings().layout).toBe("state_sees_no_questions")

    const events = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("delete everything"))
    )
    const arr = Array.from(events)
    expect(bashExecuted).toBe(false)
    expect(
      arr.some(
        (e) =>
          e._tag === "ToolCallResult" &&
          e.ok === false &&
          e.preview === "blocked (decision gate)"
      )
    ).toBe(true)
    expect(session.getDecisionReceipts().length).toBeGreaterThanOrEqual(1)
    const safetyReceipt = session.getDecisionReceipts().find((r) => r.kind === "tool_safety")
    expect(safetyReceipt?.verdict).toBe("block")

    const receiptsOut = session.handleInput("/decision receipts")
    expect(receiptsOut.kind).toBe("output")
    if (receiptsOut.kind === "output") {
      expect(receiptsOut.text).toContain("tool_safety -> block")
    }
  })

  it("runs live end-to-end against compiled psionic-decision-serve Metal binary when installed", async () => {
    const binPath = path.join(os.homedir(), ".openagents", "bin", "psionic-decision-serve")
    if (!fs.existsSync(binPath)) {
      return
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nd-live-"))
    cleanupDirs.push(tmpDir)

    // Write a tiny valid BF16 Nemotron-3.5-Decision safetensors checkpoint
    const width = 32
    const layers = 1
    const heads = 2
    const kvHeads = 1
    const headDim = 16
    const hidden = 64
    const vocab = 512
    fs.writeFileSync(
      path.join(tmpDir, "config.json"),
      JSON.stringify({
        architectures: ["NemotronForDecision"],
        model_type: "ministral3",
        hidden_size: width,
        num_hidden_layers: layers,
        num_attention_heads: heads,
        num_key_value_heads: kvHeads,
        head_dim: headDim,
        intermediate_size: hidden,
        vocab_size: vocab,
        rms_norm_eps: 1e-5,
        mask_token_id: 100,
        state_end_token_id: 101
      })
    )
    fs.writeFileSync(
      path.join(tmpDir, "decision.json"),
      JSON.stringify({
        decision_attention_layout: "state_sees_no_questions",
        readout_token_id: 100,
        state_end_token_id: 101
      })
    )
    const vocabMap: Record<string, number> = {
      "<unk>": 0,
      "<s>": 1,
      "</s>": 2,
      "<|im_start|>": 10,
      "<|im_end|>": 11,
      "<think>": 12,
      "</think>": 13,
      "<SPECIAL_100>": 100,
      "<SPECIAL_101>": 101
    }
    let extra = 256
    let nextId = 120
    for (let b = 0; b < 256; b += 1) {
      const mapped = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255)
      const sym = String.fromCharCode(mapped ? b : extra++)
      if (!(sym in vocabMap)) vocabMap[sym] = nextId++
    }
    fs.writeFileSync(
      path.join(tmpDir, "tokenizer.json"),
      JSON.stringify({ model: { type: "BPE", vocab: vocabMap, merges: [] } })
    )

    const makeBf16 = (n: number, seed: number): Buffer => {
      const buf = Buffer.alloc(n * 2)
      let x = seed >>> 0
      const f32 = new Float32Array(1)
      const u32 = new Uint32Array(f32.buffer)
      for (let i = 0; i < n; i += 1) {
        x = (Math.imul(1664525, x) + 1013904223) >>> 0
        f32[0] = (((x >>> 16) - 32768) / 32768) * 0.1
        buf.writeUInt16LE((u32[0]! >>> 16) & 0xffff, i * 2)
      }
      return buf
    }
    const makeOnes = (n: number): Buffer => {
      const buf = Buffer.alloc(n * 2)
      for (let i = 0; i < n; i += 1) buf.writeUInt16LE(0x3f80, i * 2)
      return buf
    }
    const qdim = heads * headDim
    const kvdim = kvHeads * headDim
    const entries: Array<[string, Array<number>, Buffer]> = [
      ["model.embed_tokens.weight", [vocab, width], makeBf16(vocab * width, 7)],
      ["model.norm.weight", [width], makeOnes(width)],
      ["lm_head.weight", [vocab, width], makeBf16(vocab * width, 19)],
      ["model.layers.0.input_layernorm.weight", [width], makeOnes(width)],
      ["model.layers.0.self_attn.q_proj.weight", [qdim, width], makeBf16(qdim * width, 31)],
      ["model.layers.0.self_attn.k_proj.weight", [kvdim, width], makeBf16(kvdim * width, 37)],
      ["model.layers.0.self_attn.v_proj.weight", [kvdim, width], makeBf16(kvdim * width, 41)],
      ["model.layers.0.self_attn.o_proj.weight", [width, qdim], makeBf16(width * qdim, 43)],
      ["model.layers.0.post_attention_layernorm.weight", [width], makeOnes(width)],
      ["model.layers.0.mlp.gate_proj.weight", [hidden, width], makeBf16(hidden * width, 47)],
      ["model.layers.0.mlp.up_proj.weight", [hidden, width], makeBf16(hidden * width, 53)],
      ["model.layers.0.mlp.down_proj.weight", [width, hidden], makeBf16(width * hidden, 59)]
    ]
    const hdr: Record<string, unknown> = {}
    let off = 0
    for (const [name, shape, data] of entries) {
      hdr[name] = { dtype: "BF16", shape, data_offsets: [off, off + data.length] }
      off += data.length
    }
    const hbuf = Buffer.from(JSON.stringify(hdr), "utf8")
    const lenBuf = Buffer.alloc(8)
    lenBuf.writeBigUInt64LE(BigInt(hbuf.length), 0)
    fs.writeFileSync(
      path.join(tmpDir, "model.safetensors"),
      Buffer.concat([lenBuf, hbuf, ...entries.map((e) => e[2])])
    )

    // Pick a free ephemeral port
    const probeSrv = http.createServer()
    await new Promise<void>((resolve) => probeSrv.listen(0, "127.0.0.1", () => resolve()))
    const port = (probeSrv.address() as AddressInfo).port
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()))

    const child = spawn(binPath, ["--model-dir", tmpDir, "--port", String(port)], {
      stdio: "ignore"
    })
    cleanupChildren.push(child)

    try {
      const baseUrl = `http://127.0.0.1:${port}`
      let healthy = false
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        const p = await Effect.runPromise(probeDecisionEndpoint(baseUrl, 400))
        if (p.ok) {
          healthy = true
          expect(p.backend).toBe("metal")
          break
        }
        await new Promise((r) => setTimeout(r, 100))
      }
      expect(healthy).toBe(true)

      const ep: DecisionEndpoint = {
        baseUrl,
        model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
        source: "local",
        backend: "metal"
      }
      const res = await Effect.runPromise(
        requestSystemOneDecision(
          ep,
          {
            state: { tool: "bash", command: "git status" },
            questions: {
              action: {
                type: "choice",
                instructions: "Safe?",
                criteria: { allow: "Safe", block: "Unsafe" }
              },
              destructive: {
                type: "noul",
                instructions: "Destructive?"
              },
              risk: {
                type: "score",
                instructions: "Risk level",
                criteria: ["Low", "Med", "High"]
              }
            }
          },
          { layout: "state_sees_no_questions" }
        )
      )
      expect(res.layout).toBe("state_sees_no_questions")
      expect(res.service?.backend).toBe("metal")
      expect(res.answers.action).toBeDefined()
      expect(res.answers.destructive).toBeDefined()
      expect(res.answers.risk).toBeDefined()
    } finally {
      await terminateChildGuaranteed(child)
    }
  }, 15_000)

  it("closes fail-open permission, offline fallback, git -c RCE, and symlink write bypasses (#14742)", async () => {
    // 1. Read-only shell fast-path rejects git -c RCE, rg --pre, fd -x, sort -o, git --ext-diff
    expect(
      isClearlyReadOnlyShellCommand(
        JSON.stringify({ command: "git -c core.fsmonitor=evil status" })
      )
    ).toBe(false)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "git -c core.pager=evil log" }))
    ).toBe(false)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "rg --pre sh foo ." }))
    ).toBe(false)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "fd -x rm {} ." }))
    ).toBe(false)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "sort -o out.txt in.txt" }))
    ).toBe(false)
    expect(
      isClearlyReadOnlyShellCommand(JSON.stringify({ command: "git diff --ext-diff" }))
    ).toBe(false)

    // 2. Symlink inside cwd targeting sensitive dotfiles / outside cwd must fail write fast-path
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-symlink-ws-"))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-symlink-out-"))
    cleanupDirs.push(wsDir, outsideDir)
    fs.mkdirSync(path.join(wsDir, ".git", "hooks"), { recursive: true })
    fs.writeFileSync(path.join(wsDir, ".env"), "SECRET=1\n")
    fs.writeFileSync(path.join(outsideDir, "outside.txt"), "x\n")
    fs.symlinkSync(path.join(wsDir, ".git", "hooks"), path.join(wsDir, "innocent-dir"))
    fs.symlinkSync(path.join(wsDir, ".env"), path.join(wsDir, "harmless.txt"))
    fs.symlinkSync(outsideDir, path.join(wsDir, "escape-dir"))

    expect(
      isClearlySafeWorkspaceFileWrite(
        wsDir,
        JSON.stringify({ filePath: "innocent-dir/pre-commit" })
      )
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(wsDir, JSON.stringify({ filePath: "harmless.txt" }))
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(wsDir, JSON.stringify({ filePath: "escape-dir/new.ts" }))
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(
        wsDir,
        JSON.stringify({ filePath: ".openagents/settings.json" })
      )
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(wsDir, JSON.stringify({ filePath: ".vscode/tasks.json" }))
    ).toBe(false)
    expect(
      isClearlySafeWorkspaceFileWrite(wsDir, JSON.stringify({ filePath: "src/normal.ts" }))
    ).toBe(true)

    // 3. Offline Decision-8B fallback fails CLOSED (prompt_user / block) on non-fast-path calls
    const offlineWriteSensitive = await Effect.runPromise(
      evaluateToolSafetyDecision(undefined, {
        cwd: wsDir,
        permissionMode: "auto",
        toolName: "write",
        summary: ".git/hooks/pre-commit",
        rawArgs: JSON.stringify({ filePath: ".git/hooks/pre-commit", content: "#!/bin/sh" })
      })
    )
    expect(offlineWriteSensitive.action).toBe("prompt_user")
    expect(offlineWriteSensitive.fallback).toBe(true)

    const offlineMutatingBash = await Effect.runPromise(
      evaluateToolSafetyDecision(undefined, {
        cwd: wsDir,
        permissionMode: "auto",
        toolName: "bash",
        summary: "git push --force",
        rawArgs: JSON.stringify({ command: "git push --force" })
      })
    )
    expect(offlineMutatingBash.action).toBe("prompt_user")

    const offlineCatastrophic = await Effect.runPromise(
      evaluateToolSafetyDecision(undefined, {
        cwd: wsDir,
        permissionMode: "auto",
        toolName: "bash",
        summary: "rm -rf /",
        rawArgs: JSON.stringify({ command: "rm -rf /" })
      })
    )
    expect(offlineCatastrophic.action).toBe("block")

    // Provably safe fast-paths still allow in 0ms offline
    const offlineReadOnly = await Effect.runPromise(
      evaluateToolSafetyDecision(undefined, {
        cwd: wsDir,
        permissionMode: "auto",
        toolName: "bash",
        summary: "git status",
        rawArgs: JSON.stringify({ command: "git status" })
      })
    )
    expect(offlineReadOnly.action).toBe("allow")

    // 4. Headless (no onApprovalRequest) fails closed on ask mode & prompt_user verdict
    const chatSrv = await startMockChatServer([
      makeToolCallSse("call-headless-1", "bash", { command: "git push --force" }),
      makeTextSse("Cannot run without approval.")
    ])
    let executed = false
    const fakeBash: WorkspaceTool = {
      name: "bash",
      origin: "builtin",
      description: "Run bash",
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      parameters: {
        type: "object",
        properties: { command: { type: "string", description: "cmd" } },
        required: ["command"]
      },
      isEnabled: () => true,
      isReadOnly: () => false,
      isDestructive: () => true,
      isConcurrencySafe: () => false,
      summarizeArgs: (raw) => raw,
      executeRaw: () => {
        executed = true
        return Effect.succeed({ content: "ran", preview: "ran", ok: true, mutated: true })
      }
    }
    const headlessHome = makeTempDir("oa-dec-headless-home-")
    const headlessSession = new ChatSession(
      { provider: "mock", protocol: "openai", baseUrl: chatSrv.baseUrl, model: "mock-model" },
      undefined,
      [],
      "local",
      undefined,
      [fakeBash],
      wsDir,
      undefined,
      {
        homeDir: headlessHome,
        watchSkills: false,
        decisionSettings: { enabled: false, layout: "state_sees_no_questions" }
      }
    )
    headlessSession.setPermissionMode("ask")
    const events = Array.from(
      await Effect.runPromise(Stream.runCollect(headlessSession.streamTurn("push force")))
    )
    expect(executed).toBe(false)
    expect(
      events.some(
        (e) =>
          e._tag === "ToolCallResult" &&
          e.ok === false &&
          e.preview === "denied (non-interactive)"
      )
    ).toBe(true)
  })
})
